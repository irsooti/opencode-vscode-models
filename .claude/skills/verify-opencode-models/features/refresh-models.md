# Refresh models

After the user adds a model, plugin or key in OpenCode, **OpenCode: Refresh Models** makes VS Code re-read OpenCode's catalog without reloading the window.

## Sub-features

- `refresh-command` re-reads the catalog when the command runs and shows the output channel.
- `refresh-settings` re-reads the catalog when an `opencodeModels.*` setting changes.

## How to get to it (user POV)

- Command Palette → **OpenCode: Refresh Models**.
- Change `opencodeModels.opencodePath` in Settings.

## Driving it with drive.mjs

Preconditions:

- `doctor.sh` prints `OK`.

- **Command refresh.** Run `node .claude/skills/verify-opencode-models/scripts/drive.mjs refresh`. It prints `PASS refresh`. In `refresh.json`, `catalogReadsAfter` is greater than `catalogReadsBefore`, and `modelsAfter > 0`.
- **New model appears.** Add or enable a model in OpenCode, then rerun `drive.mjs models`. The new id appears in `models.json`. This mutates the user's OpenCode config, so do it only when asked, and revert it afterwards.

## Gotchas

- `refresh-settings` has no scripted journey yet. Changing settings in the isolated profile needs a settings write inside the driver, so treat it as unverified until a journey exists.
- VS Code may read the catalog several times on its own around startup. The journey compares counts before and after the command, never absolute numbers.
