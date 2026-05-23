# Architecture

For contributors and curious developers. The codebase is organised into focused modules — no file mixes presentation, business logic and state.

## Principles

- **One responsibility per file.** Prompts split per analysis pass (one file per specialist). Webview UIs bundled from small fragments (each CSS section and each client-JS responsibility in its own file).
- **Compat re-exports at the top of `core/`.** The real code lives one level deeper, grouped by intent (`events/`, `stores/`, `controllers/`, `orchestrator/`). The top-level files are thin shims so historical imports keep working.
- **No third-party API of our own.** We shell out to the `claude` CLI under the user's account. The extension itself has no backend.

## Source tree

```text
src/
├── extension.ts                  # VS Code entry: builds runtime, wires deps
├── types.ts                      # Finding / ReviewResult / ProjectContext shapes
│
├── i18n/
│   ├── index.ts                  # getLang / setLang / t() + language change emitter
│   └── messages/
│       ├── en.ts                 # English dictionary (~390 keys)
│       └── es.ts                 # Spanish dictionary (~400 keys)
│
├── git/
│   ├── gitService.ts             # diff, merge-base, branch enumeration, parser
│   └── sshAuth.ts                # interactive SSH-key unlock
│
├── claude/
│   ├── cliClient.ts              # spawns `claude --print` — no API key; parses usage/cost
│   │                             # from the result event; supports --session-id / --resume
│   ├── prompts/
│   │   ├── index.ts              # public prompt API
│   │   ├── shared.ts             # JSON contract, anti-dup block, change map, language directive
│   │   ├── system.ts             # system preamble + extra-context builder
│   │   ├── summary.ts            # final per-result summary prompt
│   │   └── specialists/          # one file per analysis pass
│   │       ├── explore.ts
│   │       ├── security.ts
│   │       ├── performance.ts
│   │       ├── accessibility.ts
│   │       ├── tests.ts
│   │       ├── gaps.ts
│   │       ├── permute.ts
│   │       └── critique.ts
│   ├── schemas.ts                # JSON Schema definitions per pass (opt-in)
│   ├── parser.ts                 # normalises + dedupes Claude's JSON
│   ├── critiqueParser.ts         # parses critique's decision-by-id contract
│   ├── structuralParser.ts       # parses the structural-exploration pass
│   ├── translator.ts             # batched on-demand finding translation
│   └── onDemandTranslator.ts     # extension-side translation orchestration + caching
│
├── context/
│   ├── projectContext.ts         # auto-detect language, frameworks, tools
│   └── fileContext.ts            # per-file context Claude needs + UI-files heuristic
│
├── core/
│   ├── reportMarkdown.ts         # ReviewResult → Markdown export
│   ├── events/
│   │   ├── events.ts             # live event bus → review panel + sidebar
│   │   └── extensionContext.ts   # ExtensionRuntime interface (shared deps bag)
│   ├── stores/
│   │   ├── partialState.ts       # paused-review state load / save / summarise
│   │   ├── historyStore.ts       # last-N reviews, per-(base, head) index
│   │   └── silenceStore.ts       # persisted dismiss rules + matcher
│   ├── controllers/
│   │   └── reviewController.ts   # runReview / executeReviewLoop + sample recording
│   ├── estimator/                # pre-flight cost estimate + per-workspace calibration
│   │   ├── index.ts              # estimateReviewCost() + buildEstimatorInput()
│   │   ├── coefficients.ts       # per-pass tokens, output scaling, depth multipliers,
│   │   │                         # cache hit curve, variance bands; schema-versioned
│   │   ├── regression.ts         # multiplicative correction from real samples + MAPE
│   │   └── sampleStore.ts        # workspaceState + globalState sample arrays (≤20 each)
│   └── orchestrator/
│       ├── index.ts              # ReviewOrchestrator class (thin)
│       ├── types.ts              # OrchestratorDeps + ReviewMetricsSummary
│       ├── errors.ts             # ReviewPausedError
│       ├── state.ts              # bootstrapState / hydrateForResume / computePlannedPasses
│       ├── phaseLoop.ts          # five-phase pipeline driver
│       ├── passRunner.ts         # executePassWithDecisions / shouldRun + telemetry
│       ├── cli.ts                # runCli / runCliWithTools — bridges to ClaudeCliClient
│       ├── sessionManager.ts     # two-session bundle (withTools / noTools)
│       ├── metrics.ts            # PassMetrics + effectiveInputTokens (fresh+cache_read+cache_create)
│       ├── telemetry.ts          # emitTelemetry NDJSON + ◆ line + accumulator
│       ├── devDiagnostics.ts     # [devfinding] dump for A/B comparison (off by default)
│       ├── ledger.ts             # FindingLedger — extendsFinding contract between specialists
│       ├── scopes.ts             # per-specialist diff scope resolvers
│       ├── parallelRunner.ts     # bounded-concurrency runner for specialists
│       ├── optimizationPresets.ts # preset table (recommended / conservative / custom)
│       └── passes/
│           ├── structural.ts     # Phase A: structural exploration
│           ├── explore.ts        # Phase A: open-ended walk + change map
│           ├── specialists.ts    # Phase B: security / performance / a11y / tests
│           ├── consolidation.ts  # Phase C: local semantic dedupe (no CLI)
│           ├── completeness.ts   # Phase D: gaps + alternatives
│           ├── critique.ts       # Phase E: self-critique decisions
│           ├── summary.ts        # Phase E: final summary + fallback
│           └── runFocused.ts     # shared prompt → CLI → parse helper
│
├── commands/
│   ├── index.ts                  # registerAllCommands(rt, panelDeps)
│   ├── reviewCommands.ts         # show / run / cancel / resume / retry / discard
│   ├── findingCommands.ts        # open / applyFix / dismiss / restore / ask
│   └── miscCommands.ts           # export / language / groupBy / refresh + debug commands
│
└── ui/
    ├── reviewPanel/
    │   ├── index.ts              # ReviewPanel class (lifecycle, message routing)
    │   ├── template.ts           # HTML body
    │   ├── client/
    │   │   ├── bundle.ts         # buildClientScript(lang) — stitches fragments together
    │   │   └── fragments/
    │   │       ├── boot/         # prelude / postlude / i18n bootstrap
    │   │       ├── core/         # state, dedup, passes registry, utils
    │   │       ├── handlers/     # buttons, collapse, DOM, event stream, message router
    │   │       └── renderers/    # branch picker, run card, timeline, findings, change map,
    │   │                         # cost pill, confirm-run modal, advanced options, …
    │   └── styles/
    │       ├── bundle.ts         # composes the fragments into one stylesheet
    │       └── fragments/        # tokens, layout, two-pane, findings, change map, timeline,
    │                             # cost pill, advanced options, unified tooltip (.tip / .tip-host)
    ├── summaryView/
    │   ├── index.ts              # SummaryViewProvider (sidebar dashboard)
    │   ├── render.ts             # pure render functions + renderHtml
    │   ├── styles.ts             # CSS (isolated)
    │   ├── client.ts             # webview JS
    │   ├── eventReducer.ts       # pure ReviewEvent → RunState reducer
    │   └── messageRouter.ts      # webview message dispatch
    ├── findingsTree.ts           # activity-bar tree of findings
    ├── decorations.ts            # gutter + hover + inline tags
    ├── statusBar.ts              # in-progress + counters in the status bar
    └── fixPreview.ts             # claude-fix:// text-document provider for the diff preview
```

## Key concepts

**Two CLI sessions per review.** The orchestrator opens a `withTools` session (used by the structural pass to pull extra file context) and a `noTools` session (used by every other pass). Within a phase, all passes share the session via `--resume` so the prompt cache survives. Sessions reset at phase boundaries to avoid quadratic transcript growth.

**Finding ledger.** Specialists share a structured ledger of prior findings (each tagged with a short id like `f3`). They can declare new findings as extensions of (or contradictions to) what an earlier pass surfaced. Replaces brittle title-prefix matching.

**Schema-versioned estimator samples.** Every telemetry sample carries a schema version. When the estimator's coefficients change, old samples are discarded automatically so the per-workspace regression refits to the new accounting.

**Pure event reducer in the sidebar.** The sidebar's run state is computed by a pure function from the review event stream. Easy to test, easy to reason about.

## Develop locally

```bash
pnpm install
pnpm run compile
# In VS Code, press F5 to launch a development host with the extension loaded
```

Other scripts:

```bash
pnpm run watch    # incremental TypeScript compilation
pnpm run lint     # ESLint over src/
pnpm audit        # check for known vulnerabilities
```

Package as a `.vsix`:

```bash
pnpm run package
code --install-extension claude-branch-reviewer-<version>.vsix
```

> **vsce + pnpm quirk:** `vsce publish` invokes `npm ls` under the hood and trips over pnpm's symlinked `node_modules` layout, even though `vsce package` works fine. Package first, then publish the produced `.vsix` explicitly: `npx vsce publish --packagePath claude-branch-reviewer-<version>.vsix`. See [RELEASE.md](../RELEASE.md) for the full publish flow.
