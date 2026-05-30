import { ReasoningDepth } from '../../types';
import { PassName } from '../events/events';
import { CliEffort } from '../../claude/cliClient';

/**
 * Per-pass `--effort` mapping for the Claude CLI (Opus reasoning dial).
 *
 * Honest framing: --effort moves THINKING/OUTPUT tokens, not the cache_creation
 * input bucket that dominates this product's cost — so it is a LATENCY + QUALITY
 * lever, not a token-cost saver.
 *
 * LOWER-ONLY policy (calibrated against a real A/B on 2026-05-28):
 *   The first map also RAISED the analytical passes (specialists → 'high',
 *   critique → 'xhigh') at depth=deep. The live run showed that BACKFIRED — the
 *   model's default effort at deep is already high-ish, so forcing 'high' made
 *   the specialists markedly MORE verbose and slower (accessibility +120% output
 *   / +101% wall-clock, security +50% output) with no extra findings, erasing
 *   the discovery-pass savings (net cost was a wash).
 *
 *   Conversely, LOWERING the mechanical passes was a clean win: structural at
 *   'low' cut its cost ~57% and ~28s; explore at 'medium' cut ~53s — with the
 *   changeMap scoping unchanged.
 *
 *   So we only ever LOWER effort, and only on the passes that are extraction /
 *   formatting (no reasoning to lose): structural, explore, summary. Every
 *   analytical pass (the four specialists, gaps, permute, critique) returns
 *   undefined → no --effort flag → the model's own default, i.e. unchanged from
 *   today. That keeps quality identical while reclaiming the discovery latency.
 *
 * Wired opt-in via claudeReviewer.effortByPass (default OFF). When the callback
 * is absent the orchestrator pushes no --effort flag at all.
 */
export function effortForPass(depth: ReasoningDepth, pass: PassName): CliEffort | undefined {
  switch (pass) {
    case 'structural':
    case 'summary':
      // Pure file-discovery / serialization — deep reasoning buys nothing.
      return 'low';
    case 'explore':
      // The wall-clock sink (emits the changeMap + first findings). Lowering it
      // reclaimed ~53s with the changeMap scoping intact. Floor at medium for
      // balanced/deep/obsessive (the changeMap scopes every downstream
      // specialist); let depth=fast take it all the way down.
      return depth === 'fast' ? 'low' : 'medium';
    default:
      // security / performance / accessibility / tests / gaps / permute /
      // critique → model default. Raising these proved to be a net loss; we
      // leave them untouched so quality matches today's behavior exactly.
      // context / diff / consolidation make no CLI call.
      return undefined;
  }
}
