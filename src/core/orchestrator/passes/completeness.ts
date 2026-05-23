import { PartialReviewState } from '../../../types';
import { buildGapsPrompt, buildPermutePrompt, toFindingIndex } from '../../../claude/prompts';
import { OrchestratorDeps } from '../types';
import { PlannedPass } from '../passRunner';
import { runFocusedPass } from './runFocused';
import { FindingLedger } from '../ledger';

/** see passes/specialists.ts:priorFindingsSource for rationale. */
function priorFindingsSource(deps: OrchestratorDeps, state: PartialReviewState) {
  const ledger = deps.ledger as FindingLedger | undefined;
  const useLedger = deps.useFindingLedger === true;
  if (useLedger && ledger && ledger.size() > 0) return ledger;
  return toFindingIndex(state.findings);
}

export function buildCompletenessPasses(deps: OrchestratorDeps, state: PartialReviewState): PlannedPass[] {
  return [
    {
      pass: 'gaps',
      label: 'Gaps',
      phase: 'completeness',
      increment: 10,
      condition: state.opts.passes.gaps,
      run: () =>
        runFocusedPass(
          deps,
          state.opts.lang,
          'gaps',
          () =>
            buildGapsPrompt({
              ctx: state.ctx,
              depth: state.opts.depth,
              // gaps has its own fileSummary block + conventions — the loaded
              // file contents in enrichedDiff would mostly be noise for
              // "what's missing" reasoning.
              diff: state.rawDiff,
              conventions: state.conventions,
              changedFiles: state.changedFiles,
              changeMap: state.changeMap,
              priorFindings: priorFindingsSource(deps, state),
              // condition the checklist on which specialists are active so
              // gaps doesn't compete with them on the same domain. Gated by
              // deps.gapsConditionalChecklist — when off, gaps gets the
              // historical full checklist (no behavior change).
              enabledSpecialists: deps.gapsConditionalChecklist === true ? {
                excludeSecurity: state.opts.passes.security,
                excludeAccessibility: state.opts.passes.accessibility,
                excludeTests: state.opts.passes.tests,
                excludePerformance: state.opts.passes.performance,
              } : undefined,
              lang: state.opts.lang,
            }),
          'gaps',
        ),
    },
    {
      pass: 'permute',
      label: 'Alternatives',
      phase: 'completeness',
      increment: 10,
      condition: state.opts.passes.permute && (state.opts.depth === 'deep' || state.opts.depth === 'obsessive'),
      conditionalSkip: (s) => {
        const hasCritical = s.findings.some((f) => f.severity === 'critical' || f.severity === 'major');
        return hasCritical ? null : 'No critical or major findings to alternativize';
      },
      run: () => {
        const critical = toFindingIndex(state.findings.filter((f) => f.severity === 'critical' || f.severity === 'major'));
        return runFocusedPass(
          deps,
          state.opts.lang,
          'permute',
          () =>
            buildPermutePrompt({
              ctx: state.ctx,
              depth: state.opts.depth,
              // criticalFindings already anchor the discussion to specific
              // file:line spans; full file context is wasted here.
              diff: state.rawDiff,
              criticalFindings: critical,
              lang: state.opts.lang,
            }),
          'permute',
        );
      },
    },
  ];
}
