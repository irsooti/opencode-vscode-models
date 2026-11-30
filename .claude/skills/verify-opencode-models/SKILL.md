---
name: verify-opencode-models
description: Prove the OpenCode Models VS Code extension works end to end. Launches an isolated copy of the installed VS Code with this repo's extension, drives the OpenCode language-model provider through the public vscode.lm API (model list, chat, tool calling, token usage, refresh), and keeps JSON + log evidence. Use after changing src/, before packaging a .vsix, or when a user reports models missing, failing, or the context window not updating.
---

# Verify OpenCode Models

The extension registers the `opencode` language-model vendor. Its users touch it through VS Code chat: the model picker lists OpenCode's models, a chat turn streams text and tool calls, and the context-window indicator updates from the token usage the provider reports. All of that runs through `vscode.lm`, so the harness drives `vscode.lm` from inside a real VS Code extension host. It doesn't use internal setters, a mock VS Code, or calls into `src/`.

Requests leave the machine. Every journey except `models` and `refresh` sends real prompts to the providers OpenCode is configured with, using the user's stored keys. Each call is a few hundred tokens.

## Launch

```sh
npm install && npm run build                                              # once per code change; the harness loads dist/
node .claude/skills/verify-opencode-models/scripts/drive.mjs <feature>    # models | chat | tools | usage | thinking | refresh | unsupported | all
node .claude/skills/verify-opencode-models/scripts/drive.mjs all --model <provider/model>   # pin a model
```

`drive.mjs` starts the installed VS Code (`/Applications/Visual Studio Code.app/Contents/MacOS/Code`, override with `VSCODE_BIN`) through `@vscode/test-electron`. The instance gets a fresh `--user-data-dir` and `--extensions-dir` under `/tmp/vom/<run-id>/`, so the user's open windows, profiles and installed extensions are never touched, and two runs never share state.

- **Ready** means `vscode.lm.selectChatModels({ vendor: 'opencode' })` returns at least one model. The driver polls this for up to 90 s, because the provider shells out to `opencode api` and resolves asynchronously.
- **Done:** the launcher prints `PASS <feature>` or `FAIL <feature> (exit N)` and exits with the test run's code. The VS Code instance closes by itself when the journey ends.
- **Teardown** only matters after a crash or Ctrl-C. Run `cleanup.sh` (see Cleanup).

The instance needs no OpenCode state of its own. It reads the user's real OpenCode configuration through the background OpenCode service: models, plugins, keys. That is the behaviour under test.

## Doctor

```sh
.claude/skills/verify-opencode-models/scripts/doctor.sh
```

It's read-only and prints one line per check, then `OK`, or `FAIL: <reason>` with a non-zero exit. It checks:

- The VS Code binary exists and its version satisfies `engines.vscode`.
- `opencode` exists and `opencode api GET /api/model` answers. It prints model counts per provider.
- OpenCode holds at least one active key credential.
- `dist/extension.js` is newer than `src/`.
- How many verification instances are alive.

Run it first, and again whenever a journey fails for a reason that isn't obviously the extension.

## Drive

Each journey is a function in `scripts/driver.cjs`, run inside the isolated extension host. The feature map in `features/` says what each one proves and how a user reaches the same behaviour.

| Feature | What the journey does |
|---|---|
| `models` | Lists vendor `opencode` models. Asserts the list is non-empty, ids are unique, and every model has a context size. |
| `chat` | Finds the first model that answers `Reply with exactly the word PONG`. Asserts PONG and records every attempt. |
| `tools` | Offers `get_weather` in Auto mode. Asserts a call with Rome as the argument, feeds back `Sunny, 31 degrees Celsius`, and asserts the follow-up uses 31. |
| `usage` | Asserts the response ends with a `LanguageModelDataPart` of mime `usage` holding consistent `prompt_tokens`, `completion_tokens` and `total_tokens`. |
| `thinking` | Asks for step-by-step reasoning. Asserts thinking parts (`LanguageModelThinkingPart`) stream before the answer, and the answer is right. |
| `refresh` | Runs the `opencodeModels.refresh` command. Asserts the provider re-reads the OpenCode catalog (a new `OpenCode models:` log line) and models remain. |
| `unsupported` | Needs `--model <id>` of a model that cannot chat. Asserts the request fails within 5 s with a `NotFound` "can't be used for chat" error and no retries, the model disappears from the list, and `Refresh Models` brings it back. `all` skips it. |

Without `--model`, `chat`, `tools` and `usage` try models in VS Code's order and use the first one that answers. A provider that rejects requests (no credit, bad key) is skipped and listed in `model-attempts.json` or `chat.json` → `attempts`. Pin a model with `--model` when a journey has to cover a specific provider.

## Evidence

Everything goes to `.verify-artifacts/<run-id>/`. That folder is gitignored and survives cleanup.

- `summary.json`: pass or fail and duration per journey.
- `<feature>.json`: the observable result. That's the model list, the streamed parts (text, tool calls, data parts), the tool round trip, or the usage object.
- `window1-output-channel/OpenCode Models.log`: the extension's own log. It records every catalog read, every skipped model with its reason, and every request as `→ model (N messages, M tools)` / `← model in X ms (prompt P, completion C, cached K)`.
- `run.json`: run id, feature, exit code, VS Code binary, scratch dir.

Proof standards:

- **Exercise the real path.** `vscode.lm` → VS Code's LM service → this provider → `opencode api` → the provider's HTTPS endpoint. Don't call `src/` functions directly to claim a feature works. The unit tests (`npm test`) cover the pure translation; this skill covers the integration.
- **Capture action and result.** The request (in the log) and the streamed parts (in `<feature>.json`), not just PASS.
- **Check side effects.** The log's `←` line with token counts is the side effect that feeds the context-window indicator. A `(no usage reported)` suffix is a failure even if `usage` was not the journey you ran.
- **Mocks: none.** The only isolation is VS Code's user-data dir. OpenCode and the providers are real.

## Cleanup

```sh
.claude/skills/verify-opencode-models/scripts/cleanup.sh            # all runs
.claude/skills/verify-opencode-models/scripts/cleanup.sh <run-id>   # one run
```

- It kills only processes whose command line carries `--user-data-dir=/tmp/vom/...`, which are the instances this harness started, then deletes the scratch dirs.
- It never kills by process name, because the user's own VS Code runs the same binary.
- It never deletes `.verify-artifacts/`. Delete old evidence by hand when it is no longer needed.

## Helpers

| Script | Invocation |
|---|---|
| `scripts/doctor.sh` | `.claude/skills/verify-opencode-models/scripts/doctor.sh` |
| `scripts/drive.mjs` | `node .claude/skills/verify-opencode-models/scripts/drive.mjs <feature> [--model <id>] [--run-id <id>]` |
| `scripts/driver.cjs` | Not run directly. `drive.mjs` loads it as the extension-tests entry point inside VS Code. |
| `scripts/cleanup.sh` | `.claude/skills/verify-opencode-models/scripts/cleanup.sh [<run-id>]` |

Environment overrides: `VSCODE_BIN` (VS Code Electron binary), `OPENCODE_BIN` (doctor only), `VERIFY_SCRATCH` (scratch root, default `/tmp/vom`; keep it short, see Gotchas), and `VERIFY_MODEL` (same as `--model`).

## Gotchas

- **Socket path length.** VS Code creates an IPC socket inside the user-data dir, and macOS caps socket paths at 103 chars. A scratch dir under `$TMPDIR` (`/var/folders/...`) fails with `listen EINVAL ... -main.sock`. That's why the root is `/tmp/vom`.
- **What the harness doesn't cover.** It proves the data path, not the rendered UI. Two things need the user's real window:
  - The model picker showing the **OpenCode** group.
  - The context-window widget moving.

  OpenCode models appear in **Local** sessions directly, and in **Copilot CLI** sessions through VS Code's bring-your-own-model bridge. In the bridge every provider error becomes HTTP 502, which Copilot CLI retries five times. The `unsupported` journey proves the extension itself doesn't retry.
- **Stale code in the user's windows.** Installing a new `.vsix` doesn't reload a running window. If the user reports old behaviour, compare their output-channel lines with this harness's log. For example, a missing `(prompt …)` suffix means the old build is still loaded. Ask them for **Developer: Reload Window**. Never kill their extension host to force it.
- **Profiles.** The user's windows may run a non-default VS Code profile. `code --install-extension` without `--profile "<name>"` installs where they won't see it. The harness is unaffected because it uses its own empty profile.
- **Extension id.** The output-channel log folder is named `<publisher>.<name>` from `package.json`. The scripts derive it, so never hard-code it.
- **Required tool mode.** Some gateway models answer `toolMode: Required` with placeholder arguments (`{"city":"string"}`). The `tools` journey uses Auto, as VS Code chat does.
