import { PartialReviewState, ReviewPhase, Finding, isVisibleFinding } from '../../types';
import { PassFailureDecision, PassName } from '../events';
import { OrchestratorDeps } from './types';
import { dedupeFindings, linkRelatedFindings } from '../../claude/parser';
import { ReviewPausedError } from './errors';
import { report, checkCancel } from './helpers';
import { PassMetrics } from './metrics';
import { emitTelemetry, ReviewMetricsAccumulator } from './telemetry';
import { FindingLedger } from './ledger';
import { isCliContentRefusal } from '../../claude/cliClient';

export interface PlannedPassResult {
  findings: Finding[];
  metrics: PassMetrics;
}

export interface PlannedPass {
  pass: PassName;
  label: string;
  phase: ReviewPhase;
  increment: number;
  condition: boolean;
  /** Optional runtime check; if it returns a non-null string the pass is skipped with that reason. */
  conditionalSkip?: (state: PartialReviewState) => string | null;
  replaceAll?: boolean;
  /** Returns the findings for this pass plus telemetry from the CLI call. May throw on CLI failure. */
  run: () => Promise<PlannedPassResult>;
}

export function shouldRun(deps: OrchestratorDeps, pass: PassName, state: PartialReviewState): boolean {
  if (deps.restrictToPasses && !deps.restrictToPasses.includes(pass)) return false;
  if (state.completedPasses.includes(pass)) return false;
  if (state.skippedPasses.includes(pass)) return false;
  return true;
}

/**
 * Run one pass with retry/skip/stop semantics. On stop, throws ReviewPausedError
 * so the host can persist the partial state and offer a Resume affordance.
 * The `run` callback does the work and is responsible for mutating `state`;
 * it returns the number of findings and (optionally) per-pass telemetry that
 * the passDone event and the structured telemetry log surface.
 */
export interface PassRunResult {
  findingCount: number;
  metrics?: PassMetrics;
}

export async function executePassWithDecisions(
  deps: OrchestratorDeps,
  pass: PassName,
  label: string,
  increment: number,
  state: PartialReviewState,
  run: () => Promise<PassRunResult>,
): Promise<void> {
  const { events, token, progress, log } = deps;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    report(progress, log, label, increment);
    events?.emit({ kind: 'passStart', pass, label, at: Date.now() });
    const passStart = Date.now();
    try {
      // checkCancel lives inside the try so the cancellation branch below can
      // route it through `paused` (save partial state + emit paused event)
      // instead of letting a raw `Cancelled` error escape to the controller.
      checkCancel(token);
      const { findingCount, metrics } = await run();
      state.completedPasses.push(pass);
      deps.onStateSnapshot?.(state);
      const durationMs = Date.now() - passStart;
      events?.emit({
        kind: 'passDone',
        pass,
        findingCount,
        durationMs,
        usage: metrics?.usage,
        toolsInvoked: metrics?.toolsInvoked,
        apiRetries: metrics?.apiRetries,
        at: Date.now(),
      });
      if (metrics) {
        emitTelemetry(
          deps,
          {
            pass,
            findingCount,
            passDurationMs: durationMs,
            state,
            metrics,
          },
          deps.metricsAccumulator as ReviewMetricsAccumulator | undefined,
        );
      }
      return;
    } catch (e: any) {
      // User clicked Stop while the CLI was mid-flight. Treat this the same as
      // the "stop" decision branch below: snapshot state, emit `paused` so the
      // panel can reconcile the in-flight step + show the Resume banner, then
      // re-raise as ReviewPausedError so the controller persists the partial
      // (instead of just emitting `cancelled` and discarding the run).
      if (token?.isCancellationRequested) {
        state.pausedReason = `${pass}: cancelled by user`;
        deps.onStateSnapshot?.(state);
        events?.emit({
          kind: 'paused',
          reason: state.pausedReason,
          completedPasses: [...state.completedPasses],
          skippedPasses: [...state.skippedPasses],
          findingCount: state.findings.filter(isVisibleFinding).length,
          at: Date.now(),
        });
        throw new ReviewPausedError(state);
      }
      // Anthropic content-policy refusal: retrying the identical prompt is
      // deterministically futile and stopping would kill an otherwise-complete
      // review. Auto-skip this pass, surface it clearly, and let the pipeline
      // finish — the user keeps every finding the other passes produced.
      if (isCliContentRefusal(e)) {
        state.skippedPasses.push(pass);
        deps.onStateSnapshot?.(state);
        log(`[${pass}] auto-skipped: blocked by Anthropic content policy`);
        events?.emit({
          kind: 'conditionalSkip',
          pass,
          reason: "Blocked by Anthropic's content policy (security-sensitive content) — skipped automatically",
          at: Date.now(),
        });
        events?.emit({
          kind: 'log',
          level: 'warn',
          message: `The "${pass}" pass was blocked by Anthropic's Usage Policy as security-sensitive content and was skipped automatically — the review continued without it. ${e?.message ?? ''}`,
          at: Date.now(),
        });
        return;
      }
      const errMsg = e?.message ?? String(e);
      log(`[${pass}] failed: ${errMsg}`);
      events?.emit({ kind: 'passError', pass, error: errMsg, at: Date.now() });

      const decide = deps.requestPassDecision;
      const decision: PassFailureDecision = decide ? await decide(pass, errMsg) : 'stop';
      events?.emit({ kind: 'passDecisionMade', pass, decision, at: Date.now() });

      if (decision === 'retry') {
        log(`[${pass}] retrying after user decision`);
        continue;
      }
      if (decision === 'skip') {
        state.skippedPasses.push(pass);
        deps.onStateSnapshot?.(state);
        log(`[${pass}] skipped after user decision`);
        return;
      }
      // stop
      state.pausedReason = `${pass}: ${errMsg}`;
      deps.onStateSnapshot?.(state);
      events?.emit({
        kind: 'paused',
        reason: state.pausedReason,
        completedPasses: [...state.completedPasses],
        skippedPasses: [...state.skippedPasses],
        findingCount: state.findings.filter(isVisibleFinding).length,
        at: Date.now(),
      });
      throw new ReviewPausedError(state);
    }
  }
}

/**
 * Adapter: runs one PlannedPass through the failure-decision loop and handles
 * the new-findings-into-state plumbing including Related: linking.
 */
export async function runPlannedPass(
  deps: OrchestratorDeps,
  step: PlannedPass,
  state: PartialReviewState,
): Promise<void> {
  if (!step.condition) return;
  if (!shouldRun(deps, step.pass, state)) return;

  if (step.conditionalSkip) {
    const reason = step.conditionalSkip(state);
    if (reason) {
      state.skippedPasses.push(step.pass);
      state.conditionalSkips = { ...(state.conditionalSkips ?? {}), [step.pass]: reason };
      deps.onStateSnapshot?.(state);
      deps.events?.emit({ kind: 'conditionalSkip', pass: step.pass, reason, at: Date.now() });
      deps.log(`[${step.pass}] skipped: ${reason}`);
      return;
    }
  }

  await executePassWithDecisions(deps, step.pass, step.label, step.increment, state, async () => {
    const { findings: rawFindings, metrics } = await step.run();
    // Dedupe within this pass's own output before doing anything else. Claude
    // sometimes returns the same finding twice in a single response (slightly
    // different wording, same file+range+category); without this step those
    // duplicates would survive all the way to the UI because the Phase C
    // consolidation runs cross-pass and only fires once. Per-pass dedupe is
    // safe because findings from one pass share the same `pass` tag — we are
    // not collapsing distinct-angle reports from different specialists.
    const findings = dedupeFindings(rawFindings);
    if (findings.length < rawFindings.length) {
      deps.log(`[${step.pass}] intra-pass dedupe: ${rawFindings.length} → ${findings.length}`);
    }
    // resolve extendsFinding (shortId from the ledger) → relatedTo
    // (real id) BEFORE linking the legacy "Related: " prefix. Explicit beats
    // implicit: if the model declared the extension via shortId, we never
    // run the proximity-based fallback for that finding.
    const ledger = deps.ledger as FindingLedger | undefined;
    if (ledger) resolveExtendsFinding(findings, ledger, deps.log, step.pass);
    // Link any "Related: ..." titles back to existing findings BEFORE appending.
    linkRelatedFindings(findings, state.findings);
    if (step.replaceAll && findings.length > 0) {
      state.findings.splice(0, state.findings.length, ...findings);
      if (ledger) ledger.rebuild(state.findings);
    } else {
      state.findings.push(...findings);
      if (ledger) for (const f of findings) ledger.register(f);
    }
    // persist ledger snapshot so resume can restore the same shortIds.
    if (ledger) state.ledgerSnapshot = ledger.snapshot();
    const replaceAll = !!step.replaceAll;
    for (const f of findings) {
      deps.events?.emit({ kind: 'findingAdded', finding: f, replaceAll, at: Date.now() });
      if (f.extendsFinding && f.relatedTo) {
        deps.events?.emit({
          kind: 'findingExtends',
          childId: f.id,
          parentId: f.relatedTo,
          relationship: f.relationship ?? 'extends',
          at: Date.now(),
        });
      }
    }
    return { findingCount: findings.length, metrics };
  });
}

/**
 * For every new finding whose extendsFinding points at a shortId in
 * the ledger, resolve to the real id and set relatedTo. If the shortId is
 * unknown (model hallucinated), drop extendsFinding silently — we log it
 * but don't fail the pass; the finding stands on its own.
 */
function resolveExtendsFinding(
  findings: Finding[],
  ledger: FindingLedger,
  log: (msg: string) => void,
  pass: PassName,
): void {
  for (const f of findings) {
    if (!f.extendsFinding) continue;
    const realId = ledger.resolveRealId(f.extendsFinding);
    if (realId) {
      f.relatedTo = realId;
    } else {
      log(`[${pass}] extendsFinding="${f.extendsFinding}" did not match any ledger entry; ignoring`);
      delete f.extendsFinding;
      delete f.relationship;
    }
  }
}
