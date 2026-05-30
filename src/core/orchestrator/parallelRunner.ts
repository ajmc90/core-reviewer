import { PartialReviewState, Finding, isVisibleFinding } from '../../types';
import { OrchestratorDeps } from './types';
import { PlannedPass, shouldRun } from './passRunner';
import { dedupeFindings, linkRelatedFindings } from '../../claude/parser';
import { ReviewPausedError } from './errors';
import { report, checkCancel } from './helpers';
import { emitTelemetry, ReviewMetricsAccumulator } from './telemetry';
import { FindingLedger } from './ledger';
import { runConsolidationPass } from './passes/consolidation';
import { createSession, SessionState } from './sessionManager';
import { PassName } from '../events';
import { buildSpecialistPasses } from './passes/specialists';
import { isCliContentRefusal } from '../../claude/cliClient';

/**
 * run a list of PlannedPasses concurrently with bounded parallelism.
 *
 * Design notes:
 *  - Each specialist gets a FRESH SessionState (not the shared per-phase
 *    one). Concurrent --resume to the same session id is unsafe — the CLI
 *    would interleave message streams. The prompt cache still helps
 *    because the system prompt () and the static portions of the
 *    user prompt match, so the CLI hashes match across processes.
 *  - The FindingLedger is SNAPSHOT before the parallel batch starts so
 *    every specialist sees the same baseline of prior findings. Without
 *    this, specialists racing would see each other's findings
 *    inconsistently and the deterministic anti-dup guarantee breaks.
 *  - Promise.allSettled so a failure in one specialist doesn't tear down
 *    the others. Failed ones surface via passError events for the user
 *    to retry/skip individually.
 *  - The cancellation token is shared; when the user stops, every active
 *    spawn sees the same signal and SIGTERMs.
 */
export interface ParallelRunOptions {
  /** Max concurrent CLI processes. Default 4. */
  maxConcurrency: number;
}

/**
 * Lightweight semaphore that gates concurrent work. Used so we can run a
 * fixed number of CLI processes at once even if more specialists are
 * waiting. No dependency on a library — the implementation is ~15 lines.
 */
class Semaphore {
  private permits: number;
  private queue: Array<() => void> = [];
  constructor(permits: number) { this.permits = permits; }

  async run<T>(task: () => Promise<T>): Promise<T> {
    await this.acquire();
    try { return await task(); }
    finally { this.release(); }
  }

  private acquire(): Promise<void> {
    if (this.permits > 0) {
      this.permits--;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.queue.push(resolve));
  }

  private release(): void {
    const next = this.queue.shift();
    if (next) next();
    else this.permits++;
  }
}

/**
 * Result of one specialist task: the findings it produced (already
 * intra-pass deduped) plus the pass name for event correlation. Errors
 * are surfaced via the Promise rejection.
 */
interface SpecialistResult {
  pass: PassName;
  findings: Finding[];
  metrics: unknown;
  durationMs: number;
}

export async function runSpecialistsInParallel(
  deps: OrchestratorDeps,
  state: PartialReviewState,
  specialists: PlannedPass[],
  opts: ParallelRunOptions,
): Promise<void> {
  const { events, token } = deps;

  // Filter to the runnable subset BEFORE snapshotting so we don't snapshot
  // for specialists that won't actually run. Also short-circuits the case
  // where all specialists are off (we return without snapshotting).
  const runnable = specialists.filter((s) => {
    if (!s.condition) return false;
    if (!shouldRun(deps, s.pass, state)) return false;
    if (s.conditionalSkip) {
      const reason = s.conditionalSkip(state);
      if (reason) {
        state.skippedPasses.push(s.pass);
        state.conditionalSkips = { ...(state.conditionalSkips ?? {}), [s.pass]: reason };
        deps.onStateSnapshot?.(state);
        events?.emit({ kind: 'conditionalSkip', pass: s.pass, reason, at: Date.now() });
        deps.log(`[${s.pass}] skipped: ${reason}`);
        return false;
      }
    }
    return true;
  });
  if (runnable.length === 0) return;

  // Heads-up in the live log so the user understands why timestamps will
  // overlap. The full grid timeline lands in ; this is the minimum
  // honest signal we can ship today.
  events?.emit({
    kind: 'log',
    level: 'info',
    message: 'Running ' + runnable.length + ' specialists in parallel (max ' + opts.maxConcurrency + ' at once)',
    at: Date.now(),
  });

  // Snapshot the ledger so every specialist's prompt is built off the same
  // baseline. Without this, a slow-running first specialist + a fast
  // second would see asymmetric ledgers and the model would have an
  // inconsistent dedup story.
  const ledger = deps.ledger as FindingLedger | undefined;
  // Note: we don't actually clone the ledger here because the parallel
  // tasks only READ it during prompt construction. The ledger only gets
  // mutated when results come back, which we do after the gather step,
  // serially. The model thus sees the pre-parallel state from all calls.

  const sem = new Semaphore(Math.max(1, opts.maxConcurrency));

  // Serialize the post-run "apply results" critical section so each
  // specialist emits its own findingAdded → passDone events the moment IT
  // finishes, while state.findings / ledger mutations stay race-free. The
  // chain is a single-slot mutex: each task awaits the previous task's
  // post-processing before doing its own.
  let applyChain: Promise<void> = Promise.resolve();
  const taskPromises = runnable.map((step) => sem.run(async (): Promise<SpecialistResult> => {
    try {
      checkCancel(token);
      // Emit passStart so the panel's timeline shows the parallel layout.
      report(deps.progress, deps.log, step.label, step.increment);
      events?.emit({ kind: 'passStart', pass: step.pass, label: step.label, at: Date.now() });
      const passStart = Date.now();

      // Per-step isolated session. We swap deps.sessions temporarily to a
      // throwaway bundle so cli.ts:runCli picks up this specialist's own
      // session instead of the shared per-phase one (which would otherwise
      // race because of concurrent --resume).
      const isolatedSession: SessionState = createSession();
      const taskDeps: OrchestratorDeps = {
        ...deps,
        sessions: deps.sessions ? {
          ...deps.sessions,
          // Funnel this task's pass to its own isolated session. We keep
          // the bundle shape so getSessionForPass still works; just give
          // both withTools and noTools the same isolated state and force
          // perPhase to a fresh map.
          withTools: isolatedSession,
          noTools: isolatedSession,
          perPhase: new Map([['specialists', isolatedSession]]),
        } : undefined,
      };

      // Rebuild the PlannedPass closure with taskDeps so the embedded
      // run() function (built in buildSpecialistPasses) uses the
      // isolated session bundle. We re-resolve by name from the freshly
      // built list so the rest of the closure (prompt construction,
      // scoping, ledger access) sees taskDeps too.
      const rebuilt = buildSpecialistPasses(taskDeps, state).find((s) => s.pass === step.pass);
      const runner = rebuilt ?? step;

      const { findings: rawFindings, metrics } = await runner.run();
      const findings = dedupeFindings(rawFindings);
      if (findings.length < rawFindings.length) {
        deps.log(`[${step.pass}] intra-pass dedupe: ${rawFindings.length} → ${findings.length}`);
      }
      const durationMs = Date.now() - passStart;

      // Apply results + emit findingAdded + emit passDone as an atomic block
      // gated by applyChain. Two reasons: (a) each specialist's events fire
      // when IT actually finishes (so the timeline flips its row to 'done'
      // with the real elapsed time, not the batch's), and (b) state /
      // ledger mutations remain serialized so finding ordering and dedup
      // stay deterministic.
      const next = applyChain.then(async () => {
        linkRelatedFindings(findings, state.findings);
        state.findings.push(...findings);
        if (ledger) for (const f of findings) ledger.register(f);
        for (const f of findings) {
          events?.emit({ kind: 'findingAdded', finding: f, at: Date.now() });
          if (f.extendsFinding && f.relatedTo) {
            events?.emit({
              kind: 'findingExtends',
              childId: f.id,
              parentId: f.relatedTo,
              relationship: f.relationship ?? 'extends',
              at: Date.now(),
            });
          }
        }
        state.completedPasses.push(step.pass);
        events?.emit({
          kind: 'passDone',
          pass: step.pass,
          findingCount: findings.length,
          durationMs,
          at: Date.now(),
        });
        if (metrics && deps.metricsAccumulator) {
          emitTelemetry(deps, {
            pass: step.pass,
            findingCount: findings.length,
            passDurationMs: durationMs,
            state,
            metrics: metrics as any,
          }, deps.metricsAccumulator as ReviewMetricsAccumulator);
        }
      });
      applyChain = next.catch(() => {});
      await next;

      return {
        pass: step.pass,
        findings,
        metrics,
        durationMs,
      };
    } catch (err: unknown) {
      // Don't propagate — emit passError immediately (also through the
      // applyChain so it stays ordered relative to other passes' events),
      // and return a tagged result so the post-batch step knows to mark
      // this specialist as skipped.
      const errMsg = (err as any)?.message ?? String(err);
      // A content-policy refusal is a skip, not an error — surface it as such so
      // the panel doesn't flag a failed specialist the user has to act on.
      const refusal = isCliContentRefusal(err);
      deps.log(`[${step.pass}] ${refusal ? 'auto-skipped (content policy)' : 'failed'}: ${errMsg}`);
      const next = applyChain.then(() => {
        if (refusal) {
          events?.emit({
            kind: 'conditionalSkip',
            pass: step.pass,
            reason: "Blocked by Anthropic's content policy (security-sensitive content) — skipped automatically",
            at: Date.now(),
          });
          events?.emit({
            kind: 'log',
            level: 'warn',
            message: `The "${step.pass}" specialist was blocked by Anthropic's Usage Policy as security-sensitive content and was skipped automatically.`,
            at: Date.now(),
          });
        } else {
          events?.emit({ kind: 'passError', pass: step.pass, error: errMsg, at: Date.now() });
        }
        state.skippedPasses.push(step.pass);
      });
      applyChain = next.catch(() => {});
      await next;
      return {
        pass: step.pass,
        findings: [],
        metrics: undefined,
        durationMs: 0,
        // @ts-expect-error attach error for downstream emission
        error: err,
      };
    }
  }));

  await Promise.all(taskPromises);
  // Drain any trailing applyChain work (defensive — the awaits inside each
  // task already wait on it, but if a future change adds a non-awaited
  // chain step we still want it flushed before consolidation runs).
  await applyChain;
  if (ledger) state.ledgerSnapshot = ledger.snapshot();
  deps.onStateSnapshot?.(state);

  // Single consolidation after the parallel batch — replaces the per-step
  // consolidation that runs in the serial path. Matches the historical
  // visible-output contract (one consolidation event when something
  // actually merged).
  runConsolidationPass(deps, state, /*silent=*/ false, /*onlyIfMerged=*/ true);

  // If the cancellation token fired during the parallel batch, throw
  // ReviewPausedError so the controller persists partial state.
  if (token?.isCancellationRequested) {
    state.pausedReason = 'cancelled during parallel specialists';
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
