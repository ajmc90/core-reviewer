/**
 * Advanced Options panel styles — segmented control for depth, toggles for
 * boolean settings. Lives inside .advanced-pane (already shown/hidden by the
 * existing #btn-toggle-advanced).
 *
 * The panel is sectioned with a header (title + subtitle) and four
 * groups (Depth / Pipeline / Session / Debug) so the user can scan related
 * controls together instead of a flat list.
 */
export const ADVANCED_OPTIONS_CSS = String.raw`
/* The Advanced panel reads as a single inset card so the four control
 * groups feel grouped instead of floating against the surrounding pane.
 * Subtle accent-tinted background + soft border + small inset shadow
 * give it weight without competing with the run-card below. */
.adv-opts{
  display: flex; flex-direction: column; gap: var(--s-3);
  margin-top: var(--s-3);
  padding: var(--s-3);
  background: color-mix(in srgb, var(--accent) 3%, var(--bg-elev, var(--bg)));
  border: 1px solid color-mix(in srgb, var(--border) 70%, transparent);
  border-radius: var(--r-lg);
  box-shadow: inset 0 1px 0 color-mix(in srgb, var(--fg) 3%, transparent);
}

/* ─── Panel header ─────────────────────────────────────────────
 * Title + subtitle, separated from the first group by a hairline. */
.adv-opt__header{
  display: flex; flex-direction: column; gap: 2px;
  padding-bottom: var(--s-2);
  border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
}
.adv-opt__title{
  margin: 0;
  font-size: var(--t-sm);
  font-weight: 600;
  color: var(--fg);
  letter-spacing: 0.01em;
}
.adv-opt__subtitle{
  margin: 0;
  font-size: 11px;
  color: var(--fg-muted);
  line-height: 1.4;
}

/* ─── Group container ─────────────────────────────────────────
 * Group title sits inline above the control; kept very compact so the
 * full Advanced fits inside the visible area without scrolling past
 * the run-card. */
.adv-opt__group{
  display: flex; flex-direction: column; gap: var(--s-1);
}
.adv-opt__group-title{
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--fg-muted);
  padding: 0 2px;
}

.adv-opt{
  display: flex; align-items: center; justify-content: space-between; gap: var(--s-2);
  padding: var(--s-2) var(--s-3);
  background: var(--bg);
  border: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
  border-radius: var(--r-md);
}
.adv-opt--toggle{ cursor: pointer }
.adv-opt--toggle:hover{ background: color-mix(in srgb, var(--fg) 3%, var(--bg)) }
.adv-opt__label{
  display: flex; flex-direction: column; gap: 3px;
  flex: 1; min-width: 0;
}
.adv-opt__name{
  font-size: var(--t-sm);
  font-weight: 600;
  color: var(--fg);
  line-height: 1.3;
}
.adv-opt__hint{
  font-size: var(--t-xs);
  color: var(--fg-muted);
  line-height: 1.45;
}
.adv-opt__check{
  flex: 0 0 auto;
  width: 16px; height: 16px;
  cursor: pointer;
  accent-color: var(--accent);
}

/* ─── Depth row: stacked layout ─────────────────────────────────
 * The depth control has a longer hint than the toggles ("How thoroughly each
 * pass thinks. Higher depth = more findings + more cost.") and 4 segmented
 * options that are wider than a single checkbox. Putting them on the same row
 * squeezes the label into a 2-words-per-line column.
 *
 * Stacking unconditionally — label on top, full-width segmented below — gives
 * both elements room to breathe and aligns each segment with equal width so
 * the control reads as a unified scale (Fast → Obsessive). */
.adv-opt--depth,
.adv-opt--preset,
.adv-opt--sessionscope{
  flex-direction: column;
  align-items: stretch;
  gap: var(--s-2);
}

/* ─── Segmented control (depth selector) ────────────────────── */
.adv-opt__segmented{
  display: flex;
  width: 100%;
  background: color-mix(in srgb, var(--fg) 5%, transparent);
  border: 1px solid color-mix(in srgb, var(--border) 70%, transparent);
  border-radius: var(--r-md);
  padding: 2px;
  gap: 2px;
}
.adv-opt__seg{
  flex: 1 1 0;
  background: transparent;
  border: 0;
  padding: 6px 8px;
  font: inherit;
  font-size: var(--t-xs);
  font-weight: 500;
  color: var(--fg-muted);
  cursor: pointer;
  border-radius: calc(var(--r-md) - 3px);
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
  text-align: center;
  min-width: 0;
}
.adv-opt__seg:hover{
  background: color-mix(in srgb, var(--fg) 8%, transparent);
  color: var(--fg);
}
.adv-opt__seg:focus-visible{
  outline: 2px solid var(--accent);
  outline-offset: -1px;
}
.adv-opt__seg--active{
  background: var(--accent);
  color: var(--accent-fg);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(0,0,0,.12);
}
.adv-opt__seg--active:hover{
  background: var(--accent-hover);
  color: var(--accent-fg);
}

/* On the narrowest panels even the stacked segmented can run out of room for
 * 4 options × ~70px. Drop the font-size a hair so "Obsessive" fits. Container
 * query targets the .right pane width (the .left pane never hosts this UI). */
@container left (max-width: 360px){
  .adv-opt__seg{ font-size: 11px; padding: 5px 4px }
}

/* ─── Reset footer ─────────────────────────────────────────────
 * Lives at the bottom of the Advanced card. The Reset button is a
 * borderless link-style action — visually de-emphasized vs the
 * primary segmented controls above so it doesn't compete with normal
 * tuning, but discoverable when the user wants out of a tinkered state.
 * Toast appears inline next to the button for ~2s after click. */
.adv-opt__footer{
  display: flex; align-items: center; gap: var(--s-2);
  padding-top: var(--s-2);
  border-top: 1px dashed color-mix(in srgb, var(--border) 40%, transparent);
  min-height: 24px;
}
.adv-opt__reset{
  display: inline-flex; align-items: center; gap: 6px;
  background: transparent;
  border: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
  border-radius: var(--r-md);
  padding: 4px 10px;
  font: inherit;
  font-size: var(--t-xs);
  font-weight: 500;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease),
              color var(--dur-fast) var(--ease),
              border-color var(--dur-fast) var(--ease);
}
.adv-opt__reset:hover{
  background: color-mix(in srgb, var(--accent) 8%, transparent);
  color: var(--fg);
  border-color: color-mix(in srgb, var(--accent) 35%, var(--border));
}
.adv-opt__reset:focus-visible{
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.adv-opt__reset-icon{
  font-size: 12px;
  line-height: 1;
  /* Tiny rotation on hover hints at the "restore" action without being
   * distracting; pure CSS, no JS state needed. */
  transition: transform var(--dur-base) var(--ease);
}
.adv-opt__reset:hover .adv-opt__reset-icon{
  transform: rotate(-90deg);
}
.adv-opt__reset-toast{
  font-size: var(--t-xs);
  color: var(--accent);
  opacity: 0;
  animation: adv-toast-in var(--dur-base) var(--ease) forwards;
}
.adv-opt__reset-toast[hidden]{ display: none }
@keyframes adv-toast-in{
  from { opacity: 0; transform: translateX(-4px) }
  to   { opacity: 1; transform: translateX(0) }
}

/* Clear-calibration button. Pushed to the right of the footer so it reads
 * as a separate concern from "restore defaults" — that's a non-destructive
 * settings reset, this wipes accumulated learning data. Same shape as
 * .adv-opt__reset so the footer feels balanced, but with a subtle danger
 * tint on hover (warning amber) to signal the wipe is irreversible. */
.adv-opt__clear-calib{
  margin-left: auto;
  display: inline-flex; align-items: center; gap: 6px;
  background: transparent;
  border: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
  border-radius: var(--r-md);
  padding: 4px 10px;
  font: inherit;
  font-size: var(--t-xs);
  font-weight: 500;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease),
              color var(--dur-fast) var(--ease),
              border-color var(--dur-fast) var(--ease);
}
.adv-opt__clear-calib:hover{
  background: color-mix(in srgb, #eab308 12%, transparent);
  color: var(--fg);
  border-color: color-mix(in srgb, #eab308 45%, var(--border));
}
.adv-opt__clear-calib:focus-visible{
  outline: 2px solid color-mix(in srgb, #eab308 70%, var(--accent));
  outline-offset: 1px;
}
.adv-opt__clear-calib-icon{
  font-size: 12px; line-height: 1;
  opacity: 0.8;
}
`;
