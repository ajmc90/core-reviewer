import { PassName } from '../events';

/**
 * Per-pass token coefficients calibrated from real runs (2026-05-17 baseline,
 * 2026-05-21 recalibration on bugs/xss-todo-title vs main + bugs/sql-injection
 * runs). Opus 4.7 1M context, depth=deep.
 *
 * Token accounting is the SINGLE source of truth — the estimator and the
 * live counter agree on what they're measuring (effective input tokens the
 * model processed, including cache_read), and the sample store records the
 * same buckets. We intentionally do NOT model USD here: subscription users
 * don't pay per token, and surfacing dollar figures was misleading. The CLI
 * still emits costUsd for our diagnostic NDJSON logs but it never reaches
 * the UI.
 *
 * Why the structural pass has such a large prompt budget: it carries the
 * tool-loaded file contents (Read tool calls that pull files cited in the
 * diff). The structural pass on bugs/xss-todo-title pulled 20K tokens of
 * fresh+creation input even though the raw diff was ~1KB — the budget here
 * models the EXPECTED tool-loaded payload, not just the prompt skeleton.
 *
 * If you change these, document why and bump COEFFICIENTS_SCHEMA_VERSION so
 * stale samples get discarded.
 */
export const COEFFICIENTS_SCHEMA_VERSION = 3;

/**
 * Tokens of input each pass adds to its prompt (the "fresh + cache_creation"
 * slice — what the model sees that wasn't already in cache from earlier
 * passes). Includes system preamble, JSON contract, per-pass instructions,
 * AND for `structural`, the typical tool-loaded file context.
 *
 * Observed in real runs (fresh + cache_creation, after subtracting cache_read
 * from the per-pass total reported by the CLI):
 *   structural: 18-22K (dominated by tool-loaded files)
 *   explore:    14-16K
 *   security:   12-15K
 *   performance: 9-11K
 *   accessibility: 9-12K
 *   tests:      10-12K
 *   gaps:       11-13K
 *   permute:    10-12K
 *   critique:   12-15K (re-serializes findings)
 *   summary:    5-7K
 *
 * These values are the per-pass DELTA, not the absolute token count. The
 * absolute count grows with cache_read accumulating across passes — see
 * sessionCacheHitRatio() below for that model.
 */
export const BASE_PROMPT_TOKENS: Partial<Record<PassName, number>> = {
  structural: 20000,    // tool calls pull neighbor files; bulk of the run's fresh input
  explore: 15000,
  security: 13000,
  performance: 10000,
  accessibility: 10000,
  tests: 11000,
  gaps: 12000,
  permute: 11000,
  critique: 13000,
  summary: 6000,
};

/**
 * Tokens of output the pass typically emits — median across runs, scaled by
 * how many findings it likely produces. Specialists that return `findings:[]`
 * still pay a few tokens for the closing brace, so the floor is 12.
 */
export const BASE_OUTPUT_TOKENS: Partial<Record<PassName, number>> = {
  structural: 1800,
  explore: 2500,       // varies hugely run-to-run — use median
  security: 200,       // often returns findings:[] post-PR-2a
  performance: 1100,
  accessibility: 1500,
  tests: 1300,
  gaps: 1500,
  permute: 3000,
  critique: 2000,
  summary: 900,
};

/**
 * How much extra output a pass generates per accumulated finding it has to
 * dedupe against (antiDuplicationBlock). Critique scales the most because
 * it serializes every prior finding. Specialists scale modestly.
 */
export const OUTPUT_PER_PRIOR_FINDING: Partial<Record<PassName, number>> = {
  explore: 0,
  security: 20,
  performance: 25,
  accessibility: 30,
  tests: 25,
  gaps: 35,
  permute: 80,         // re-serializes critical findings
  critique: 250,       // serializes ALL findings + decision payload
  summary: 60,
};

/**
 * Multiplier on the diff context size that each pass adds to its prompt.
 * structural sends just the rawDiff (~1×); other passes send the enrichedDiff
 * (rawDiff + loaded file contents) which can be 2-5× larger.
 */
export const DIFF_CONTEXT_MULTIPLIER: Partial<Record<PassName, number>> = {
  structural: 1.0,
  explore: 1.0,
  security: 1.0,
  performance: 1.0,
  accessibility: 1.0,
  tests: 1.0,
  gaps: 1.2,           // adds file list + conventions
  permute: 0.9,
  critique: 1.0,
  summary: 0.6,        // only sends diff stat + findings JSON
};

/**
 * Multiplier on the entire pass cost by reasoning depth setting.
 */
export const DEPTH_MULTIPLIER = {
  fast: 0.5,
  balanced: 0.8,
  deep: 1.0,
  obsessive: 1.4,
} as const;

/**
 * Cache_read tokens for a pass are NOT proportional to that pass's own input —
 * they're accumulated cache content from earlier passes in the same session.
 * The CLI reads back the entire session history that fits in cache.
 *
 * Real run observation (bugs/xss-todo-title vs main, 9 passes, session reuse):
 *
 *   pass            position    cache_read (K)   cumulative non-cached (K)
 *   ─────────────────────────────────────────────────────────────────────
 *   structural      pre-warm    ~185             ~20 (own input)
 *   explore         session=0    ~3               ~15 (own input)
 *   security        session=1   ~18               ~28 (15 + 13)
 *   performance     session=2   ~32               ~38 (28 + 10)
 *   tests           session=3   ~42               ~49 (38 + 11)
 *   gaps            session=4   ~52               ~61 (49 + 12)
 *
 * The pattern: cache_read at session position N ≈ 0.85 × (cumulative
 * non-cached input from prior passes in the same session). The 0.85 factor
 * accounts for cache eviction at the margins as the conversation grows.
 *
 * Structural is a special case: it runs in its OWN session but inherits a
 * large pre-warmed cache from the CLI's own preamble + tool definitions +
 * any prior structural runs in the same workspace. Observed: ~185K cache_read
 * on structural regardless of diff size, dropping only when the CLI's cache
 * has been evicted (cold-cold start: ~30K).
 */
export const STRUCTURAL_PREWARM_CACHE_READ = 150_000;  // typical warm start
export const STRUCTURAL_COLD_PREWARM_CACHE_READ = 30_000;  // first run after CLI restart
export const SESSION_CACHE_RECALL_RATIO = 0.85;        // fraction of accumulated input replayed as cache_read

/**
 * Returns the predicted cache_read tokens for a pass given:
 *   - whether session reuse is on
 *   - position in the noTools session (0-indexed; structural is its own)
 *   - cumulative non-cached input from earlier passes in the same session
 *
 * Used by estimateReviewCost() to model the per-pass total = own input +
 * cache_read from accumulated history.
 */
export function sessionCacheReadTokens(
  useSessionReuse: boolean,
  inSessionIndex: number,
  cumulativeNonCachedTokens: number,
): number {
  if (!useSessionReuse) return 0;
  if (inSessionIndex === 0) {
    // First call in the session creates cache; reads back almost nothing.
    return 0;
  }
  return Math.round(cumulativeNonCachedTokens * SESSION_CACHE_RECALL_RATIO);
}

/**
 * Variance multipliers around the central estimate. low/high are the 80% CI
 * derived from run-to-run variability we observed. worstCase accounts for
 * structural pass reading many extra files via tools (the biggest source of
 * unpredictability) and any retries. Tightened in v3: now that the central
 * model accounts for tool-loaded structural payload and accumulated session
 * cache_read, the central estimate is much closer to the truth and we don't
 * need a 2.5× safety margin to avoid embarrassing under-predictions.
 */
export const VARIANCE = {
  lowMultiplier: 0.75,
  highMultiplier: 1.35,
  worstCaseMultiplier: 1.8,
} as const;

/**
 * Default ratio for enrichedDiffBytes when the caller doesn't supply one.
 * Used only as a last-resort fallback; the panel computes a dynamic value
 * from real file metadata via predictEnrichedDiffBytes() before calling
 * the estimator. 2× is unrealistically optimistic for real reviews where
 * structural loads many neighbor files — kept here as a floor.
 */
export const FALLBACK_ENRICHED_DIFF_RATIO = 2;
