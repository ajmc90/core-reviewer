# Cost & calibration

You're on a Claude subscription. You don't pay per token. The reason this extension still cares about cost is that **a single big review can chew through your 5-hour subscription window** — and you deserve to know that before you press RUN.

## The cost pill

Before every run, the panel preflights the diff (`git diff base...head`) and estimates *this* diff with *these* passes at *this* depth:

```
~95K tokens · ~6 min   [calibrated]
```

The badge on the right tells you how much to trust the number:

| Badge | Meaning |
|---|---|
| `cold` | No samples yet from this workspace. Uses hardcoded coefficients. |
| `partial` | 1–4 prior runs. Not enough data for the regression yet. |
| `calibrated` | 5+ runs. A per-workspace multiplicative correction (clamped 0.4×–2.5×, MAPE-tracked) replaces the cold-start coefficients. |

## Where the compute goes

Click the pill for a breakdown popover with **four buckets**:

| Bucket | What it is | Cost shape |
|---|---|---|
| **Fresh input** | The first time Claude sees a token in this session. | Full price. |
| **Cache creation** | Writing a token into the prompt cache for later passes to reuse. | Slightly more than fresh, paid once. |
| **Cache reuse** | A token returned from the cache on a later pass. | ~10× cheaper than fresh. Typically 60–80% of total input. |
| **Output** | What Claude writes back (findings JSON, reasoning). | Full price, but a small fraction of total. |

The popover also shows a per-pass column table, the low / high / worst-case range, and the factors driving the estimate (diff size · changed files · pass count · depth multiplier).

## The confirmation modal

When the headline tokens cross **~3M effective tokens** — the threshold where one review would visibly bite into a 5-hour subscription window — RUN opens a confirmation modal listing files / lines / driving factors, with a *"don't ask again under N tokens"* opt-out that bumps your threshold to the next clean tier.

If the branches are also stale when you hit RUN, the modal grows a second amber callout listing the staleness reasons and gains a *Pull, then run* footer button — one decision, two concerns.

## No dollar figure

On a Claude subscription, surfacing dollars would lie about your bill. The pill says *"~95K tokens"*, not *"~\$0.32"*, because:

- Cache reuse (60–80% of typical input) is essentially free between passes.
- A token-priced figure implies a per-request invoice that doesn't exist.
- The real currency that matters is **your subscription window** — and that's denominated in compute, not money.

The internal NDJSON telemetry still records USD for diagnostics; it's just not surfaced.

## How the estimator works

The model uses a **cumulative session cache**: pass 1 in a session pays its full input as fresh tokens; subsequent passes have most of their input return as `cache_read` (≈10× cheaper than fresh), matching what the Claude CLI actually reports back.

It accounts for:

- Per-pass base prompt (system + JSON contract + instructions; plus tool-loaded file context on the structural pass).
- Diff context (raw for structural, enriched for the rest).
- Output tokens scaled by depth and by the running prior-findings count.
- Haiku-vs-Opus routing overhead.
- A variance band: low ×0.7, high ×1.5, worst-case ×2.5.

## Self-calibration

Every completed pass emits a telemetry record (four token buckets, cost, cache split, model breakdown, retries, durations) — `[telemetry]` NDJSON in the output channel plus a ◆ line in the live log.

At end of review, the aggregated sample is stored in **`workspaceState`** (preferred) and **`globalState`** (fallback). After 5+ samples, a multiplicative regression replaces the cold-start coefficients with a correction tuned to *your* repo + *your* machine.

Each sample carries a schema version. When coefficients change between extension versions, stale samples are discarded automatically so the regression refits to the new accounting.

### Resetting calibration

If the calibration drifts (e.g. the repo changed shape after a big refactor and the saved samples no longer reflect what reviews look like now), you can wipe it. Three entry points:

- The **Command Palette** → `Claude Review: Reset Estimator Calibration…`
- The **cost pill breakdown popover** → footer link "Reset calibration data…"
- The **Advanced Options panel** → footer button "Clear calibration samples…"

All three lead to the same picker — workspace only, global only, or both — followed by a modal confirm. Nothing else is touched (findings, settings, and review history stay intact). After a reset, the next estimate is heuristic-only until 5+ new runs accumulate.

## Debug commands

- **`Claude Review: Estimate Review Cost (Debug)`** — prints the full estimator output (with the four-bucket breakdown per pass) without running anything. Useful for "what would this cost?" without committing.
- **`Claude Review: Dump Estimator Samples (Debug)`** — shows what the regression is fitting, including the cache-reuse percentage of each sample. Useful when calibration seems off.
