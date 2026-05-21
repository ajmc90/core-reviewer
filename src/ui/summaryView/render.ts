import { ReviewResult } from '../../types';
import { Lang, t } from '../../i18n';
import { PartialReviewSummary } from '../reviewPanel';
import { HistoryEntry, RunState, ALL_REAL_PASSES } from './types';
import { STYLES } from './styles';
import { CLIENT_SCRIPT } from './client';

export function esc(s: string): string {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

export function group<T>(arr: T[], key: (t: T) => string): Record<string, T[]> {
  const out: Record<string, T[]> = {};
  for (const x of arr) {
    const k = key(x);
    (out[k] = out[k] || []).push(x);
  }
  return out;
}

export function formatAgo(ms: number, lang: Lang): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return t('summary.agoSec', lang, { n: s });
  const m = Math.round(s / 60);
  if (m < 60) return t('summary.agoMin', lang, { n: m });
  const h = Math.round(m / 60);
  if (h < 24) return t('summary.agoHour', lang, { n: h });
  const d = Math.round(h / 24);
  return t('summary.agoDay', lang, { n: d });
}

/**
 * Render a verdict badge with a rich tooltip (via the shared .tip pattern in
 * summaryView/styles.ts) instead of the legacy `title=` attribute. The badge
 * label stays short — the tooltip carries the title + hint that explains
 * what the verdict means in practice.
 *
 * Used for both the LAST REVIEW pill (className='verdict') and each row in
 * RECENT REVIEWS (className='hist__verdict'). Verdict values that don't map
 * to one of the 5 enum keys render without a tooltip — the parser already
 * normalizes incoming data, but this stays robust against historical entries
 * that slipped through.
 */
export function renderVerdictBadge(
  verdictRaw: string | undefined,
  displayLabel: string,
  lang: Lang,
  className: 'verdict' | 'hist__verdict' = 'verdict',
  opts: { rawHtml?: boolean } = {},
): string {
  const v = String(verdictRaw || '').toLowerCase();
  const labelHtml = opts.rawHtml ? displayLabel : esc(displayLabel);
  const VALID = new Set(['block', 'needs-changes', 'approve-with-comments', 'approve', 'praise']);
  if (!VALID.has(v)) {
    return `<span class="${className}" data-v="${esc(v)}">${labelHtml}</span>`;
  }
  // Open downward + right-aligned. The sidebar verdict sits near the top of
  // each card (LAST REVIEW) or row (RECENT REVIEWS history), so opening
  // upward would clip against the previous element's bottom. Opening
  // downward gives the popover room to render in normal flow, and tip--end
  // keeps it from spilling past the card's right edge.
  const title = esc(t(`verdict.${v}.title` as Parameters<typeof t>[0], lang));
  const hint = esc(t(`verdict.${v}.hint` as Parameters<typeof t>[0], lang));
  return `<span class="${className} tip-host" data-v="${esc(v)}" tabindex="0">${labelHtml}<span class="tip tip--end" role="tooltip"><span class="tip__title">${title}</span><span class="tip__hint">${hint}</span></span></span>`;
}

interface ViewState {
  lang: Lang;
  result: ReviewResult | null;
  partial: PartialReviewSummary | null;
  runState: RunState;
  branchInfo: { current: string | null; defaultBase: string | null };
  history: HistoryEntry[];
}

function brandStateAttr(s: ViewState): string {
  if (s.runState.kind === 'running') return 'running';
  if (s.runState.kind === 'failed') return 'failed';
  if (s.partial) return 'paused';
  if (s.result) return 'done';
  return 'idle';
}

function brandStateLabel(s: ViewState): string {
  switch (brandStateAttr(s)) {
    case 'running': return t('summary.stateRunning', s.lang);
    case 'failed':  return t('summary.stateFailed', s.lang);
    case 'paused':  return t('summary.statePaused', s.lang);
    case 'done':    return t('summary.stateDone', s.lang);
    default:        return t('summary.stateIdle', s.lang);
  }
}

/**
 * Render a one-line breakdown of critique's decisions ("−6 dropped · −4
 * merged · 2 revised") under the running findings count. Returns '' when
 * critique hasn't fired yet or there's nothing to report.
 */
function renderCritiqueDelta(s: ViewState): string {
  if (s.runState.kind !== 'running' || !s.runState.critique) return '';
  const c = s.runState.critique;
  const total = c.dropped + c.merged + c.revised + c.newFindings;
  if (total === 0) return '';
  const parts: string[] = [];
  if (c.dropped > 0) parts.push(esc(t('summary.critiqueDropped', s.lang, { count: c.dropped })));
  if (c.merged > 0) parts.push(esc(t('summary.critiqueMerged', s.lang, { count: c.merged })));
  if (c.revised > 0) parts.push(esc(t('summary.critiqueRevised', s.lang, { count: c.revised })));
  if (c.newFindings > 0) parts.push(esc(t('summary.critiqueNew', s.lang, { count: c.newFindings })));
  return /* html */ `
    <div class="card__delta" title="${esc(t('summary.critiqueDeltaTitle', s.lang))}">
      ${parts.join(' <span class="meta-sep">·</span> ')}
    </div>`;
}

function renderBrand(s: ViewState): string {
  return /* html */ `
    <header class="brand">
      <span class="brand__dot" aria-hidden="true"></span>
      <span class="brand__name">${esc(t('summary.brand', s.lang))}</span>
      <span class="brand__pill" data-state="${brandStateAttr(s)}">${esc(brandStateLabel(s))}</span>
    </header>`;
}

function renderRunningOrFailed(s: ViewState): string {
  const { lang, runState } = s;
  if (runState.kind === 'running') {
    const planned = runState.plannedPasses;
    const total = planned.length || 1;
    const plannedSet = new Set(planned);
    let completed = 0;
    for (const p of runState.completedPasses) if (plannedSet.has(p)) completed++;
    const pct = Math.min(100, Math.round((completed / total) * 100));
    const elapsed = Math.round((Date.now() - runState.startedAt) / 1000);
    const currentLabel = runState.currentPass
      ? t(`timeline.${runState.currentPass}` as any, lang)
      : t('summary.preparing', lang);
    return /* html */ `
      <section class="card card--live" aria-live="polite">
        <div class="card__head">
          <span class="card__title">${esc(t('summary.reviewing', lang, { head: runState.head, base: runState.base }))}</span>
          <button class="btn btn--danger btn--sm" data-act="cancel" type="button">
            ${esc(t('summary.cancel', lang))}
          </button>
        </div>
        <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
          <div class="progress__bar" style="width:${pct}%"></div>
        </div>
        <div class="card__meta">
          <span class="meta-pass">${esc(currentLabel)}</span>
          <span class="meta-sep">·</span>
          <span>${esc(t('summary.progressPasses', lang, { done: completed, total }))}</span>
          <span class="meta-sep">·</span>
          <span>${esc(t('summary.findingsLive', lang, { count: runState.findingCount }))}</span>
          <span class="meta-sep">·</span>
          <span class="meta-time">${esc(t('summary.seconds', lang, { seconds: elapsed }))}</span>
        </div>
        ${renderCritiqueDelta(s)}
      </section>`;
  }
  if (runState.kind === 'failed') {
    return /* html */ `
      <section class="card card--failed">
        <div class="card__head"><span class="card__title">${esc(t('summary.passFailed', lang, { pass: runState.pass ?? '?' }))}</span></div>
        <p class="card__body">${esc(t('summary.passFailedHint', lang))}</p>
      </section>`;
  }
  return '';
}

function renderPausedBanner(s: ViewState): string {
  if (!s.partial) return '';
  // Don't double-CTA the user while a fresh review is running.
  if (s.runState.kind === 'running') return '';
  const { lang, partial } = s;
  const planned = partial.plannedPasses && partial.plannedPasses.length > 0
    ? partial.plannedPasses
    : ALL_REAL_PASSES.map(String);
  const completedInPlan = partial.completedPasses.filter((p) => planned.includes(p)).length;
  const skippedInPlan = partial.skippedPasses.filter((p) => planned.includes(p)).length;
  const pending = Math.max(0, planned.length - completedInPlan - skippedInPlan);
  const isDifferentBranch =
    !!s.branchInfo.current && s.branchInfo.current !== partial.headBranch;
  const branchBadge = isDifferentBranch
    ? `<span class="branch-badge" title="${esc(t('summary.differentBranchTitle', lang, { branch: partial.headBranch }))}">${esc(t('summary.differentBranchBadge', lang))}</span>`
    : '';
  return /* html */ `
    <section class="card card--paused">
      <div class="card__head">
        <span class="card__title">${esc(t('summary.pausedTitle', lang, { head: partial.headBranch, base: partial.baseBranch }))}${branchBadge}</span>
      </div>
      <p class="card__body card__body--muted">${esc(t('summary.pausedSummary', lang, {
        completed: completedInPlan,
        skipped: skippedInPlan,
        pending,
        findings: partial.findingCount,
      }))}</p>
      <div class="card__actions">
        <button class="btn btn--primary btn--sm" data-act="resume" type="button">
          ${esc(t('summary.resume', lang))}
        </button>
        <button class="btn btn--ghost btn--sm" data-act="discardPartial" type="button">
          ${esc(t('summary.discard', lang))}
        </button>
      </div>
    </section>`;
}

function renderQuickActions(s: ViewState): string {
  if (s.runState.kind === 'running') return '';
  return /* html */ `
    <section class="card card--actions">
      <div class="card__actions">
        <button class="btn btn--primary btn--sm" data-act="openPanel" type="button">
          ${esc(t('summary.openPanel', s.lang))}
        </button>
      </div>
    </section>`;
}

/**
 * Render the token chip on a history mini-card. The chip itself is compact
 * (total + cache %); hovering reveals a rich .tip popover with the full 4-
 * bucket breakdown so users can see exactly what portion was billed compute
 * vs free cache reuse. Returns empty string for entries without persisted
 * metrics (old cached history).
 *
 * The non-cached compute (fresh + cache_creation) is what actually counts
 * against a Claude subscription's usage cap — that's the number we lead with
 * in the tooltip body, framed as "billed compute", so users get a clear
 * "what did this run actually cost me?" answer.
 */
function renderTokenChip(e: HistoryEntry, lang: Lang): string {
  if (typeof e.totalTokens !== 'number' || e.totalTokens <= 0) return '';
  const total = e.totalTokens;
  const fresh = e.freshInputTokens ?? 0;
  const cacheCreate = e.cacheCreationTokens ?? 0;
  const cacheRead = e.cacheReadTokens ?? 0;
  const output = e.outputTokens ?? 0;
  const billed = fresh + cacheCreate + output;     // what the user "pays" against the cap
  const pct = (v: number) => total > 0 ? Math.round((v / total) * 100) : 0;
  const cachePct = e.cacheReusePct ?? pct(cacheRead);
  // If we have NO bucket detail (older entry), fall back to the simple
  // tooltip — better than rendering an empty popover.
  const hasBuckets = fresh + cacheCreate + cacheRead + output > 0;
  if (!hasBuckets) {
    return `<span class="hist__tokens" title="${esc(t('summary.tokensChipTitle', lang, { pct: cachePct }))}">${esc(fmtTokensShort(total))}<span class="hist__tokens-cache"> · ${cachePct}%</span></span>`;
  }
  const tipBody = /* html */ `
    <span class="tip__title">${esc(t('summary.tokensTipTitle', lang, { total: fmtTokensShort(total) }))}</span>
    <span class="tip__hint">${esc(t('summary.tokensTipBilled', lang, { billed: fmtTokensShort(billed) }))}</span>
    <table class="tip__tbl">
      <tr><td>${esc(t('summary.tokensFresh', lang))}</td><td class="num">${fmtTokensShort(fresh)}</td><td class="pct">${pct(fresh)}%</td></tr>
      <tr><td>${esc(t('summary.tokensCacheCreation', lang))}</td><td class="num">${fmtTokensShort(cacheCreate)}</td><td class="pct">${pct(cacheCreate)}%</td></tr>
      <tr class="tip__tbl-sep"><td>${esc(t('summary.tokensCacheRead', lang))}</td><td class="num">${fmtTokensShort(cacheRead)}</td><td class="pct">${pct(cacheRead)}%</td></tr>
      <tr><td>${esc(t('summary.tokensOutput', lang))}</td><td class="num">${fmtTokensShort(output)}</td><td class="pct">${pct(output)}%</td></tr>
    </table>
    <span class="tip__hint tip__hint--muted">${esc(t('summary.tokensTipFooter', lang))}</span>`;
  return /* html */ `
    <span class="hist__tokens tip-host" tabindex="0">
      ${esc(fmtTokensShort(total))}<span class="hist__tokens-cache"> · ${cachePct}%</span>
      <span class="tip tip--above tip--end tip--tokens" role="tooltip">${tipBody}</span>
    </span>`;
}

function fmtTokensShort(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 10_000) return Math.round(n / 1000) + 'k';
  if (n >= 1_000) return (n / 1000).toFixed(1) + 'k';
  return String(Math.round(n));
}

/**
 * Render the token-usage breakdown for a finished review. Shows the headline
 * total + a 4-bucket split (fresh / cache_creation / cache_read / output) so
 * the user can see WHY the number is what it is — most of the compute on a
 * deep review is cache reuse (free to them on a subscription).
 *
 * Returns empty string for old cached results that predate metrics being
 * persisted on ReviewResult.
 */
function renderTokenBreakdown(s: ViewState): string {
  const m = s.result?.metrics;
  if (!m || m.totalTokens <= 0) return '';
  const total = m.totalTokens;
  const fresh = m.totalFreshInputTokens;
  const cacheCreate = m.totalCacheCreationTokens;
  const cacheRead = m.totalCacheReadTokens;
  const output = m.totalOutputTokens;
  const pct = (v: number) => total > 0 ? Math.round((v / total) * 100) : 0;
  const { lang } = s;
  return /* html */ `
    <details class="tokens">
      <summary>
        ${esc(t('summary.tokensTitle', lang, { total: fmtTokensShort(total) }))}
        <span class="tokens__hint">${esc(t('summary.tokensCacheHint', lang, { pct: pct(cacheRead) }))}</span>
      </summary>
      <table class="tokens__tbl">
        <tr><td>${esc(t('summary.tokensFresh', lang))}</td><td class="num">${fmtTokensShort(fresh)}</td><td class="pct">${pct(fresh)}%</td></tr>
        <tr><td>${esc(t('summary.tokensCacheCreation', lang))}</td><td class="num">${fmtTokensShort(cacheCreate)}</td><td class="pct">${pct(cacheCreate)}%</td></tr>
        <tr><td>${esc(t('summary.tokensCacheRead', lang))}</td><td class="num">${fmtTokensShort(cacheRead)}</td><td class="pct">${pct(cacheRead)}%</td></tr>
        <tr><td>${esc(t('summary.tokensOutput', lang))}</td><td class="num">${fmtTokensShort(output)}</td><td class="pct">${pct(output)}%</td></tr>
      </table>
      <p class="tokens__note">${esc(t('summary.tokensNote', lang))}</p>
    </details>`;
}

function renderLastResult(s: ViewState): string {
  if (!s.result) return '';
  const { lang, result } = s;
  const summary = result.summary;
  const verdict = (summary.overallVerdict || '').toUpperCase();
  const findingsByLevel = group(
    result.findings.filter((f) => !f.dismissed && f.decision !== 'drop' && f.decision !== 'merge'),
    (f) => f.severity,
  );
  const chips = (['critical', 'major', 'minor', 'nit', 'praise'] as const)
    .filter((k) => (findingsByLevel[k] || []).length > 0)
    .map((k) => `<span class="chip chip-${k}"><span class="swatch" aria-hidden="true"></span>${esc(t(`panel.${k}` as Parameters<typeof t>[0], lang))}<b>${(findingsByLevel[k] || []).length}</b></span>`)
    .join('') || `<span class="chip chip-nit"><span class="swatch" aria-hidden="true"></span>${esc(t('summary.noFindings', lang))}</span>`;
  return /* html */ `
    <section class="card card--result">
      <div class="result__hdr">
        <div class="result__title">
          <span class="kicker">${esc(t('summary.lastReview', lang))}</span>
          <h3><code>${esc(summary.branch)}</code> <span class="vs">${esc(t('summary.vs', lang))}</span> <code>${esc(summary.baseBranch)}</code></h3>
        </div>
        ${renderVerdictBadge(summary.overallVerdict, verdict, lang)}
      </div>
      <div class="result__meta">
        <span>${esc(t('summary.files', lang, { count: summary.filesChanged }))}</span><span class="sep">·</span>
        <span class="add">+${summary.linesAdded}</span><span class="del">/-${summary.linesRemoved}</span><span class="sep">·</span>
        <span>${esc(t('summary.risk', lang, { score: summary.riskScore }))}</span><span class="sep">·</span>
        <span>${esc(t('summary.seconds', lang, { seconds: Math.round(result.durationMs / 1000) }))}</span>
      </div>
      <div class="chips">${chips}</div>
      ${summary.executiveSummary ? `<details><summary>${esc(t('summary.executiveSummary', lang))}</summary><p>${esc(summary.executiveSummary)}</p></details>` : ''}
      ${summary.topConcerns.length ? `<details><summary>${esc(t('summary.topConcerns', lang, { count: summary.topConcerns.length }))}</summary><ul>${summary.topConcerns.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></details>` : ''}
      ${summary.strengths.length ? `<details><summary>${esc(t('summary.strengths', lang, { count: summary.strengths.length }))}</summary><ul>${summary.strengths.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></details>` : ''}
      ${renderTokenBreakdown(s)}
      <div class="card__actions">
        <button class="btn btn--ghost btn--sm" data-act="export" type="button" title="${esc(t('summary.exportTitle', lang))}">
          ${esc(t('summary.export', lang))}
        </button>
      </div>
    </section>`;
}

/**
 * Single-character glyph that matches each verdict's visual identity. Mirrors
 * the icons the panel uses in the summary bar (renderSummaryBar) so the
 * sidebar history feels visually consistent with the main view.
 */
function verdictGlyph(verdict: string): string {
  const v = String(verdict || '').toLowerCase();
  if (v === 'block') return '!';
  if (v === 'needs-changes') return '?';
  if (v === 'praise') return '★';
  return '✓';
}

function renderHistory(s: ViewState): string {
  const entries = s.history.slice(0, 5);
  if (entries.length === 0) return '';
  const { lang } = s;
  const items = entries
    .map((e) => {
      const ago = formatAgo(Date.now() - e.finishedAt, lang);
      const verdictV = String(e.verdict || '').toLowerCase();

      // Severity chips: critical first, major second. When both are zero
      // (clean review or only minors), show a muted "clean" pill so the row
      // still has a stable visual anchor in the meta line.
      const counts: string[] = [];
      if (e.critical > 0) {
        counts.push(
          `<span class="hist__sev" data-sev="critical" title="${esc(t('panel.critical', lang))}"><span class="hist__sev-dot" aria-hidden="true"></span><span class="hist__sev-n">${e.critical}</span></span>`,
        );
      }
      if (e.major > 0) {
        counts.push(
          `<span class="hist__sev" data-sev="major" title="${esc(t('panel.major', lang))}"><span class="hist__sev-dot" aria-hidden="true"></span><span class="hist__sev-n">${e.major}</span></span>`,
        );
      }
      const countsHtml = counts.length
        ? `<span class="hist__counts">${counts.join('')}</span>`
        : `<span class="hist__sev hist__sev--clean" title="${esc(t('summary.noCriticalOrMajor', lang))}"><span class="hist__sev-dot" aria-hidden="true"></span><span class="hist__sev-n">${esc(t('summary.clean', lang))}</span></span>`;

      // Token chip + cache reuse % — only when persisted (newer entries).
      // Communicates compute size at a glance; the rich tooltip on hover
      // breaks down the 4 buckets so the user sees exactly what portion was
      // billed compute vs free cache reuse.
      const tokenChip = renderTokenChip(e, lang);

      const verdictBadge = renderVerdictBadge(
        e.verdict,
        `<span class="hist__verdict-ico" aria-hidden="true">${verdictGlyph(e.verdict)}</span><span class="hist__verdict-text">${esc((e.verdict || '').toUpperCase())}</span>`,
        lang,
        'hist__verdict',
        { rawHtml: true },
      );

      // Per-row delete button. data-delete carries the entry id; the client
      // script stops event propagation on click so the parent <li>'s
      // data-recall doesn't also fire (which would reopen the review the
      // user is trying to forget). Hover-revealed on desktop, always-visible
      // on touch (no :hover) — the CSS handles both. Trash icon (not an X)
      // because the X reads as "close" in this position; the trash icon is
      // unambiguous about destructive intent at small sizes.
      const deleteBtn = /* html */ `
        <button class="hist__delete"
                type="button"
                data-delete="${esc(e.id)}"
                title="${esc(t('summary.deleteHistoryTitle', lang))}"
                aria-label="${esc(t('summary.deleteHistoryAria', lang))}">
          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
            <path fill="currentColor" d="M6.5 1.5h3a.5.5 0 0 1 .5.5V3h3.25a.5.5 0 0 1 0 1H12.6l-.55 8.78A2 2 0 0 1 10.06 14.5H5.94a2 2 0 0 1-1.99-1.72L3.4 4H2.75a.5.5 0 0 1 0-1H6V2a.5.5 0 0 1 .5-.5zM7 3h2v-.5H7V3zM4.41 4l.54 8.65a1 1 0 0 0 1 .85h4.1a1 1 0 0 0 1-.85L11.59 4H4.41zm2.34 1.75a.5.5 0 0 1 .5.5v5.5a.5.5 0 0 1-1 0v-5.5a.5.5 0 0 1 .5-.5zm2.5 0a.5.5 0 0 1 .5.5v5.5a.5.5 0 0 1-1 0v-5.5a.5.5 0 0 1 .5-.5z"/>
          </svg>
        </button>`;
      // The delete button sits at the right edge of the bottom row, NOT
      // floated absolute over the top-right corner. The absolute placement
      // overlapped the verdict pill (a known visual collision called out
      // by the user). Inline placement keeps it clearly separate, always
      // in the same spot across rows, and aligned with the "ago" timestamp.
      return /* html */ `
        <li class="hist__card" data-recall="${esc(e.id)}" data-verdict="${esc(verdictV)}" role="button" tabindex="0" aria-label="${esc(t('summary.recallAria', lang, { head: e.headBranch, base: e.baseBranch, verdict: (e.verdict || '').toUpperCase(), ago }))}">
          <span class="hist__card-strip" aria-hidden="true"></span>
          <div class="hist__card-body">
            <div class="hist__row hist__row--top">
              <div class="hist__branches">
                <code class="hist__head" title="${esc(e.headBranch)}">${esc(e.headBranch)}</code>
                <span class="hist__arrow" aria-hidden="true">→</span>
                <code class="hist__base" title="${esc(e.baseBranch)}">${esc(e.baseBranch)}</code>
              </div>
              ${verdictBadge}
            </div>
            <div class="hist__row hist__row--bot">
              ${countsHtml}
              ${tokenChip}
              <span class="hist__ago" title="${esc(new Date(e.finishedAt).toLocaleString())}">${esc(ago)}</span>
              ${deleteBtn}
            </div>
          </div>
        </li>`;
    })
    .join('');
  // Header trash button — sits next to the count, only renders when there is
  // at least one entry (we already early-return above when entries is empty).
  // data-act='clearHistory' uses the same dispatch as the other card actions.
  const clearAllBtn = /* html */ `
    <button class="card__h-clear"
            type="button"
            data-act="clearHistory"
            title="${esc(t('summary.clearHistoryTitle', lang))}"
            aria-label="${esc(t('summary.clearHistory', lang))}">
      <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
        <path fill="currentColor" d="M6 1.5A.5.5 0 0 1 6.5 1h3a.5.5 0 0 1 .5.5V2h3.5a.5.5 0 0 1 0 1H13l-.6 9.6A2 2 0 0 1 10.4 14H5.6a2 2 0 0 1-2-1.4L3 3h-.5a.5.5 0 0 1 0-1H6v-.5zM4 3l.6 9.5a1 1 0 0 0 1 1h4.8a1 1 0 0 0 1-1L12 3H4zm2.5 2a.5.5 0 0 1 .5.5v5a.5.5 0 0 1-1 0v-5a.5.5 0 0 1 .5-.5zm3 0a.5.5 0 0 1 .5.5v5a.5.5 0 0 1-1 0v-5a.5.5 0 0 1 .5-.5z"/>
      </svg>
    </button>`;
  return /* html */ `
    <section class="card card--history">
      <h4 class="card__h">
        <span class="card__h-text">${esc(t('summary.history', lang))}</span>
        <span class="card__h-count" aria-label="${esc(t('summary.historyCountAria', lang, { count: entries.length }))}">${entries.length}</span>
        <span class="card__h-spacer" aria-hidden="true"></span>
        ${clearAllBtn}
      </h4>
      <ul class="hist">${items}</ul>
    </section>`;
}

function renderFooter(s: ViewState): string {
  if (s.runState.kind === 'running' || s.result || s.partial) return '';
  return /* html */ `<p class="hint">${esc(t('summary.hintEmpty', s.lang))}</p>`;
}

function wrap(nonce: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
<style>${STYLES}</style>
</head>
<body>
${body}
<script nonce="${nonce}">${CLIENT_SCRIPT}</script>
</body>
</html>`;
}

/** Build the full HTML for the summary webview. */
export function renderHtml(s: ViewState): string {
  const nonce = String(Math.random()).slice(2);
  const body = [
    renderBrand(s),
    renderRunningOrFailed(s),
    renderPausedBanner(s),
    renderQuickActions(s),
    s.result ? renderLastResult(s) : '',
    renderHistory(s),
    renderFooter(s),
  ].filter(Boolean).join('\n');
  return wrap(nonce, body);
}

export type { ViewState };
