import { ChangeMapEntry, DiffFile, FindingIndexEntry, ProjectContext, ReasoningDepth } from '../../../types';
import { Lang } from '../../../i18n';
import { FindingLedger } from '../../../core/orchestrator/ledger';
import { buildSystemPreamble, isCacheFriendly } from '../system';
import { JSON_CONTRACT_FINDINGS_ONLY, antiDuplicationBlock, changeMapBlock } from '../shared';
import { buildGapsChecklist, describeExcludedDomains, GapsChecklistOpts } from './gaps-checklist';

/** Default checklist (every item active) — used when callers don't pass enabledSpecialists. */
const DEFAULT_CHECKLIST_OPTS: GapsChecklistOpts = {
  excludeSecurity: false,
  excludeAccessibility: false,
  excludeTests: false,
  excludePerformance: false,
};

export function buildGapsPrompt(args: {
  ctx: ProjectContext;
  depth: ReasoningDepth;
  diff: string;
  conventions: string;
  changedFiles: DiffFile[];
  changeMap: ChangeMapEntry[];
  /** Ledger () or legacy FindingIndexEntry[] — see buildSecurityPrompt. */
  priorFindings: FindingIndexEntry[] | FindingLedger;
  /**
   * when provided, the checklist drops items whose domain is covered
   * by an active specialist (e.g. with security on, "Auth/permissions
   * enforced?" disappears). Reduces duplicate findings from gaps vs the
   * specialist that owns the domain. Omit (or pass DEFAULT_CHECKLIST_OPTS)
   * for the full original checklist.
   */
  enabledSpecialists?: GapsChecklistOpts;
  lang: Lang;
}): string {
  const fileSummary = args.changedFiles
    .slice(0, 60)
    .map((f) => `${f.status[0].toUpperCase()} ${f.path}`)
    .join('\n');
  const checklistOpts = args.enabledSpecialists ?? DEFAULT_CHECKLIST_OPTS;
  const checklist = buildGapsChecklist(checklistOpts);
  const exclusionNote = describeExcludedDomains(checklistOpts);
  return [
    buildSystemPreamble(args.ctx, args.depth, args.lang),
    '',
    '--- PHASE D — GAPS (what is MISSING) ---',
    'Audit ONLY for what is MISSING — things the author probably should have touched but did not. This is the "complete the picture" lens.',
    '',
    'You will see prior findings below. Your job is to find what is missing BEYOND those — do not re-report a missing test/doc/migration that another pass already flagged. Anything you emit here should be net-new.',
    '',
    ...(exclusionNote ? [exclusionNote, ''] : []),
    'For every meaningful change, ask:',
    checklist,
    '',
    'Lean on project context: if the project clearly has tests but the diff has no tests, that is a gap. If CLAUDE.md mentions a pattern that this change ignores, that is a gap.',
    '',
    changeMapBlock(args.changeMap),
    antiDuplicationBlock(args.priorFindings),
    '--- DIFF FILE SUMMARY ---',
    fileSummary,
    '',
    '--- PROJECT CONVENTIONS ---',
    args.conventions || '(none provided)',
    '',
    '--- DIFF ---',
    args.diff,
    '',
    'For each gap, produce a finding anchored to the most relevant changed file + line (the place where the missing piece SHOULD have been added or referenced). If you cannot anchor precisely, anchor to line 1 of the file most central to the change and lower confidence to "low".',
    'Use category "other" unless one of these fits better: "tests", "docs", "api-contract", "data-integrity", "architecture", "accessibility".',
    'If nothing is genuinely missing beyond what prior passes caught, return findings: [].',
    '',
    ...(isCacheFriendly() ? [] : [JSON_CONTRACT_FINDINGS_ONLY]),
  ]
    .filter(Boolean)
    .join('\n');
}

