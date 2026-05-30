# Settings

Every setting lives under `claudeReviewer.*` in VS Code's settings. Most users never need to change anything — defaults are tuned for everyday reviews. The settings that matter most are at the top.

## Everyday

| Key | Default | What it does |
|---|---|---|
| `claudeCliPath` | `claude` | Path to the Claude Code CLI binary. Set this if `claude` isn't on your `$PATH`. |
| `model` | `""` | Optional `--model` override (`opus`, `sonnet`, …). Empty = whatever the CLI picks. |
| `baseBranch` | `""` | Default base branch. Auto-detected if empty. |
| `reasoningDepth` | `deep` | `fast` / `balanced` / `deep` / `obsessive`. → [Depth table](PIPELINE.md#reasoning-depth) |
| `passes` | all enabled | Project-level default for which passes run. The panel overrides per review. |
| `optimizations` | `recommended` | `recommended` / `conservative` / `custom`. → [Optimization presets](#optimization-presets) |

## Context & filtering

| Key | Default | What it does |
|---|---|---|
| `contextFiles` | `CLAUDE.md`, `README.md`, `CONTRIBUTING.md`, `ARCHITECTURE.md` | Project docs Claude always reads. |
| `ignoreGlobs` | sensible defaults | Glob patterns to exclude from the review entirely (`node_modules`, `dist`, lockfiles, etc.). |
| `contextExcludeGlobs` | `.env*` + lockfiles + snapshots | Patterns whose **content** is omitted — the file still appears in the changed-files list. Keeps secrets out of the prompt and stops auto-generated content from inflating it without informing the review. |
| `includeUntrackedFiles` | `false` | Include untracked files in the review. |
| `maxDiffBytes` | `1500000` | Chunk threshold for huge diffs. |

## Performance & cost

| Key | Default | What it does |
|---|---|---|
| `sessionReuseScope` | `within-phase` | `within-phase` resets at phase boundaries · `all` (discouraged — quadratic token growth) keeps one session · `off` disables reuse. → [Session reuse](PIPELINE.md#session-reuse) |
| `parallelSpecialists` | `true` | Run security / performance / a11y / tests concurrently. |
| `parallelSpecialistsConcurrency` | `4` | Max specialists running at once (1–8). |
| `cliTimeoutMs` | `600000` | Per-pass CLI timeout (10 min default). |
| `cacheFriendlySystemPrompt` | `true` | Move the stable reviewer role into the CLI's system prompt for better prompt-cache reuse across runs. |
| `effortByPass` | `true` | Set per-pass `--effort` from reasoning depth — mechanical passes (structural, exploration, summary) run lighter to cut wall-clock; analytical passes stay at the model default. Ignored on CLI versions without `--effort`. → [Per-pass effort](PIPELINE.md#per-pass-effort) |
| `leanExplore` | `true` | Exploration emits compact findings — full breadth, with the depth added later by the specialist and critique passes. Trims the pipeline's biggest single time sink. → [Lean discovery](PIPELINE.md#what-each-pass-does) |

## Translation

| Key | Default | What it does |
|---|---|---|
| `translationModel` | `""` | Optional `--model` override used only for per-finding on-demand translations. Set to a fast/cheap model (e.g. `haiku`) to keep translations cheap. Empty = same as `model`. |

## Optimization presets

The `optimizations` setting bundles the pipeline behavior:

| Preset | Behavior |
|---|---|
| **`recommended`** *(default)* | Full pipeline: anti-duplication ledger, focused critique, parallel specialists, embedded summary/gaps/alternatives. Best for everyday use. |
| **`conservative`** | Anti-duplication and focused critique only. Specialists run serially for slower but more predictable runs. |
| **`custom`** | Reads each individual flag below. Use this to mix and match. |

When `optimizations` is `custom`, these individual flags apply:

| Key | Default | What it does |
|---|---|---|
| `useFindingLedger` | `true` | Specialists share a structured ledger of prior findings and can declare new ones as extensions of (or contradictions to) what an earlier pass surfaced. |
| `critiqueFocusedDiff` | `true` | Critique receives hunks ±20 lines around findings instead of the full diff. Auto-bypasses on small diffs. |
| `gapsConditionalChecklist` | `true` | Gaps pass drops checklist items that a specialist already owned. |
| `useJsonSchema` | `false` | Hand the CLI a JSON Schema for server-side output validation. Falls back to text parsing if the CLI doesn't support it. |
| `strippedDiffByScope` | `true` | Per-specialist scoped diffs — Security / Performance / Tests each get a diff narrowed to their lens. |
| `embedSummaryInCritique` | `true` | Skip the dedicated Summary pass and have Critique emit it. |
| `embedGapsInCritique` | `true` | Skip the dedicated Gaps pass and fold it into Critique. |
| `embedAlternativesInCritique` | `true` | Skip the dedicated Alternatives pass and fold it into Critique. |
| `useExploreSubagent` | `false` | **Deprecated.** Delegate structural-pass file discovery to the CLI's Explore sub-agent. There's no reliable way to detect whether the installed CLI exposes it, and delegating can be slower with no measured win. Left off. |

## Debug

| Key | Default | What it does |
|---|---|---|
| `developerDiagnostics` | `false` | Emit a per-finding structured dump (`[devfinding] {...}`) plus per-pass finding summaries to the output channel at end of run. Useful for A/B comparing prompt or cost-saving changes against a baseline. |

> **Tip:** The panel's pass-toggle UI overrides `claudeReviewer.passes` for the current review only. Your global default stays untouched.

> **Estimator calibration** is not a setting — it's persisted samples. If predictions drift, wipe them via [`Claude Review: Reset Estimator Calibration…`](COMMANDS.md#debug) or the equivalent buttons in the cost pill / Advanced Options panel. See [Resetting calibration](COST.md#resetting-calibration).
