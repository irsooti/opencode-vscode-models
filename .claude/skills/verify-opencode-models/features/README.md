# OpenCode Models verification map

This directory is the maintained source for verifying the user-facing behaviour of the OpenCode Models extension. Read this index before driving, then use the matching feature file as the recipe.

## Baseline preconditions

- `npm run build` has run after the last change to `src/`.
- `.claude/skills/verify-opencode-models/scripts/doctor.sh` prints `OK`.
- The OpenCode background service is running, and OpenCode holds an API key for at least one provider whose package is `openai-compatible`, `openai` or `anthropic`.
- Every journey runs in a fresh isolated VS Code started by `drive.mjs`. Never drive the user's own VS Code windows.

## Driving conventions

- One command per journey: `node .claude/skills/verify-opencode-models/scripts/drive.mjs <feature>`.
- Pin a provider with `--model <provider>/<model>` when the proof must cover that provider. Ids come from `models.json`.
- Treat a `FAIL` as a finding. Read `summary.json` and the output-channel log before changing anything.
- Run `cleanup.sh` after a crash or interrupt. Normal runs close their own instance.

## Proof and skip reporting

- Every proof is `.verify-artifacts/<run-id>/`: `summary.json`, `<feature>.json`, and the extension's output-channel log.
- Report which model served the journey. It's in `<feature>.json` → `model`.
- Report providers that were skipped and why. That's in `attempts` or `model-attempts.json`, and the log's `Skipped … :` lines.
- Rendered UI (picker grouping, context-window widget) is outside this harness. Say "data path verified, UI not driven" rather than claiming the widget moved.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behaviour. It then uses exactly four H2 sections in this order.

1. `Sub-features` lists short IDs with one line for each behaviour.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with drive.mjs` starts with `Preconditions:` and uses labelled bullets that pair each user action with an exact command and observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

## Features

- [Model catalog](./model-catalog.md) covers OpenCode models appearing under the `opencode` vendor, and models skipped for missing keys.
- [Chat response](./chat-response.md) covers a streamed text answer from an OpenCode model, with provider fallback.
- [Tool calling](./tool-calling.md) covers agent-mode tool calls and feeding tool results back.
- [Context usage](./context-usage.md) covers the token usage that drives the context-window indicator.
- [Refresh models](./refresh-models.md) covers the `OpenCode: Refresh Models` command re-reading OpenCode's catalog.
- [Reasoning](./reasoning.md) covers thinking blocks streamed from reasoning models.
- [Failure handling](./failure-handling.md) covers retries, readable errors, and hiding models that cannot chat.
