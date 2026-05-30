import { ChangeMapEntry, DiffFile, FindingIndexEntry, ProjectContext, ReasoningDepth } from '../../../types';
import { Lang } from '../../../i18n';
import { FindingLedger } from '../../../core/orchestrator/ledger';
import { buildSystemPreamble, isCacheFriendly } from '../system';
import { JSON_CONTRACT_FINDINGS_ONLY, antiDuplicationBlock, changeMapBlock } from '../shared';

export function buildTestsPrompt(args: {
  ctx: ProjectContext;
  depth: ReasoningDepth;
  diff: string;
  changeMap: ChangeMapEntry[];
  /** Ledger () or legacy FindingIndexEntry[] — see buildSecurityPrompt. */
  priorFindings: FindingIndexEntry[] | FindingLedger;
  /** Filters the ledger render to these files when >30 entries. */
  priorFindingsScope?: Set<string>;
  lang: Lang;
}): string {
  return [
    buildSystemPreamble(args.ctx, args.depth, args.lang),
    '',
    '--- PHASE B — TESTS PASS ---',
    'Audit ONLY for test coverage and quality: missing tests for new logic, tests that assert on implementation details, tests that would still pass if the code under test were deleted, flaky patterns (sleeps, real time, real network), missing edge cases, fixtures that hide bugs.',
    'Anchor findings to the file that SHOULD have a test (the source file), not to a hypothetical test file that does not exist.',
    '',
    'TESTING IS YOUR LENS — NOT A SKIPPABLE PASS.',
    'The ledger above is full of bugs/security/perf findings from earlier passes. EACH of those is a candidate for a test-coverage finding from YOUR angle:',
    '  - A bug finding ("infinite refetch loop") → tests-side finding "No render-count test would catch the refetch regression"',
    '  - A security finding ("SQL injection in /todos?q=") → tests-side finding "No request test pins parameterized query for ?q=, SQLi slipped past CI"',
    '  - An IDOR finding ("PATCH no longer scopes by user_id") → tests-side finding "No cross-user IDOR test on PATCH /todos/:id"',
    'Use extendsFinding to link your test-coverage finding to the prior bug it would have caught. That is the EXPECTED pattern — not a workaround.',
    'Returning findings: [] is correct ONLY when the diff has no logic worth testing AND no prior findings would have been caught by a test you can name. In practice that almost never happens on a code change.',
    '',
    changeMapBlock(args.changeMap),
    antiDuplicationBlock(args.priorFindings, undefined, args.priorFindingsScope),
    '--- DIFF ---',
    args.diff,
    '',
    ...(isCacheFriendly() ? [] : [JSON_CONTRACT_FINDINGS_ONLY]),
  ]
    .filter(Boolean)
    .join('\n');
}

// ─── PHASE D — COMPLETENESS & ALTERNATIVES ────────────────────────────

