# Failure handling

When a provider rejects a request, the user sees the provider's own reason, and the chat doesn't stall on retries that can't succeed. Temporary failures (rate limits, overloads, network errors) are retried with backoff. A model that can't chat is hidden after its first failure.

## Sub-features

- `fail-readable` unwraps the innermost provider message from gateway envelopes and maps it to `NotFound`, `NoPermissions` or `Blocked`.
- `fail-no-retry` fails permanent errors (bad request, auth, quota, unsupported model) after one request.
- `fail-retry` retries rate limits, 5xx and network errors up to three attempts, honouring `Retry-After`, and only before any output has streamed.
- `fail-hide` hides a model that rejects chat requests until `Refresh Models`. The hidden list persists across restarts.
- `fail-key-refresh` re-reads the key from OpenCode once after an authentication error.

## How to get to it (user POV)

- Send a message to a model that can't chat, or to a provider with no credit. The chat shows one error naming the model and the provider's reason.
- **OpenCode: Show Status** lists hidden models with their reason. **OpenCode: Refresh Models** brings them back.

## Driving it with drive.mjs

Preconditions:

- `doctor.sh` prints `OK`.
- You know the id of a model OpenCode lists that cannot chat. Look in `models.json` for embedding, rerank or routing models.

- **Unsupported model.** Run `node .claude/skills/verify-opencode-models/scripts/drive.mjs unsupported --model <id>`. It prints `PASS unsupported`. `unsupported.json` shows `error.code: "NotFound"`, `failedInMs` under 5000, `hiddenAfterFailure: true` and `restoredAfterRefresh: true`. The log has exactly one `→ <id>` line and no `retrying` line.
- **Quota or auth.** Run `chat --model <id>` against a provider with no credit or a bad key. It fails, and `chat.json` → `attempts[0].error` carries the provider's sentence, not a JSON body.

## Gotchas

- `fail-retry` and `fail-key-refresh` have unit coverage only (`test/errors.test.ts`). A real 429 or 5xx can't be produced on demand.
- In Copilot CLI sessions, VS Code's bridge turns every provider error into HTTP 502, and Copilot CLI retries it five times regardless. Prove `fail-no-retry` with this harness or a Local session, not from Copilot CLI.
- The hidden list lives in VS Code's global state. The harness's isolated profile starts empty, so leftovers from the user's real window never affect a run.
