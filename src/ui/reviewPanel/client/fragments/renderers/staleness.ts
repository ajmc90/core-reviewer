/**
 * Staleness signals — inline banner above Start Review + helpers shared with
 * the confirm-run flow. The banner is non-blocking: it informs and offers
 * "Pull now" / "Fetch" actions, but the user can ignore it and still start
 * the review. The Start flow may surface the same warnings inside the cost
 * modal (when one fires) or as a small dedicated modal (when no cost modal
 * fires) — both routes are handled here.
 *
 * The host sends a `staleness` message in response to a `requestStaleness`
 * request whenever the (base, head) pair changes. The same reqId-dedup
 * pattern used by aheadBehind keeps late responses from clobbering the
 * current state.
 */
export const STALENESS = `
  // Threshold above which a "last fetch" age becomes worth showing. Anything
  // newer is noise — fetch ran recently, no nudge needed.
  const STALENESS_FETCH_HOURS_THRESHOLD = 6;

  function requestStaleness(){
    if (!state.selectedBase || !state.selectedHead){
      state.stalenessReqId = ''; state.staleness = null; renderStaleness(); return;
    }
    if (state.selectedBase === state.selectedHead){
      state.stalenessReqId = ''; state.staleness = null; renderStaleness(); return;
    }
    const reqId = String(Math.random());
    state.stalenessReqId = reqId;
    // Selection changed — clear the dismiss bit so the new pair gets a fresh
    // chance to surface its banner.
    state.stalenessDismissed = false;
    vscode.postMessage({type:'requestStaleness', base: state.selectedBase, head: state.selectedHead, reqId});
  }

  /** Format an ISO date as "Nh" / "Nd" / "Nm". Used for the last-fetch chip. */
  function ageSince(iso){
    if (!iso) return null;
    const then = Date.parse(iso);
    if (!Number.isFinite(then)) return null;
    const mins = Math.max(0, Math.round((Date.now() - then) / 60000));
    if (mins < 60) return tMsg('stale.ageMinutes', {n: mins});
    const hrs = Math.round(mins / 60);
    if (hrs < 48) return tMsg('stale.ageHours', {n: hrs});
    const days = Math.round(hrs / 24);
    return tMsg('stale.ageDays', {n: days});
  }

  /**
   * Distill the raw staleness payload into the human-readable rows the
   * banner / modal renders. Empty array = nothing worth showing.
   *
   * Rules:
   *   - base behind upstream  → \"X is N behind origin/X\"
   *   - head behind upstream  → \"feat is N behind origin/feat\"
   *   - head behind base      → \"feat is N behind main\" (rebase nudge)
   *   - last fetch old        → \"Last fetch was Nh ago\"
   *
   * The base-ahead-of-base-upstream case is intentionally ignored: a local
   * commit on main that hasn't been pushed is the user's WIP, not a
   * staleness signal that should nag them.
   */
  function distillStaleness(s){
    if (!s) return [];
    const rows = [];
    if (s.baseVsUpstream && s.baseVsUpstream.behind > 0){
      // baseVsUpstream is aheadBehind(base@upstream, base):
      //   behind = commits on the upstream not yet on local → "local is N
      //   behind upstream" — exactly what we want to flag here.
      //   ahead  = local commits not yet pushed (user's own WIP, ignored).
      const upstream = (state.branches.find(b => b.name === s.base) || {}).upstream || ('origin/' + s.base);
      rows.push({
        kind: 'baseBehindUpstream',
        text: tMsg('stale.baseBehindUpstream', {branch: s.base, n: s.baseVsUpstream.behind, upstream: upstream}),
        pullable: s.base,
      });
    }
    if (s.headVsUpstream && s.headVsUpstream.behind > 0){
      const upstream = (state.branches.find(b => b.name === s.head) || {}).upstream || ('origin/' + s.head);
      rows.push({
        kind: 'headBehindUpstream',
        text: tMsg('stale.headBehindUpstream', {branch: s.head, n: s.headVsUpstream.behind, upstream: upstream}),
        pullable: s.head,
      });
    }
    if (s.headVsBase && s.headVsBase.behind > 0){
      // aheadBehind(base, head) returns {ahead: commits on head not in base,
      // behind: commits on base not in head}. behind > 0 = head is missing
      // recent base commits. No direct pull fix — needs rebase/merge.
      rows.push({
        kind: 'headBehindBase',
        text: tMsg('stale.headBehindBase', {head: s.head, base: s.base, n: s.headVsBase.behind}),
        pullable: null,
      });
    }
    if (s.lastFetchISO){
      const ageMs = Date.now() - Date.parse(s.lastFetchISO);
      if (Number.isFinite(ageMs) && ageMs > STALENESS_FETCH_HOURS_THRESHOLD * 3600 * 1000){
        rows.push({
          kind: 'fetchAged',
          text: tMsg('stale.fetchAged', {age: ageSince(s.lastFetchISO)}),
          pullable: null,
          fetchable: true,
        });
      }
    }
    return rows;
  }

  /**
   * True if there's something worth surfacing to the user before they hit
   * Start. The dismiss bit suppresses the banner BUT NOT the pre-start
   * check — staleness is important enough to warrant a second nudge at
   * the moment of commitment.
   */
  function hasStalenessRows(){
    return distillStaleness(state.staleness).length > 0;
  }

  function renderStaleness(){
    const el = $('#stale-banner');
    if (!el) return;
    const rows = distillStaleness(state.staleness);
    if (rows.length === 0 || state.stalenessDismissed){
      el.innerHTML = '';
      el.setAttribute('data-empty', '1');
      return;
    }
    el.removeAttribute('data-empty');
    // Buttons: "Pull now" appears if any row is pullable; "Fetch" only when
    // the only signal is fetch-age (since Fetch alone won't fix a behind-base
    // situation — we don't want to mislead the user into thinking it does).
    const anyPullable = rows.some(r => !!r.pullable);
    const onlyFetchAge = rows.length === 1 && rows[0].kind === 'fetchAged';
    const actions = [];
    if (anyPullable){
      actions.push('<button type="button" class="btn btn--xs btn--primary" data-stale-action="pull">' + esc(tMsg('stale.actionPull')) + '</button>');
    } else if (onlyFetchAge){
      actions.push('<button type="button" class="btn btn--xs btn--primary" data-stale-action="fetch">' + esc(tMsg('stale.actionFetch')) + '</button>');
    }
    actions.push('<button type="button" class="btn btn--xs btn--ghost" data-stale-action="dismiss">' + esc(tMsg('stale.actionDismiss')) + '</button>');
    el.innerHTML =
      '<div class="stale-banner__head">' +
        '<span class="stale-banner__icon" aria-hidden="true">⚠</span>' +
        '<strong class="stale-banner__title">' + esc(tMsg('stale.bannerTitle')) + '</strong>' +
      '</div>' +
      '<ul class="stale-banner__rows">' +
        rows.map(r => '<li>' + esc(r.text) + '</li>').join('') +
      '</ul>' +
      '<div class="stale-banner__actions">' + actions.join('') + '</div>';
  }

  /**
   * Kick off a ff-only pull of whichever local branches in (base, head)
   * are actually pullable (i.e. local, with an upstream). Remote refs
   * are skipped server-side; this just gathers the candidates.
   */
  function triggerPullBoth(){
    if (state.pulling) return;
    const candidates = [];
    if (state.selectedBase && !state.selectedBase.includes('/')) candidates.push(state.selectedBase);
    if (state.selectedHead && !state.selectedHead.includes('/') && state.selectedHead !== state.selectedBase) candidates.push(state.selectedHead);
    if (candidates.length === 0){
      // Nothing to pull (both selections are remote refs). Fall back to a
      // fetch — that's the closest equivalent for remote refs.
      vscode.postMessage({type:'fetchBranches', prune:true});
      return;
    }
    state.pulling = true;
    const b = $('#btn-pull');
    if (b){ b.setAttribute('aria-disabled','true'); b.innerHTML = '<span aria-hidden="true">⇣</span> '+esc(tMsg('panel.pulling')); }
    vscode.postMessage({type:'pullBranches', branches: candidates});
  }

  // Banner action delegation. The same handler covers "pull", "fetch",
  // and "dismiss".
  document.addEventListener('click', (ev) => {
    const t = ev.target instanceof HTMLElement ? ev.target : null;
    if (!t) return;
    const btn = t.closest('[data-stale-action]');
    if (!btn) return;
    const a = btn.getAttribute('data-stale-action');
    if (a === 'pull') triggerPullBoth();
    else if (a === 'fetch') vscode.postMessage({type:'fetchBranches', prune:true});
    else if (a === 'dismiss'){
      state.stalenessDismissed = true;
      renderStaleness();
    }
  });

  /**
   * Pre-start staleness gate. Called from the Start handler BEFORE the cost
   * modal decision. Returns:
   *   - 'proceed'   : no staleness, go straight to maybeConfirmAndStart.
   *   - 'embed'     : staleness exists; caller should embed warnings inside
   *                   the cost modal (cost modal will fire).
   *   - 'modal'     : staleness exists AND cost modal will NOT fire; show a
   *                   dedicated small modal first.
   */
  function staleStartGate(){
    if (!hasStalenessRows()) return { mode: 'proceed' };
    const est = state.estimate;
    const persisted = (vscode.getState && vscode.getState()) || {};
    const userThreshold = typeof persisted.costConfirmThreshold === 'number'
      ? persisted.costConfirmThreshold
      : 200000;
    const costModalFires = !!(est && est.centralTokens >= userThreshold);
    return { mode: costModalFires ? 'embed' : 'modal' };
  }

  /**
   * Small dedicated modal for the staleness-only case. Mirrors the
   * cost-confirm modal's structure so it feels like the same family,
   * but has three actions (Pull+Review / Review anyway / Cancel) and no
   * suppression checkbox — this is a per-pair concern, not a global one.
   */
  function openStalenessModal(onConfirm){
    const existing = document.getElementById('stale-confirm');
    if (existing) existing.remove();
    const rows = distillStaleness(state.staleness);
    const anyPullable = rows.some(r => !!r.pullable);

    const overlay = document.createElement('div');
    overlay.id = 'stale-confirm';
    overlay.className = 'cost-confirm-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'stale-confirm-title');
    overlay.innerHTML =
      '<div class="cost-confirm-modal" role="document">' +
        '<header class="cost-confirm-modal__head">' +
          '<h3 id="stale-confirm-title" class="cost-confirm-modal__title">' +
            '<span class="cost-confirm-modal__icon" aria-hidden="true">⚠</span> ' +
            esc(tMsg('stale.modalTitle')) +
          '</h3>' +
          '<button type="button" class="cost-confirm-modal__close" aria-label="' + escAttr(tMsg('cost.close')) + '" data-stale-modal="cancel">×</button>' +
        '</header>' +
        '<div class="cost-confirm-modal__body">' +
          '<p class="cost-confirm-modal__sub">' + esc(tMsg('stale.modalBody')) + '</p>' +
          '<ul class="cost-confirm-modal__factors">' +
            rows.map(r => '<li>' + esc(r.text) + '</li>').join('') +
          '</ul>' +
        '</div>' +
        '<footer class="cost-confirm-modal__actions">' +
          '<button type="button" class="btn btn--ghost" data-stale-modal="cancel">' + esc(tMsg('stale.modalCancel')) + '</button>' +
          '<button type="button" class="btn btn--ghost" data-stale-modal="anyway">' + esc(tMsg('stale.modalReviewAnyway')) + '</button>' +
          (anyPullable
            ? '<button type="button" class="btn btn--primary" data-stale-modal="pull">' + esc(tMsg('stale.modalPullAndReview')) + '</button>'
            : '') +
        '</footer>' +
      '</div>';
    document.body.appendChild(overlay);
    const primary = overlay.querySelector('[data-stale-modal="pull"]') || overlay.querySelector('[data-stale-modal="anyway"]');
    if (primary && primary instanceof HTMLElement) primary.focus();

    const close = () => {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      // Clear any queued post-pull start callback — if the user closed
      // the modal without choosing Pull, there's no review to start
      // when a later (unrelated) pull completes.
      state.pendingStartAfterPull = null;
    };
    const onKey = (ev) => { if (ev.key === 'Escape'){ ev.preventDefault(); close(); } };
    document.addEventListener('keydown', onKey);

    overlay.addEventListener('click', (ev) => {
      const target = ev.target;
      if (!(target instanceof HTMLElement)) return;
      if (target === overlay){ close(); return; }
      const action = target.closest('[data-stale-modal]');
      if (!action) return;
      const a = action.getAttribute('data-stale-modal');
      if (a === 'cancel'){ close(); return; }
      if (a === 'anyway'){ close(); onConfirm(); return; }
      if (a === 'pull'){
        // Kick off the pull, then start the review when pullDone arrives.
        close();
        state.pendingStartAfterPull = onConfirm;
        triggerPullBoth();
      }
    });
  }
`;
