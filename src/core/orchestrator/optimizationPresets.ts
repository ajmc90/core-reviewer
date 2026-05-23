/**
 * Optimization presets exposed as a single user-facing knob
 * (`claudeReviewer.optimizations`). The recommended preset enables
 * every validated pipeline optimization; conservative trades some
 * speed for more predictable per-pass execution; custom defers to
 * the individual flags so power users can tune one knob at a time.
 *
 * Each preset name maps to a boolean for every individual pipeline
 * flag. The reviewController reads the preset, then either uses the
 * preset value or falls back to the individual flag when
 * preset='custom'.
 *
 * Keep this in sync with src/core/orchestrator/types.ts (each
 * preset key corresponds to an OrchestratorDeps boolean field).
 */
export interface OptimizationPresets {
  useFindingLedger: boolean;
  critiqueFocusedDiff: boolean;
  gapsConditionalChecklist: boolean;
  useJsonSchema: boolean;
  cacheFriendlySystemPrompt: boolean;
  strippedDiffByScope: boolean;
  parallelSpecialists: boolean;
  embedSummaryInCritique: boolean;
  embedGapsInCritique: boolean;
  embedAlternativesInCritique: boolean;
  useExploreSubagent: boolean;
}

/** Maps preset key → the individual claudeReviewer.* settings.json key. */
export const presetToFlag: Record<keyof OptimizationPresets, string> = {
  useFindingLedger: 'useFindingLedger',
  critiqueFocusedDiff: 'critiqueFocusedDiff',
  gapsConditionalChecklist: 'gapsConditionalChecklist',
  useJsonSchema: 'useJsonSchema',
  cacheFriendlySystemPrompt: 'cacheFriendlySystemPrompt',
  strippedDiffByScope: 'strippedDiffByScope',
  parallelSpecialists: 'parallelSpecialists',
  embedSummaryInCritique: 'embedSummaryInCritique',
  embedGapsInCritique: 'embedGapsInCritique',
  embedAlternativesInCritique: 'embedAlternativesInCritique',
  useExploreSubagent: 'useExploreSubagent',
};

export const OPTIMIZATION_PRESETS: Record<'recommended' | 'conservative', OptimizationPresets> = {
  /**
   * Full pipeline. Every optimization on except the two that require
   * newer CLI capabilities (useJsonSchema, useExploreSubagent), which
   * stay opt-in until the CLI version detection lands.
   */
  recommended: {
    useFindingLedger: true,
    critiqueFocusedDiff: true,
    gapsConditionalChecklist: true,
    useJsonSchema: false,
    cacheFriendlySystemPrompt: true,
    strippedDiffByScope: true,
    parallelSpecialists: true,
    embedSummaryInCritique: true,
    embedGapsInCritique: true,
    embedAlternativesInCritique: true,
    useExploreSubagent: false,
  },
  /**
   * Anti-duplication + token efficiency only. Specialists run serially
   * so users on rate-limited networks or who want stable per-pass logs
   * can opt out of parallelism and pass-embedding without losing the
   * anti-dup work or critique focused-diff savings.
   */
  conservative: {
    useFindingLedger: true,
    critiqueFocusedDiff: true,
    gapsConditionalChecklist: true,
    useJsonSchema: false,
    cacheFriendlySystemPrompt: true,
    strippedDiffByScope: true,
    parallelSpecialists: false,
    embedSummaryInCritique: false,
    embedGapsInCritique: false,
    embedAlternativesInCritique: false,
    useExploreSubagent: false,
  },
};
