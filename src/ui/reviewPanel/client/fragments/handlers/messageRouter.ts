/**
 * Host → webview message router. The orchestrator sends events via
 * panel.webview.postMessage; here we route by m.type.
 *
 * Also includes the initial paint sequence + the ready postMessage that
 * signals the host to flush its event buffer to us. Must run after every
 * other fragment so all the render functions it touches are defined.
 */
export const MESSAGE_ROUTER = `
  window.addEventListener('message', (ev) => {
    const m = ev.data;
    if (m.type === 'event') applyEvent(m.event);
    else if (m.type === 'result') applyResult(m.result);
    else if (m.type === 'branches') applyBranches(m);
    else if (m.type === 'fetchStart'){
      state.fetching = true;
      const b = $('#btn-fetch'); b.setAttribute('aria-disabled','true'); b.innerHTML = '<span aria-hidden="true">⟳</span> Fetching…';
      const errEl = $('#branch-error'); errEl.textContent = ''; errEl.setAttribute('data-empty', '1');
    } else if (m.type === 'fetchDone'){
      state.fetching = false;
      const b = $('#btn-fetch'); b.removeAttribute('aria-disabled'); b.innerHTML = '<span aria-hidden="true">⟳</span> Fetch';
      appendLive('info', '[fetch] ' + (m.output||'').trim());
    } else if (m.type === 'fetchError'){
      state.fetching = false;
      const b = $('#btn-fetch'); b.removeAttribute('aria-disabled'); b.innerHTML = '<span aria-hidden="true">⟳</span> '+esc(tMsg('panel.fetch'));
      const errEl = $('#branch-error'); errEl.textContent = tMsg('log.fetchFailed', {message: m.message}); errEl.removeAttribute('data-empty');
    } else if (m.type === 'fetchPrompt'){
      const b = $('#btn-fetch'); b.innerHTML = '<span aria-hidden="true">🔐</span> ' + esc(m.message.replace(/\\.{3,}$/,'…'));
      appendLive('warn', '[fetch] '+m.message);
    } else if (m.type === 'branchError'){
      const errEl = $('#branch-error');
      if (m.message){ errEl.textContent = m.message; errEl.removeAttribute('data-empty') }
      else { errEl.textContent = ''; errEl.setAttribute('data-empty', '1') }
    } else if (m.type === 'aheadBehind'){
      if (m.reqId !== state.abReqId) return;
      state.abResult = m.result; renderAB(); renderRightPaneState();
    } else if (m.type === 'staleness'){
      // Dedup: ignore responses for a (base, head) pair the user has already
      // moved off of. stalenessReqId is reset on every pickBranch.
      if (m.reqId !== state.stalenessReqId) return;
      state.staleness = {
        base: m.base, head: m.head,
        baseVsUpstream: m.baseVsUpstream,
        headVsUpstream: m.headVsUpstream,
        headVsBase: m.headVsBase,
        lastFetchISO: m.lastFetchISO,
      };
      renderStaleness();
    } else if (m.type === 'pullStart'){
      state.pulling = true;
      const b = $('#btn-pull');
      if (b){ b.setAttribute('aria-disabled','true'); b.innerHTML = '<span aria-hidden="true">⇣</span> '+esc(tMsg('panel.pulling')); }
    } else if (m.type === 'pullDone'){
      state.pulling = false;
      const b = $('#btn-pull');
      if (b){ b.removeAttribute('aria-disabled'); b.innerHTML = '<span aria-hidden="true">⇣</span> '+esc(tMsg('panel.pull')); }
      // Log each per-branch outcome. ok results are info; failures are warn
      // so the user sees them even with the log collapsed (toast-like nudge
      // via the count badge).
      for (const r of (m.results || [])){
        if (r.ok) appendLive('info', tMsg('stale.pullOk', {branch: r.branch, message: r.message}));
        else appendLive('warn', tMsg('stale.pullFail', {branch: r.branch, message: r.message}));
      }
      // Re-request staleness with the post-pull state so the banner clears
      // if the pulls fixed everything. branchPicker will also re-render via
      // the refreshBranches → branches message that follows pullDone.
      requestStaleness();
      // If the user kicked off Start with "Pull and review", run it now.
      if (typeof state.pendingStartAfterPull === 'function'){
        const cb = state.pendingStartAfterPull;
        state.pendingStartAfterPull = null;
        // Only proceed if at least one pull succeeded — otherwise the
        // staleness is unchanged and starting now would defeat the gate.
        const anyOk = (m.results || []).some(r => r.ok);
        if (anyOk) cb();
      }
    } else if (m.type === 'syncStart'){
      state.syncing = true;
      renderStaleness();
    } else if (m.type === 'syncDone'){
      state.syncing = false;
      const r = m.result || {};
      const head = m.head || '';
      if (r.ok){
        appendLive('info', tMsg('stale.syncOk', {head: head, message: r.message || ''}));
      } else if (r.kind === 'conflict'){
        appendLive('warn', tMsg('stale.syncConflict', {head: head, message: r.message || ''}));
      } else if (r.kind === 'precheck'){
        appendLive('warn', tMsg('stale.syncPrecheck', {head: head, message: r.message || ''}));
      } else {
        appendLive('error', tMsg('stale.syncError', {head: head, message: r.message || ''}));
      }
      requestStaleness();
    } else if (m.type === 'estimate'){
      applyEstimate(m); renderRightPaneState();
    } else if (m.type === 'recomputeEstimate'){
      // Host nudges us after wiping calibration samples so the cost pill's
      // sampleCounts and confidence badge reflect reality instead of the
      // stale snapshot we cached from the previous estimate response.
      if (typeof requestEstimate === 'function') requestEstimate();
    } else if (m.type === 'settings'){
      applySettings(m); renderRightPaneState();
    } else if (m.type === 'settingUpdated'){
      // Host echoed back the result of an updateSetting write. We don't need
      // to re-render — applySettings already ran optimistically — but if it
      // failed we surface the error in the log so the user knows.
      if (m.ok === false){
        appendLive('warn', '[settings] failed to update ' + (m.key||'?') + ': ' + (m.error||'unknown'), 'review');
      }
    } else if (m.type === 'partialSummary'){
      state.partial = m.summary || null;
      renderResumeBanner();
      // Per-step Retry visibility depends on partial existing.
      renderTimeline();
    } else if (m.type === 'findingTranslationPending'){
      const f = state.findings.find(x => x.id === m.id);
      if (f){ f._translating = true; rerenderFinding(m.id); }
    } else if (m.type === 'findingTranslated'){
      const f = state.findings.find(x => x.id === m.id);
      if (f){
        f.translations = Object.assign({}, f.translations || {}, { [m.lang]: m.fields });
        f.displayLang = m.lang;
        delete f._translating;
        rerenderFinding(m.id);
      }
    } else if (m.type === 'findingTranslationError'){
      const f = state.findings.find(x => x.id === m.id);
      if (f){ delete f._translating; rerenderFinding(m.id); }
    }
  });

  // Initial paint so empty states render before any events arrive.
  applyLeftWidth();
  applyLeftHeight();
  applyCollapsed();
  applyAdvancedOpen();
  applyLogOpen();
  renderPasses();
  renderActivePasses();
  renderTimeline();
  renderChangeMap();
  renderFindings();
  renderRunCard();
  renderCostPill();
  renderAdvancedOptions();
  wireAdvancedOptions();
  renderStaleness();
  bumpCounter();

  vscode.postMessage({type:'ready'});
`;
