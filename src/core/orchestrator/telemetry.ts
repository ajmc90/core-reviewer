import { PartialReviewState } from '../../types';
import { PassName } from '../events';
import { OrchestratorDeps, ReviewMetricsSummary, ReviewTokenBuckets } from './types';
import { PassMetrics, effectiveInputTokens } from './metrics';
import { CliUsage } from '../../claude/cliClient';

export interface PassTelemetryInput {
  pass: PassName;
  findingCount: number;
  /** Wall-clock duration of the entire pass step (CLI + parse + state work). */
  passDurationMs: number;
  state: PartialReviewState;
  metrics: PassMetrics;
}

/**
 * Per-review accumulator for the metrics summary. Lives for one review run;
 * the orchestrator creates one at the start of review() and the telemetry
 * emitter folds each pass's metrics into it. At end of run, the orchestrator
 * calls finalizeReviewMetrics to get a summary it can hand to the callback.
 *
 * We track the 4 token buckets (fresh / cache_creation / cache_read / output)
 * so the post-review summary view can show the user where their compute
 * actually went, AND so samples saved to disk feed back into the estimator
 * with the same definition the pre-flight predictor uses.
 */
export class ReviewMetricsAccumulator {
  private totalTokens = 0;
  private totalFreshInputTokens = 0;
  private totalCacheCreationTokens = 0;
  private totalCacheReadTokens = 0;
  private totalOutputTokens = 0;
  private perPassTokens: Record<string, number> = {};
  private perPassBuckets: Record<string, ReviewTokenBuckets> = {};
  private passesRun: string[] = [];
  // derived-metric counters.
  private schemaEligible = 0;
  private schemaValidated = 0;
  private extendingFindings = 0;
  private totalFindings = 0;
  private cumulativePassCpuMs = 0;
  private critiqueDropped = 0;
  private critiquePriorTotal = 0;

  add(pass: PassName, metrics: PassMetrics): void {
    const fresh = metrics.usage.inputTokens ?? 0;
    const cacheCreation = metrics.usage.cacheCreationTokens ?? 0;
    const cacheRead = metrics.usage.cacheReadTokens ?? 0;
    const output = metrics.usage.outputTokens ?? 0;
    const passTokens = fresh + cacheCreation + cacheRead + output;
    this.totalTokens += passTokens;
    this.totalFreshInputTokens += fresh;
    this.totalCacheCreationTokens += cacheCreation;
    this.totalCacheReadTokens += cacheRead;
    this.totalOutputTokens += output;
    this.perPassTokens[pass] = (this.perPassTokens[pass] ?? 0) + passTokens;
    const prev = this.perPassBuckets[pass] ?? {
      freshInputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0,
    };
    this.perPassBuckets[pass] = {
      freshInputTokens: prev.freshInputTokens + fresh,
      cacheCreationTokens: prev.cacheCreationTokens + cacheCreation,
      cacheReadTokens: prev.cacheReadTokens + cacheRead,
      outputTokens: prev.outputTokens + output,
    };
    if (!this.passesRun.includes(pass)) this.passesRun.push(pass);
  }

  /** record whether the pass requested+received a validated JSON. */
  recordSchemaAttempt(succeeded: boolean): void {
    this.schemaEligible++;
    if (succeeded) this.schemaValidated++;
  }

  /** record per-pass CPU time so we can compute parallel speedup. */
  recordPassCpuMs(durationMs: number): void {
    this.cumulativePassCpuMs += durationMs;
  }

  /** record finding counts so we can compute extendsRate. */
  recordFindings(total: number, extending: number): void {
    this.totalFindings = total;
    this.extendingFindings = extending;
  }

  /** record critique outcome so we can surface drop-rate post-hoc. */
  recordCritique(dropped: number, priorTotal: number): void {
    this.critiqueDropped = dropped;
    this.critiquePriorTotal = priorTotal;
  }

  finalize(actualFindingsCount: number, enrichedDiffBytes: number, totalDurationMs: number): ReviewMetricsSummary {
    // derived metrics — undefined when denominator zero so the
    // panel hides the chip rather than showing 0/0 or NaN.
    const effectiveInputTotal = this.totalFreshInputTokens + this.totalCacheCreationTokens + this.totalCacheReadTokens;
    const cacheHitRate = effectiveInputTotal > 0
      ? this.totalCacheReadTokens / effectiveInputTotal
      : undefined;
    const schemaSuccessRate = this.schemaEligible > 0
      ? this.schemaValidated / this.schemaEligible
      : undefined;
    const extendsRate = this.totalFindings > 0
      ? this.extendingFindings / this.totalFindings
      : undefined;
    const critiqueDropRate = this.critiquePriorTotal > 0
      ? this.critiqueDropped / this.critiquePriorTotal
      : undefined;
    const parallelSpeedup = totalDurationMs > 0 && this.cumulativePassCpuMs > 0
      ? this.cumulativePassCpuMs / totalDurationMs
      : undefined;
    return {
      totalTokens: this.totalTokens,
      totalFreshInputTokens: this.totalFreshInputTokens,
      totalCacheCreationTokens: this.totalCacheCreationTokens,
      totalCacheReadTokens: this.totalCacheReadTokens,
      totalOutputTokens: this.totalOutputTokens,
      perPassTokens: { ...this.perPassTokens },
      perPassBuckets: { ...this.perPassBuckets },
      passesRun: [...this.passesRun],
      actualFindingsCount,
      enrichedDiffBytes,
      totalDurationMs,
      cacheHitRate,
      schemaSuccessRate,
      extendsRate,
      critiqueDropRate,
      parallelSpeedup,
    };
  }
}

/**
 * Emit one NDJSON line per pass to the output channel with everything the
 * estimator (and any forensic reporter) needs to calibrate token predictions
 * from real runs. Prefix `[telemetry]` makes the line easy to grep out of
 * the live log when the user (or another Claude session) wants to extract
 * metrics. The JSON is inline single-line so it's safe to copy-paste into a
 * forensic prompt and parse with jq.
 *
 * Includes `costUsd` from the CLI for diagnostic purposes only — never
 * propagated to the panel or to samples.
 */
export function emitTelemetry(
  deps: OrchestratorDeps,
  input: PassTelemetryInput,
  accumulator?: ReviewMetricsAccumulator,
): void {
  const { pass, findingCount, passDurationMs, state, metrics } = input;
  if (accumulator) {
    accumulator.add(pass, metrics);
    // per-pass CPU so we can derive parallelSpeedup = sum(passes) / wall.
    accumulator.recordPassCpuMs(passDurationMs);
  }
  // Reduce modelUsage to a compact { modelId: {in,out,cacheR,cacheC,$} } shape
  // — keeps the line greppable without exploding when both Haiku and Opus
  // contributed to the same call.
  const modelBreakdown: Record<string, unknown> = {};
  for (const [model, u] of Object.entries(metrics.modelUsage)) {
    modelBreakdown[model] = {
      in: u.inputTokens ?? null,
      out: u.outputTokens ?? null,
      cacheR: u.cacheReadTokens ?? null,
      cacheC: u.cacheCreationTokens ?? null,
      usd: u.costUsd ?? null,
    };
  }
  const record = {
    pass,
    durationMs: passDurationMs,
    cliDurationMs: metrics.cliDurationMs,
    // Token buckets as the CLI reports them. inputTokens here is only the
    // fresh portion; effectiveInputTokens is what the model actually saw.
    inputTokens: metrics.usage.inputTokens ?? null,
    outputTokens: metrics.usage.outputTokens ?? null,
    cacheReadTokens: metrics.usage.cacheReadTokens ?? null,
    cacheCreationTokens: metrics.usage.cacheCreationTokens ?? null,
    effectiveInputTokens: effectiveInputTokens(metrics.usage),
    costUsd: metrics.costUsd ?? null,
    modelUsage: modelBreakdown,
    promptChars: metrics.promptChars,
    responseChars: metrics.responseChars,
    findingsEmitted: findingCount,
    findingsAccumulated: state.findings.length,
    tools: metrics.toolsInvoked.map((t) => t.name),
    retries: metrics.apiRetries,
    diffSize: state.rawDiff?.length ?? null,
    enrichedDiffSize: state.enrichedDiff?.length ?? null,
    loadedFilesCount: state.loadedFiles?.length ?? null,
    depth: state.opts?.depth ?? null,
    model: deps.model ?? null,
    schemaVersion: 3,
  };
  deps.log(`[telemetry] ${JSON.stringify(record)}`);

  // Also surface a one-line human-readable summary in the panel's live log so
  // users see the per-pass tokens without having to open the output channel.
  // The full NDJSON above stays as the source of truth for forensics.
  if (deps.events) {
    const line = formatTelemetrySummary(metrics, passDurationMs);
    // The live log renderer treats each chunk as a separate line and trims
    // trailing whitespace, so no surrounding newlines needed — just the line.
    deps.events.emit({ kind: 'passOutput', pass, chunk: `◆ ${line}`, at: Date.now() });
  }
}

/**
 * Human-readable single-line summary of a pass's telemetry, suitable for the
 * live log panel. Tokens are the metric we surface — no USD. Shows effective
 * input (the number that matters for "what did the model process"), output,
 * cache hit rate, and wall-clock time. Tools are mentioned only when present.
 */
function formatTelemetrySummary(metrics: PassMetrics, passDurationMs: number): string {
  const effIn = effectiveInputTokens(metrics.usage);
  const out = metrics.usage.outputTokens ?? 0;
  const cachePct = cacheHitPercentage(metrics.usage);
  const cacheStr = cachePct !== null ? ` (cache ${cachePct}%)` : '';
  const seconds = (passDurationMs / 1000).toFixed(1);
  const toolsStr = metrics.toolsInvoked.length > 0 ? `  tools=${metrics.toolsInvoked.length}` : '';
  const retriesStr = metrics.apiRetries > 0 ? `  retries=${metrics.apiRetries}` : '';
  return `in=${effIn}${cacheStr}  out=${out}  ${seconds}s${toolsStr}${retriesStr}`;
}

/**
 * Cache hit percentage = cacheRead / (cacheRead + cacheCreation + fresh).
 * Returns null when there's no usage data — silent rather than reporting 0%
 * which would mislead the reader.
 */
function cacheHitPercentage(u: CliUsage): number | null {
  const read = u.cacheReadTokens ?? 0;
  const total = effectiveInputTokens(u);
  if (total <= 0) return null;
  return Math.round((read / total) * 100);
}
