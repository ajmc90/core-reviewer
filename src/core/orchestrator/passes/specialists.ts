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
              diff: state.rawDiff,
              changeMap: state.changeMap,
              priorFindings: toFindingIndex(state.findings),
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
              diff: state.rawDiff,
              changeMap: state.changeMap,
              priorFindings: toFindingIndex(state.findings),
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
              priorFindings: toFindingIndex(state.findings),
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
              diff: state.rawDiff,
              changeMap: state.changeMap,
              priorFindings: toFindingIndex(state.findings),
              lang: state.opts.lang,
            }),
          'tests',
        ),
    },
  ];
}
