# Pipeline & passes

A review runs five phases, in order: `A → B → C → D → E`. The last one critiques the rest.

```
A · Discovery        →  Reads the diff. Builds a change map. Surveys hot spots.
B · Specialists      →  Security · Performance · A11y · Tests   (in parallel)
C · Consolidation    →  Dedupe + cluster. No CLI call — pure local logic.
D · Completeness     →  Gaps Claude expected but didn't find. Trade-off analysis.
E · Self-critique    →  Re-reads every finding. Keeps, revises, drops, or merges.
                        Emits the final verdict + executive summary.
```

## What each pass does

| Phase | Pass | What it looks for |
|---|---|---|
| **A · Discovery** | **Structural exploration** | Surveys the diff, identifies hot spots, requests extra files the specialists may need. |
| | **Exploration** | Open-ended walk through every changed file — correctness, regressions, integration risk. Emits the per-file change map. |
| **B · Specialists** | **Security** | Prompt / SQL / command / path injection, authn/z, secrets, deserialization, weak crypto. |
| | **Performance** | N+1, accidental O(n²), blocking I/O on hot paths, allocations. |
| | **Accessibility** | WCAG / ARIA issues for UI changes. Auto-skipped if no UI files touched. |
| | **Tests** | Missing coverage, brittle assertions, flaky patterns. |
| **C · Consolidation** | *(local, no CLI)* | Semantic dedupe + clustering of findings from earlier passes. Surfaces a "−N merged" badge so the count drop is explained. |
| **D · Completeness** | **Gaps** | Pieces that should exist but don't — error handling, null checks, observability. The checklist drops items a specialist already owned, so it stops asking what another pass already answered. |
| | **Alternatives** | Honest trade-off analysis for non-trivial changes (deep / obsessive depth only; auto-skipped when there are no critical/major findings). |
| **E · Critique + summary** | **Self-critique** | Tags every prior finding `keep / revise / drop / merge` with a reason. |
| | **Final summary** | Verdict · risk score · executive summary · top concerns · strengths. |

> **Lean discovery** — by default (`leanExplore`) the exploration pass emits *compact* findings. It still covers every file — it's the safety net that sees the whole enriched diff — but the depth (exploit detail, fixes, alternatives) gets added later by the specialists and critique, on the findings that survive. Exploration is the pipeline's biggest single time sink; trimming the prose it writes (and that critique re-does anyway) is the cheapest latency win there is. → `leanExplore` in [Settings](SETTINGS.md#performance--cost).

## What's inside a finding

Every finding ships with:

- A clickable `file:start-end` range — one click jumps to the lines.
- **Title · Description · Reasoning** — the what, the why, and how Claude got there.
- **Open questions** — what Claude asked itself while reviewing this change.
- **Alternatives considered** — trade-off analysis for non-trivial changes.
- **Evidence quotes** — exact lines from the diff that support the finding.
- **Suggested fix** — replacement code with a confidence badge.
- **Related** — when a later pass extends, contradicts or tightens a prior finding, the link is drawn with the specialist's own rationale for *why*.
- **Editor decorations** — gutter markers, end-of-line tags and rich hovers wired into the file.

## Self-critique audit trail

Critique emits a decision for every prior finding:

| Decision | What it means | Where it lives |
|---|---|---|
| **keep** | Stands as-is. | Main grid. |
| **revise** | Wording / severity / category changed. Pre-critique version is snapshotted. | Main grid, with a **REVISED** badge. |
| **drop** | Doesn't hold up under re-reading. Not load-bearing. | **Revised** tab, with a `DROPPED` badge. |
| **merge** | Same bug as another finding from a different angle. Combined into the survivor. | **Revised** tab, with a `MERGED` badge + link to the survivor. |

Nothing disappears silently. The sidebar shows the delta live (`−6 dropped · −4 merged · 2 revised`). Each decision's reason is shown inside the expanded card as **Self-critique's review**.

If critique drops more than **60% of prior findings**, a sticky alert surfaces in the live log so you can audit what got cut. Previously, a case-mismatched action string (`REVISE` vs `revise`) could silently drop findings; that's now hardened — unknown action strings default to `keep` instead.

## How specialists talk to each other

Specialists don't run in isolation. They share a **finding ledger** — a structured list of prior findings, each tagged with a short id like `f3`. When a later specialist sees something that overlaps a prior finding, it can declare the relationship explicitly instead of duplicating:

| Relation | What it means | Badge in the UI |
|---|---|---|
| **Extends** | "Same bug, my lens adds a new angle." Security adds exploitability to a perf finding, tests adds coverage to a security finding, etc. | `Extends` |
| **Contradicts** | "I think the earlier finding is wrong." Surfaces as a flagged conflict for critique to resolve. | `Contradicts` |
| **Tightens** | "Same bug, but sharper — different file:line, narrower scope." | `Tightens` |

Each relation also carries a **rationale** — one or two sentences the specialist writes alongside the link, naming the specific new angle, disagreement, or evidence. The rationale shows up two ways in the UI: as the body of the rich tooltip when you hover the badge, and as a dedicated **Related finding** block at the top of the expanded card, with a one-click jump to the parent. Without it, the link would tell you *that* two findings are related but not *why* the specialist thought so.

This is **structural dedupe** — critique respects these declarations and never auto-merges findings the model explicitly declared as distinct angles. On large reviews (>30 prior findings) the ledger renders scoped to the specialist's own files, with a footer pointing critique at the cross-file reconciliation work.

Specialists also receive **scoped diffs**: Security, Performance, and Tests each get a diff narrowed to the files their lens covers, with other files shown as one-line markers so they still see the shape of the change without paying tokens to scan them.

## Parallel execution

Security, Performance, Accessibility, and Tests run **concurrently** with bounded parallelism (default 4, configurable). Each task gets its own session so concurrent CLI resumes don't race; the prompt cache still shares via the stable system prompt. Consolidation runs once at the end of the batch.

You can dial this back to serial execution if you need predictable timing — see `parallelSpecialists` in [Settings](SETTINGS.md#performance--cost).

## Embedded passes (Critique does more than critique)

In the `recommended` and `obsessive` pipeline presets, Critique can emit the **summary**, **gaps**, and **alternatives** in its single call. The dedicated passes are skipped; the same work happens inside Critique. If Critique omits any of them, the standalone passes run as a fallback so nothing is lost.

The other half of the saving: Critique no longer receives the full enriched diff. It gets hunks ±20 lines around finding locations and a pruned JSON of prior findings (no `questionsRaised`, `alternativesConsidered`, `suggestedFix`). Auto-bypasses on small diffs.

## Optional JSON Schema validation

Every pass can hand the CLI a JSON Schema for server-side validation; output reaches the parser already conformant. Falls back to text parsing when the CLI doesn't support the flag — no functional regression. Off by default while CLI support stabilizes. Toggle via `useJsonSchema` in [Settings](SETTINGS.md#optimization-presets).

## Health metrics

Every review reports five derived metrics, surfaced as a single human-readable line in the live log and persisted on the result:

| Metric | What it measures |
|---|---|
| **Cache hit rate** | % of input tokens served from cache reuse. Higher = cheaper. Typically 60–80% with session reuse on. |
| **Schema validation rate** | % of passes whose output validated against the JSON Schema first try. Only meaningful when `useJsonSchema` is on. |
| **Finding extension rate** | % of new findings declared via `extendsFinding` rather than as standalone. Higher = specialists cooperating well. |
| **Critique drop rate** | % of prior findings critique dropped. Above 60% triggers the sticky alert. |
| **Parallel speedup** | Wall-clock saving from running specialists concurrently vs. serial. |

## Reasoning depth

| Depth | Behavior |
|---|---|
| `fast` | Skims for clear bugs only. |
| `balanced` | Reads carefully — correctness, security, tests. |
| `deep` *(default)* | Reads every changed line; asks "what could go wrong" on each. |
| `obsessive` | Enumerates ≥3 failure modes + ≥2 alternatives per change, then self-critiques. |

### Per-pass effort

With `effortByPass` on (default), reasoning depth also drives the CLI's `--effort` per pass — but only ever *downward*. The mechanical passes (structural file discovery, the exploration change map, the final summary) run at low effort because deep reasoning buys them nothing; the analytical passes (specialists, gaps, alternatives, critique) stay at the model's own default. The payoff is a faster discovery phase with no change to what gets reviewed. Silently ignored on CLI versions that don't expose `--effort`. → `effortByPass` in [Settings](SETTINGS.md#performance--cost).

## The panel

The review panel is a drag-resizable two-pane layout with a collapsible left rail and an activity-bar sidebar.

### Left rail — controls

- **Branch picker** — local + remote branches with author / subject / age. Fetch & prune in one click. **Pull** fast-forwards both selected branches from their upstreams without checking either out (safe from any branch). Ahead-behind counter. SSH passphrase prompts handled inline. **Locate** scrolls long branch lists to your selection.
- **Staleness banner** — surfaces when the local base is behind upstream, the head is behind upstream, the head is behind base (rebase nudge), or `git fetch` is more than 6h old. Inline *Pull now* / *Sync…* / *Fetch* / *Dismiss*.
- **Analysis passes** — pill checkboxes grouped by phase. Presets: *fast · deep · security · performance · accessibility*. Selection persists across sessions.
- **Advanced options** — four grouped controls behind segmented pickers, not opaque booleans:
  - **Review depth** — `fast / balanced / deep / obsessive`.
  - **Pipeline optimizations** — `recommended / conservative / custom`. → [Optimization presets](SETTINGS.md#optimization-presets).
  - **Cache and session sharing** — `within-phase / all / off`.
  - **Debugging** — Developer diagnostics toggle.
  - Footer button **Clear calibration samples…** for [resetting the estimator](COST.md#resetting-calibration).
  Every change writes through to `settings.json` and re-runs the cost estimate.
- **Cost pill** — `~95K tokens · ~6 min` with a `cold / partial / calibrated` badge. Click for the four-bucket breakdown popover. → [Cost docs](COST.md).

### Right pane — the show

**While running** — phase eyebrow (`PHASE 3 OF 5`), elapsed timer, four-segment progress bar (preparing → structural → specialists → critique), a live signals strip (Tokens · Files · Passes · Discoveries · Elapsed), and the per-pass activity timeline. A *"Findings will reveal here"* curtain explains why nothing's appearing yet — critique can drop or merge findings, so the panel waits for the final, clean list.

**When done** — Change map (per-file classification with blast-radius badges), Executive summary (verdict · risk · top concerns · strengths), and the Findings grid: Problem ↔ Solution cards with severity ribbon, category badge, jump-to-code, apply fix, follow-up, dismiss/restore, and a per-card EN/ES translation chip. Filter by severity, category, or free-text search.

### Sidebar — always visible

The activity-bar view mirrors panel state: idle / running / paused / failed / done. Shows a live progress card while running, the last review's verdict + Export Report on completion, a Token usage card with the four-bucket breakdown and cache reuse %, and a history of the last 5 reviews (verdict-tinted strip, click to rehydrate, trash to delete one, *Clear all* to wipe the workspace history).

## Apply Fix — interactive preview

**Apply Fix** opens a VS Code diff editor instead of writing to disk. Your file on the left, Claude's proposed fix on the right. Edit the right side, then click **Apply this fix** or **Discard fix** from the editor title bar. The suggestion is a starting point, not the final word.

## Silence noise across reviews

Dismissing a finding offers two scopes:

- **Just this finding** — `file:start-end + title`.
- **This pattern, everywhere** — `category + title`.

Future matches return as `severity: 'silenced'` with a 🔕 badge — visible but muted. One-click **Restore** un-silences. The command palette has `Unsilence a Finding…` and `Clear All Silenced Findings` for managing the rule set.

## Session reuse

With session reuse on (default), each phase shares a Claude CLI session via `--session-id` / `--resume`. Sessions reset at phase boundaries to avoid quadratic transcript growth.

Combined with selective diff routing (structural / explore / critique get the enriched diff; specialists get the raw diff; a11y gets enriched filtered to UI files), the combination drops effective tokens **~65%** vs. running passes in isolation — measured on a sample repo at 1.33M → 0.45M across two independent runs with equivalent or better finding quality.

Controlled by `claudeReviewer.sessionReuseScope`:

| Value | Behavior |
|---|---|
| `within-phase` *(default)* | Reset at each phase boundary. Best balance for typical reviews. |
| `all` | Discouraged — one session across all passes. Quadratic token growth on large reviews. |
| `off` | No reuse; each pass spawns a fresh CLI process. |

If `--resume` ever fails (expired or corrupted session), the orchestrator resets that session and the next pass starts fresh — the review keeps running.

## When a pass is blocked

Reviewing deliberately insecure code is a primary use case — and occasionally Anthropic's Usage Policy flags a pass as security-sensitive ("cyber") content and refuses it. Self-critique is the usual culprit: it aggregates every exploit-level finding into one prompt. When it happens, the extension **auto-skips that one pass** — surfaced clearly in the live log — and the review finishes with everything the other passes found. No cryptic "is the CLI installed?" error, no stuck run, no decision prompt.

Two things keep it rare: secret-bearing files (`.env*`) are stripped from the prompt by default (see `contextExcludeGlobs` in [Settings](SETTINGS.md#context--filtering)), and the refusal is recognized for what it is instead of being treated as a crash.
