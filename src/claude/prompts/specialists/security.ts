import { ChangeMapEntry, DiffFile, FindingIndexEntry, ProjectContext, ReasoningDepth } from '../../../types';
import { Lang } from '../../../i18n';
import { FindingLedger } from '../../../core/orchestrator/ledger';
import { buildSystemPreamble, isCacheFriendly } from '../system';
import { JSON_CONTRACT_FINDINGS_ONLY, antiDuplicationBlock, changeMapBlock } from '../shared';


// ─── PHASE B — SPECIALISTS ────────────────────────────────────────────

export function buildSecurityPrompt(args: {
  ctx: ProjectContext;
  depth: ReasoningDepth;
  diff: string;
  changeMap: ChangeMapEntry[];
  /**
   * Prior findings to avoid duplicating. Pass a FindingLedger () so the
   * model gets stable shortIds and the antiDuplicationBlock renders grouped
   * by file. The FindingIndexEntry[] form is the legacy fallback kept for
   * snapshot/resume compatibility — it falls back to the "Related:" prefix.
   */
  priorFindings: FindingIndexEntry[] | FindingLedger;
  /**
   * Robustness for large reviews: when provided AND ledger > 30 entries, the ledger
   * rendering is filtered to this file set so the specialist sees a
   * focused view of "prior findings on the files I'm actually looking at".
   */
  priorFindingsScope?: Set<string>;
  lang: Lang;
}): string {
  return [
    buildSystemPreamble(args.ctx, args.depth, args.lang),
    '',
    '--- PHASE B — SECURITY PASS ---',
    'Audit ONLY for security concerns: injection (SQL, command, prompt), XSS, SSRF, path traversal, broken auth/authz, secret leakage, unsafe deserialization, weak crypto, missing input validation at trust boundaries, supply-chain risk in new dependencies, race conditions with security impact, insecure defaults.',
    'Focus on files where kind ∈ {new-feature, config, deps, migration} or blastRadius ∈ {module, cross-cutting}. You can skim/skip docs/style/test files unless they reveal a credential.',
    '',
    'SECURITY IS YOUR LENS — NOT A SKIPPABLE PASS.',
    'Even when an earlier pass already named a vulnerability ("SQL injection in /todos?q="), your job is to ADD the security-specialist angle to it: exploitability detail, attack chain, blast radius, fix priority. Use extendsFinding to link your annotated finding to the original. Returning findings: [] is correct only when the diff has zero security surface AND the ledger has zero prior findings you could enrich.',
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

