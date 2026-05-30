import { PartialReviewState, ReviewOptions, ReviewResult, isVisibleFinding } from '../../types';
import { PassName } from '../events';
import { OrchestratorDeps } from './types';
import { bootstrapState, hydrateForResume, computePlannedPasses } from './state';
import { runRemainingPasses } from './phaseLoop';
import { makeSummary } from './passes/summary';
import { report } from './helpers';
import { emitTelemetry, ReviewMetricsAccumulator } from './telemetry';
import { emitDeveloperDiagnostics } from './devDiagnostics';
import { setCacheFriendlyMode } from '../../claude/prompts/system';

export { ReviewPausedError } from './errors';
export type { OrchestratorDeps } from './types';

export class ReviewOrchestrator {
  constructor(private deps: OrchestratorDeps) {}

  async review(opts: ReviewOptions): Promise<ReviewResult> {
    // scope the cache-friendly system-prompt switch to this run via
    // try/finally. The module-level flag in claude/prompts/system means
    // any prompt built while a review is in flight gets the cache-friendly
    // preamble; the finally block resets it so other code paths (estimator
    // preview, etc.) see default behavior again.
    setCacheFriendlyMode(this.deps.cacheFriendlySystemPrompt === true);
    try {
      return await this.runReview(opts);
    } finally {
      setCacheFriendlyMode(false);
    }
  }

  private async runReview(opts: ReviewOptions): Promise<ReviewResult> {
    const start = Date.now();
    const { events } = this.deps;

    // Warm CLI feature detection off the critical path. bootstrapState below
    // spends real time on git diff + project-context IO; firing the `claude
    // --help` probe now means the first pass doesn't pay the detection spawn.
    // Fire-and-forget — the first run() awaits the same cached Promise.
    this.deps.cli.prewarm();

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

    // when critique embedded the summary in its own response we
    // skip the dedicated summary pass entirely. Saves one CLI call + the
    // re-stringification of all findings the summary prompt would have
    // required. The embedded version is identical in shape (we filled in
    // overallVerdict via normalizeVerdict server-side) and gets the same
    // branch metadata patched in below.
    let summary;
    let summaryMetrics;
    let summaryDurationMs = 0;
    if (state.embeddedSummary) {
      this.deps.log('Summary pass skipped — using embedded summary from critique.');
      events?.emit({ kind: 'phaseStart', phase: 'critique', at: Date.now() });
      events?.emit({ kind: 'passStart', pass: 'summary', label: 'Final summary (from critique)', at: Date.now() });
      summary = state.embeddedSummary;
      events?.emit({
        kind: 'passDone',
        pass: 'summary',
        findingCount: 0,
        durationMs: 0,
        at: Date.now(),
      });
    } else {
      report(this.deps.progress, this.deps.log, 'Final summary', 5);
      events?.emit({ kind: 'phaseStart', phase: 'critique', at: Date.now() });
      events?.emit({ kind: 'passStart', pass: 'summary', label: 'Final summary', at: Date.now() });
      const summaryStart = Date.now();
      const result = await makeSummary(this.deps, state.opts, state.ctx, state.stat, state.findings);
      summary = result.summary;
      summaryMetrics = result.metrics;
      summaryDurationMs = Date.now() - summaryStart;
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
    }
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
    // feed findings + critique outcome into the accumulator before
    // finalize so the derived metrics are populated.
    const extendingCount = state.findings.filter((f) => f.extendsFinding).length;
    metricsAccumulator.recordFindings(state.findings.length, extendingCount);
    const droppedCritique = state.findings.filter((f) => f.decision === 'drop').length;
    const mergedCritique = state.findings.filter((f) => f.decision === 'merge').length;
    metricsAccumulator.recordCritique(droppedCritique, droppedCritique + mergedCritique + visibleCount);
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
        // surface derived metrics so the panel + history can show
        // health chips on every review (live and persisted).
        cacheHitRate: reviewMetrics.cacheHitRate,
        schemaSuccessRate: reviewMetrics.schemaSuccessRate,
        extendsRate: reviewMetrics.extendsRate,
        critiqueDropRate: reviewMetrics.critiqueDropRate,
        parallelSpeedup: reviewMetrics.parallelSpeedup,
      },
    };
    // emit a human-readable insights summary into the live log so
    // the user sees the health chips immediately, no breakdown click needed.
    // Only formats present (non-undefined) metrics so we don't lie about
    // schemaSuccessRate when no pass used schemas.
    const insightParts: string[] = [];
    if (reviewMetrics.cacheHitRate !== undefined) {
      insightParts.push(`cache ${Math.round(reviewMetrics.cacheHitRate * 100)}%`);
    }
    if (reviewMetrics.schemaSuccessRate !== undefined) {
      insightParts.push(`schema-validated ${Math.round(reviewMetrics.schemaSuccessRate * 100)}%`);
    }
    if (reviewMetrics.extendsRate !== undefined && reviewMetrics.extendsRate > 0) {
      insightParts.push(`${Math.round(reviewMetrics.extendsRate * 100)}% findings extend prior`);
    }
    if (reviewMetrics.parallelSpeedup !== undefined && reviewMetrics.parallelSpeedup > 1.2) {
      insightParts.push(`${reviewMetrics.parallelSpeedup.toFixed(1)}× parallel speedup`);
    }
    // Surface whether critique embedded the summary (one fewer CLI call) or the
    // dedicated summary pass ran. Makes the embedSummaryInCritique optimization
    // observable in the live log without a breakdown click.
    insightParts.push(state.embeddedSummary ? 'summary embedded in critique' : 'summary: separate pass');
    if (insightParts.length > 0) {
      events?.emit({
        kind: 'log',
        level: 'info',
        message: 'Review insights: ' + insightParts.join(' · '),
        at: Date.now(),
      });
    }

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
