/**
 * Related-finding badge — links a 'Related:' card to its referent.
 */
export const RELATED_BADGE_CSS = String.raw`
/* ─────────────────────────────────────────────────────────────────
 * Related-finding badge
 * ────────────────────────────────────────────────────────────── */
.related-badge{
  display: inline-flex; align-items: center; gap: 4px;
  margin-left: 6px; padding: 1px 6px;
  font-size: 10px; font-weight: 600; text-transform: uppercase;
  letter-spacing: 0.04em;
  background: var(--accent-tint, rgba(0,128,255,0.12));
  color: var(--accent);
  border: 1px solid var(--accent);
  border-radius: var(--r-sm);
  cursor: pointer;
  text-decoration: none;
  transition: background 120ms ease, color 120ms ease;
}
.related-badge:hover{ background: var(--accent); color: var(--bg) }
/* The badge is also a .tip-host: its child .tip must opt out of the badge's
 * uppercase / letter-spacing / monochrome treatment so the tooltip body reads
 * as normal prose. tooltip.ts already sets text-transform/letter-spacing to
 * normal on .tip, but font-weight + text-decoration inherit from the anchor,
 * so we reset those here too. */
.related-badge > .tip{
  cursor: default;
  text-decoration: none;
  font-weight: 400;
  color: var(--fg);
}
.related-badge:hover > .tip{ color: var(--fg) }
.related-badge > .tip .tip__title{ color: var(--fg) }
.related-badge > .tip .tip__hint{ color: var(--fg-muted) }
.related-badge > .tip .tip__detail{ color: var(--fg-subtle) }
.related-badge > .tip b{ font-weight: 600; color: var(--fg) }
/* relationship variants — color signals semantics at a glance.
 * extends    → accent blue (additive angle, default & legacy behavior).
 * contradicts → warning orange (the new finding disagrees with the parent).
 * tightens   → success green (same issue, stronger evidence / higher sev). */
.related-badge[data-relationship="extends"]::before{
  content: '↳'; font-size: 11px; line-height: 1; opacity: 0.85;
}
.related-badge[data-relationship="contradicts"]{
  background: var(--severity-major-tint, rgba(255,140,0,0.16));
  color: var(--severity-major, #ff9b3d);
  border-color: var(--severity-major, #ff9b3d);
}
.related-badge[data-relationship="contradicts"]:hover{
  background: var(--severity-major, #ff9b3d); color: var(--bg);
}
.related-badge[data-relationship="contradicts"]::before{
  content: '⇌'; font-size: 11px; line-height: 1; opacity: 0.9;
}
.related-badge[data-relationship="tightens"]{
  background: rgba(46,160,67,0.16);
  color: #3fb950;
  border-color: #3fb950;
}
.related-badge[data-relationship="tightens"]:hover{
  background: #3fb950; color: var(--bg);
}
.related-badge[data-relationship="tightens"]::before{
  content: '⇪'; font-size: 11px; line-height: 1; opacity: 0.9;
}
.finding--flash{
  animation: finding-flash 1.2s ease-out;
}
@keyframes finding-flash {
  0%   { box-shadow: 0 0 0 2px var(--accent), 0 0 0 6px var(--accent-tint, rgba(0,128,255,0.18)); }
  100% { box-shadow: 0 0 0 0  transparent,    0 0 0 0 transparent; }
}

/* ─────────────────────────────────────────────────────────────────
 * Related-finding in-body section.
 * Lives inside the finding body, right above Problem, so the user
 * sees the link context BEFORE reading the finding itself.
 * Tinted by relationship kind to mirror the header badge.
 * ────────────────────────────────────────────────────────────── */
.related-section{
  background: var(--accent-tint, rgba(0,128,255,0.06));
  border: 1px solid var(--accent);
  border-left-width: 3px;
  border-radius: var(--r-md);
  padding: var(--s-2) var(--s-3);
  margin-bottom: var(--s-2);
}
.related-section[data-relationship="contradicts"]{
  background: rgba(255,140,0,0.08);
  border-color: var(--severity-major, #ff9b3d);
}
.related-section[data-relationship="tightens"]{
  background: rgba(46,160,67,0.08);
  border-color: #3fb950;
}
.related-section > .section-h{ margin: 0 0 6px 0 }
.related-section__row{
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
}
.related-section__kind{
  display: inline-flex; align-items: center;
  padding: 1px 6px;
  font-size: 10px; font-weight: 600; text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--accent);
  border: 1px solid var(--accent);
  border-radius: var(--r-sm);
  background: var(--bg);
  white-space: nowrap;
}
.related-section__kind[data-relationship="contradicts"]{
  color: var(--severity-major, #ff9b3d);
  border-color: var(--severity-major, #ff9b3d);
}
.related-section__kind[data-relationship="tightens"]{
  color: #3fb950;
  border-color: #3fb950;
}
.related-section__target{
  display: inline-flex; align-items: center; gap: 6px;
  flex: 1 1 auto; min-width: 0;
  padding: 2px 6px;
  border-radius: var(--r-sm);
  color: var(--fg);
  text-decoration: none;
  background: transparent;
  transition: background 120ms ease;
}
.related-section__target:hover{ background: var(--hover-bg, rgba(127,127,127,0.10)) }
.related-section__title{
  font-weight: 500;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  min-width: 0; flex: 1 1 auto;
}
.related-section__loc{
  color: var(--fg-subtle);
  font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11px;
  white-space: nowrap;
}
.related-section__jump{
  color: var(--accent);
  font-size: 12px;
  margin-left: auto;
  opacity: 0.8;
}
.related-section__target:hover .related-section__jump{ opacity: 1 }
.related-section__sev{ font-size: 9px }
.related-section__reason{
  margin: 6px 0 0 0;
  color: var(--fg-muted);
  font-size: 12px;
  line-height: 1.45;
}
.related-section__reason b{ color: var(--fg); font-weight: 600 }
.related-section__reason--missing{
  color: var(--fg-subtle);
  font-style: italic;
}
`;
