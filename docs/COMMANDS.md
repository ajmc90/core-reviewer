# Commands & keybindings

Everything's under the **Claude Review** category — type `Claude Review` in the command palette (`⌘⇧P` / `Ctrl+Shift+P`) to see it filtered.

## Reviews

| Command | Default keybinding |
|---|---|
| `Claude Review: Open Review Panel` | — |
| `Claude Review: Review Branch vs Base` | `⌘⌥R` / `Ctrl+Alt+R` |
| `Claude Review: Review Current Branch vs main` | — |
| `Claude Review: Review Uncommitted Changes` | — |
| `Claude Review: Cancel Running Review` | — |
| `Claude Review: Resume Paused Review` | — |
| `Claude Review: Retry a Single Pass` | — |
| `Claude Review: Discard Paused Review` | — |
| `Claude Review: Export Review Report (Markdown)` | — |

## Per-finding actions

Trigger from the panel, the findings tree, or the command palette with a finding selected.

| Command | What it does |
|---|---|
| `Apply Suggested Fix` | Opens a diff editor with Claude's proposed fix. |
| `Apply this fix` / `Discard fix` | Title-bar buttons inside the diff preview. |
| `Dismiss Finding` | Asks: this one, or this pattern everywhere? |
| `Restore Silenced Finding` | Un-silences a single finding. |
| `Ask Claude a Follow-Up` | Opens a Claude CLI terminal preloaded with the finding context. |

## Silenced findings

| Command | What it does |
|---|---|
| `Claude Review: Unsilence a Finding…` | Pick from the list of silenced findings to un-silence. |
| `Claude Review: Clear All Silenced Findings` | Wipe every silence rule in the workspace. |

## UI

| Command | What it does |
|---|---|
| `Claude Review: Group Findings by Severity / File / Category` | Re-groups the findings tree. |
| `Claude Review: Refresh Findings` | Re-renders the tree from the last result. |
| `Claude Review: Set Panel Language to English / Spanish` | Switches UI language. |

## Debug

| Command | What it does |
|---|---|
| `Claude Review: Estimate Review Cost (Debug)` | Prints the full estimator output (four-bucket breakdown per pass) without running anything. |
| `Claude Review: Dump Estimator Samples (Debug)` | Shows what the regression is fitting, including cache-reuse % per sample. |
| `Claude Review: Reset Estimator Calibration…` | Wipes saved per-run samples so the estimator falls back to heuristics. Opens a picker for workspace / global / both, then a modal confirm. Also reachable from the cost pill breakdown footer and the Advanced Options panel. |
| `Claude Review: Clear Review Cache` | Drops the cached last-review result. |
