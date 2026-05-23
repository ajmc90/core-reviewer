/**
 * Cost pill — surfaces the estimated review size BEFORE the user presses RUN.
 * Reads from state.estimate (set by the host's 'estimate' message). Renders
 * into #cost-pill placed inside the run card chips row.
 *
 * Two interaction modes:
 *   - Compact chip: shows "~350K tokens · ~5 min · CALIBRATED" (or a spinner
 *     while a request is in flight).
 *   - Click → opens a popover with the per-pass breakdown + bucket split
 *     (fresh / cache creation / cache reuse / output).
 *
 * Tokens are the only metric we surface. We do NOT show USD figures:
 * subscription users don't pay per token, and surfacing dollars created a
 * misleading impression of the actual billing model.
 */
export const COST_PILL = `
  // ── Triggering: ask the host for an estimate ─────────────────
  // Debounced because the user might toggle several passes in quick
  // succession; we don't want to fire a git diff per toggle.
  let __estimateDebounce = null;
  let __estimateReqId = '';
  function requestEstimate(){
    if (__estimateDebounce){ clearTimeout(__estimateDebounce); __estimateDebounce = null; }
    if (!state.selectedBase || !state.selectedHead || state.selectedBase === state.selectedHead){
      state.estimate = null;
      state.estimateLoading = false;
      renderCostPill();
      return;
    }
    state.estimateLoading = true;
    renderCostPill();
    __estimateDebounce = setTimeout(() => {
      __estimateDebounce = null;
      const reqId = String(Math.random());
      __estimateReqId = reqId;
      vscode.postMessage({
        type: 'requestEstimate',
        reqId,
        base: state.selectedBase,
        head: state.selectedHead,
        passes: Object.assign({}, state.passes),
        depth: state.depth || 'deep',
        useSessionReuse: state.useSessionReuse !== false,
      });
    }, 250);
  }

  // Host → client: 'estimate' message handler. Routed from messageRouter.
  function applyEstimate(msg){
    if (msg.reqId !== __estimateReqId) return;  // stale response
    state.estimateLoading = false;
    if (msg.error || msg.empty){
      state.estimate = null;
    } else {
      state.estimate = {
        centralTokens: msg.estimate.centralTokens,
        lowTokens: msg.estimate.lowTokens,
        highTokens: msg.estimate.highTokens,
        worstCaseTokens: msg.estimate.worstCaseTokens,
        totalFreshInputTokens: msg.estimate.totalFreshInputTokens || 0,
        totalCacheCreationTokens: msg.estimate.totalCacheCreationTokens || 0,
        totalCacheReadTokens: msg.estimate.totalCacheReadTokens || 0,
        totalOutputTokens: msg.estimate.totalOutputTokens || 0,
        byPass: msg.estimate.byPass || [],
        factors: msg.estimate.factors || [],
        confidence: msg.estimate.confidence,
        estimatedDurationSec: msg.estimate.estimatedDurationSec,
        filesChanged: msg.filesChanged,
        linesAdded: msg.linesAdded,
        linesRemoved: msg.linesRemoved,
        // Sample counts let the breakdown footer show how much calibration
        // data is backing the prediction, and offer a reset entry point.
        sampleCounts: msg.sampleCounts || { workspace: 0, global: 0 },
      };
    }
    renderCostPill();
  }

  // ── Rendering ─────────────────────────────────────────────────
  function fmtTokens(n){
    if (!Number.isFinite(n)) return '?';
    if (n < 1000) return String(n);
    if (n < 10000) return (n/1000).toFixed(1) + 'K';
    if (n < 1000000) return Math.round(n/1000) + 'K';
    return (n/1000000).toFixed(1) + 'M';
  }
  function fmtDuration(sec){
    if (!Number.isFinite(sec) || sec <= 0) return '?';
    if (sec < 60) return Math.round(sec) + 's';
    return Math.round(sec/60) + ' min';
  }
  function costPillTone(tokens){
    // Thresholds calibrated against the v3 cumulative-cache estimator
    // (2026-05-21): the headline number includes cache_read, which is
    // essentially free on a Claude subscription. Reference points from
    // observed runs:
    //   ~ 200K  = small fix on a single file
    //   ~ 660K  = typical deep review on a small repo (~6% of a 5-hour cap)
    //   ~ 1.5M  = medium-large review (8-12 files, deep + permute)
    //   ~ 3M+   = unusually large, worth a confirmation
    // Most healthy day-to-day reviews land in 'low' or 'medium' so the pill
    // doesn't constantly broadcast alarm.
    if (tokens < 300000) return 'low';
    if (tokens < 1000000) return 'medium';
    if (tokens < 3000000) return 'high';
    return 'very-high';
  }
  function renderCostPill(){
    const pill = $('#cost-pill');
    if (!pill) return;
    if (state.isRunning){
      // While a review is running, the chip area shows live progress;
      // hide the cost pill so it doesn't compete for attention.
      pill.hidden = true;
      return;
    }
    pill.hidden = false;
    if (state.estimateLoading){
      pill.innerHTML = '<span class="cost-pill__icon" aria-hidden="true">◌</span><span class="cost-pill__val">'+esc(tMsg('cost.estimating'))+'</span>';
      pill.removeAttribute('data-tone');
      pill.setAttribute('aria-busy', 'true');
      return;
    }
    pill.removeAttribute('aria-busy');
    const est = state.estimate;
    if (!est){
      pill.innerHTML = '<span class="cost-pill__icon" aria-hidden="true">◌</span><span class="cost-pill__val">'+esc(tMsg('cost.unknown'))+'</span>';
      pill.removeAttribute('data-tone');
      return;
    }
    const tone = costPillTone(est.centralTokens);
    pill.setAttribute('data-tone', tone);
    const label = tMsg('cost.summary', {
      tokens: fmtTokens(est.centralTokens),
      duration: fmtDuration(est.estimatedDurationSec),
    });
    // Confidence badge: tiny pill at the end so the user can see at a glance
    // whether this estimate is heuristic-only (cold) or has been calibrated
    // against their own past runs (partial/calibrated).
    const conf = est.confidence || 'cold';
    const confBadge = '<span class="cost-pill__conf" data-conf="' + esc(conf) + '" title="' + escAttr(tMsg('cost.conf.tooltip.' + conf)) + '">' + esc(tMsg('cost.conf.' + conf)) + '</span>';
    pill.innerHTML =
      '<span class="cost-pill__icon" aria-hidden="true">◆</span>' +
      '<span class="cost-pill__val">' + esc(label) + '</span>' +
      confBadge +
      '<span class="cost-pill__hint" aria-hidden="true">▾</span>';
    pill.title = tMsg('cost.tooltipShow');
  }

  // Build the calibration footer markup for the breakdown popover. Two
  // states:
  //   - No samples yet → explanatory copy only (no reset button — there
  //     is nothing to reset).
  //   - Samples present → count + 'Reset calibration data…' link that
  //     opens the host-side QuickPick.
  // Kept as a string-returning helper so the popover stays one .innerHTML
  // assignment (consistent with the other fragments in this file).
  function renderCalibrationFooter(est){
    const counts = (est && est.sampleCounts) || { workspace: 0, global: 0 };
    const ws = counts.workspace || 0;
    const gl = counts.global || 0;
    // Don't sum ws + gl — every workspace sample is also mirrored to global,
    // so the sum overcounts by exactly ws. The honest figure for "how much
    // calibration data is backing this prediction" is the max of the two:
    // the workspace bucket holds this repo's runs, and global has those
    // plus runs from other repos (only used as fallback when ws < 5).
    const total = Math.max(ws, gl);
    if (total <= 0){
      return '' +
        '<div class="cost-breakdown__calib cost-breakdown__calib--cold">' +
          '<div class="cost-breakdown__calib-msg">' +
            esc(tMsg('cost.calibrationFooterCold')) +
          '</div>' +
        '</div>';
    }
    // Split-aware copy: which pool the estimator is actually using right
    // now depends on whether workspace has ≥5 samples. We show whichever
    // pool dominates the prediction so the user understands what "Reset"
    // would actually undo.
    const usingWorkspace = ws >= 5;
    const msgKey = usingWorkspace ? 'cost.calibrationFooterWorkspace' : 'cost.calibrationFooterGlobal';
    return '' +
      '<div class="cost-breakdown__calib">' +
        '<div class="cost-breakdown__calib-msg">' +
          esc(tMsg(msgKey, { workspace: String(ws), global: String(gl) })) +
        '</div>' +
        '<button type="button" class="cost-breakdown__calib-reset" ' +
                'aria-label="' + escAttr(tMsg('cost.calibrationResetAria')) + '">' +
          '<span class="cost-breakdown__calib-reset-icon" aria-hidden="true">↺</span>' +
          '<span>' + esc(tMsg('cost.calibrationReset')) + '</span>' +
        '</button>' +
      '</div>';
  }

  // ── Breakdown popover ────────────────────────────────────────
  function toggleCostBreakdown(){
    const existing = document.getElementById('cost-breakdown');
    if (existing){ existing.remove(); return; }
    const est = state.estimate;
    if (!est) return;
    const pill = $('#cost-pill');
    if (!pill) return;
    const pop = document.createElement('div');
    pop.id = 'cost-breakdown';
    pop.className = 'cost-breakdown';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', tMsg('cost.breakdownAria'));
    const rows = (est.byPass || []).map(p => {
      return '<tr><td class="pass">'+esc(p.pass)+'</td>' +
             '<td class="tok">~'+fmtTokens(p.tokens)+'</td></tr>';
    }).join('');
    const factors = (est.factors || []).map(f => '<li>'+esc(f)+'</li>').join('');

    // Bucket totals — what the model actually processes broken down by where
    // it comes from. Cache reuse can be ~80% of the total compute when session
    // reuse is on; surfacing this is how we earn the user's trust in the
    // headline number ("~350K sounds like a lot, until you see 280K of it is
    // free cache reads").
    const fresh = est.totalFreshInputTokens || 0;
    const cacheCreate = est.totalCacheCreationTokens || 0;
    const cacheRead = est.totalCacheReadTokens || 0;
    const output = est.totalOutputTokens || 0;
    const bucketTotal = fresh + cacheCreate + cacheRead + output;
    const pct = (v) => bucketTotal > 0 ? Math.round((v / bucketTotal) * 100) : 0;
    const bucketsHtml =
      '<table class="cost-breakdown__buckets">' +
        '<tbody>' +
          '<tr><td class="bucket-label">' + esc(tMsg('cost.bucket.fresh')) + '</td>' +
              '<td class="bucket-val">~' + fmtTokens(fresh) + '</td>' +
              '<td class="bucket-pct">' + pct(fresh) + '%</td></tr>' +
          '<tr><td class="bucket-label">' + esc(tMsg('cost.bucket.cacheCreation')) + '</td>' +
              '<td class="bucket-val">~' + fmtTokens(cacheCreate) + '</td>' +
              '<td class="bucket-pct">' + pct(cacheCreate) + '%</td></tr>' +
          '<tr><td class="bucket-label">' + esc(tMsg('cost.bucket.cacheReuse')) + '</td>' +
              '<td class="bucket-val">~' + fmtTokens(cacheRead) + '</td>' +
              '<td class="bucket-pct">' + pct(cacheRead) + '%</td></tr>' +
          '<tr><td class="bucket-label">' + esc(tMsg('cost.bucket.output')) + '</td>' +
              '<td class="bucket-val">~' + fmtTokens(output) + '</td>' +
              '<td class="bucket-pct">' + pct(output) + '%</td></tr>' +
        '</tbody>' +
      '</table>';

    pop.innerHTML =
      '<div class="cost-breakdown__head">' +
        '<strong>'+esc(tMsg('cost.breakdownTitle'))+'</strong>' +
        '<button class="cost-breakdown__close" aria-label="'+escAttr(tMsg('cost.close'))+'">×</button>' +
      '</div>' +
      '<div class="cost-breakdown__section-title">' + esc(tMsg('cost.bucketsTitle')) + '</div>' +
      bucketsHtml +
      '<div class="cost-breakdown__section-title cost-breakdown__section-title--gap">' + esc(tMsg('cost.byPassTitle')) + '</div>' +
      '<table class="cost-breakdown__table">' +
        '<colgroup>' +
          '<col class="pass-col"/>' +
          '<col class="tok-col"/>' +
        '</colgroup>' +
        '<thead><tr>' +
          '<th class="pass-col-h">'+esc(tMsg('cost.passColumn'))+'</th>' +
          '<th class="tok-col-h">'+esc(tMsg('cost.tokensColumn'))+'</th>' +
        '</tr></thead>' +
        '<tbody>'+rows+'</tbody>' +
        '<tfoot><tr>' +
          '<td class="pass">'+esc(tMsg('cost.total'))+'</td>' +
          '<td class="tok">~'+fmtTokens(est.centralTokens)+'</td>' +
        '</tr></tfoot>' +
      '</table>' +
      '<div class="cost-breakdown__range">' +
        esc(tMsg('cost.range', { low: fmtTokens(est.lowTokens), high: fmtTokens(est.highTokens), worst: fmtTokens(est.worstCaseTokens) })) +
      '</div>' +
      (factors ? '<ul class="cost-breakdown__factors">'+factors+'</ul>' : '') +
      // ─── Calibration footer ─────────────────────────────────
      // Surfaces how many past samples the estimator is using so the user
      // understands the 'calibrated' / 'partial' badge concretely, and
      // gives them a one-click path to reset that data if it's wrong.
      // Hidden while a review is running (popover wouldn't be open anyway).
      renderCalibrationFooter(est);
    pill.parentElement.appendChild(pop);
    // Auto-position: prefer to open in the direction that has more room.
    // Default CSS opens upward; switch to downward when there's >300px below
    // the pill and more space below than above. This avoids covering the
    // branch picker on tall panels while still working on short ones.
    requestAnimationFrame(() => {
      const pillRect = pill.getBoundingClientRect();
      const popHeight = pop.offsetHeight;
      const viewportH = window.innerHeight;
      const spaceAbove = pillRect.top;
      const spaceBelow = viewportH - pillRect.bottom;
      if (spaceBelow >= popHeight + 20 && spaceBelow > spaceAbove){
        pop.classList.add('cost-breakdown--below');
      } else if (spaceAbove < popHeight + 40 && spaceBelow < popHeight + 40){
        // Neither side has room — fall back to centered modal style so the
        // popover scrolls cleanly instead of being clipped at top/bottom.
        pop.classList.add('cost-breakdown--centered');
      }
    });
    pop.querySelector('.cost-breakdown__close').addEventListener('click', () => pop.remove());
    // Reset-calibration link inside the footer. Closes the popover before
    // firing so the modal confirm dialog isn't covered by it.
    const resetLink = pop.querySelector('.cost-breakdown__calib-reset');
    if (resetLink){
      resetLink.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        pop.remove();
        vscode.postMessage({ type: 'resetCalibration' });
      });
    }
    // Click outside closes.
    setTimeout(() => {
      const onDocClick = (ev) => {
        if (!pop.contains(ev.target) && ev.target !== pill && !pill.contains(ev.target)){
          pop.remove();
          document.removeEventListener('click', onDocClick);
        }
      };
      document.addEventListener('click', onDocClick);
    }, 0);
  }
`;
