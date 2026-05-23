import { ProjectContext, ReasoningDepth } from '../../../types';
import { Lang } from '../../../i18n';
import { buildSystemPreamble } from '../system';

export function buildCritiquePrompt(args: {
  ctx: ProjectContext;
  depth: ReasoningDepth;
  /**
   * Prior findings serialized as JSON, each tagged with a SHORT id ('f1', 'f2',
   * …). The id field is the key critique must echo back in its decisions array
   * — keep it stable and short so the model doesn't drop or mangle it.
   */
  priorFindingsJson: string;
  diff: string;
  /**
   * when true, the `diff` field above contains only hunks ±20 lines
   * around finding locations rather than the full enriched diff. The
   * prompt explains this to the model so it knows to lower confidence
   * (rather than guess) when verifying evidence outside the visible
   * hunks. Defaults to false for backward-compat.
   */
  focusedDiff?: boolean;
  /**
   * when true, critique is asked to also emit a summary object
   * describing the FINAL review (post-critique state). The orchestrator
   * uses this in place of running a separate summary pass, saving one
   * CLI call and ~30% prompt tokens (no need to re-stringify findings).
   * When critique omits the summary, the orchestrator falls back to the
   * dedicated summary pass.
   */
  embedSummary?: boolean;
  /**
   * when true, critique is asked to ALSO surface gaps (missing
   * tests, docs, migrations, env vars, etc.) AND alternatives for
   * critical/major findings. The orchestrator then skips the dedicated
   * gaps + permute passes. Only honored when depth ∈ deep/obsessive —
   * fast/balanced reviews don't have enough budget for the extra work
   * inside one critique call.
   */
  embedGaps?: boolean;
  embedAlternatives?: boolean;
  /**
   * when embedGaps is on, supply the pre-filtered checklist text
   * that gaps would use (already conditional on active specialists per
   * ). When omitted, critique gets a sentence telling it to think
   * about gaps generally — coarser signal but safer than nothing.
   */
  gapsChecklist?: string;
  lang: Lang;
}): string {
  return [
    buildSystemPreamble(args.ctx, args.depth, args.lang),
    '',
    '--- PHASE E — SELF-CRITIQUE ---',
    'Below are the consolidated findings from all earlier phases, each tagged with a SHORT id (f1, f2, …). Your job is to harden this list before it reaches the author.',
    '',
    'For EACH prior finding, emit ONE decision object in `decisions[]`, keyed by its id:',
    '  { "id": "f3", "action": "keep" }',
    '  { "id": "f5", "action": "revise", "reason": "...", "revised": { ...full finding shape, see below... } }',
    '  { "id": "f7", "action": "drop",   "reason": "..." }',
    '  { "id": "f9", "action": "merge",  "reason": "...", "mergeIntoId": "f3" }',
    '',
    'Action semantics:',
    '  KEEP   — load-bearing, evidence is strong, severity matches impact. No other fields needed.',
    '  REVISE — refine the wording, severity, or fix; the underlying point stands. `revised` MUST contain the full new finding object (same shape as a normal finding, see the contract). `reason` explains briefly what you changed and why.',
    '  DROP   — not actually a problem, or so weak it would waste the reader\'s time. `reason` explains why this is not load-bearing.',
    '  MERGE  — two findings describe the same symptom from different angles; combine them into the survivor referenced by `mergeIntoId`. `reason` explains the overlap.',
    '',
    'DROP rules (be ruthless — author trust is the scarce resource):',
    '  - DROP if confidence="low" AND severity ∈ {minor, nit}.',
    '  - DROP if the finding is "consider X" without concrete evidence of an actual problem in this diff.',
    '  - DROP if it only restates a coding-style preference a formatter/linter would catch.',
    '  - DROP if the evidence quote does not actually demonstrate the claimed problem.',
    '  - DROP if it speculates about behaviour in code that is not in the diff or in the loaded context.',
    '',
    'MERGE rules:',
    '  - If two findings target the same file:line ± 3 and the same root cause, merge the weaker one INTO the stronger one. Keep the higher severity and the strongest evidence on the survivor.',
    '  - Preserve "Related:" relationships — if a related finding stands on its own, KEEP it as a separate finding with the prefix; do not merge it into its parent.',
    '  - `mergeIntoId` must reference another finding\'s id from the prior set (or a new finding\'s id you create — see below).',
    '',
    'NEW findings (additive — separate from decisions[]):',
    '  - Look especially for hidden assumptions, edge cases (empty/null/huge/concurrent/malformed), subtle correctness bugs, and inconsistencies with project conventions.',
    '  - Emit them in the top-level `findings[]` array (same shape as any specialist pass).',
    '  - If you want a new finding to be the merge survivor for some prior finding, give it a temporary id ("nf1", "nf2", …) on the finding object and reference that id in the prior\'s `mergeIntoId`.',
    '',
    'HARD RULES:',
    '  - EVERY prior id must appear EXACTLY ONCE in `decisions[]`. Missing ids are treated as "drop" with reason="critique omitted decision" (you don\'t want that — emit explicitly).',
    '  - Do NOT echo prior findings into `findings[]`. `findings[]` is ONLY for genuinely new ones critique discovered.',
    '  - mergeIntoId must point to a real id (either another prior id, or a "nfN" id of a new finding you also emit).',
    '',
    '--- PRIOR FINDINGS (JSON, each tagged with an `id` like "f1") ---',
    args.priorFindingsJson,
    '',
    args.focusedDiff
      ? '--- FOCUSED DIFF (hunks ±20 lines around finding locations) ---'
      : '--- DIFF ---',
    args.focusedDiff
      ? 'The full project diff is large; this view contains only the regions where findings were anchored, padded by 20 lines on each side. Use this to verify each finding\'s evidence against actual code. If you need to verify code OUTSIDE these hunks, lower confidence to "low" or DROP the finding rather than guess.'
      : '',
    args.diff,
    '',
    ...(args.embedGaps ? [
      '--- ALSO HUNT FOR GAPS (what is MISSING) ---',
      'Beyond filtering the prior findings, look for things the author probably should have touched but did not. Anything you flag here goes into the top-level findings[] array with category "other" (or "tests"/"docs"/"api-contract"/"data-integrity"/"architecture"/"accessibility" when a more specific fit applies).',
      ...(args.gapsChecklist ? [
        'Checklist (specialists\' domains were filtered out — emit only gaps the specialists wouldn\'t catch):',
        args.gapsChecklist,
      ] : [
        'Consider: docs, migrations, env vars, deps, telemetry, cleanup of deleted code, renames that missed callers, async work without timeouts. Skip anything a dedicated specialist would catch.',
      ]),
      'For each gap, anchor to the most relevant changed file + line and lower confidence to "low" if you cannot anchor precisely.',
      '',
    ] : []),
    ...(args.embedAlternatives ? [
      '--- ALSO PROPOSE ALTERNATIVES FOR CRITICAL/MAJOR FINDINGS ---',
      'For every finding you KEEP or REVISE at severity critical or major, populate its alternativesConsidered array with at least one alternative implementation, weighing trade-offs honestly. If the current approach is the best trade-off given constraints, say so as a separate praise finding explaining why other options are worse.',
      'Do NOT alternativize minor/nit findings — they are not worth the prose.',
      '',
    ] : []),
    ...(args.embedSummary ? [
      'ALSO emit a `summary` object capturing the FINAL review (after your decisions are applied). Base it on the surviving findings (kept + revised + your new findings), NOT on the prior set. This summary replaces the dedicated summary pass that would otherwise run after you.',
    ] : []),
    'Return ONLY a single JSON object matching this shape (no prose, no fences):',
    '',
    'interface CritiqueOutput {',
    '  decisions: Array<',
    '    | { id: string; action: "keep" }',
    '    | { id: string; action: "drop"; reason: string }',
    '    | { id: string; action: "merge"; reason: string; mergeIntoId: string }',
    '    | { id: string; action: "revise"; reason: string; revised: Finding }',
    '  >;',
    '  findings: Finding[];                // additive — new findings only',
    args.embedSummary
      ? '  summary: ReviewSummary;             // REQUIRED — see shape below'
      : '  summary?: ReviewSummary;            // optional, ignored if absent',
    '}',
    '',
    ...(args.embedSummary ? [
      'A ReviewSummary has this shape:',
      '  { overallVerdict: "block" | "needs-changes" | "approve-with-comments" | "approve" | "praise";',
      '    executiveSummary: string;   // 3-6 sentences, what the branch does and the big picture',
      '    topConcerns: string[];      // 0-8 short bullets of what a senior would say first',
      '    strengths: string[];        // 0-5 short bullets, things genuinely well done',
      '    riskScore: number;          // 0-100, higher = riskier to merge',
      '  }',
      '',
    ] : []),
    '',
    'A Finding has the same shape as in the standard contract:',
    '  { id?: string;                    // OPTIONAL for new findings; use "nf1", "nf2", … if referenced by a merge',
    '    file: string;',
    '    startLine: number; endLine: number;',
    '    severity: "critical" | "major" | "minor" | "nit" | "praise";',
    '    category: "bug" | "security" | "performance" | "correctness" | "maintainability"',
    '             | "readability" | "tests" | "docs" | "style" | "architecture"',
    '             | "accessibility" | "concurrency" | "data-integrity" | "api-contract" | "other";',
    '    title: string; description: string; reasoning: string;',
    '    questionsRaised: string[]; alternativesConsidered: string[]; evidence: string[];',
    '    confidence: "high" | "medium" | "low";',
    '    relatedFiles: string[];',
    '    suggestedFix?: { description: string; oldString: string; newString: string; contextBefore?: string; contextAfter?: string; confidence: "high"|"medium"|"low" };',
    '  }',
    '',
    'File paths and line numbers MUST be real and verifiable in the diff. Never invent code not in the diff or context.',
  ].join('\n');
}
