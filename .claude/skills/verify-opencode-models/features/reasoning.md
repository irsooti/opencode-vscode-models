# Reasoning

Models that reason before answering show that reasoning in the chat as a collapsible *Thinking* block, separate from the answer. On later turns the reasoning goes back to OpenAI-compatible models that expect it.

## Sub-features

- `reasoning-stream` streams `reasoning_content` or `reasoning` deltas (OpenAI-compatible) and `thinking_delta` events (Anthropic) as thinking parts.
- `reasoning-dedupe` shows reasoning once when a gateway sends both `reasoning_content` and `reasoning`.
- `reasoning-history` sends earlier reasoning back as `reasoning_content` on OpenAI-compatible assistant turns, and only when there is some.

## How to get to it (user POV)

- Pick a reasoning model in the chat and ask something that needs thought. A *Thinking* block appears above the answer.

## Driving it with drive.mjs

Preconditions:

- `doctor.sh` prints `OK`.
- At least one OpenCode model reasons, and `chat` passes for it.

- **Thinking streams.** Run `node .claude/skills/verify-opencode-models/scripts/drive.mjs thinking`. It prints `PASS thinking`. `thinking.json` has `thinkingChars > 0` and a `text` containing `391`.
- **Specific model.** Add `--model <provider>/<model>` to prove a given reasoning model.
- **No duplication.** In `thinking.json`, the `thinking` excerpt reads once, not twice back to back.

## Gotchas

- A model that doesn't reason fails this journey with "streamed no thinking parts". That describes the model, not the extension. Pin a reasoning model.
- Anthropic thinking only streams when the request enables it. The extension doesn't enable it, so Anthropic models normally fail this journey.
- `reasoning-history` has unit coverage only (`test/wire.test.ts`). Driving it needs a multi-turn tool conversation with a model that rejects missing reasoning.
