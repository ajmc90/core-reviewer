import { ChangeMapEntry, DiffFile, FindingIndexEntry, ProjectContext, ReasoningDepth } from '../../../types';
import { Lang } from '../../../i18n';
import { FindingLedger } from '../../../core/orchestrator/ledger';
import { buildSystemPreamble, isCacheFriendly } from '../system';
import { JSON_CONTRACT_FINDINGS_ONLY, antiDuplicationBlock, changeMapBlock } from '../shared';

export function buildPerformancePrompt(args: {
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
    '--- PHASE B — PERFORMANCE PASS ---',
    'Audit ONLY for performance concerns: hot-loop inefficiencies, N+1 queries, repeated work, unnecessary allocations, blocking I/O on hot paths, missing indexes, cache-busting patterns, accidental quadratic behaviour, large synchronous work in async contexts.',
    'Be honest about whether the perf concern is real for THIS code path (estimate frequency / data size). Files marked kind=docs/style/test are usually not worth flagging unless the cost is obvious.',
    '',
    'PERFORMANCE IS YOUR LENS — NOT A SKIPPABLE PASS.',
    'A bug ("infinite refetch loop") in the ledger is also a perf catastrophe (unbounded XHR + main-thread thrash); extend the prior finding with the cost analysis. A `LIKE %q%` query flagged for SQLi is also unindexed → full-scan; extend with the perf angle. Use extendsFinding to link your perf-angle finding to the prior root cause. Returning findings: [] only makes sense for diffs that touch nothing on a hot path AND have no prior findings worth a cost analysis.',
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

