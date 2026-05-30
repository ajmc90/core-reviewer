import * as vscode from 'vscode';
import { GitService } from '../../git/gitService';
import { ClaudeCliClient, CliEffort } from '../../claude/cliClient';
import { PartialReviewState } from '../../types';
import { ReviewEventBus, PassFailureDecision, PassName } from '../events';
import { ReviewSessions } from './sessionManager';

export interface OrchestratorDeps {
  git: GitService;
  cli: ClaudeCliClient;
  workspaceRoot: string;
  log: (msg: string) => void;
  progress?: vscode.Progress<{ message?: string; increment?: number }>;
  token?: vscode.CancellationToken;
  model?: string;
  cliTimeoutMs?: number;
  ignoreGlobs: string[];
  /**
   * Glob patterns of files whose CONTENT is excluded from the model context
   * (rawDiff hunks + loaded file context), but which still appear in the
   * changed-files list so the user knows the file was modified. Use for
   * deterministic auto-generated content that inflates the prompt without
   * informing the review: lockfiles, snapshots, generated locales.
   *
   * Distinct from `ignoreGlobs` which removes files from the review entirely.
   */
  contextExcludeGlobs: string[];
  contextFiles: string[];
  maxDiffBytes: number;
  events?: ReviewEventBus;
  /**
   * If provided, resume from this snapshot instead of collecting context/diff
   * and re-running passes that already completed or were skipped.
   */
  resumeFrom?: PartialReviewState | null;
  /**
   * Called when a pass fails with a CLI error. Returning 'retry' loops the
   * pass, 'skip' moves on to the next, 'stop' halts and surfaces partial state
   * via ReviewPausedError. If omitted, defaults to 'stop'.
   */
  requestPassDecision?: (pass: PassName, error: string) => Promise<PassFailureDecision>;
  /**
   * Invoked after each completed/skipped pass with the latest partial state,
   * so the host can persist it for resume.
   */
  onStateSnapshot?: (state: PartialReviewState) => void;
  /**
   * If set, only run these passes (others are not even attempted). Used for
   * the per-step Retry affordance after the review stopped.
   */
  restrictToPasses?: PassName[];
  /**
   * When true, the orchestrator emits an extra structured dump of every
   * surviving finding to the output channel at end of run, plus per-pass
   * finding summaries. Off by default — purely for A/B comparing prompt or
   * cost-saving changes against a baseline. Setting:
   * claudeReviewer.developerDiagnostics
   */
  developerDiagnostics?: boolean;
  /**
   * when true, specialist + critique prompts receive the FindingLedger
   * (stable shortIds + grouped-by-file rendering) so the model can declare
   * `extendsFinding: "f3"`. When false (default), prompts use the legacy
   * FindingIndexEntry[] flat list. Read from claudeReviewer.useFindingLedger.
   */
  useFindingLedger?: boolean;
  /**
   * when true, critique receives a focused diff (hunks ±20 lines around
   * finding locations) instead of state.enrichedDiff, AND its serialized
   * priorFindings drop fields critique doesn't read (questionsRaised,
   * alternativesConsidered, relatedFiles, suggestedFix). Typical savings:
   * 30-50% on large reviews; no observable behavioral change on small ones
   * (focused diff auto-bypasses when rawDiff <12KB). Read from
   * claudeReviewer.critiqueFocusedDiff.
   */
  critiqueFocusedDiff?: boolean;
  /**
   * when true, the gaps prompt's checklist drops items whose domain
   * is owned by an active specialist (auth questions when security is on,
   * a11y questions when accessibility is on, etc.). Reduces gaps↔specialist
   * duplication. Read from claudeReviewer.gapsConditionalChecklist.
   */
  gapsConditionalChecklist?: boolean;
  /**
   * when true, every CLI call passes a JSON Schema for its expected
   * output shape. The CLI validates server-side and retries the model on
   * mismatch; by the time we get the result event, structuredOutput is
   * guaranteed conformant or absent (validation-failure error subtype).
   * Eliminates extractJson's three-fallback fragility and silent 0-finding
   * cases. Read from claudeReviewer.useJsonSchema.
   */
  useJsonSchema?: boolean;
  /**
   * when true, the stable portion of the review preamble is pushed
   * to the CLI's system prompt via --append-system-prompt (and the dynamic
   * working-dir/env sections are excluded). Improves prompt-cache reuse
   * across passes within a review and across reviews on the same project.
   * The variable preamble (project ctx + depth) stays in the user prompt.
   * Read from claudeReviewer.cacheFriendlySystemPrompt.
   */
  cacheFriendlySystemPrompt?: boolean;
  /**
   * when true, security/performance/tests receive a diff filtered
   * to the files their scope owns (per changeMap kind/blastRadius). Other
   * files appear as one-line markers so the specialist knows the file
   * changed but isn't in scope. Reduces tokens AND reduces dup findings
   * by making the scope structural rather than advisory. Auto-bypasses
   * when scope < 3 files. Read from claudeReviewer.strippedDiffByScope.
   */
  strippedDiffByScope?: boolean;
  /**
   * when true, the four specialist passes (security, performance,
   * accessibility, tests) run concurrently via the parallel runner. Reduces
   * wall-clock time 3-4× on multi-specialist reviews. Each task gets its
   * own session so concurrent --resume can't race. Consolidation runs once
   * at the end of the batch instead of between each pass.
   */
  parallelSpecialists?: boolean;
  /** cap on concurrent CLI processes during the parallel batch. Default 4. */
  parallelSpecialistsConcurrency?: number;
  /**
   * when true, the critique prompt asks the model to also emit a
   * ReviewSummary in its response. When critique emits one, the dedicated
   * summary pass is skipped — saving one CLI call. Falls back to the
   * standalone pass when critique omits the summary (CLI version too old
   * for embedded summary, model didn't comply, etc.).
   */
  embedSummaryInCritique?: boolean;
  /**
   * when true (and depth ∈ deep/obsessive), critique is asked to
   * also surface gaps (missing tests, docs, migrations, env vars, etc.).
   * The dedicated gaps pass is skipped. Saves one CLI call + one diff
   * re-send. Honors the gapsConditionalChecklist flag () so the
   * checklist is filtered to non-specialist domains.
   */
  embedGapsInCritique?: boolean;
  /**
   * when true (and depth ∈ deep/obsessive), critique is asked to
   * propose alternatives for critical/major findings it KEEPs or REVISEs.
   * The dedicated permute pass is skipped. Alternatives land in the
   * finding's alternativesConsidered array rather than as new findings.
   */
  embedAlternativesInCritique?: boolean;
  /**
   * when true, the structural pass tells the model to delegate
   * file discovery to the built-in Explore sub-agent (Haiku, read-only,
   * isolated context) via the Task tool. Same output shape (filesToInclude
   * + observedRisks), much lower token cost. Requires Claude CLI ≥ 2.x
   * with the Explore sub-agent enabled.
   */
  useExploreSubagent?: boolean;
  /**
   * Opus-4.8 per-pass reasoning effort. When set, cli.ts calls this for each
   * pass and sends the result as --effort on the session-creating call (never
   * on --resume). Returns undefined for a pass to leave effort at the model
   * default. Wired opt-in via claudeReviewer.effortByPass (default OFF) — when
   * the callback is absent no --effort flag is pushed and reviews are
   * byte-identical to the pre-effort behavior. --effort is a latency + quality
   * dial (thinking/output tokens), not a cache_creation cost saver.
   */
  effortForPass?: (pass: PassName) => CliEffort | undefined;
  /**
   * when true, the explore pass emits COMPACT findings (full breadth, trimmed
   * per-finding depth: one-sentence description/reasoning, one evidence quote,
   * empty questions/alternatives, no suggestedFix). explore's wall-clock is
   * output-bound and the #1 time sink; the specialist + critique passes re-add
   * depth to findings that survive. Read from claudeReviewer.leanExplore
   * (default OFF). Does NOT change which files/issues explore covers.
   */
  leanExplore?: boolean;
  /**
   * Session-reuse settings: when sessions is set, the CLI wrappers will
   * pass --session-id / --resume to the CLI so passes can share prompt cache.
   * Setting claudeReviewer.useSessionReuse (default true) controls whether
   * these are populated. When undefined, each pass spawns an isolated CLI
   * process (legacy behavior).
   */
  sessions?: ReviewSessions;
  /**
   * Optional sink for end-of-run metrics summary. Called once per completed
   * review with the aggregated per-pass cost + tokens that the estimator
   * uses to calibrate. Decoupled from the orchestrator via callback so the
   * orchestrator doesn't have to know about vscode storage.
   */
  onReviewMetrics?: (metrics: ReviewMetricsSummary) => void;

  /**
   * Runtime-only accumulator for the metrics summary. Set by the orchestrator
   * at the start of review() and read by every emitTelemetry call. Never
   * persisted; not part of the public deps contract for callers — they should
   * leave this undefined and let the orchestrator manage it.
   *
   * Typed as opaque to avoid a circular import from telemetry.ts; the
   * concrete type is ReviewMetricsAccumulator from telemetry.
   */
  metricsAccumulator?: unknown;

  /**
   * Runtime-only Finding Ledger (). Maintains the shortId ↔ realId
   * mapping the LLM uses to reference prior findings via `extendsFinding`
   * or critique's `mergeIntoId`. Reconstructed from state.ledgerSnapshot
   * on resume. Typed as opaque to avoid leaking ledger.ts into every
   * importer; the concrete type is FindingLedger from ./ledger.
   */
  ledger?: unknown;
}

/**
 * Per-pass token bucket totals: fresh input (delta the model hasn't seen),
 * cache_creation (input written into the prompt cache for later reuse),
 * cache_read (input served from the cache), and output. These four cover
 * every token reported by the CLI; summed they equal totalTokens.
 */
export interface ReviewTokenBuckets {
  freshInputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
}

/**
 * Per-review aggregated metrics emitted at end-of-run. Mirrors what
 * sampleStore.ReviewSample needs (modulo the bits the controller adds:
 * timestamps, schemaVersion, depth, diff stats). Kept in this module to
 * avoid cross-coupling with the estimator package.
 *
 * Token-only: USD figures are deliberately absent. Subscription users do
 * not pay per token and the dollar figures we surfaced previously were
 * misleading. costUsd is still emitted in the per-pass NDJSON forensic log
 * for diagnostics.
 */
export interface ReviewMetricsSummary {
  totalTokens: number;
  totalFreshInputTokens: number;
  totalCacheCreationTokens: number;
  totalCacheReadTokens: number;
  totalOutputTokens: number;
  perPassTokens: Record<string, number>;
  perPassBuckets: Record<string, ReviewTokenBuckets>;
  passesRun: string[];
  actualFindingsCount: number;
  enrichedDiffBytes: number;
  /**
   * derived health metrics. cacheHitRate is in [0,1] — the ratio
   * of cache_read tokens to total non-output input. Higher means the
   * cache-friendly system prompt () is paying off. schemaSuccessRate
   * is the fraction of structured-output-eligible passes that returned a
   * validated object (). extendsRate is findings declaring an
   * explicit relationship (). All in [0,1]; undefined when the
   * denominator was zero so the panel can hide the chip.
   */
  cacheHitRate?: number;
  schemaSuccessRate?: number;
  extendsRate?: number;
  /** Number of findings dropped by critique / total prior findings. */
  critiqueDropRate?: number;
  /** Wall-time ÷ cumulative pass CPU time. >1 means parallelism helped. */
  parallelSpeedup?: number;
  /**
   * Total wall-clock duration of the review (ms). Includes bootstrap +
   * all passes + summary, measured by the orchestrator. Persisted in
   * samples so the estimator can regress duration over real runs.
   */
  totalDurationMs: number;
  /** Diff stats the orchestrator captured — populated when the summary is
   *  forwarded to the controller (not present on the bare accumulator's
   *  internal finalize). */
  rawDiffBytes?: number;
  linesAdded?: number;
  linesRemoved?: number;
  filesChanged?: number;
}
