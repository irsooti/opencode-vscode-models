# Context usage

After each response, the chat's context-window indicator shows how much of the model's context the conversation uses. The extension feeds it by ending every response with the provider's token counts, in the format Copilot Chat reads: a data part with mime `usage`.

## Sub-features

- `usage-openai` reports prompt, completion and cached tokens from an OpenAI-compatible stream's final usage chunk.
- `usage-anthropic` reports tokens from Anthropic's `message_start` and `message_delta`, with cache reads and writes counted as prompt.
- `usage-log` logs the same counts on the request's `←` line in the output channel.

## How to get to it (user POV)

- Send a message to an OpenCode model in a **Local** chat session. When the response finishes, the context-window indicator updates.
- Open the **OpenCode Models** output channel. Each `←` line ends with `(prompt P, completion C, cached K)`.

## Driving it with drive.mjs

Preconditions:

- `doctor.sh` prints `OK`.
- `chat` passes for the model you intend to use.

- **Usage part.** Run `node .claude/skills/verify-opencode-models/scripts/drive.mjs usage`. It prints `PASS usage`. `usage.json` → `usage` has numeric `prompt_tokens > 0`, `completion_tokens`, and `total_tokens` equal to their sum.
- **Log matches.** In the output-channel log, the `←` line for the same model carries the same prompt and completion numbers as `usage.json`.
- **Anthropic path.** Rerun with `--model anthropic/<model>`. A pass proves `usage-anthropic`. A credit error leaves it unverified.

## Gotchas

- This proves the data VS Code receives, not that the widget re-rendered. The widget lives in the user's chat UI. If the user says it doesn't move, ask for their output-channel `←` line. With counts present, the issue is downstream of the extension. With `(no usage reported)` or no suffix at all, their window runs an old build, so ask for **Developer: Reload Window**.
- Copilot Chat ignores usage for sub-agent requests by design.
- A provider that never sends usage gives `(no usage reported)` in the log and fails this journey. That's a real gap for that provider, even if chat works.
