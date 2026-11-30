# Model catalog

The VS Code model picker lists every model OpenCode can serve, under the **OpenCode** vendor. That includes models from config, plugins and providers with stored keys. Models OpenCode knows but the extension can't serve are left out, and the output channel says why.

## Sub-features

- `catalog-list` lists OpenCode models with vendor `opencode`, unique ids `<provider>/<model>`, and a context size.
- `catalog-skip` leaves out models without a stored key or with an unsupported provider package, and logs the reason.
- `catalog-dedupe` collapses models OpenCode lists more than once into a single picker entry.

## How to get to it (user POV)

- Open VS Code chat in a **Local** session and open the model picker. The **OpenCode** group lists the models.
- Run **Chat: Manage Language Models**. The OpenCode provider lists the same models.
- Open the **OpenCode Models** output channel. `OpenCode models: …` and `Skipped …: <reason>` lines explain the list.

## Driving it with drive.mjs

Preconditions:

- `doctor.sh` prints `OK` and reports at least one active key credential.

- **List models.** Run `node .claude/skills/verify-opencode-models/scripts/drive.mjs models`. It prints `PASS models`. `models.json` has `count > 0`, every entry has `vendor: "opencode"` and `maxInputTokens > 0`, and no id repeats.
- **Explain skips.** Read `.verify-artifacts/<run-id>/window1-output-channel/OpenCode Models.log`. Every model OpenCode lists (`opencode api GET /api/model`) appears either in the `OpenCode models:` line or in a `Skipped <id>: <reason>` line.
- **Cross-check with OpenCode.** Run `opencode api GET /api/credential` and look only at the `integrationID` and `active` fields; never print `value`. Every provider in `models.json` has an active credential there.

## Gotchas

- `opencode/*` free models are skipped because OpenCode stores no key for them. That's expected, not a regression.
- A provider can be listed and still reject every request (no credit, revoked key). Listing proves the catalog, not that requests work. Use `chat` for that.
- The picker hides models that the user hid by hand. The harness's fresh profile has none hidden, so a model in `models.json` but missing from the user's picker is a hidden-model setting, not an extension bug.
