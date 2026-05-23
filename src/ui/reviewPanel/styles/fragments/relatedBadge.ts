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

`;
