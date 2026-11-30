# Tool calling

In agent mode, an OpenCode model can call the tools VS Code offers it, and it reads the tool results on the next turn. This is what lets OpenCode models edit files and run commands from VS Code chat.

## Sub-features

- `tools-call` emits a tool call with the tool name and parsed JSON arguments, assembled from streamed fragments.
- `tools-result` sends a tool result back, and the model's follow-up answer uses it.
- `tools-agent-mode` makes the models eligible for agent mode, because they report tool-calling capability.

## How to get to it (user POV)

- In a **Local** chat session, switch to **Agent**, pick an OpenCode model, and ask for something that needs a tool, such as reading a file.
- An extension passing `tools` to `sendRequest` on an OpenCode model.

## Driving it with drive.mjs

Preconditions:

- `doctor.sh` prints `OK`.
- `chat` passes for the model you intend to use.

- **Tool round trip.** Run `node .claude/skills/verify-opencode-models/scripts/drive.mjs tools`. It prints `PASS tools`. In `tools.json`, `toolCall.name` is `get_weather`, `toolCall.input` mentions Rome, and the `followUp` text mentions `31`, the value from the fed-back result `Sunny, 31 degrees Celsius`.
- **Specific provider.** Add `--model <provider>/<model>`. Agent mode needs this to work for every model the user picks, so cover each provider family.
- **Request shape.** The output-channel log shows `→ <model> (1 messages, 1 tools)` for the call and `→ <model> (3 messages, 1 tools)` for the follow-up.

## Gotchas

- The journey uses `toolMode` Auto, as VS Code chat does. With Required, some gateway models return placeholder arguments such as `{"city":"string"}`. That's a model behaviour, reproducible with a direct HTTP call, not an extension bug.
- A follow-up that calls the tool again instead of answering means the model didn't trust the result. Check that `followUp` contains text before concluding `tools-result` failed.
- Tool calls stream in fragments. A call with `input: {"_raw": "..."}` means the JSON arguments never completed. That points at stream assembly in `src/wire.ts`.
