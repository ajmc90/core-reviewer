import { PartialReviewState, ReviewOptions, ReviewResult, isVisibleFinding } from '../../types';
import { PassName } from '../events';
import { OrchestratorDeps } from './types';
import { bootstrapState, hydrateForResume, computePlannedPasses } from './state';
import { runRemainingPasses } from './phaseLoop';
import { makeSummary } from './passes/summary';
import { report } from './helpers';
import { emitTelemetry, ReviewMetricsAccumulator } from './telemetry';
import { emitDeveloperDiagnostics } from './devDiagnostics';

export { ReviewPausedError } from './errors';
export type { OrchestratorDeps } from './types';

export class ReviewOrchestrator {
  constructor(private deps: OrchestratorDeps) {}

  async review(opts: ReviewOptions): Promise<ReviewResult> {
    const start = Date.now();
    const { events } = this.deps;

    // Aggregate metrics across all passes so we can emit one summary at end
    // of run. Placed on deps so passRunner's emitTelemetry can fold into it
    // without us threading a parameter through every pass-execution layer.
    const metricsAccumulator = new ReviewMetricsAccumulator();
    this.deps.metricsAccumulator = metricsAccumulator;

    const state: PartialReviewState = this.deps.resumeFrom
      ? hydrateForResume(this.deps, this.deps.resumeFrom)
      : await bootstrapState(this.deps, opts);

    // Compute the actual list of passes this run will execute and stash it on
    // state so the resume path / paused banner can read it later. The summary
    // pass is always tacked on at the end after runRemainingPasses returns.
    state.plannedPasses = computePlannedPasses(state);

    // Emit 'start' AFTER bootstrap so plannedPasses is accurate. The UI uses
    // it to render correct progress fractions ("2/4" not "2/12").
    events?.emit({
      kind: 'start',
      baseBranch: opts.baseBranch,
      headBranch: opts.headBranch,
      plannedPasses: [...state.plannedPasses, 'summary'] as PassName[],
      at: Date.now(),
    });

    // Snapshot the freshly built state so even an immediate failure doesn't
    // force re-collecting context on retry.
    this.deps.onStateSnapshot?.(state);

    await runRemainingPasses(this.deps, state);

    // Match the message style of every other pass (just the pass name) so the
    // VS Code notification tooltip reads consistently as "Reviewing X: Final
    // summary" instead of switching to a verbose verb phrase only here.
    report(this.deps.progress, this.deps.log, 'Final summary', 5);
    events?.emit({ kind: 'phaseStart', phase: 'critique', at: Date.now() });
    events?.emit({ kind: 'passStart', pass: 'summary', label: 'Final summary', at: Date.now() });
    const summaryStart = Date.now();
    const { summary, metrics: summaryMetrics } = await makeSummary(this.deps, state.opts, state.ctx, state.stat, state.findings);
    const summaryDurationMs = Date.now() - summaryStart;
    events?.emit({
      kind: 'passDone',
      pass: 'summary',
      findingCount: 0,
      durationMs: summaryDurationMs,
      usage: summaryMetrics?.usage,
      toolsInvoked: summaryMetrics?.toolsInvoked,
      apiRetries: summaryMetrics?.apiRetries,
      at: Date.now(),
    });
    if (summaryMetrics) {
      emitTelemetry(
        this.deps,
        {
          pass: 'summary',
          findingCount: 0,
          passDurationMs: summaryDurationMs,
          state,
          metrics: summaryMetrics,
        },
        metricsAccumulator,
      );
    }

    const visibleCount = state.findings.filter(isVisibleFinding).length;
    const runDurationMs = Date.now() - start;
    const reviewMetrics = metricsAccumulator.finalize(
      visibleCount,
      state.enrichedDiff.length,
      runDurationMs,
    );

    const result: ReviewResult = {
      summary: {
        ...summary,
        branch: state.opts.headBranch,
        baseBranch: state.opts.baseBranch,
        filesChanged: state.stat.filesChanged,
        linesAdded: state.stat.insertions,
        linesRemoved: state.stat.deletions,
      },
      findings: state.findings,
      passesRun: [...state.completedPasses],
      durationMs: runDurationMs,
      // Carry the change map onto the persisted result so the panel can
      // re-show the "Files changed" section when the review is reopened
      // from cache or history. Empty array becomes undefined to keep older
      // result payloads byte-identical (avoid pointless schema churn).
      changeMap: state.changeMap && state.changeMap.length > 0 ? state.changeMap : undefined,
      metrics: {
        totalTokens: reviewMetrics.totalTokens,
        totalFreshInputTokens: reviewMetrics.totalFreshInputTokens,
        totalCacheCreationTokens: reviewMetrics.totalCacheCreationTokens,
        totalCacheReadTokens: reviewMetrics.totalCacheReadTokens,
        totalOutputTokens: reviewMetrics.totalOutputTokens,
        perPassTokens: reviewMetrics.perPassTokens,
        totalDurationMs: reviewMetrics.totalDurationMs,
      },
    };
    events?.emit({
      kind: 'done',
      verdict: result.summary.overallVerdict,
      durationMs: result.durationMs,
      findingCount: visibleCount,
      at: Date.now(),
    });

    // Emit structured per-finding dump if developer diagnostics enabled.
    // Comes after the 'done' event so it never blocks user-visible completion.
    emitDeveloperDiagnostics(this.deps, state);

    // Hand the aggregated metrics to whoever wants to record them (estimator's
    // sample store). Callback is optional; we no-op if the host didn't wire it.
    if (this.deps.onReviewMetrics) {
      this.deps.onReviewMetrics({
        ...reviewMetrics,
        rawDiffBytes: state.rawDiff?.length ?? 0,
        linesAdded: state.stat.insertions,
        linesRemoved: state.stat.deletions,
        filesChanged: state.stat.filesChanged,
      });
    }

    return result;
  }
}
