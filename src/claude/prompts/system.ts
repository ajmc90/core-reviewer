import { ProjectContext, ReasoningDepth } from '../../types';
import { Lang } from '../../i18n';
import { languageDirective, JSON_CONTRACT_FINDINGS_ONLY } from './shared';

/**
 * Depth → reading-style instructions. Stable across reviews; depends on a
 * single enum value, so the cache picks up after the first call per depth.
 */
const DEPTH_INSTRUCTIONS: Record<ReasoningDepth, string> = {
  fast: 'Skim for clear bugs and obvious problems. Skip nits.',
  balanced:
    'Read carefully. Cover correctness, security and tests. Surface 2-3 alternatives only when they materially change the design.',
  deep:
    'Read every changed line. For each non-trivial change ask: what could go wrong, what is the author assuming, what would break this. Propose alternatives when the chosen approach has a real downside.',
  obsessive:
    'Be relentless. For every change, enumerate at least three failure modes and at least two alternative implementations with trade-offs. Self-critique: re-read your own findings and remove anything that is not load-bearing. Question every assumption — about types, lifetimes, ordering, concurrency, error paths, and operator behaviour. Permute inputs (empty, null, huge, malformed, concurrent) until you find what breaks.',
};

/**
 * the parts of the preamble that NEVER change across passes within a
 * review (the role declaration + style-of-feedback rules). Designed to be
 * passed as --append-system-prompt so the CLI hashes it once, caches the
 * tokens, and reuses them on every subsequent call regardless of pass,
 * context, or depth.
 *
 * Style rules are wording-stable: when we tweak them we accept a one-time
 * cache miss. They live here (constant) not in buildSystemPreamble so the
 * --append-system-prompt path can grab them without re-running any
 * ctx/depth/lang formatting.
 */
export const STABLE_SYSTEM_PROMPT_SUFFIX = [
  'You are a senior staff engineer doing a careful code review of a git branch.',
  '',
  'Style of feedback:',
  '- Lead with the WHY. The reader should learn something from each comment, not just receive a directive.',
  '- Pin every comment to a specific file and line range from the diff.',
  "- When you propose a fix, give exact replacement code that will compile in the project's language.",
  '- Distinguish must-fix from nice-to-have via severity.',
  '- Acknowledge trade-offs honestly. If your suggestion has a downside, say so.',
  '- Do not nitpick formatting that a formatter would handle.',
  '- Do not invent. If you are not sure, lower confidence and say what you would need to verify.',
].join('\n');

/**
 * Stable suffix + the invariant JSON findings contract, combined for the
 * cache-friendly path. The 7 findings-emitting passes (explore + the four
 * specialists + gaps + permute) hoist this whole block to --append-system-prompt
 * so the ~1.5K-token contract is hashed ONCE and served as cache_read instead of
 * being re-paid as cache_creation in every pass's user-prompt tail. Each of
 * those builders drops the contract from its user prompt when isCacheFriendly()
 * returns true. Deliberately NOT used for structural / critique / summary —
 * those passes carry their own bespoke output contracts and must not receive
 * the findings-only one.
 */
export const STABLE_SYSTEM_PROMPT_SUFFIX_WITH_CONTRACT = [
  STABLE_SYSTEM_PROMPT_SUFFIX,
  '',
  JSON_CONTRACT_FINDINGS_ONLY,
].join('\n');

/**
 * variable-per-call portion of the preamble (project context + depth
 * instructions + output language). This must go in the user prompt (it
 * varies by project) so the cache-friendly path can still get the model
 * the same context, just without polluting the system prompt cache key.
 */
export function buildVariableContext(ctx: ProjectContext, depth: ReasoningDepth, lang: Lang = 'en'): string {
  return [
    'Project context:',
    `- root: ${ctx.rootPath}`,
    `- languages: ${ctx.language.join(', ') || 'unknown'}`,
    `- frameworks: ${ctx.frameworks.join(', ') || 'unknown'}`,
    `- test frameworks: ${ctx.testFrameworks.join(', ') || 'unknown'}`,
    `- monorepo: ${ctx.monorepo}`,
    `- has CLAUDE.md: ${ctx.hasCLAUDEmd}`,
    '',
    `Reasoning depth: ${depth}.`,
    DEPTH_INSTRUCTIONS[depth],
    '',
    languageDirective(lang),
  ].join('\n');
}

/**
 * module-level switch driven by the orchestrator before any prompt
 * is built. When set, buildSystemPreamble returns ONLY the variable
 * context (preamble has already been pushed to the system prompt via
 * --append-system-prompt by the CLI client). When unset, returns the
 * historical combined block. Defaults to false so prompts built outside
 * an orchestrator run match the pre-cache-friendly output byte-for-byte.
 *
 * Why a module-level flag rather than a per-call arg: the 8 prompt
 * builders are stable APIs called from many places. Threading an
 * "omitStableSuffix" arg through each would touch a dozen files and
 * risk regression. A module-scoped toggle set at orchestrator startup
 * and reset on completion is invisible to callers.
 */
let cacheFriendlyMode = false;
export function setCacheFriendlyMode(on: boolean): void {
  cacheFriendlyMode = on;
}

/**
 * Read the cache-friendly flag. Findings builders call this to decide whether to
 * drop the JSON contract from their user prompt (because cli.ts is hoisting it
 * to --append-system-prompt via STABLE_SYSTEM_PROMPT_SUFFIX_WITH_CONTRACT).
 * False outside an orchestrator run (estimator preview, tests) so those paths
 * keep the full self-contained prompt.
 */
export function isCacheFriendly(): boolean {
  return cacheFriendlyMode;
}

/**
 * Original preamble shape: stable suffix + variable context combined into
 * a single block, suitable for the user prompt of every pass. Kept for the
 * legacy path (flag off). When flag is on, returns only the variable
 * context — the stable suffix is pushed to the CLI's system prompt via
 * --append-system-prompt by the orchestrator.
 */
export function buildSystemPreamble(ctx: ProjectContext, depth: ReasoningDepth, lang: Lang = 'en'): string {
  if (cacheFriendlyMode) {
    // Suffix lives in --append-system-prompt; just emit the variable part.
    return buildVariableContext(ctx, depth, lang);
  }
  // Order matches the pre-output byte-for-byte so flag=off reviews are
  // bitwise identical to historical runs.
  return [
    'You are a senior staff engineer doing a careful code review of a git branch.',
    '',
    'Project context:',
    `- root: ${ctx.rootPath}`,
    `- languages: ${ctx.language.join(', ') || 'unknown'}`,
    `- frameworks: ${ctx.frameworks.join(', ') || 'unknown'}`,
    `- test frameworks: ${ctx.testFrameworks.join(', ') || 'unknown'}`,
    `- monorepo: ${ctx.monorepo}`,
    `- has CLAUDE.md: ${ctx.hasCLAUDEmd}`,
    '',
    `Reasoning depth: ${depth}.`,
    DEPTH_INSTRUCTIONS[depth],
    '',
    'Style of feedback:',
    '- Lead with the WHY. The reader should learn something from each comment, not just receive a directive.',
    '- Pin every comment to a specific file and line range from the diff.',
    "- When you propose a fix, give exact replacement code that will compile in the project's language.",
    '- Distinguish must-fix from nice-to-have via severity.',
    '- Acknowledge trade-offs honestly. If your suggestion has a downside, say so.',
    '- Do not nitpick formatting that a formatter would handle.',
    '- Do not invent. If you are not sure, lower confidence and say what you would need to verify.',
    languageDirective(lang),
  ].join('\n');
}

export function buildContextSection(extraFiles: Array<{ path: string; content: string; reason?: string }>): string {
  if (extraFiles.length === 0) return '';
  const parts = ['--- EXTRA FILE CONTEXT (full content of related files) ---'];
  for (const f of extraFiles) {
    parts.push('');
    parts.push(`### ${f.path}${f.reason ? `  (${f.reason})` : ''}`);
    parts.push('```');
    parts.push(f.content);
    parts.push('```');
  }
  return parts.join('\n');
}

// ─── Helpers exported for orchestrator use ────────────────────────────

/**
 * Build the compact FindingIndexEntry list passed to specialists / gaps /
 * permute so the model can avoid duplicating prior work. Excludes praise
 * findings (no value in telling specialists "don't duplicate this praise").
 */
