import { Finding, PartialReviewState, ReviewSummary } from '../../../types';
import { buildCritiquePrompt } from '../../../claude/prompts';
import { OrchestratorDeps } from '../types';
import { stripFindingForCritique } from '../helpers';
import { runCli } from '../cli';
import { parseCritiqueOutput, normalizeCritiqueFinding } from '../../../claude/critiqueParser';
import { PassName } from '../../events';
import { PassMetrics, metricsFromCliResult } from '../metrics';
import { FindingLedger } from '../ledger';
import { buildGapsChecklist } from '../../../claude/prompts/specialists/gaps-checklist';

/**
 * Critique result: the full updated finding set, ready to replace state.findings.
 * Includes kept findings (untouched), revised findings (mutated in place with
 * originalFinding snapshot), dropped/merged findings (carried so the UI can
 * surface them under the "Revised" chip), and new findings critique discovered.
 *
 * The orchestrator returns this whole array so the panel's mirror stays in
 * lockstep — the decision metadata on each finding is what tells the UI which
 * variant to render.
 */
export interface CritiqueResult {
  findings: Finding[];
  counts: { kept: number; revised: number; dropped: number; merged: number; newFindings: number };
  /**
   * if the model was asked to also emit a summary (deps.embedSummaryInCritique
   * + state.opts.passes.critique), and it did, this carries it. The orchestrator
   * skips the dedicated summary pass when this is present.
   */
  summary?: ReviewSummary;
  metrics: PassMetrics;
}

/**
 * Build a critique-specific diff that contains only the hunks of the
 * files referenced by findings, padded ±20 lines. Critique needs to verify
 * each finding's evidence against the actual code; it does NOT need to
 * re-read every changed file. For small diffs (≤12KB) the indirection
 * costs more than it saves, so we return rawDiff unchanged.
 *
 * The implementation does line-window extraction rather than re-running git
 * diff: we already have the parsed per-file hunks on state.changedFiles
 * and the rawDiff text. Re-emitting that as unified-diff per file keeps
 * the format identical to what other passes see; critique just sees fewer
 * hunks.
 */
const FOCUSED_DIFF_BYPASS_THRESHOLD = 12000;
const FOCUSED_DIFF_PAD_LINES = 20;

export function buildFocusedDiffForCritique(state: PartialReviewState): string {
  if (state.rawDiff.length <= FOCUSED_DIFF_BYPASS_THRESHOLD) return state.rawDiff;
  if (state.findings.length === 0) return state.rawDiff;

  // file → array of [startLine, endLine] padded windows we want from that file
  const targets = new Map<string, Array<[number, number]>>();
  for (const f of state.findings) {
    const arr = targets.get(f.file) ?? [];
    arr.push([
      Math.max(1, f.range.startLine - FOCUSED_DIFF_PAD_LINES),
      f.range.endLine + FOCUSED_DIFF_PAD_LINES,
    ]);
    targets.set(f.file, arr);
  }
  // Merge overlapping windows per file
  for (const [file, ranges] of targets) {
    ranges.sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [];
    for (const r of ranges) {
      const last = merged[merged.length - 1];
      if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
      else merged.push([r[0], r[1]]);
    }
    targets.set(file, merged);
  }

  // Re-emit the per-file diff using state.changedFiles (already parsed) so we
  // pick exactly the hunks that overlap any target window.
  const out: string[] = [];
  let included = 0;
  let omitted = 0;
  for (const cf of state.changedFiles) {
    const windows = targets.get(cf.path);
    if (!windows) {
      omitted++;
      continue;
    }
    const matching = cf.hunks.filter((h) => {
      const hStart = h.newStart;
      const hEnd = h.newStart + Math.max(h.newLines - 1, 0);
      return windows.some(([ws, we]) => hStart <= we && hEnd >= ws);
    });
    if (matching.length === 0) {
      omitted++;
      continue;
    }
    included++;
    out.push(`diff --git a/${cf.path} b/${cf.path}`);
    out.push(`--- a/${cf.path}`);
    out.push(`+++ b/${cf.path}`);
    for (const h of matching) {
      out.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@ ${h.header}`);
      for (const line of h.lines) out.push(line);
    }
  }
  if (out.length === 0) {
    // Fallback: pathological case where no hunks matched windows. Better to
    // ship rawDiff than nothing — critique can't verify evidence against an
    // empty diff.
    return state.rawDiff;
  }
  // Append a footer the prompt can reference when it skips out-of-window files.
  if (omitted > 0) {
    out.push('');
    out.push(`(${omitted} additional changed file(s) omitted: no findings anchored to them.)`);
  }
  return out.join('\n');
}

/**
 * Run critique and apply per-finding decisions.
 *
 * Why short ids: the parser receives back `{ id: "f3", action: "drop", ... }`
 * objects from the LLM. Real finding ids look like `1715789000000-7-9xZkL2` —
 * too long for the model to keep stable across a long response. We rewrite to
 * `f1, f2, …` for the prompt, map back to real ids after parsing.
 */
export async function runCritiquePass(
  deps: OrchestratorDeps,
  state: PartialReviewState,
  passKey: PassName = 'critique',
): Promise<CritiqueResult> {
  const { log, events } = deps;
  const lang = state.opts.lang;

  // ── 1. Tag prior findings with short ids for the prompt ─────────
  // +prefer ledger shortIds so they match what specialists saw;
  // this keeps "extendsFinding": "f3" stable end-to-end. Falls back to
  // index-based ids when the ledger isn't populated (no findings yet, or
  // useFindingLedger flag is off — though by the time critique runs we
  // should always have entries if any specialist produced findings).
  const ledger = deps.ledger as FindingLedger | undefined;
  const shortToReal = new Map<string, string>();
  const realToShort = new Map<string, string>();
  // stripFindingForCritique drops 4-6 fields per finding (questions,
  // alternatives, relatedFiles, suggestedFix, translations). On reviews
  // with many suggestedFix-heavy findings this saves 20-40 KB per call —
  // bigger than the diff itself in some cases.
  const useFocusedDiff = deps.critiqueFocusedDiff === true;
  const prompted = state.findings.map((f, i) => {
    let short = ledger?.resolveShortId(f.id);
    if (!short) short = `f${i + 1}`;
    shortToReal.set(short, f.id);
    realToShort.set(f.id, short);
    // Always strip to the decision-relevant fields. Critique decides
    // keep/drop/merge/revise from file/range/severity/category/title/
    // description/reasoning/evidence/confidence; the dropped fields are dead
    // weight for that decision and a `revise` re-derives them via
    // normalizeCritiqueFinding (suggestedFix/relatedTo/translations/silence
    // metadata are re-attached from `prior` in the revise branch below).
    // Decoupled from critiqueFocusedDiff so the token win lands even when the
    // full enrichedDiff is sent (critiqueFocusedDiff=off).
    return { id: short, ...stripFindingForCritique(f) };
  });

  // ── 2. Call the CLI ─────────────────────────────────────────────
  // focused diff when enabled — hunks ±20 lines around findings.
  // Bypassed transparently when state.rawDiff is small (<12KB) since the
  // indirection would cost more than it saves.
  const critiqueDiff = useFocusedDiff
    ? buildFocusedDiffForCritique(state)
    : state.enrichedDiff;
  if (useFocusedDiff && critiqueDiff !== state.enrichedDiff) {
    const beforeKb = Math.round(state.enrichedDiff.length / 1024);
    const afterKb = Math.round(critiqueDiff.length / 1024);
    deps.log(`[critique] focused-diff: ${beforeKb}KB enrichedDiff → ${afterKb}KB focused (${Math.round((1 - critiqueDiff.length / state.enrichedDiff.length) * 100)}% reduction)`);
  }
  // embedding gaps/permute is gated by depth — fast/balanced
  // can't afford the extra reasoning load inside one critique call.
  const isDeep = state.opts.depth === 'deep' || state.opts.depth === 'obsessive';
  const embedGaps = isDeep && deps.embedGapsInCritique === true && state.opts.passes.gaps;
  const embedAlternatives = isDeep && deps.embedAlternativesInCritique === true && state.opts.passes.permute;

  //  + pre-render the conditional gaps checklist so embedded
  // gaps gets the same domain filtering as the standalone gaps pass.
  let gapsChecklist: string | undefined;
  if (embedGaps && deps.gapsConditionalChecklist === true) {
    gapsChecklist = buildGapsChecklist({
      excludeSecurity: state.opts.passes.security,
      excludeAccessibility: state.opts.passes.accessibility,
      excludeTests: state.opts.passes.tests,
      excludePerformance: state.opts.passes.performance,
    });
  }

  const prompt = buildCritiquePrompt({
    ctx: state.ctx,
    depth: state.opts.depth,
    priorFindingsJson: JSON.stringify(prompted),
    diff: critiqueDiff,
    focusedDiff: useFocusedDiff && critiqueDiff !== state.enrichedDiff,
    embedSummary: deps.embedSummaryInCritique === true,
    embedGaps,
    embedAlternatives,
    gapsChecklist,
    lang,
  });
  log(`[${passKey}] prompt = ${prompt.length} chars (${Math.round(prompt.length / 1024)} KB)`);
  const r = await runCli(deps, prompt, passKey);
  log(`[${passKey}] response = ${r.text.length} chars (${Math.round(r.text.length / 1024)} KB)`);
  const metrics = metricsFromCliResult(r, prompt.length);

  // ── 3. Parse ────────────────────────────────────────────────────
  const parsed = parseCritiqueOutput(r.text, r.structuredOutput);
  if (parsed.decisions.length === 0 && parsed.newFindings.length === 0 && r.text.length > 0) {
    const preview = r.text.trim().slice(0, 600).replace(/\s+/g, ' ');
    log(`[${passKey}] parsed 0 decisions and 0 new findings. Response preview: ${preview}${r.text.length > 600 ? '…' : ''}`);
    events?.emit({
      kind: 'log',
      level: 'warn',
      message: `[${passKey}] parsed nothing usable. First 200 chars: ${preview.slice(0, 200)}`,
      at: Date.now(),
    });
    // Defensive fallback: leave the prior findings alone rather than silently
    // wiping them.
    return {
      findings: state.findings.slice(),
      counts: { kept: state.findings.length, revised: 0, dropped: 0, merged: 0, newFindings: 0 },
      metrics,
    };
  }

  // ── 4. Build new findings (assign real ids; remember temp ids for merges) ─
  const newFindings: Finding[] = [];
  const tempToRealNew = new Map<string, string>();
  for (let i = 0; i < parsed.newFindings.length; i++) {
    const realId = makeRealId(i);
    const { finding, tempId } = normalizeCritiqueFinding(parsed.newFindings[i], realId, lang);
    if (!finding.file) continue;
    newFindings.push(finding);
    if (tempId) tempToRealNew.set(tempId, realId);
  }

  // ── 5. Resolve mergeIntoId: a short id ("f3") or a new-finding temp id ("nf1") ─
  const resolveMergeTarget = (target: string | undefined): string | undefined => {
    if (!target) return undefined;
    if (shortToReal.has(target)) return shortToReal.get(target);
    if (tempToRealNew.has(target)) return tempToRealNew.get(target);
    return undefined;
  };

  // ── 5b. Build a title lookup for humanizing reasons ──────────────
  // The prompt asks Claude to write reasons for humans, but the model often
  // still drops "f3 and f2 describe the same SQL injection" into the text
  // because it just emitted those ids one field above. Substitute every
  // occurrence with the corresponding finding title in guillemets so the
  // user reads prose, not internal scaffolding.
  const titleByShortId = new Map<string, string>();
  for (const [short, realId] of shortToReal) {
    const prior = state.findings.find((f) => f.id === realId);
    if (prior) titleByShortId.set(short, prior.title);
  }
  for (const [tempId, realId] of tempToRealNew) {
    const nf = newFindings.find((f) => f.id === realId);
    if (nf) titleByShortId.set(tempId, nf.title);
  }
  const humanizeReason = (reason: string | undefined): string => humanizeIds(reason || '', titleByShortId);

  // ── 6. Apply decisions to prior findings ─────────────────────────
  const decisionById = new Map(parsed.decisions.map((d) => [d.id, d]));
  const counts = { kept: 0, revised: 0, dropped: 0, merged: 0, newFindings: newFindings.length };
  // Track how many of the DROPPED findings were extensions of a prior finding
  // (declared via extendsFinding/relationship, or linked via relatedTo). The
  // anti-duplication contract deliberately tells specialists to EXTEND when in
  // doubt and lets critique cull the weak ones — so dropping extensions is the
  // system working as designed, not an anomaly. Used by the drop-rate
  // guardrail below to avoid false-positive alerts.
  let droppedExtensions = 0;
  const updated: Finding[] = [];
  for (const prior of state.findings) {
    const short = realToShort.get(prior.id);
    const d = short ? decisionById.get(short) : undefined;
    if (!d || d.action === 'keep') {
      counts.kept++;
      // Defensive: clear any stale critique decision from a previous run.
      const clean = { ...prior };
      delete clean.decision;
      delete clean.decisionReason;
      delete clean.mergedIntoId;
      delete clean.originalFinding;
      updated.push(clean);
      continue;
    }
    if (d.action === 'drop') {
      counts.dropped++;
      if (prior.extendsFinding || prior.relationship || prior.relatedTo) droppedExtensions++;
      updated.push({
        ...prior,
        decision: 'drop',
        decisionReason: humanizeReason(d.reason),
      });
      continue;
    }
    if (d.action === 'merge') {
      counts.merged++;
      const target = resolveMergeTarget(d.mergeIntoId);
      updated.push({
        ...prior,
        decision: 'merge',
        decisionReason: humanizeReason(d.reason),
        mergedIntoId: target,
      });
      continue;
    }
    if (d.action === 'revise' && d.revised) {
      counts.revised++;
      const snapshot = {
        severity: prior.severity,
        title: prior.title,
        description: prior.description,
        reasoning: prior.reasoning,
        category: prior.category,
        confidence: prior.confidence,
        pass: prior.pass,
      };
      // Apply the revised payload but keep the same id (so existing relatedTo
      // pointers and the panel's DOM data-id keys stay valid).
      const { finding: revised } = normalizeCritiqueFinding(d.revised, prior.id, lang);
      revised.decision = 'revise';
      revised.decisionReason = humanizeReason(d.reason);
      revised.originalFinding = snapshot;
      // Preserve fields the model wouldn't know about.
      if (prior.silencedFrom !== undefined) revised.silencedFrom = prior.silencedFrom;
      if (prior.silencedMode !== undefined) revised.silencedMode = prior.silencedMode;
      if (prior.silencedAt !== undefined) revised.silencedAt = prior.silencedAt;
      if (prior.dismissed) revised.dismissed = prior.dismissed;
      if (prior.relatedTo) revised.relatedTo = prior.relatedTo;
      if (prior.translations) revised.translations = prior.translations;
      if (prior.displayLang) revised.displayLang = prior.displayLang;
      updated.push(revised);
      continue;
    }
    // Unrecognised — fall back to keep.
    counts.kept++;
    updated.push(prior);
  }

  // ── 7. Append new findings ──────────────────────────────────────
  updated.push(...newFindings);

  // ── 8. drop-rate guardrail ────────────────────────────────
  // A high overall drop rate is NOT inherently a glitch. The anti-duplication
  // contract (prompts/shared.ts) deliberately tells specialists to EXTEND when
  // in doubt and relies on critique to cull the weak extensions — so dropping
  // many *extension* findings is the pipeline working as designed. The signal
  // actually worth a warning is critique dropping *standalone* (non-extension)
  // findings aggressively, which more often points at prompt confusion or a
  // truncated response. We split the two: an all-extension cull logs an
  // informational note (no panel alert — that was the false positive users
  // learned to ignore); a standalone-heavy drop still raises the critiqueAlert
  // so the Revised-tab audit + Restore affordance surfaces.
  const totalPrior = state.findings.length;
  if (totalPrior > 0 && counts.dropped / totalPrior > 0.6) {
    const pct = Math.round((counts.dropped / totalPrior) * 100);
    const droppedStandalone = counts.dropped - droppedExtensions;
    if (droppedStandalone === 0) {
      log(`[${passKey}] dropped ${counts.dropped}/${totalPrior} (${pct}%) — all were extensions culled by design; no standalone findings lost`);
      events?.emit({
        kind: 'log',
        level: 'info',
        message: `Critique merged or culled ${counts.dropped} duplicate/weak extension finding(s) by design — no standalone findings were lost. Open the "Revised" tab if you want to audit.`,
        at: Date.now(),
      });
    } else {
      const standalonePct = Math.round((droppedStandalone / totalPrior) * 100);
      log(`[${passKey}] high-drop-rate alert: dropped ${counts.dropped}/${totalPrior} (${pct}%) — ${droppedStandalone} standalone (${standalonePct}%), ${droppedExtensions} extension(s)`);
      events?.emit({
        kind: 'log',
        level: 'warn',
        message: `Critique dropped ${droppedStandalone} standalone finding(s)${droppedExtensions > 0 ? ` plus ${droppedExtensions} extension(s)` : ''} — ${pct}% of ${totalPrior}. Review the "Revised" tab and restore any standalone drops you disagree with.`,
        at: Date.now(),
      });
      events?.emit({
        kind: 'critiqueAlert',
        severity: 'high-drop-rate',
        dropped: counts.dropped,
        total: totalPrior,
        at: Date.now(),
      });
    }
  }

  // detect findings the model forgot to emit a decision for. The
  // prompt promises "treated as drop" but the code path above defaults
  // those to keep (safer). Surface the gap so users can investigate.
  const decidedIds = new Set(parsed.decisions.map((d) => d.id));
  const missingIds = state.findings
    .map((f) => realToShort.get(f.id))
    .filter((short): short is string => Boolean(short))
    .filter((id) => !decidedIds.has(id));
  if (missingIds.length > 0) {
    log(`[${passKey}] ${missingIds.length} prior findings had no explicit decision; treating as keep`);
  }

  return { findings: updated, counts, summary: parsed.summary, metrics };
}

function makeRealId(seed: number): string {
  return `${Date.now()}-c${seed}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Rewrite occurrences of short prompt ids (f1, f2, …, nf1, nf2, …) inside a
 * critique reason string with the corresponding finding title in guillemets
 * so the user reads prose, not internal scaffolding.
 *
 * Rules:
 *   - Match on word boundaries so we don't touch "fix1" or "interface3".
 *   - Match the longer "nfN" form first so "nf12" doesn't get treated as
 *     "n" + "f12".
 *   - Unknown ids (model invented one that doesn't exist) are left as-is
 *     rather than silently scrubbed — the surfaced gibberish at least
 *     signals to the user that critique referenced something we couldn't
 *     resolve, which is more honest than pretending the reason was clean.
 */
function humanizeIds(reason: string, titleByShortId: Map<string, string>): string {
  if (!reason) return '';
  // The regex captures either nfN or fN (order matters: nf first, then f).
  // Boundaries: must NOT be preceded by an alphanumeric (so "fix3", "Ref2",
  // "interface5" never match), and must NOT be followed by an alphanumeric
  // (so "f3a" never matches).
  return reason.replace(/(?<![A-Za-z0-9])(nf\d+|f\d+)(?![A-Za-z0-9])/g, (match) => {
    const title = titleByShortId.get(match);
    if (!title) return match;
    // Truncate runaway titles so the substitution doesn't bloat the reason
    // into a wall of text. 70 chars is enough to identify the finding while
    // keeping the surrounding sentence scannable.
    const short = title.length > 70 ? title.slice(0, 69) + '…' : title;
    return `«${short}»`;
  });
}
