# Changelog

All notable changes to **Claude Branch Reviewer** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.7.0] — 2026-05-30

Performance, robustness, and a long-standing glob bug. The headline: a typical
review is meaningfully faster out of the box, and a review of vulnerable code no
longer dies on a confusing error.

### Added

- **Per-pass reasoning effort (`effortByPass`, on by default).** Reasoning depth
  now also drives the Claude CLI's `--effort` per pass — but only ever downward.
  The mechanical passes (structural file discovery, the exploration change map,
  the final summary) run at low effort because deep reasoning buys them nothing;
  the analytical passes (specialists, gaps, alternatives, critique) stay at the
  model's own default. Cuts the discovery phase's wall-clock with no change to
  what gets reviewed. Silently ignored on CLI versions without `--effort`.
- **Lean discovery (`leanExplore`, on by default).** The exploration pass emits
  compact findings — it still walks every file (it's the safety net that sees
  the whole enriched diff), but the depth (exploit detail, fixes, alternatives)
  is added later by the specialists and critique on the findings that survive.
  Exploration was the pipeline's biggest single time sink; trimming the prose it
  writes (and that critique re-does anyway) roughly halves it.

### Changed

- **The new optimization defaults are forced on once, after updating.** On the
  first launch after this update, `effortByPass` and `leanExplore` are enabled
  for you — overriding only an explicit, stale `false` from before. It runs
  exactly once, keyed by release version; if you later turn either off, it stays
  off.
- **Secret files are kept out of the prompt.** `**/.env*` is now in the default
  `contextExcludeGlobs`, so the review sees that an env file changed but never
  its contents.
- **A blocked pass no longer derails the review.** When Anthropic's Usage Policy
  refuses a pass as security-sensitive ("cyber") content — most often
  self-critique on a vulnerability-heavy diff — that one pass is now auto-skipped
  with a clear note in the live log, and the review completes with everything the
  other passes found. No more misleading "is the CLI installed?" failure.

### Fixed

- **Exclusion globs actually work now.** The `**/`-prefixed patterns in
  `ignoreGlobs` and `contextExcludeGlobs` (node_modules, lockfiles, snapshots,
  `dist`, `*.min.js`, `.env`) silently matched nothing because of a bug in the
  glob compiler — so those files were never excluded. The matcher is rewritten;
  the documented defaults finally take effect.
- **Self-critique's drop-rate alert no longer cries wolf.** It fired on healthy
  runs (the anti-duplication contract is built to drop weak extensions by
  design). It now separates by-design extension culling from dropped *standalone*
  findings and only warns on the latter.
- **A transient `claude --help` failure no longer poisons the whole review.** CLI
  feature-detection is no longer sticky on failure, so a one-off hiccup stops
  disabling every cache/optimization flag for the rest of the run.

### Deprecated

- **`useExploreSubagent`.** There's no reliable way to detect whether the
  installed CLI exposes the Explore/Task sub-agent, and delegating can be slower
  with no measured win. Left off; marked deprecated in settings.
- **`sessionReuseScope: 'all'`.** Discouraged — it accumulates the session
  transcript and grows per-pass tokens quadratically. Use `within-phase` (the
  default).

## [0.6.1] — 2026-05-27

### Security

- **Block arbitrary-executable risk in "Ask follow-up" terminal.** The
  `claudeReviewer.claudeCliPath` setting used to be passed straight to
  `vscode.createTerminal` as `shellPath`, so a workspace-level
  `.vscode/settings.json` could repoint it at any binary and have it
  spawn the next time the user clicked *Ask follow-up question* on a
  finding. The terminal now opens with the user's default shell and
  sends the CLI invocation as input, so the configured path is only
  ever resolved as `argv[0]` — never as a shell executable.

### Fixed

- **Older Claude CLIs no longer break reviews.** Optional flags added in
  recent CLI versions are now feature-detected via `--help` and only
  appended when the local CLI advertises them, so users on older
  versions stop hitting "unknown option" failures mid-review.

## [0.6.0] — 2026-05-23

Major pipeline overhaul focused on three goals: catch more findings,
reduce token cost, and stop silent finding loss. Every default is the
result of comparative dogfooding runs against a multi-layer branch
(API, frontend, database, authentication, environment configuration).

### Added

- **Finding Ledger with `extendsFinding` contract.** Specialists now
  share a structured ledger of prior findings (each tagged with a
  short id like `f3`) and can declare new ones as extensions of, or
  contradictions to, what an earlier pass already surfaced. The UI
  renders the relationship as a colored badge (`Extends` /
  `Contradicts` / `Tightens`), with a one-or-two-sentence
  **rationale** the specialist writes alongside the link — shown in a
  rich hover tooltip and as a dedicated *Related finding* block at
  the top of the expanded card, with a one-click jump to the parent.
  Replaces the brittle "Related:" title prefix entirely.
- **Conditional Gaps checklist.** When a specialist owns a domain
  (Security, Accessibility, Tests, Performance), the Gaps pass drops
  the related checklist questions so it stops asking what another
  pass already answered.
- **Per-specialist scoped diffs.** Security, Performance, and Tests
  each receive a diff narrowed to the files their lens covers. Other
  files appear as one-line markers so the specialist still sees the
  shape of the change without paying tokens to scan them.
- **Ledger render scopes itself on large reviews.** When the
  anti-duplication block has more than 30 entries and the specialist
  is using a scoped diff, the ledger is filtered to the specialist's
  files with a footer pointing at the critique pass for cross-file
  reconciliation. Keeps prompts bounded on big multi-file branches.
- **Parallel specialist execution.** Security, Performance,
  Accessibility, and Tests run concurrently with bounded
  parallelism. Each task gets its own session so concurrent CLI
  resumes don't race; the prompt cache still shares via the stable
  system prompt. Consolidation runs once at the end of the batch.
- **Critique can embed summary + gaps + alternatives** in its single
  call. When enabled (default on deep/obsessive depth), the dedicated
  Summary, Gaps, and Alternatives passes are skipped — the same work
  happens inside Critique, with the model still able to populate
  `alternativesConsidered` and surface gap findings. Falls back to
  the standalone passes if Critique omits any of them.
- **Critique focused diff.** Critique no longer receives the full
  enriched diff; instead it gets hunks ±20 lines around finding
  locations and a pruned JSON of prior findings (no
  `questionsRaised`, `alternativesConsidered`, `suggestedFix`).
  Auto-bypasses on small diffs.
- **Optional CLI `--json-schema` integration.** Every pass can hand
  the CLI a JSON Schema for server-side validation; output reaches
  the parser already conformant. Falls back to text parsing when the
  CLI doesn't support the flag — no functional regression.
- **Optional cache-friendly system prompt.** Moves the stable
  reviewer role and style rules into the CLI's system prompt via
  `--append-system-prompt` and strips working-directory specifics
  via `--exclude-dynamic-system-prompt-sections`. Improves prompt-
  cache reuse across passes and across reviews on the same project.
- **Optional Explore sub-agent delegation.** The structural pass can
  delegate file discovery to the CLI's built-in Explore sub-agent
  (Haiku, read-only, isolated context) via the Task tool. Same output
  shape at a lower cost when the CLI version supports it.
- **Optimization preset (`claudeReviewer.optimizations`).** A single
  setting — `recommended` / `conservative` / `custom` — controls the
  pipeline bundle. Power users can still tune individual flags by
  switching to `custom`.
- **Advanced settings panel redesign.** New section header,
  four grouped controls (Review depth · Pipeline optimizations ·
  Cache and session sharing · Debugging) with segmented controls and
  inline tooltips. Pipeline preset and session sharing are surfaced
  as multi-option segmented controls instead of opaque booleans.
- **Derived health metrics.** Every review now reports cache hit
  rate, schema validation rate, finding-extension rate, critique
  drop rate, and parallel speedup. Surfaced as a single human-readable
  line in the live log and persisted on the result for cached
  reviews.
- **`findingExtends` and `critiqueAlert` events** so the panel can
  draw the relationship between findings live and surface a warning
  when critique drops more than 60% of prior findings.

### Changed

- **Anti-duplication is now structural.** The dedupe step respects
  `extendsFinding` and never auto-merges findings the model explicitly
  declared as distinct angles. The previous proximity-based fallback
  is kept only for snapshots produced before this version.
- **Specialist contract makes the lens a duty, not an option.**
  Returning empty findings is reserved for genuinely covered ground;
  the default for cross-specialist overlap is to extend the prior
  finding with the new lens's angle (security adds exploitability,
  performance adds cost, tests adds coverage, accessibility adds WCAG
  detail).
- **Critique parser hardens unknown action strings.** Case mismatches
  or typos previously degraded to `drop`, silently losing findings;
  they now degrade to `keep`. Drop rates above 60% emit a warning to
  the live log and a sticky alert event so the user can audit the
  Revised tab.
- **Session reuse is configured exclusively via
  `sessionReuseScope`.** The boolean `useSessionReuse` toggle was
  removed; choosing `off` from the scope picker is the equivalent.
- **Setting descriptions rewritten** without internal terminology so
  the schema is self-explanatory for new users.

### Fixed

- **Critique no longer wipes findings on case-mismatched action
  strings.** The historical default of `drop` silently lost valid
  findings when the model emitted `REVISE` (uppercase) or any
  variant outside the strict whitelist. Default is now `keep`.

### Internals

- New module `src/core/orchestrator/ledger.ts` (FindingLedger).
- New module `src/core/orchestrator/scopes.ts` (per-specialist scope
  resolvers).
- New module `src/core/orchestrator/parallelRunner.ts` (bounded
  concurrency runner).
- New module `src/core/orchestrator/optimizationPresets.ts` (preset
  table consumed by the controller).
- New module `src/claude/schemas.ts` (JSON Schema definitions per
  pass).
- New module `src/claude/prompts/specialists/gaps-checklist.ts`
  (conditional checklist).
- `CliRunOptions` gains `jsonSchema`, `appendSystemPrompt`,
  `excludeDynamicSystemPromptSections`.
- `CliResult` gains `structuredOutput`.
- `OrchestratorDeps` gains the new pipeline flag fields, all
  optional.
- `PartialReviewState` gains optional `ledgerSnapshot` and
  `embeddedSummary` fields.
- `ReviewMetricsForResult` gains the five derived health metrics
  (all optional, so older cached reviews keep loading).

## [0.5.1] — 2026-05-22

### Added
- **Sync head with base from the staleness banner** — when the head branch is behind the base, the banner now offers a **Sync…** menu (Merge / Rebase / Cancel) that integrates the base into the currently checked-out head without dropping to a terminal. Runs only while the head is checked out, the working tree is clean, and the base resolves; auto-aborts on conflict so the tree always returns to a known state. Conflict detection inspects `MERGE_HEAD` / `rebase-merge` / `rebase-apply` directly so it's locale- and version-independent.
- **`claudeReviewer.sessionReuseScope` setting** — controls how widely a Claude CLI session is reused: `within-phase` (default) resets at each phase boundary, `all` keeps the legacy single-session behavior, `off` disables reuse entirely.
- **Per-pass CLI log line with bucket breakdown** — the output channel now records `in/cache_read/cache_create/out` token counts and session id for every pass, making future regressions in transcript growth immediately visible.

### Changed
- **Phase-scoped session reuse is the new default** — sessions reset at each phase boundary (structural → specialists → completeness → critique) rather than spanning the entire review. Kills the quadratic transcript growth `--resume` produced when carrying the full prior transcript into every later phase. Legacy whole-review reuse is still available as `sessionReuseScope: "all"`.
- **Selective diff routing per pass** — specialists (security / performance / a11y / tests) and completeness (gaps / permute) now receive the **raw diff** instead of the enriched diff; accessibility gets the enriched diff filtered to UI files only. Structural, explore and critique still receive the full enriched diff. Combined with phase-scoped sessions, effective tokens drop **~65%** (measured 1.33M → 0.45M across two independent runs with equivalent or better finding quality).
- **Specialists honor the user-selected reasoning depth** — previously hardcoded to `deep`, now respect the `fast / balanced / deep / obsessive` setting from the Advanced Options panel.

### Fixed
- **`pullFfOnly` when the target is the currently checked-out HEAD** — the `fetch <remote> <rb>:<lb>` refspec form is refused by git in that case, so we fall back to `fetch + merge --ff-only`. Also falls back to `origin/<branch>` when no upstream is configured.

## [0.5.0] — 2026-05-21

### Added
- **Cinematic in-progress panel** — while a review runs, the right pane now renders a dedicated stage instead of an empty grid: phase eyebrow (`PHASE 3 OF 5`), elapsed timer, a four-segment progress bar (preparing → structural → specialists → critique), a live signals strip (tokens · files · passes · discoveries · elapsed) and the per-pass activity timeline. A "curtain" footer explains that findings stay hidden until critique finishes, so users aren't left wondering why nothing is appearing. The left rail auto-collapses on start and restores on terminal events.
- **Discoveries lifecycle chip** — the new Discoveries signal evolves through `Pending self-critique` → `Refining now…` → `Critique complete`, so the count change after critique merges/drops is explained instead of feeling like findings disappeared.
- **Token usage transparency** — every cost surface now shows a four-bucket breakdown (Fresh input · Cache creation · Cache reuse · Output):
  - Cost-pill popover gets a "Where the compute goes" section + per-pass bucket columns.
  - The sidebar's finished-review card grows a `Token usage · 95K · 78% reused from cache` block with a note explaining cache reuse is essentially free on a Claude subscription.
  - History mini-cards carry a compact token chip (`95K · 78% cache`) with a rich tooltip showing the full four-bucket split + billed-compute estimate.
- **History management** — recent reviews can now be tidied up without leaving the sidebar:
  - Trash icon on each history card removes that single entry (silent — the row disappears immediately).
  - "Clear all" button in the "Recent reviews" header wipes the whole workspace history after a confirmation modal.
  - Deleting the cached "Last review" evicts it cleanly so the panel doesn't keep pointing at a result you just asked us to forget.
- **Persisted metrics on results** — `ReviewResult` now carries `metrics` (aggregated token buckets, per-pass totals, duration) and the explore pass's `changeMap`, so reopening an old review from history re-renders the Files-changed section and the token breakdown without rerunning. Older cached results without these fields keep working — the new sections simply hide.

### Changed
- **No more USD in the UI** — pre-flight estimates, the cost-pill popover, the live log, the confirmation modal, the debug `Estimate Review Cost` output, and the sample-store dump all drop the dollar figure. Tokens + cache reuse % are the honest unit for subscription users; surfacing dollars implied a per-request bill that doesn't exist. The internal NDJSON telemetry still records `costUsd` for diagnostics.
- **Estimator recalibrated against real session-reuse data** — coefficient schema bumped from v1 to v3. New runs use a cumulative cache model: after the first pass in a session, most subsequent input tokens come back as `cache_read` (≈10× cheaper than fresh input), matching what the Claude CLI actually reports. The structural pass's base prompt budget grew to account for tool-loaded file context. **Existing estimator samples from v0.4.x are discarded on first launch** so the regression refits to the new accounting.
- **Cost-confirmation modal threshold raised** — the "this review is large" modal now fires at ~3M effective tokens by default (up from 200K). The 200K bar was tuned for the pre-cache model and was firing on routine reviews; the new threshold targets runs that would meaningfully bite into a 5-hour subscription window. The "don't ask again under N tokens" opt-out tiers were rescaled to match.
- **Confirmation-modal copy softened** — was alarmist ("can eat a meaningful chunk of your usage limit"), now factual ("may use a noticeable share of your 5-hour window — fine to run, just worth a glance if you're close to your cap"). Reflects that a single large review is rarely a crisis.

### Fixed
- **Partial findings no longer leak during runs** — the right pane was emitting findings as they streamed in, breaking the "one clean reveal at the end" promise (critique would then drop or merge some, so users saw findings vanish). The cinematic panel holds the curtain until the run finishes.
- **Live signals stay in sync** — the cinematic panel's tokens/files/discoveries chips now refresh on `passDone`, `findingAdded`, `consolidation`, `phaseStart` and `done`, so the counters track the activity timeline instead of lagging behind.
- **Sidebar "Last review" pinned to a deleted entry** — deleting or clearing history while a result was cached left the sidebar showing it as the most recent review. Both flows now evict the cache so the UI matches storage.

## [0.4.0] — 2026-05-17

### Added
- **Timeline chip tooltips** — hovering each per-pass telemetry chip (tokens, cache %, time, tools, findings) now reveals what the metric means plus the underlying numbers (input/output split, cache hit ratio, CLI-vs-wall time, tool names). Lets users read a pass's cost shape without opening the output channel.
- **Sidebar history mini-cards** — recent reviews are rendered as self-contained cards with a verdict-tinted left strip, a two-line layout (branches + verdict pill, then severity chips + relative time), and polished hover/focus states. Replaces the previous one-line rows. Includes a "clean" pill when a review had no critical/major findings.
- **Locate branches** — new "Locate" action in the branch picker clears any active filter and scrolls to the selected base + head, making it easy to find them in long branch lists.

### Fixed
- **Stop mid-flight now pauses instead of discarding** — pressing Stop while a pass was running emitted `cancelled` and threw away the partial state. Now it snapshots state, emits `paused`, and surfaces the Resume banner so the review can be continued from where it stopped.
- **Sidebar "running" state after pause** — the sidebar reducer kept the `running` surface (with Stop button visible) after a `paused` event, since the partial summary was pushed separately. Now the reducer flips to `idle` on pause so the partial summary card takes over cleanly.

### Changed
- **README** — highlights condensed, panel/architecture/cost-estimate detail moved under collapsible sections, screenshots refreshed with italics captions describing what each one shows.

## [0.3.0] — 2026-05-16

### Added
- **Self-critique audit trail** — the critique pass now emits an explicit decision per prior finding (`keep` / `revise` / `drop` / `merge`) with a reason from the model. Dropped and merged findings stay in the panel under a new **Revised** filter chip in the severity row, with the reason and (for revise) a snapshot of the pre-critique fields surfaced as a labeled **Self-critique's review** section inside the expanded card. Click any merged finding to jump to its survivor.
- **Sidebar critique delta** — while a review is running, the sidebar progress card shows the live decision breakdown (`−6 dropped · −4 merged · 2 revised · +N new`) so the count drop after critique is explained, not mysterious.
- **Grouped grid layout** — when the severity filter is `all`, silenced and revised findings drop below their own labeled separators (line + title + count) so the main severity flow stays focused. The dedicated chip filters render their group standalone (no redundant header).
- **Translated critique prose** — the on-demand per-finding translator now carries `decisionReason` and the original-finding snapshot, so the Self-critique's review section follows the active panel language instead of staying in critique's original locale. Existing cached translations re-fetch the new fields next time the user toggles the card's EN/ES chip.
- **Critique audit in Markdown export** — `Export Review Report` adds a "Self-critique decisions" section listing dropped and merged findings with their reasons.

### Fixed
- **Sidebar findings counter** — was monotonically increasing on every `findingAdded` event and never decremented for consolidation merges or critique replacements. Result: a review with 8 visible findings could report `28 findings` in the sidebar after critique. Now derived from the actual visible set; reset on `replaceAll` bursts, decremented on `consolidation` events.
- **Status bar counter** — same monotonic bug as the sidebar; same fix.
- **Findings tree + editor decorations** — were counting critique-dropped/merged findings toward the activity-bar badge and gutter markers. Now filtered consistently with the panel grid.
- **Category chip totals lag during critique** — the per-category chip strip re-rendered only on `passDone`, so during critique it briefly displayed pre-critique totals while the severity dots already showed the post-critique numbers. Now refreshed on every `bumpCounter` call alongside the severity counters.
- **Sidebar Stop button drift** — when the review title wrapped to two lines, the Stop button stayed pinned to the top with no anchor to the title baseline. Now `align-self: flex-start` with a small top margin so it sits flush with the first line.
- **Final summary tooltip mismatch** — the VS Code progress notification said "Generating executive summary…" for the final pass while every other pass used the short pass name. Now uses "Final summary" for consistency.
- **Critique referencing findings by internal scaffold ids** — the prompt assigns short ids (`f1`, `f2`, …, `nfN`) to prior findings so the model can return stable decision-by-id JSON, but the model would sometimes leak those ids into its `reason` prose ("`f3 and f2 describe the same SQL injection`"). All occurrences are now substituted with the corresponding finding title in guillemets («…») before display, with boundary-matching so words like `fix3` or `interface5` are never touched.

### Changed
- **Critique prompt contract** — critique now returns `{ decisions: [{id, action, reason?, mergeIntoId?, revised?}], findings: [] }` instead of a full replacement list. The orchestrator applies the decisions in-place, preserving every prior finding's identity (so existing `relatedTo` pointers and panel DOM keys stay valid) and recording an `originalFinding` snapshot whenever a finding is revised. No user-facing config or command rename.

## [0.2.0] — 2026-05-16

### Added
- **Apply Fix preview** — suggested fixes now open as a VS Code diff editor. Edit the right side, then Apply or Discard from the editor title. New commands: `applyFixConfirm`, `applyFixCancel`.
- **Silence noise across reviews** — dismiss findings as "this exact one" or "this pattern, everywhere". Future reviews demote matches to a `silenced` badge with a 🔕 marker instead of nagging again. New commands: Restore Silenced Finding, Unsilence a Finding…, Clear All Silenced Findings.
- **On-demand per-finding translation** — each finding card has its own EN/ES chip that translates only that card via the Claude CLI. New `claudeReviewer.translationModel` setting picks a cheaper model for translations.
- **Sidebar dashboard** — second view in the activity bar showing run state, paused-banner with Resume/Discard, last review summary, and the last 5 reviews per branch (one click to rehydrate any).
- **Rehydratable review history** — finished reviews are stored and can be reopened from the sidebar without re-running.
- **Five-phase pipeline** (discovery → specialists → consolidation → completeness → critique) with phase tracking on the timeline and accurate per-pass progress fractions on the running card.
- **Consolidation phase** — local semantic dedupe of findings between specialists and completeness, with a "−N merged" badge explaining the count drop.
- **Change map** — explore pass classifies each changed file (`new-feature`, `refactor`, `bugfix`, …) with blast-radius, surfaced as a collapsible row above the findings grid.
- **Related-finding linking** — when a later pass refines a prior finding, the card shows a "Related" badge that scrolls + flashes the original.
- **Findings grouping** — group the findings tree by severity / file / category. Commands: Group Findings by Severity / File / Category, Refresh Findings.
- Run-time **pause / resume / per-pass retry** — if a pass fails or you cancel, the review snapshots itself; the panel and sidebar offer Resume + per-step Retry, plus a Discard action. Commands: Resume Paused Review, Retry a Single Pass, Discard Paused Review.
- README hero + findings-grid + expanded-finding screenshots.

### Changed
- **Internal refactor** — `reviewPanel.ts` (3521→244 for the class), `extension.ts` (1046→258), `orchestrator.ts` (871→thin class + data-driven passes), `summaryView.ts` (902→122). Webview UIs now split CSS, client JS, render functions, and lifecycle into separate files. No behavior change. Adding new passes / commands / panel sections is now a single-file edit.
- Pass selection UI redesigned: pills grouped by phase (Discovery / Specialists / Completeness / Critique), one-click presets (*fast*, *deep*, *security*), per-pass tooltips, and an Advanced toggle to hide the granular controls.
- Run card replaces the old Start button area with a sticky bottom card summarising branches + active passes + estimated runtime; live progress chips during a run (phase, findings, elapsed).
- `engines.vscode` unchanged at 1.85+; no breaking config or command renames.

## [0.1.2] — 2026-05-15

### Changed
- New activity-bar and view icon: replaced the placeholder info-circle with a monochrome branch-graph + robot-head + check-mark design that mirrors the Marketplace listing icon.

## [0.1.1] — 2026-05-15

### Changed
- New extension icon: cleaner branch-graph + check-mark robot design (256×256 PNG, proper format — previous 0.1.0 build accidentally shipped a JPEG renamed to `.png`).

## [0.1.0] — 2026-05-15

Initial public release.

### Added
- Multi-pass review pipeline: structural exploration, security, performance, accessibility, tests, gaps, alternatives, and self-critique.
- Branch picker with local + remote branches, ahead/behind counter, fetch & prune, and inline SSH-passphrase prompts.
- Live review panel with streaming pass timeline, severity-colored log, and drag-resizable layout.
- Findings grid with severity ribbons, category badges, jump-to-code, apply-fix, ask-follow-up, and dismiss actions.
- Executive summary view: verdict, risk score, top concerns, strengths.
- Editor decorations: gutter markers, end-of-line tags, and rich hovers with reasoning, evidence, and suggested fixes.
- Configurable reasoning depth (`fast` / `balanced` / `deep` / `obsessive`).
- Project-context auto-detection (`CLAUDE.md`, `README.md`, `CONTRIBUTING.md`, `ARCHITECTURE.md`).
- English and Spanish UI localization.
- Markdown export of the full review report.
