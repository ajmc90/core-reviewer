/**
 * Right pane "state surface" — what fills the right pane when there is no
 * findings card to render. Three modes:
 *
 *   idle (welcome)        no review running, no findings, no result
 *                         → hero + branch/diff preview + 4 phase cards
 *                         + CTA mirror of the left Start button + tips
 *   in-progress           isRunning is true, no findings have arrived yet
 *                         → tokens used live + files reviewed (changeMap)
 *                         + skeleton placeholders + waiting hint
 *   message               clean review (zero findings) or filter mismatch
 *                         → short text message, same vertical centering
 *
 * When at least one finding exists, this surface stays hidden and the
 * findings grid owns the space; the in-progress signals migrate to the
 * sticky header (rendered by renderInProgressHeader, below).
 *
 * All three modes share one container (#right-state) so the transition
 * between them is a single innerHTML swap — no z-index dance, no
 * cross-fade glitches.
 */
export const RIGHT_PANE_STATE = `
  /** Sum of all per-pass token usage so far. Tokens are the universal unit —
   *  billing varies between subscription and API users, so we never surface
   *  dollar amounts in the UI. */
  function tokensSpentSoFar(){
    let total = 0;
    state.steps.forEach(function(info){
      const m = info && info.metrics;
      if (!m) return;
      if (typeof m.inTokens === 'number') total += m.inTokens;
      if (typeof m.outTokens === 'number') total += m.outTokens;
    });
    return total;
  }

  function estimatedTokens(){
    const e = state.estimate;
    if (!e) return null;
    // estimate carries a tokens object with input/output projections; we add
    // them so the displayed value matches what we compare against.
    if (typeof e.totalTokens === 'number') return e.totalTokens;
    const t = e.tokens || {};
    const sum = (t.input || 0) + (t.output || 0) + (t.cacheCreate || 0) + (t.cacheRead || 0);
    return sum > 0 ? sum : null;
  }

  function fmtTokenCount(n){
    if (n == null || !isFinite(n)) return '0';
    if (n >= 1_000_000) return (n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1) + 'M';
    if (n >= 1_000) return (n / 1_000).toFixed(n >= 10_000 ? 0 : 1) + 'k';
    return String(Math.round(n));
  }

  function visibleFindingsCount(){
    let n = 0;
    for (let i = 0; i < state.findings.length; i++){
      const f = state.findings[i];
      if (f.dismissed) continue;
      if (f.decision === 'drop' || f.decision === 'merge') continue;
      n++;
    }
    return n;
  }

  /** Detect the host OS via navigator.platform. Used to pick which
   *  shortcut to bold (Cmd vs Ctrl). Falls back to "mac-ish" — most
   *  Claude Code users are on macOS today. */
  function isMacLike(){
    const p = (navigator && navigator.platform) || '';
    return /Mac|iPhone|iPad/.test(p);
  }

  // Rotating tips for the welcome panel. We pick deterministically from a
  // hash of the day so the same user doesn't see the same tip every panel
  // open — but doesn't see it shuffle on every render either.
  function pickWelcomeTip(){
    // privacy is pinned in the action block (always visible), so don't
    // surface it here too — would feel duplicated on every other day.
    const tips = [
      tMsg('welcome.tip.live'),
      tMsg('welcome.tip.fix'),
      tMsg('welcome.tip.cost'),
      tMsg('welcome.tip.session'),
      tMsg('welcome.tip.languages'),
    ];
    const day = Math.floor(Date.now() / 86_400_000);
    return tips[day % tips.length];
  }

  // ── WELCOME PANEL (idle) ─────────────────────────────────────────
  function buildWelcomePanel(){
    const mac = isMacLike();
    const keyMac = '<kbd>⌘</kbd>+<kbd>⌥</kbd>+<kbd>R</kbd>';
    const keyWin = '<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>R</kbd>';
    const shortcutLine = mac
      ? tMsg('welcome.runShortcut', { keyMac: keyMac, keyWin: keyWin })
      : tMsg('welcome.runShortcut', { keyMac: keyWin, keyWin: keyMac });

    // Preview block: branches + diff + estimate, mirror of the run card chips
    // but rendered more prominently because this IS the panel's main pitch.
    const hasBranches = !!(state.selectedBase && state.selectedHead);
    const sameBranch = hasBranches && state.selectedBase === state.selectedHead;
    const branchesOk = hasBranches && !sameBranch;
    const previewLines = [];
    if (branchesOk){
      previewLines.push(
        '<div class="welcome-preview__row welcome-preview__row--branches">' +
          '<span class="welcome-preview__icon" aria-hidden="true">⎇</span>' +
          '<span class="welcome-preview__val">' +
            esc(tMsg('welcome.previewBranches', { head: state.selectedHead, base: state.selectedBase })) +
          '</span>' +
        '</div>'
      );
      // Diff stats: the host bundles filesChanged/linesAdded/linesRemoved
      // into the estimate response (there is no separate diffStat endpoint
      // from the client). So we read them off state.estimate when present,
      // and fall back to state.abResult only if a future host wires raw
      // diff stats there. Loading state mirrors estimateLoading so the
      // spinner clears the moment the estimate roundtrip resolves —
      // previously we keyed on abReqId, which is set by aheadBehind (a
      // separate request that never carries filesChanged), leaving the
      // spinner stuck forever.
      const estObj = state.estimate;
      const ab = state.abResult;
      const diffFiles = (estObj && typeof estObj.filesChanged === 'number')
        ? estObj.filesChanged
        : (ab && typeof ab.filesChanged === 'number' ? ab.filesChanged : null);
      const diffAdds = (estObj && typeof estObj.linesAdded === 'number')
        ? estObj.linesAdded
        : (ab && typeof ab.additions === 'number' ? ab.additions : 0);
      const diffDels = (estObj && typeof estObj.linesRemoved === 'number')
        ? estObj.linesRemoved
        : (ab && typeof ab.deletions === 'number' ? ab.deletions : 0);
      if (diffFiles != null){
        previewLines.push(
          '<div class="welcome-preview__row">' +
            '<span class="welcome-preview__icon" aria-hidden="true">≡</span>' +
            '<span class="welcome-preview__val">' +
              esc(tMsg('welcome.previewDiff', {
                files: diffFiles,
                adds: diffAdds,
                dels: diffDels,
              })) +
            '</span>' +
          '</div>'
        );
      } else if (state.estimateLoading){
        previewLines.push(
          '<div class="welcome-preview__row welcome-preview__row--muted welcome-preview__row--loading">' +
            '<span class="welcome-preview__icon welcome-preview__icon--spin" aria-hidden="true">' +
              '<span class="welcome-preview__spinner"></span>' +
            '</span>' +
            '<span class="welcome-preview__val welcome-preview__val--shimmer">'+esc(tMsg('welcome.previewDiffLoading'))+'</span>' +
          '</div>'
        );
      }
      // Estimate row mirrors the cost pill but in token terms. Only render
      // when we have one — no point in a placeholder if estimate is null.
      const est = estimatedTokens();
      if (est != null){
        // Depth label: only fast/deep have a canonical preset chip; for
        // balanced/obsessive we just show the raw depth name.
        const depthLabel = state.depth === 'fast'
          ? tMsg('panel.presetFast')
          : state.depth === 'deep'
          ? tMsg('panel.presetDeep')
          : state.depth;
        const presetLabel = tMsg('welcome.previewPreset', { label: depthLabel });
        previewLines.push(
          '<div class="welcome-preview__row">' +
            '<span class="welcome-preview__icon" aria-hidden="true">◴</span>' +
            '<span class="welcome-preview__val">' +
              esc(tMsg('welcome.previewEstimate', {
                tokens: fmtTokenCount(est),
                presetLabel: presetLabel,
              })) +
            '</span>' +
          '</div>'
        );
      } else if (state.estimateLoading){
        previewLines.push(
          '<div class="welcome-preview__row welcome-preview__row--muted welcome-preview__row--loading">' +
            '<span class="welcome-preview__icon welcome-preview__icon--spin" aria-hidden="true">' +
              '<span class="welcome-preview__spinner"></span>' +
            '</span>' +
            '<span class="welcome-preview__val welcome-preview__val--shimmer">'+esc(tMsg('welcome.previewEstimateLoading'))+'</span>' +
          '</div>'
        );
      }
    } else {
      // No branches yet → friendly nudge instead of a blank preview block.
      previewLines.push(
        '<div class="welcome-preview__row welcome-preview__row--muted welcome-preview__row--hint">' +
          '<span class="welcome-preview__icon" aria-hidden="true">←</span>' +
          '<span class="welcome-preview__val">'+esc(tMsg('welcome.pickBranches'))+'</span>' +
        '</div>'
      );
    }

    // 4 phase cards. Walk PHASE_ORDER so the labels match the live progress
    // chips users will see once they start the run.
    const phaseCards = PHASE_ORDER.map(function(p, idx){
      return '<li class="welcome-phase" data-phase="'+escAttr(p)+'">' +
        '<span class="welcome-phase__num" aria-hidden="true">'+(idx+1)+'</span>' +
        '<span class="welcome-phase__title">'+esc(tMsg('phase.'+p))+'</span>' +
        '<span class="welcome-phase__hint">'+esc(tMsg('phase.'+p+'.hint'))+'</span>' +
      '</li>';
    }).join('');

    // The CTA acts as a proxy click on #btn-start. When branchesOk is false
    // we keep the same proxy behavior (#btn-start is also disabled, so it's
    // a no-op visually) but mute the visual so the user is invited to pick
    // branches on the left instead of clicking a dead button here.
    const ctaState = branchesOk ? 'ready' : 'blocked';

    return ''
      + '<div class="welcome">'
      +   '<header class="welcome__head">'
      +     '<span class="welcome__eyebrow"><span class="welcome__dot" aria-hidden="true"></span>'+esc(tMsg('welcome.eyebrow'))+'</span>'
      +     '<h2 class="welcome__title">'+esc(tMsg('welcome.readyTitle'))+'</h2>'
      +     '<p class="welcome__tagline">'+esc(tMsg('welcome.tagline'))+'</p>'
      +   '</header>'
      +   '<section class="welcome-preview" aria-label="'+escAttr(tMsg('welcome.readyTitle'))+'">'
      +     previewLines.join('')
      +   '</section>'
      +   '<section class="welcome-phases" aria-labelledby="welcome-phases-title">'
      +     '<h3 class="welcome-phases__title" id="welcome-phases-title">'+esc(tMsg('welcome.phasesTitle'))+'</h3>'
      +     '<ol class="welcome-phases__list">'+phaseCards+'</ol>'
      +   '</section>'
      +   '<div class="welcome-action" data-state="'+ctaState+'">'
      +     '<button type="button" class="welcome-cta__btn" id="welcome-run">'
      +       '<span class="welcome-cta__icon" aria-hidden="true">▶</span>'
      +       '<span class="welcome-cta__label">'+esc(tMsg('welcome.runCta'))+'</span>'
      +     '</button>'
      +     '<p class="welcome-action__shortcut">'+shortcutLine+'</p>'
      +     '<div class="welcome-action__divider" aria-hidden="true"></div>'
      +     '<p class="welcome-action__note">'
      +       '<span class="welcome-action__note-icon" aria-hidden="true">🔒</span>'
      +       '<span>'+esc(tMsg('welcome.tip.privacy'))+'</span>'
      +     '</p>'
      +   '</div>'
      +   '<aside class="welcome-tip" role="note">'
      +     '<span class="welcome-tip__icon" aria-hidden="true">💡</span>'
      +     '<span class="welcome-tip__text">'+esc(pickWelcomeTip())+'</span>'
      +   '</aside>'
      + '</div>';
  }

  // ── CINEMATIC IN-PROGRESS PANEL (no partial findings revealed) ────
  //
  // While a review is running, the right pane becomes the show: a hero stage
  // that names the current phase, a vertical phase rail with progress
  // connectors, the live pass timeline (moved from the left pane), a live
  // signals strip with token / files / passes / discoveries stats, and a
  // tease chip that honestly evolves through "pending critique" → "refining
  // now" → "critique complete" so the user is never misled about whether
  // the visible discoveries count is the final number.
  //
  // No findings are revealed here — the user explicitly asked that the full
  // findings list lands in ONE reveal at the end of the run.
  function buildInProgressPanel(){
    return ''
      + '<div class="cinema" data-discoveries-state="'+escAttr(state.discoveriesPhase||'idle')+'">'
      +   buildCinemaStage()
      +   buildCinemaPasses()
      +   buildCinemaSignals()
      +   buildCinemaCurtain()
      + '</div>';
  }

  /** Hero stage — eyebrow, title, hint, and a horizontal phase progress bar. */
  function buildCinemaStage(){
    const idx = currentPhaseIndex();
    const total = PHASE_ORDER.length;
    const elapsed = state.runStartedAt ? fmtElapsed(Date.now() - state.runStartedAt) : '0s';
    const phaseName = idx >= 0 ? PHASE_ORDER[idx] : null;
    const eyebrow = idx >= 0
      ? tMsg('progress.stageEyebrow', { current: idx + 1, total: total })
      : tMsg('progress.stageEyebrowPrep');
    const title = phaseName ? tMsg('phase.' + phaseName) : tMsg('progress.stagePrepTitle');
    const hint = phaseName ? tMsg('phase.' + phaseName + '.hint') : tMsg('progress.stagePrepHint');

    // Phase progress bar: 4 segments (one per phase). The one that matches the
    // current phase index gets the 'active' state (shimmer); previous ones are
    // 'done' (solid); future ones are 'pending' (dim).
    const segments = PHASE_ORDER.map(function(p, i){
      const state = i < idx ? 'done' : (i === idx ? 'active' : 'pending');
      return '<li class="cinema-stage__seg" data-state="'+state+'" data-phase="'+escAttr(p)+'">' +
        '<span class="cinema-stage__seg-bar" aria-hidden="true"></span>' +
        '<span class="cinema-stage__seg-label">'+esc(tMsg('phase.'+p))+'</span>' +
      '</li>';
    }).join('');

    return ''
      + '<header class="cinema-stage">'
      +   '<div class="cinema-stage__head">'
      +     '<div class="cinema-stage__lead">'
      +       '<span class="cinema-stage__eyebrow">'
      +         '<span class="cinema-stage__pulse" aria-hidden="true"></span>'
      +         '<span class="cinema-stage__eyebrow-text" id="cinema-eyebrow">'+esc(eyebrow)+'</span>'
      +       '</span>'
      +       '<h2 class="cinema-stage__title" id="cinema-title">'+esc(title)+'</h2>'
      +       '<p class="cinema-stage__hint" id="cinema-hint">'+esc(hint)+'</p>'
      +     '</div>'
      +     '<div class="cinema-stage__timer" id="cinema-elapsed" aria-live="polite" title="'+escAttr(tMsg('progress.statElapsedLabel'))+'">'
      +       '<span class="cinema-stage__timer-icon" aria-hidden="true">◴</span>'
      +       '<span class="cinema-stage__timer-val" id="cinema-elapsed-val">'+esc(elapsed)+'</span>'
      +     '</div>'
      +   '</div>'
      +   '<ol class="cinema-stage__progress" id="cinema-phases" aria-label="'+escAttr(tMsg('phase.discovery'))+'">'+segments+'</ol>'
      + '</header>';
  }

  /** Pass activity: the timeline of pass cards, embedded here during the run.
   * The timeline DOM node (#timeline) physically moves into this container so
   * the existing renderTimeline() updater keeps working unchanged. */
  function buildCinemaPasses(){
    return ''
      + '<section class="cinema-passes" aria-labelledby="cinema-passes-title">'
      +   '<header class="cinema-passes__head">'
      +     '<h3 class="cinema-passes__title" id="cinema-passes-title">'+esc(tMsg('progress.passesHeader'))+'</h3>'
      +     '<span class="cinema-passes__hint" id="cinema-passes-hint">'+esc(tMsg('progress.passesHeaderHint'))+'</span>'
      +     '<span class="cinema-passes__counter" id="cinema-passes-counter"></span>'
      +   '</header>'
      +   '<div class="cinema-passes__slot" id="cinema-passes-slot" aria-live="polite"></div>'
      + '</section>';
  }

  /** Live signals strip — four stat tiles (tokens, files, passes, discoveries)
   * with the discoveries tile carrying the evolving 'pending critique' chip.
   * Updated in place by updateInProgressLiveBits() on each 1s tick. */
  function buildCinemaSignals(){
    // String-concat carefully: every line MUST start with a single plus so
    // each fragment lands as a string addend. A double plus would parse as
    // a unary-plus on a string, which produces NaN and once surfaced in the
    // panel as "NaNNaNNaN".
    return ''
      + '<section class="cinema-signals" aria-label="'+escAttr(tMsg('progress.statsHeader'))+'">'
      +   '<header class="cinema-signals__head">'
      +     '<h3 class="cinema-signals__title">'+esc(tMsg('progress.statsHeader'))+'</h3>'
      +   '</header>'
      +   '<div class="cinema-signals__grid">'
      +     buildSignalTile('tokens', tMsg('progress.statTokensLabel'), 'tokens')
      +     buildSignalTile('files', tMsg('progress.statFilesLabel'), 'files')
      +     buildSignalTile('passes', tMsg('progress.statPassesLabel'), 'passes')
      +     buildSignalTile('discoveries', tMsg('progress.statDiscoveriesLabel'), 'discoveries')
      +   '</div>'
      + '</section>';
  }

  function buildSignalTile(key, label, kind){
    // Each tile shares the same skeleton — id'd parts get updated in place
    // by updateInProgressLiveBits() so the 1s tick never blows away the DOM.
    return '<div class="cinema-tile" data-kind="'+escAttr(kind)+'">' +
      '<span class="cinema-tile__label">'+esc(label)+'</span>' +
      '<span class="cinema-tile__value" id="cinema-tile-'+escAttr(key)+'-val">—</span>' +
      '<span class="cinema-tile__sub" id="cinema-tile-'+escAttr(key)+'-sub"></span>' +
    '</div>';
  }

  /** Bottom-of-panel curtain — the honest "no findings until the end"
   * message. Calmer than the prior skeleton placeholders; communicates
   * intent instead of pretending findings are about to appear. */
  function buildCinemaCurtain(){
    return ''
      + '<aside class="cinema-curtain" role="note">'
      +   '<div class="cinema-curtain__icon" aria-hidden="true">'
      +     '<svg viewBox="0 0 24 24" width="22" height="22"><path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" d="M4 6h16M6 6v12c0 1 .5 1.5 1.5 1.5h9c1 0 1.5-.5 1.5-1.5V6M9 11v5M15 11v5"/></svg>'
      +   '</div>'
      +   '<div class="cinema-curtain__body">'
      +     '<h4 class="cinema-curtain__title">'+esc(tMsg('progress.curtainTitle'))+'</h4>'
      +     '<p class="cinema-curtain__hint">'+esc(tMsg('progress.curtainBody'))+'</p>'
      +   '</div>'
      +   '<button type="button" class="cinema-curtain__stop" id="cinema-stop" title="'+escAttr(tMsg('progress.stopRunHint'))+'">'
      +     '<span class="cinema-curtain__stop-icon" aria-hidden="true"></span>'
      +     '<span class="cinema-curtain__stop-label">'+esc(tMsg('progress.stopRun'))+'</span>'
      +   '</button>'
      + '</aside>';
  }

  /** Resolve current phase to an index in PHASE_ORDER, falling back to the
   *  furthest phase any started step has reached (so the rail keeps moving
   *  forward even on the brief gaps between phaseStart events). */
  function currentPhaseIndex(){
    let idx = state.currentPhase ? PHASE_ORDER.indexOf(state.currentPhase) : -1;
    if (idx >= 0) return idx;
    // Derive from steps: pick the max phase index of any started pass.
    let max = -1;
    for (const [pass] of state.steps){
      const def = PASS_DEFS.find(function(p){ return p.key === pass; });
      if (!def) continue;
      const pi = PHASE_ORDER.indexOf(def.phase);
      if (pi > max) max = pi;
    }
    return max;
  }

  /** Total + done counts across actionable passes for the passes tile. */
  function passesProgress(){
    const ACTIONABLE = new Set(['structural','explore','security','performance','accessibility','tests','gaps','permute','critique']);
    let total = 0, done = 0;
    // Use selected passes as the denominator (state.passes); a pass that was
    // toggled off doesn't count.
    for (const k of Object.keys(state.passes || {})){
      if (state.passes[k] && ACTIONABLE.has(k)) total++;
    }
    for (const [pass, info] of state.steps){
      if (!ACTIONABLE.has(pass)) continue;
      if (info && (info.status === 'done' || info.status === 'skipped' || info.status === 'error')) done++;
    }
    if (done > total) total = done;
    return { done, total };
  }

  /** Total discoveries the user will see in the panel at this moment.
   *
   *  CRITIQUE SUBTLETY — a critique pass emits findings with replaceAll=true,
   *  meaning "here is the NEW visible set, throw away whatever was there".
   *  While critique is streaming, its findings sit in a per-pass buffer that
   *  has not yet replaced state.findings (we wait for passDone to swap, to
   *  avoid flicker). If we naively summed state.findings + every pending
   *  buffer here, during critique we would report "old findings + new
   *  findings" — exactly the bug the user reported (48 mid-run vs 24 at
   *  the end). The sidebar's eventReducer.ts handles the same case by
   *  RESETTING its count on the first replaceAll event.
   *
   *  Algorithm:
   *    1. If any pending buffer is replaceAll → that buffer alone is the
   *       new authoritative visible set (minus its own drop/merge audit-
   *       trail rows). Ignore state.findings entirely, because once the
   *       buffer flushes it WILL replace them.
   *    2. Otherwise → state.findings (live, minus dismissed + drop/merge)
   *       PLUS the contents of every additive pending buffer (those will
   *       merely append on passDone).
   *
   *  Either way we exclude dismissed + drop/merge so the displayed number
   *  matches what the final findings grid will actually show.
   */
  function discoveriesSoFar(){
    function visibleFromBuffer(buf){
      let n = 0;
      if (!Array.isArray(buf)) return 0;
      for (const f of buf){
        if (!f) continue;
        if (f.dismissed) continue;
        if (f.decision === 'drop' || f.decision === 'merge') continue;
        n++;
      }
      return n;
    }
    // 1) replaceAll mode — find it once; there should be at most one pass
    //    in replaceAll mode at any given time (critique), but loop defensively.
    //    Edge case: the very first moments of critique have an empty buffer
    //    (the pass started but no finding has streamed in yet). Reporting
    //    zero would be a jarring drop from "N pre-critique" to "0 refining"
    //    that gets immediately walked back. Only switch to buffer-only mode
    //    once the buffer has at least one item — until then, the prior
    //    discoveries are still the truth.
    let replaceBuf = null;
    state.pendingByPass.forEach(function(buf){
      if (buf && buf.replaceAll && !replaceBuf) replaceBuf = buf;
    });
    if (replaceBuf && replaceBuf.length > 0){
      return visibleFromBuffer(replaceBuf);
    }
    // 2) additive mode — flushed findings + every pending additive buffer
    let n = 0;
    for (const f of state.findings){
      if (f.dismissed) continue;
      if (f.decision === 'drop' || f.decision === 'merge') continue;
      n++;
    }
    state.pendingByPass.forEach(function(buf){
      n += visibleFromBuffer(buf);
    });
    return n;
  }

  /** The evolving sub-label on the discoveries tile — same data point, but
   *  the wording changes as the lifecycle advances so the user knows whether
   *  the count is provisional or final. */
  function discoveriesPhaseLabel(){
    const phase = state.discoveriesPhase || 'idle';
    if (phase === 'final') return tMsg('progress.discoveriesStateFinal');
    if (phase === 'refining') return tMsg('progress.discoveriesStateRefining');
    if (phase === 'pending') return tMsg('progress.discoveriesStatePending');
    return '';
  }

  // ── MESSAGE (no-match / clean-review fallback) ───────────────────
  function buildMessagePanel(text){
    return ''
      + '<div class="state-msg">'
      +   '<p>'+esc(text)+'</p>'
      + '</div>';
  }

  // ── STICKY HEADER (legacy, now just a tear-down) ──────────────────
  // Findings no longer reveal during a run, so the sticky header pattern
  // (live signals overlay on top of a populated findings grid) no longer
  // applies. This stays as a tear-down so any stray #progress-sticky from
  // a prior panel state gets removed on the next paint.
  function renderInProgressHeader(){
    const host = $('#progress-sticky');
    if (host) host.remove();
  }

  // Incremental update of the cinematic in-progress panel. Touches only the
  // numbers + chip wording + phase rail state so the 1s tick can run without
  // destroying the DOM (which would restart shimmer animations + tear down
  // the moved-in timeline node).
  function updateInProgressLiveBits(){
    // ── elapsed ─────────────────────────────────────────────────────
    const elapsedEl = $('#cinema-elapsed-val');
    if (elapsedEl && state.runStartedAt){
      elapsedEl.textContent = fmtElapsed(Date.now() - state.runStartedAt);
    }

    // ── stage hero ─────────────────────────────────────────────────
    const idx = currentPhaseIndex();
    const total = PHASE_ORDER.length;
    const phaseName = idx >= 0 ? PHASE_ORDER[idx] : null;
    const eyebrowEl = $('#cinema-eyebrow');
    if (eyebrowEl){
      eyebrowEl.textContent = idx >= 0
        ? tMsg('progress.stageEyebrow', { current: idx + 1, total: total })
        : tMsg('progress.stageEyebrowPrep');
    }
    const titleEl = $('#cinema-title');
    if (titleEl){
      titleEl.textContent = phaseName ? tMsg('phase.' + phaseName) : tMsg('progress.stagePrepTitle');
    }
    const hintEl = $('#cinema-hint');
    if (hintEl){
      hintEl.textContent = phaseName ? tMsg('phase.' + phaseName + '.hint') : tMsg('progress.stagePrepHint');
    }
    // Update the segment states without rebuilding the list so the CSS
    // active-shimmer animation stays continuous as the phase advances.
    const segs = document.querySelectorAll('#cinema-phases .cinema-stage__seg');
    segs.forEach(function(seg, i){
      const next = i < idx ? 'done' : (i === idx ? 'active' : 'pending');
      if (seg.getAttribute('data-state') !== next) seg.setAttribute('data-state', next);
    });

    // ── tokens tile ────────────────────────────────────────────────
    const tokens = tokensSpentSoFar();
    const tokensValEl = $('#cinema-tile-tokens-val');
    if (tokensValEl) tokensValEl.textContent = tokens > 0 ? fmtTokenCount(tokens) : '0';
    const tokensSubEl = $('#cinema-tile-tokens-sub');
    if (tokensSubEl){
      const est = estimatedTokens();
      tokensSubEl.textContent = est != null
        ? tMsg('progress.tokensEstimated', { tokens: fmtTokenCount(est) })
        : '';
    }

    // ── files tile ────────────────────────────────────────────────
    const files = (state.changeMap && state.changeMap.length) || 0;
    const filesValEl = $('#cinema-tile-files-val');
    if (filesValEl) filesValEl.textContent = String(files);
    const filesSubEl = $('#cinema-tile-files-sub');
    if (filesSubEl){
      filesSubEl.textContent = files === 0
        ? tMsg('progress.filesReviewedNone')
        : files === 1
        ? tMsg('progress.filesReviewedOne')
        : '';
    }

    // ── passes tile ───────────────────────────────────────────────
    const prog = passesProgress();
    const passesValEl = $('#cinema-tile-passes-val');
    if (passesValEl) passesValEl.textContent = prog.total > 0 ? (prog.done + '/' + prog.total) : '—';
    const passesSubEl = $('#cinema-tile-passes-sub');
    if (passesSubEl){
      passesSubEl.textContent = prog.total > 0
        ? tMsg('progress.passesDoneOf', { done: prog.done, total: prog.total })
        : '';
    }
    const passesCounterEl = $('#cinema-passes-counter');
    if (passesCounterEl && prog.total > 0){
      passesCounterEl.textContent = prog.done + ' / ' + prog.total;
    }

    // ── discoveries tile (the honest tease) ───────────────────────
    const found = discoveriesSoFar();
    const discValEl = $('#cinema-tile-discoveries-val');
    if (discValEl) discValEl.textContent = String(found);
    const discSubEl = $('#cinema-tile-discoveries-sub');
    if (discSubEl){
      discSubEl.textContent = discoveriesPhaseLabel();
    }
    // Reflect lifecycle phase on the wrapper so CSS can color the tile chip.
    const cinemaRoot = document.querySelector('.cinema');
    if (cinemaRoot){
      const next = state.discoveriesPhase || 'idle';
      if (cinemaRoot.getAttribute('data-discoveries-state') !== next){
        cinemaRoot.setAttribute('data-discoveries-state', next);
      }
    }
  }

  /** Move the persistent #timeline DOM node into the cinematic passes slot
   *  (or back to its hidden parking host when the run ends). We move the node
   *  — not its contents — so the renderTimeline() updater keeps targeting
   *  the same element and incrementally diffing its children. The parking
   *  host (#timeline-home) is hidden so the timeline doesn't double-render
   *  in the left pane while the cinema panel owns it. */
  function relocateTimelineForRun(intoCinema){
    const tl = document.getElementById('timeline');
    if (!tl) return;
    if (intoCinema){
      const slot = document.getElementById('cinema-passes-slot');
      if (slot && tl.parentNode !== slot){
        slot.appendChild(tl);
        tl.classList.add('timeline--in-cinema');
      }
    } else {
      const home = document.getElementById('timeline-home');
      if (home && tl.parentNode !== home){
        home.appendChild(tl);
        tl.classList.remove('timeline--in-cinema');
      }
    }
  }

  // ── MAIN ENTRY ───────────────────────────────────────────────────
  /**
   * mode hint: pass 'tick' to skip rebuilds when only the live numbers
   * changed (the 1s setInterval uses this). Defaults to a full re-render,
   * which is what every state-changing event needs.
   */
  function renderRightPaneState(mode){
    const host = $('#right-state');
    if (!host) return;

    const hasResult = !!state.result;
    const running = !!state.isRunning;

    // Findings are HIDDEN during a run, so the sticky header pattern (which
    // existed to overlay live progress on top of a populated findings grid)
    // no longer applies. We rely purely on the in-progress cinematic surface.

    if (running){
      // Fast path: panel already in progress mode → just refresh the live
      // bits in place. This is the common path during a run: passDone,
      // findingAdded, consolidation, the 1s tick — none of them need the
      // cinema panel rebuilt, and rebuilding would tear down the moved-in
      // timeline node and reset the shimmer / pulse animations.
      if (host.classList.contains('right-state--progress')){
        updateInProgressLiveBits();
        return;
      }
      // First mount: build the cinema panel, move the timeline into it,
      // and wire the local Stop button to the canonical Start/Stop button.
      host.hidden = false;
      host.className = 'right-state right-state--progress';
      host.innerHTML = buildInProgressPanel();
      relocateTimelineForRun(true);
      const stopBtn = $('#cinema-stop');
      if (stopBtn){
        stopBtn.addEventListener('click', function(){
          const start = $('#btn-start');
          if (start) start.click();
        });
      }
      // Render the timeline once into its new home + sync the live bits so
      // the panel opens already populated instead of "—" until the first tick.
      if (typeof renderTimeline === 'function') renderTimeline();
      updateInProgressLiveBits();
      return;
    }

    // Run ended (terminal event) — make sure the timeline goes back to the
    // left pane so the user sees it next to the Branch / Passes / Run cards.
    relocateTimelineForRun(false);

    // Visible-findings dependent modes only apply once the run is over.
    const visibleCount = visibleFindingsCount();
    if (visibleCount > 0){
      host.hidden = true;
      if (host.innerHTML) host.innerHTML = '';
      return;
    }

    if (hasResult){
      // Review done but visibleCount === 0 → either truly clean or a filter
      // mismatch. The active filter tells us which.
      const hasAny = state.findings.some(function(f){
        return !f.dismissed && f.decision !== 'drop' && f.decision !== 'merge';
      });
      host.hidden = false;
      host.className = 'right-state right-state--message';
      host.innerHTML = buildMessagePanel(hasAny ? tMsg('panel.noMatch') : tMsg('panel.cleanReview'));
      return;
    }

    // Pure idle — welcome panel.
    host.hidden = false;
    host.className = 'right-state right-state--welcome';
    host.innerHTML = buildWelcomePanel();
    const cta = $('#welcome-run');
    if (cta){
      cta.addEventListener('click', function(){
        const start = $('#btn-start');
        if (start) start.click();
      });
    }
  }
`;
