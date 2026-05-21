import { PassName } from '../events';
import { ReasoningDepth } from '../../types';
import {
  BASE_PROMPT_TOKENS,
  BASE_OUTPUT_TOKENS,
  OUTPUT_PER_PRIOR_FINDING,
  DEPTH_MULTIPLIER,
  FALLBACK_ENRICHED_DIFF_RATIO,
  STRUCTURAL_PREWARM_CACHE_READ,
  sessionCacheReadTokens,
  VARIANCE,
} from './coefficients';

/**
 * Inputs to the estimator — everything we can observe BEFORE executing the
 * review. Token counts are predicted from these.
 */
export interface EstimatorInput {
  /** Bytes of the raw diff that will be sent (after contextExcludeGlobs filter). */
  rawDiffBytes: number;
  /**
   * Bytes of the enriched diff (rawDiff + loaded file contents). Should be
   * predicted by the caller using predictEnrichedDiffBytes() with real file
   * metadata. If omitted, falls back to rawDiff × FALLBACK_ENRICHED_DIFF_RATIO
   * which is conservatively low — prefer the dynamic prediction.
   */
  enrichedDiffBytes?: number;
  /** Passes that will execute, in order. Pass already filtered for skipped (e.g. accessibility w/o UI files). */
  passes: PassName[];
  depth: ReasoningDepth;
  useSessionReuse: boolean;
  /**
   * Optional calibration factors fit from real samples. When provided, the
   * estimator multiplies its hardcoded predictions by these factors and
   * upgrades confidence accordingly. See regression.ts for how factors
   * are computed.
   */
  calibration?: { durationFactor: number; tokenFactor: number; sampleCount: number };
  /**
   * Rough estimate of how many findings the review will produce. Used to
   * model antiDuplicationBlock + critique scaling. Heuristic: 1 finding per
   * ~50 lines changed, capped at 30. The caller computes this from diff stats.
   */
  estimatedFindings: number;
}

/**
 * Per-pass token attribution. `tokens` is the total effective tokens the
 * model processes for that pass — input (fresh + cache_creation + cache_read)
 * plus output — matching what the live counter reports. Bucket fields make
 * the breakdown transparent.
 */
export interface PassCostBreakdown {
  pass: PassName;
  tokens: number;
  freshInputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  reason?: string;
}

/**
 * Output of the estimator. Tokens are the only billed/displayed metric;
 * we deliberately do not expose USD figures here (subscription users do not
 * pay per token, and surfacing dollars was misleading).
 */
export interface CostEstimate {
  /** Sum of effective input + output across all passes — matches the live counter definition. */
  centralTokens: number;
  lowTokens: number;
  highTokens: number;
  worstCaseTokens: number;
  /** Bucket totals across all passes — for the transparent breakdown popover. */
  totalFreshInputTokens: number;
  totalCacheCreationTokens: number;
  totalCacheReadTokens: number;
  totalOutputTokens: number;
  byPass: PassCostBreakdown[];
  /** Human-readable factors that explain the estimate. */
  factors: string[];
  /**
   * 'cold' = no calibration samples for this workspace, using hardcoded coefficients.
   * 'partial' = some samples (1-4) but not enough for regression.
   * 'calibrated' = 5+ samples, estimator uses regression over them.
   */
  confidence: 'cold' | 'partial' | 'calibrated';
  /** Estimated wall-clock duration in seconds (sum of typical per-pass durations). */
  estimatedDurationSec: number;
}

/**
 * Bytes-to-tokens conversion. ~4 chars/token for English/code is the standard
 * Anthropic heuristic. Used everywhere we have a char count and need tokens.
 */
function bytesToTokens(bytes: number): number {
  return Math.ceil(bytes / 4);
}

/**
 * Typical wall-clock seconds per pass at a BASELINE diff of ~5K tokens
 * (small one-file change). Derived from the 4 calibration runs on the
 * SQL-injection repo. Real wall-clock scales sub-linearly with diff size —
 * see scaleDurationByDiff() below.
 */
const BASE_DURATION_SEC: Partial<Record<PassName, number>> = {
  structural: 40,
  explore: 70,
  security: 8,
  performance: 30,
  accessibility: 30,
  tests: 30,
  gaps: 35,
  permute: 70,
  critique: 40,
  summary: 18,
};

/**
 * Effective diff-size floor used by the duration scaler. Tiny diffs still
 * pay non-trivial wall-clock per pass (system preamble + structural-loaded
 * files + anti-dup), so the curve floors at 0.8× this baseline.
 */
const BASELINE_DIFF_TOKENS = 20000;

/**
 * Scale per-pass wall-clock by diff size. Real durations grow sub-linearly
 * (most of the input is cached and processed fast) but they grow faster
 * than logarithmically at the high end — large diffs trigger more tool
 * calls in the structural pass, which dominates wall-clock.
 *
 * Curve: factor = pow(tokens / baseline, 0.35), clamped to [0.8, 6.0]
 * Calibrated against three real runs (2026-05-17):
 *   230 tokens  → 0.80× → ~5 min  (real ~6 min on test repo)
 *   230K tokens → 2.35× → ~15 min (real ~10 min — overshoots; ok per "err high")
 *   1.05M tokens → 4.00× → ~25 min (real ~25 min on epic/live-session screenshot)
 *
 * The mid-range overshoot is intentional — preferring "finished faster than
 * estimated" over "took longer than promised" is the right side to err on.
 * When SampleStore accumulates 5+ runs per workspace, regression takes over
 * and removes the overshoot.
 */
function scaleDurationByDiff(diffTokens: number): number {
  if (diffTokens <= 0) return 0.8;
  const factor = Math.pow(diffTokens / BASELINE_DIFF_TOKENS, 0.35);
  return Math.min(6.0, Math.max(0.8, factor));
}

/**
 * Compute a cost estimate for a planned review.
 *
 * Token math is bucket-aware: for each pass we split the input prompt into
 * fresh / cache_creation / cache_read tokens based on session reuse + the
 * pass's position in its session group, then sum (fresh + cache_creation +
 * cache_read + output). This MATCHES what the live counter reports, so the
 * pre-flight estimate and the in-flight tally are directly comparable.
 *
 * Cache buckets reflect the same accounting the Claude CLI itself emits.
 * Cache_read tokens are very cheap on the API side, but the live counter
 * still counts them as compute the model processed — so we do too, in the
 * estimate. The breakdown lets the user see WHY the number is large (most
 * of it is session reuse, not fresh compute).
 */
export function estimateReviewCost(input: EstimatorInput): CostEstimate {
  // enrichedDiffBytes is still surfaced to the duration scaler (large diffs
  // take longer regardless of caching), but with the cumulative-session
  // model it doesn't feed per-pass token math anymore — structural's
  // BASE_PROMPT_TOKENS already bundles a typical tool-loaded payload, and
  // later passes read everything back as cache_read.
  const enrichedDiffBytes = input.enrichedDiffBytes ?? input.rawDiffBytes * FALLBACK_ENRICHED_DIFF_RATIO;
  const diffTokens = bytesToTokens(enrichedDiffBytes);
  const rawDiffTokens = bytesToTokens(input.rawDiffBytes);
  const depthMul = DEPTH_MULTIPLIER[input.depth];
  const byPass: PassCostBreakdown[] = [];
  const factors: string[] = [];

  let runningFindings = 0;
  let nonStructuralPassIndex = 0;
  // Cumulative non-cached input added by prior passes in the noTools session.
  // This is what later passes will read back as cache_read — the conversation
  // history grows monotonically until cache eviction (modeled by the 0.85
  // recall ratio in sessionCacheReadTokens).
  let cumulativeSessionInput = 0;

  for (const pass of input.passes) {
    const basePrompt = BASE_PROMPT_TOKENS[pass] ?? 5000;
    const baseOutput = BASE_OUTPUT_TOKENS[pass] ?? 1500;
    const carryFactor = OUTPUT_PER_PRIOR_FINDING[pass] ?? 0;

    // Diff context: ONLY structural pulls files in; later passes reuse the
    // context from the shared session cache (modeled as cache_read further
    // down). For very large diffs, structural's prompt scales with rawDiff
    // beyond the BASE budget (which models a typical small-medium diff).
    const STRUCTURAL_BASE_DIFF_BUDGET = 2000;
    const diffContextTokens = pass === 'structural'
      ? Math.max(0, rawDiffTokens - STRUCTURAL_BASE_DIFF_BUDGET)
      : 0;

    // The "own input" of this pass — what it adds to the conversation, before
    // accounting for cache_read of accumulated history.
    const ownInputTokens = basePrompt + diffContextTokens;

    // Output scales with depth and accumulated findings.
    const outputTokens = Math.round((baseOutput + carryFactor * runningFindings) * depthMul);

    // Cache buckets:
    //   - structural runs in its OWN session and inherits a large CLI cache
    //     (preamble + tool defs + prior runs in the workspace). We model this
    //     as a fixed pre-warm read; cold-cold runs will overshoot the
    //     estimate, warm runs match it.
    //   - non-structural passes share a session. cache_read at position N is
    //     the recall of accumulated input from prior non-structural passes.
    const isStructural = pass === 'structural';
    let cacheReadTokens: number;
    if (isStructural) {
      cacheReadTokens = input.useSessionReuse ? STRUCTURAL_PREWARM_CACHE_READ : 0;
    } else {
      cacheReadTokens = sessionCacheReadTokens(
        input.useSessionReuse,
        nonStructuralPassIndex,
        cumulativeSessionInput,
      );
    }

    // The non-cached input is the "own input" of this pass, split between
    // truly fresh (small per-call delta, ~10%) and cache_creation (the bulk —
    // what gets written into the cache the first time it's seen).
    const freshInputTokens = Math.round(ownInputTokens * (input.useSessionReuse ? 0.1 : 1));
    const cacheCreationTokens = ownInputTokens - freshInputTokens;

    // Effective tokens the model processed this pass. This is what the live
    // counter sums; we report the same definition so the two are comparable.
    const passTotalTokens = freshInputTokens + cacheCreationTokens + cacheReadTokens + outputTokens;

    byPass.push({
      pass,
      tokens: passTotalTokens,
      freshInputTokens,
      cacheCreationTokens,
      cacheReadTokens,
      outputTokens,
    });

    // Update accumulators for next pass.
    runningFindings += estimateFindingsForPass(pass, input.estimatedFindings, runningFindings);
    if (!isStructural) {
      cumulativeSessionInput += ownInputTokens;
      nonStructuralPassIndex++;
    }
  }

  const centralTokens = byPass.reduce((a, p) => a + p.tokens, 0);
  const totalFreshInputTokens = byPass.reduce((a, p) => a + p.freshInputTokens, 0);
  const totalCacheCreationTokens = byPass.reduce((a, p) => a + p.cacheCreationTokens, 0);
  const totalCacheReadTokens = byPass.reduce((a, p) => a + p.cacheReadTokens, 0);
  const totalOutputTokens = byPass.reduce((a, p) => a + p.outputTokens, 0);

  // Factor summary for the UI tooltip.
  factors.push(`${input.passes.length} passes at depth=${input.depth}`);
  if (input.useSessionReuse) {
    const reusePct = centralTokens > 0 ? Math.round((totalCacheReadTokens / centralTokens) * 100) : 0;
    factors.push(`session reuse on — ~${reusePct}% of compute reused from cache`);
  } else {
    factors.push('session reuse OFF — paying full input cost each pass');
  }
  if (input.depth === 'obsessive') factors.push('depth=obsessive adds ~40% over deep');
  else if (input.depth === 'fast') factors.push('depth=fast halves the output budget');

  // Duration scales with depth AND with diff size (logarithmic). Without
  // the diff-size factor the estimator told users a 4M-token review takes
  // the same wall-clock as a 5K-token review, which is obviously wrong.
  //
  // KNOWN LIMITATION: this scaler doesn't capture "dense" diffs (refactors
  // with many findings per file) where actual duration can be ~2-3x the
  // prediction. A finding-density boost was tried but it caused larger runs
  // to explode (>200% overshoot). The cleanest fix is regression over real
  // samples from SampleStore — see project_calibration_baseline.
  const durationDiffFactor = scaleDurationByDiff(diffTokens);
  let estimatedDurationSec = input.passes.reduce(
    (a, p) => a + (BASE_DURATION_SEC[p] ?? 30) * depthMul * durationDiffFactor,
    0,
  );

  // Apply calibration corrections from real samples, if provided. We scale
  // both duration AND tokens — the two metrics that actually appear in the
  // UI. Cold-start runs use factor = 1.0.
  let centralTokensCalibrated = centralTokens;
  let confidence: CostEstimate['confidence'] = 'cold';
  if (input.calibration && input.calibration.sampleCount >= 5) {
    estimatedDurationSec *= input.calibration.durationFactor;
    centralTokensCalibrated = Math.round(centralTokens * input.calibration.tokenFactor);
    confidence = 'calibrated';
    factors.push(
      `calibrated from ${input.calibration.sampleCount} prior runs ` +
      `(×${input.calibration.durationFactor.toFixed(2)} duration, ` +
      `×${input.calibration.tokenFactor.toFixed(2)} tokens)`,
    );
  } else if (input.calibration && input.calibration.sampleCount > 0) {
    confidence = 'partial';
    factors.push(`${input.calibration.sampleCount} prior run(s) — need 5 for full calibration`);
  }

  // When we calibrate centralTokens, scale buckets proportionally so the
  // breakdown stays consistent (sum of buckets = central).
  const tokenScale = centralTokens > 0 ? centralTokensCalibrated / centralTokens : 1;
  const scaledByPass = byPass.map((p) => ({
    pass: p.pass,
    tokens: Math.round(p.tokens * tokenScale),
    freshInputTokens: Math.round(p.freshInputTokens * tokenScale),
    cacheCreationTokens: Math.round(p.cacheCreationTokens * tokenScale),
    cacheReadTokens: Math.round(p.cacheReadTokens * tokenScale),
    outputTokens: Math.round(p.outputTokens * tokenScale),
  }));

  return {
    centralTokens: centralTokensCalibrated,
    lowTokens: Math.round(centralTokensCalibrated * VARIANCE.lowMultiplier),
    highTokens: Math.round(centralTokensCalibrated * VARIANCE.highMultiplier),
    worstCaseTokens: Math.round(centralTokensCalibrated * VARIANCE.worstCaseMultiplier),
    totalFreshInputTokens: Math.round(totalFreshInputTokens * tokenScale),
    totalCacheCreationTokens: Math.round(totalCacheCreationTokens * tokenScale),
    totalCacheReadTokens: Math.round(totalCacheReadTokens * tokenScale),
    totalOutputTokens: Math.round(totalOutputTokens * tokenScale),
    byPass: scaledByPass,
    factors,
    confidence,
    estimatedDurationSec: Math.round(estimatedDurationSec),
  };
}

/**
 * Heuristic: how many findings this specific pass will likely add. explore
 * and the specialists each contribute a fraction of the total estimate;
 * structural/critique/summary contribute zero (structural doesn't emit
 * findings, critique modifies in place, summary aggregates).
 */
function estimateFindingsForPass(
  pass: PassName,
  totalEstimate: number,
  alreadyAccumulated: number,
): number {
  const remaining = Math.max(0, totalEstimate - alreadyAccumulated);
  switch (pass) {
    case 'explore':
      return Math.round(totalEstimate * 0.5);  // dominant source
    case 'security':
    case 'performance':
    case 'accessibility':
    case 'tests':
      return Math.min(remaining, Math.round(totalEstimate * 0.1));
    case 'gaps':
      return Math.min(remaining, Math.round(totalEstimate * 0.15));
    case 'permute':
      return Math.min(remaining, Math.round(totalEstimate * 0.2));
    default:
      return 0;
  }
}

/**
 * Predict the enriched diff size (rawDiff + the files structural will load
 * into context as neighbors) from real file metadata. The caller supplies the
 * list of changed files + their byte sizes; we add a fraction representing
 * "neighbor files structural is likely to load" based on observed behavior.
 *
 * Empirically structural pulls ~2-4 neighbor files per changed file (imports,
 * test pairs, type definitions, the file the diff references). When file
 * sizes are very large (>50KB each), it pulls fewer. We cap total enrichment
 * at MAX_ENRICHMENT_BYTES so a giant monorepo diff doesn't predict petabytes.
 */
const MAX_ENRICHMENT_BYTES = 2_000_000;       // ~500K tokens; safety ceiling
const NEIGHBOR_LOAD_MULTIPLIER = 2.5;         // ~2-3 neighbors per changed file (empirical)
const AVG_NEIGHBOR_FILE_BYTES = 6000;         // typical source file in the repos we've calibrated against

export function predictEnrichedDiffBytes(args: {
  rawDiffBytes: number;
  changedFileSizesBytes?: number[];
  filesChanged?: number;
}): number {
  const raw = args.rawDiffBytes;
  // Average byte-size of CHANGED files informs how big neighbors are likely
  // to be — a repo of giant generated files predicts giant neighbors.
  const changedSizes = args.changedFileSizesBytes ?? [];
  const avgChanged = changedSizes.length > 0
    ? changedSizes.reduce((a, b) => a + b, 0) / changedSizes.length
    : AVG_NEIGHBOR_FILE_BYTES;
  const neighborFileSize = Math.max(AVG_NEIGHBOR_FILE_BYTES, Math.min(avgChanged, 40_000));
  const filesChanged = Math.max(1, args.filesChanged ?? changedSizes.length ?? 1);
  // The model loads more neighbors per changed file when the change is small
  // (single bug fix → wants surrounding code); fewer when many files are
  // already changed (saturates fast). Curve flattens above 20 files.
  const neighborsPerFile = filesChanged <= 5
    ? NEIGHBOR_LOAD_MULTIPLIER * 1.5
    : filesChanged <= 20
      ? NEIGHBOR_LOAD_MULTIPLIER
      : NEIGHBOR_LOAD_MULTIPLIER * 0.6;
  const enrichmentBytes = Math.min(
    MAX_ENRICHMENT_BYTES,
    Math.round(filesChanged * neighborsPerFile * neighborFileSize),
  );
  return raw + enrichmentBytes;
}

/**
 * Helper for the caller: derive an EstimatorInput from review options + diff
 * stats. Keeps the estimator pure (no I/O) while making it easy to call from
 * the controller without recomputing all these things.
 *
 * Findings heuristic uses lines-per-file as a density signal:
 *   - sparse diffs (many files, few lines each) → lower rate (1 per 80 lines)
 *   - dense diffs (few files, many lines each, often refactors) → higher rate
 *     (1 per 30 lines)
 * Capped at 80 (raised from 30 after observing a real run with 60 findings
 * on 5K lines / 8 files — the old cap underestimated cost on dense refactors
 * by ~half because the carry-over output of critique scales with findings).
 */
export function buildEstimatorInput(args: {
  rawDiffBytes: number;
  linesAdded: number;
  linesRemoved: number;
  filesChanged?: number;
  changedFileSizesBytes?: number[];
  passes: PassName[];
  depth: ReasoningDepth;
  useSessionReuse: boolean;
}): EstimatorInput {
  const linesChanged = args.linesAdded + args.linesRemoved;
  const files = Math.max(1, args.filesChanged ?? 1);
  const linesPerFile = linesChanged / files;
  const linesPerFinding = linesPerFile > 300 ? 30 : linesPerFile > 100 ? 50 : 80;
  const cap = files >= 30 ? 40 : 80;
  const estimatedFindings = Math.min(cap, Math.max(3, Math.round(linesChanged / linesPerFinding)));
  const enrichedDiffBytes = predictEnrichedDiffBytes({
    rawDiffBytes: args.rawDiffBytes,
    changedFileSizesBytes: args.changedFileSizesBytes,
    filesChanged: args.filesChanged,
  });
  return {
    rawDiffBytes: args.rawDiffBytes,
    enrichedDiffBytes,
    passes: args.passes,
    depth: args.depth,
    useSessionReuse: args.useSessionReuse,
    estimatedFindings,
  };
}
