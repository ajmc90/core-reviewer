import { PartialReviewState } from '../../../types';
import {
  buildSecurityPrompt,
  buildPerformancePrompt,
  buildAccessibilityPrompt,
  buildTestsPrompt,
  toFindingIndex,
} from '../../../claude/prompts';
import { detectUiFiles } from '../../../context/fileContext';
import { OrchestratorDeps } from '../types';
import { PlannedPass } from '../passRunner';
import { runFocusedPass } from './runFocused';
import { buildEnrichedDiffForFiles } from '../state';
import { FindingLedger } from '../ledger';
import { securityScope, performanceScope, testsScope, ScopedDiffResult } from '../scopes';

/**
 * pick the anti-dup source for a specialist prompt. When the ledger
 * flag is on AND deps carries a populated ledger, return it so the prompt
 * renders the grouped-by-file format with stable shortIds. Otherwise fall
 * back to the legacy compact FindingIndexEntry[] so older flows keep
 * working unchanged.
 */
function priorFindingsSource(deps: OrchestratorDeps, state: PartialReviewState) {
  const ledger = deps.ledger as FindingLedger | undefined;
  const useLedger = deps.useFindingLedger === true;
  if (useLedger && ledger && ledger.size() > 0) return ledger;
  return toFindingIndex(state.findings);
}

/**
 * Robustness for large reviews: compute the specialist's scope file set ONCE per
 * specialist build so we can pass it to BOTH scopedDiff (filters the diff)
 * AND antiDuplicationBlock (filters the ledger view when it has >30
 * entries). Pairs naturally so the specialist sees a consistent picture:
 * "here's the diff for your files + here's what's been said on those same
 * files". Returns undefined when scoping is off so callers can pass it
 * through directly.
 */
function specialistScopeSet(
  deps: OrchestratorDeps,
  state: PartialReviewState,
  resolver: (raw: string, cm: typeof state.changeMap) => ScopedDiffResult,
): Set<string> | undefined {
  if (deps.strippedDiffByScope !== true) return undefined;
  if (state.changeMap.length === 0) return undefined;
  const result = resolver(state.rawDiff, state.changeMap);
  // When the resolver bypasses (scope < MIN files), don't filter the
  // ledger either — the specialist sees the full diff, give it the full
  // ledger to match.
  if (result.bypassed) return undefined;
  return result.files;
}

/**
 * resolve a scoped diff for a specialist. When the flag is off or
 * scope ends up too small, fall back to the full rawDiff. Logs the result
 * so devs can see in the OutputChannel which files each specialist saw.
 */
function scopedDiff(
  deps: OrchestratorDeps,
  state: PartialReviewState,
  passName: string,
  resolver: (raw: string, cm: typeof state.changeMap) => ScopedDiffResult,
): string {
  if (deps.strippedDiffByScope !== true) return state.rawDiff;
  if (state.changeMap.length === 0) {
    // No changeMap means explore hasn't classified files yet — can't
    // safely scope. Happens for the very first specialist if explore is
    // disabled. Return rawDiff defensively.
    deps.log(`[${passName}] scope: changeMap empty, using full diff`);
    return state.rawDiff;
  }
  const result = resolver(state.rawDiff, state.changeMap);
  if (result.bypassed) {
    deps.log(`[${passName}] scope: ${result.fileCount}/${result.totalFiles} files (bypassed — too few for scoping)`);
  } else {
    const reductionPct = state.rawDiff.length > 0
      ? Math.round((1 - result.diff.length / state.rawDiff.length) * 100)
      : 0;
    deps.log(`[${passName}] scope: ${result.fileCount}/${result.totalFiles} files (${reductionPct}% smaller diff)`);
  }
  return result.diff;
}

/**
 * Per-pass diff strategy (token-saving rationale):
 *
 *   security / performance / tests
 *     → rawDiff only. These passes inspect changed lines; the surrounding file
 *       context rarely changes their conclusions. Specialists previously got
 *       the full enrichedDiff (~60K tokens of loaded files) on every call,
 *       which session reuse only partially amortized.
 *
 *   accessibility
 *     → enrichedDiff filtered to UI files only. Loading 60K tokens of TS
 *       service code into an a11y pass that only cares about JSX/CSS was the
 *       single biggest waste in that pass.
 *
 *   gaps / permute (in completeness.ts)
 *     → rawDiff only. Gaps already gets a separate fileSummary block; permute
 *       already has criticalFindings as anchors.
 *
 *   explore / critique
 *     → enrichedDiff. These are the only passes that genuinely benefit from
 *       seeing full file content (explore builds the changeMap; critique
 *       hardens the consolidated set against the full context).
 */
export function buildSpecialistPasses(deps: OrchestratorDeps, state: PartialReviewState): PlannedPass[] {
  return [
    {
      pass: 'security',
      label: 'Security',
      phase: 'specialists',
      increment: 12,
      condition: state.opts.passes.security,
      run: () =>
        runFocusedPass(
          deps,
          state.opts.lang,
          'security',
          () =>
            buildSecurityPrompt({
              ctx: state.ctx,
              depth: state.opts.depth,
              diff: scopedDiff(deps, state, 'security', securityScope),
              changeMap: state.changeMap,
              priorFindings: priorFindingsSource(deps, state),
              priorFindingsScope: specialistScopeSet(deps, state, securityScope),
              lang: state.opts.lang,
            }),
          'security',
        ),
    },
    {
      pass: 'performance',
      label: 'Performance',
      phase: 'specialists',
      increment: 12,
      condition: state.opts.passes.performance,
      run: () =>
        runFocusedPass(
          deps,
          state.opts.lang,
          'performance',
          () =>
            buildPerformancePrompt({
              ctx: state.ctx,
              depth: state.opts.depth,
              diff: scopedDiff(deps, state, 'performance', performanceScope),
              changeMap: state.changeMap,
              priorFindings: priorFindingsSource(deps, state),
              priorFindingsScope: specialistScopeSet(deps, state, performanceScope),
              lang: state.opts.lang,
            }),
          'performance',
        ),
    },
    {
      pass: 'accessibility',
      label: 'Accessibility',
      phase: 'specialists',
      increment: 10,
      condition: state.opts.passes.accessibility,
      conditionalSkip: (s) => (detectUiFiles(s.changedFiles).length === 0 ? 'No UI files in this diff' : null),
      run: () => {
        const uiFiles = detectUiFiles(state.changedFiles);
        const a11yDiff = buildEnrichedDiffForFiles(state.loadedFiles, state.rawDiff, uiFiles);
        return runFocusedPass(
          deps,
          state.opts.lang,
          'accessibility',
          () =>
            buildAccessibilityPrompt({
              ctx: state.ctx,
              depth: state.opts.depth,
              diff: a11yDiff,
              uiFiles,
              changeMap: state.changeMap,
              priorFindings: priorFindingsSource(deps, state),
              lang: state.opts.lang,
            }),
          'accessibility',
        );
      },
    },
    {
      pass: 'tests',
      label: 'Tests',
      phase: 'specialists',
      increment: 10,
      condition: state.opts.passes.tests,
      run: () =>
        runFocusedPass(
          deps,
          state.opts.lang,
          'tests',
          () =>
            buildTestsPrompt({
              ctx: state.ctx,
              depth: state.opts.depth,
              diff: scopedDiff(deps, state, 'tests', testsScope),
              changeMap: state.changeMap,
              priorFindings: priorFindingsSource(deps, state),
              priorFindingsScope: specialistScopeSet(deps, state, testsScope),
              lang: state.opts.lang,
            }),
          'tests',
        ),
    },
  ];
}
