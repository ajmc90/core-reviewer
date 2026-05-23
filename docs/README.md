# Docs

The deep dive. The main [README](../README.md) is the landing page — this is where the details live.

## Start here

If you've never run a review, the [README's Quick start](../README.md#quick-start) is all you need. Once you're past that, the docs below answer the questions in roughly the order people ask them.

## Index

| Doc | When you want it |
|---|---|
| 📖 [**Pipeline & passes**](PIPELINE.md) | "What's actually happening when I press RUN?" — the five phases, what each pass looks for, anatomy of a finding, self-critique audit trail, Apply Fix preview, session reuse. |
| ⚙️ [**Settings**](SETTINGS.md) | "Can I tweak X?" — every `claudeReviewer.*` key, grouped by how often you'd actually touch it. Includes the `optimizations` preset table. |
| ⌨️ [**Commands**](COMMANDS.md) | "What can I bind to a keyboard shortcut?" — every command in the palette, organized by use case. |
| 💰 [**Cost & calibration**](COST.md) | "How much of my subscription window will this eat?" — the four buckets, how the estimator works, self-calibration, how to reset it. |
| 🏗️ [**Architecture**](ARCHITECTURE.md) | "How is this thing built?" — for contributors. Source tree, key concepts, dev setup. |

## Conventions

- **All paths are relative to the repo root** unless stated otherwise.
- **Setting keys are written without the `claudeReviewer.` prefix** in tables (it's implied). Add it back when typing into `settings.json`.
- **Code blocks default to bash** unless the language is annotated.

## Something missing?

If a doc didn't answer your question, [open an issue](https://github.com/ajmc90/code-reviewer/issues) — chances are someone else has the same gap.
