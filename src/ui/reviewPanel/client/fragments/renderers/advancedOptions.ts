/**
 * Advanced options panel — surfaces the runtime knobs that affect cost and
 * detection quality, with the trade-off explained inline so users don't have
 * to dig through settings.json to know what each does.
 *
 * Lives inside the same #advanced-passes collapsible the pass selector
 * already uses (reuses the existing "▾ Advanced" toggle — no new opener).
 * Renders into #advanced-options which the template places below #passes.
 *
 * Sectioned layout with a title and four groups (Depth, Pipeline, Session,
 * Debug). Individual pipeline flags are aggregated behind the optimization
 * preset; power users can fall back to per-flag tuning via `custom`.
 * Session sharing is a 3-way segmented control (within-phase / all / off)
 * matching the actual setting shape.
 *
 * Each change writes through to vscode workspace settings (via the host's
 * updateSetting message), updates the local state for instant UI feedback,
 * and re-runs requestEstimate so the cost pill reflects the new config.
 */
export const ADVANCED_OPTIONS = `
  const DEPTH_OPTIONS = ['fast', 'balanced', 'deep', 'obsessive'];
  const OPTIMIZATION_OPTIONS = ['recommended', 'conservative', 'custom'];
  const SESSION_SCOPE_OPTIONS = ['within-phase', 'all', 'off'];

  // The defaults the Reset button restores. Mirrors the schema defaults in
  // package.json so the user can always one-click back to the validated
  // baseline regardless of what they tweaked. Updated alongside the
  // defaults in package.json + reviewController.ts.
  const ADVANCED_DEFAULTS = {
    reasoningDepth: 'deep',
    optimizations: 'recommended',
    sessionReuseScope: 'within-phase',
    developerDiagnostics: false,
  };

  function renderAdvancedOptions(){
    const root = $('#advanced-options');
    if (!root) return;
    const depth = state.depth || 'deep';
    const optimizations = state.optimizations || 'recommended';
    const sessionScope = state.sessionReuseScope || 'within-phase';
    const devDiag = !!state.developerDiagnostics;

    root.innerHTML =
      // ─── Title + intro ────────────────────────────────────────
      '<header class="adv-opt__header">' +
        '<h3 class="adv-opt__title">' + esc(tMsg('adv.sectionTitle')) + '</h3>' +
        '<p class="adv-opt__subtitle">' + esc(tMsg('adv.sectionSubtitle')) + '</p>' +
      '</header>' +

      // ─── Group 1: Review depth ────────────────────────────────
      '<div class="adv-opt__group">' +
        '<div class="adv-opt__group-title">' + esc(tMsg('adv.groupDepth')) + '</div>' +
        '<div class="adv-opt adv-opt--depth">' +
          '<div class="adv-opt__label">' +
            '<span class="adv-opt__name">' + esc(tMsg('adv.depthName')) + '</span>' +
            '<span class="adv-opt__hint">' + esc(tMsg('adv.depthHint')) + '</span>' +
          '</div>' +
          '<div class="adv-opt__segmented" role="radiogroup" aria-label="' + escAttr(tMsg('adv.depthName')) + '">' +
            DEPTH_OPTIONS.map(d => {
              const selected = d === depth;
              return '<button type="button" role="radio" aria-checked="' + (selected ? 'true' : 'false') + '" ' +
                     'class="adv-opt__seg' + (selected ? ' adv-opt__seg--active' : '') + '" ' +
                     'data-setting="depth" data-value="' + escAttr(d) + '">' +
                     esc(tMsg('adv.depth.' + d)) +
                     '</button>';
            }).join('') +
          '</div>' +
        '</div>' +
      '</div>' +

      // ─── Group 2: Pipeline optimizations ──────────────────────
      '<div class="adv-opt__group">' +
        '<div class="adv-opt__group-title">' + esc(tMsg('adv.groupPipeline')) + '</div>' +
        '<div class="adv-opt adv-opt--preset">' +
          '<div class="adv-opt__label">' +
            '<span class="adv-opt__name">' + esc(tMsg('adv.optimizationsName')) + '</span>' +
            '<span class="adv-opt__hint">' + esc(tMsg('adv.optimizationsHint')) + '</span>' +
          '</div>' +
          '<div class="adv-opt__segmented" role="radiogroup" aria-label="' + escAttr(tMsg('adv.optimizationsName')) + '">' +
            OPTIMIZATION_OPTIONS.map(o => {
              const selected = o === optimizations;
              return '<button type="button" role="radio" aria-checked="' + (selected ? 'true' : 'false') + '" ' +
                     'class="adv-opt__seg' + (selected ? ' adv-opt__seg--active' : '') + '" ' +
                     'title="' + escAttr(tMsg('adv.optimizations.tooltip.' + o)) + '" ' +
                     'data-setting="optimizations" data-value="' + escAttr(o) + '">' +
                     esc(tMsg('adv.optimizations.' + o)) +
                     '</button>';
            }).join('') +
          '</div>' +
        '</div>' +
      '</div>' +

      // ─── Group 3: Session sharing ─────────────────────────────
      '<div class="adv-opt__group">' +
        '<div class="adv-opt__group-title">' + esc(tMsg('adv.groupSession')) + '</div>' +
        '<div class="adv-opt adv-opt--sessionscope">' +
          '<div class="adv-opt__label">' +
            '<span class="adv-opt__name">' + esc(tMsg('adv.sessionScopeName')) + '</span>' +
            '<span class="adv-opt__hint">' + esc(tMsg('adv.sessionScopeHint')) + '</span>' +
          '</div>' +
          '<div class="adv-opt__segmented" role="radiogroup" aria-label="' + escAttr(tMsg('adv.sessionScopeName')) + '">' +
            SESSION_SCOPE_OPTIONS.map(s => {
              const selected = s === sessionScope;
              const labelKey = s === 'within-phase' ? 'withinPhase' : s;
              return '<button type="button" role="radio" aria-checked="' + (selected ? 'true' : 'false') + '" ' +
                     'class="adv-opt__seg' + (selected ? ' adv-opt__seg--active' : '') + '" ' +
                     'title="' + escAttr(tMsg('adv.sessionScope.tooltip.' + labelKey)) + '" ' +
                     'data-setting="sessionReuseScope" data-value="' + escAttr(s) + '">' +
                     esc(tMsg('adv.sessionScope.' + labelKey)) +
                     '</button>';
            }).join('') +
          '</div>' +
        '</div>' +
      '</div>' +

      // ─── Group 4: Debugging ───────────────────────────────────
      '<div class="adv-opt__group">' +
        '<div class="adv-opt__group-title">' + esc(tMsg('adv.groupDebug')) + '</div>' +
        '<label class="adv-opt adv-opt--toggle">' +
          '<div class="adv-opt__label">' +
            '<span class="adv-opt__name">' + esc(tMsg('adv.devDiagnosticsName')) + '</span>' +
            '<span class="adv-opt__hint">' + esc(tMsg('adv.devDiagnosticsHint')) + '</span>' +
          '</div>' +
          '<input type="checkbox" class="adv-opt__check" data-setting="developerDiagnostics"' +
            (devDiag ? ' checked' : '') + '/>' +
        '</label>' +
      '</div>' +

      // ─── Footer: reset to defaults + clear calibration ────────
      // Two destructive-ish maintenance actions live here. They share visual
      // weight (secondary buttons) so the user understands neither is the
      // primary action; the panel's primary action is the Run button up
      // in the run-card. The calibration clear is separated to the right
      // so its "danger" tone (trash icon) doesn't bleed into the more
      // benign "restore defaults" reset.
      '<footer class="adv-opt__footer">' +
        '<button type="button" class="adv-opt__reset" id="adv-reset" ' +
          'title="' + escAttr(tMsg('adv.resetTooltip')) + '">' +
          '<span class="adv-opt__reset-icon" aria-hidden="true">↺</span>' +
          '<span>' + esc(tMsg('adv.resetLabel')) + '</span>' +
        '</button>' +
        '<span class="adv-opt__reset-toast" id="adv-reset-toast" aria-live="polite" hidden>' +
          esc(tMsg('adv.resetDone')) +
        '</span>' +
        '<button type="button" class="adv-opt__clear-calib" id="adv-clear-calib" ' +
          'title="' + escAttr(tMsg('adv.clearCalibrationTooltip')) + '">' +
          '<span class="adv-opt__clear-calib-icon" aria-hidden="true">⌫</span>' +
          '<span>' + esc(tMsg('adv.clearCalibrationLabel')) + '</span>' +
        '</button>' +
      '</footer>';
  }

  /**
   * Reset every Advanced-panel knob back to the recommended baseline.
   * Pushes one updateSetting per key (not a single bulk write) so the
   * settings.json edits show up individually in VS Code's settings
   * diff and so an error on one key doesn't roll back the others.
   * Updates local state optimistically; the host echoes back via
   * 'settings' for the source-of-truth re-render.
   */
  function resetAdvancedToDefaults(){
    state.depth = ADVANCED_DEFAULTS.reasoningDepth;
    state.optimizations = ADVANCED_DEFAULTS.optimizations;
    state.sessionReuseScope = ADVANCED_DEFAULTS.sessionReuseScope;
    state.developerDiagnostics = ADVANCED_DEFAULTS.developerDiagnostics;
    renderAdvancedOptions();
    vscode.postMessage({ type: 'updateSetting', key: 'reasoningDepth', value: ADVANCED_DEFAULTS.reasoningDepth });
    vscode.postMessage({ type: 'updateSetting', key: 'optimizations', value: ADVANCED_DEFAULTS.optimizations });
    vscode.postMessage({ type: 'updateSetting', key: 'sessionReuseScope', value: ADVANCED_DEFAULTS.sessionReuseScope });
    vscode.postMessage({ type: 'updateSetting', key: 'developerDiagnostics', value: ADVANCED_DEFAULTS.developerDiagnostics });
    if (typeof requestEstimate === 'function') requestEstimate();
    // Brief inline confirmation. No modal — the segmented controls
    // snapping to their default positions IS most of the feedback;
    // the toast just confirms the action took effect.
    const toast = $('#adv-reset-toast');
    if (toast){
      toast.hidden = false;
      clearTimeout(toast.__hideTimer);
      toast.__hideTimer = setTimeout(() => { toast.hidden = true; }, 2200);
    }
  }

  /**
   * Called from the message router when the host pushes 'settings' — either
   * on initial ready or after updateSetting echoes back. Updates local state
   * to match what's actually in settings.json (truth source) and re-renders.
   */
  function applySettings(msg){
    if (typeof msg.depth === 'string') state.depth = msg.depth;
    if (typeof msg.useSessionReuse === 'boolean') state.useSessionReuse = msg.useSessionReuse;
    if (typeof msg.developerDiagnostics === 'boolean') state.developerDiagnostics = msg.developerDiagnostics;
    if (typeof msg.optimizations === 'string') state.optimizations = msg.optimizations;
    if (typeof msg.sessionReuseScope === 'string') state.sessionReuseScope = msg.sessionReuseScope;
    renderAdvancedOptions();
    // Cost estimate depends on depth + sessionReuseScope + optimizations, so
    // refresh whenever any of them change.
    if (typeof requestEstimate === 'function') requestEstimate();
  }

  /**
   * Wire change events on the advanced options block. Delegates so segmented
   * buttons + checkboxes share a single listener.
   */
  function wireAdvancedOptions(){
    const root = $('#advanced-options');
    if (!root) return;
    root.addEventListener('click', (ev) => {
      const target = ev.target instanceof HTMLElement ? ev.target : null;
      if (!target) return;
      // Reset button is its own click target — handle before the
      // data-setting lookup so it doesn't accidentally match.
      if (target.closest('#adv-reset')){
        resetAdvancedToDefaults();
        return;
      }
      // Clear-calibration button: dispatch to the host so the QuickPick
      // + modal confirm flow runs there. Done unconditionally — the
      // command itself handles the empty-store case with an info toast.
      if (target.closest('#adv-clear-calib')){
        vscode.postMessage({ type: 'resetCalibration' });
        return;
      }
      const t = target.closest('[data-setting]');
      if (!t) return;
      const key = t.getAttribute('data-setting');
      if (!key) return;
      if (t.tagName === 'BUTTON'){
        const value = t.getAttribute('data-value');
        if (!value) return;
        // Optimistic update so the segmented control snaps immediately. The
        // host echoes back via 'settings' which re-renders to truth.
        state[key] = value;
        renderAdvancedOptions();
        vscode.postMessage({ type: 'updateSetting', key: mapSettingKey(key), value });
        if (typeof requestEstimate === 'function') requestEstimate();
      }
    });
    root.addEventListener('change', (ev) => {
      const t = ev.target;
      if (!(t instanceof HTMLInputElement)) return;
      const key = t.getAttribute('data-setting');
      if (!key) return;
      const value = t.checked;
      state[key] = value;
      vscode.postMessage({ type: 'updateSetting', key: mapSettingKey(key), value });
      if (typeof requestEstimate === 'function') requestEstimate();
    });
  }

  /**
   * Translate the panel's internal state key to the actual settings.json key
   * the host expects. They line up except for 'depth' → 'reasoningDepth'
   * (the settings key is more descriptive; the state key matches what the
   * estimator + UI labels use).
   */
  function mapSettingKey(internal){
    if (internal === 'depth') return 'reasoningDepth';
    return internal;
  }
`;
