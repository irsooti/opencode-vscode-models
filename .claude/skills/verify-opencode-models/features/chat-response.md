# Chat response

Picking an OpenCode model and sending a chat message streams the model's answer back into VS Code. The extension sends the request directly to the provider's endpoint, using the endpoint and key OpenCode resolved.

## Sub-features

- `chat-stream` streams text parts from an OpenAI-compatible provider.
- `chat-anthropic` streams text parts from an Anthropic provider.
- `chat-error` surfaces a provider rejection (HTTP status and message) as a failed request, not an empty answer.

## How to get to it (user POV)

- In a **Local** chat session, pick an OpenCode model and send a message.
- Any extension calling `vscode.lm.selectChatModels({ vendor: 'opencode' })` and `sendRequest`.

## Driving it with drive.mjs

Preconditions:

- `doctor.sh` prints `OK`.
- At least one OpenCode provider with a key also has credit or quota left.

- **First answering model.** Run `node .claude/skills/verify-opencode-models/scripts/drive.mjs chat`. It prints `PASS chat`. `chat.json` → `model` names the model that answered, `parts` contains text including `PONG`, and `attempts` lists each model tried before it with its error.
- **Specific provider.** Run `node .claude/skills/verify-opencode-models/scripts/drive.mjs chat --model <provider>/<model>` with an id from `models.json`. It passes only if that model answers.
- **Anthropic path.** Pin an `anthropic/*` model the same way. A pass proves `chat-anthropic`. A failure whose `attempts` error is an HTTP 400 about credit is the account's state, so report it as unverified, not as an extension bug.
- **Rejections surface.** In the output-channel log, every failed attempt has an `[error] <model>: HTTP <status> <body>` line matching its entry in `attempts`.

## Gotchas

- The unpinned journey picks whatever answers first, so two runs can prove different providers. Pin `--model` when the claim is about one provider.
- Each attempt is a real paid request. A long list of rejecting models makes the unpinned journey slow (about one second per rejected model).
- `PONG` is matched case-insensitively anywhere in the text. Chatty models still pass, and that's intended.
