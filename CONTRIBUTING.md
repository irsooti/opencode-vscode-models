# Contributing

Thanks for your interest in OpenCode Models. Bug reports, feature requests and pull requests are all welcome.

## Ground rules

- Be kind. This project follows the [Code of Conduct](CODE_OF_CONDUCT.md).
- For anything larger than a small fix, open an issue first so we can agree on the approach.
- Report security problems privately, as described in [SECURITY.md](SECURITY.md). Do not open a public issue.

## Development setup

You need Node.js 22, VS Code 1.146 or newer, and [OpenCode](https://opencode.ai) with at least one provider that has an API key.

```sh
git clone https://github.com/irsooti/opencode-vscode-models.git
cd opencode-vscode-models
npm ci
npm run build
```

Press <kbd>F5</kbd> in VS Code to start an Extension Development Host with the extension loaded. Logs are in the **OpenCode Models** output channel.

## Project layout

| Path | Contents |
|---|---|
| `src/extension.ts` | Activation, provider registration, commands. |
| `src/provider.ts` | The VS Code `LanguageModelChatProvider`. It maps VS Code messages to requests and streams responses back. |
| `src/opencode.ts` | Reads models, providers and credentials from OpenCode through `opencode api`. |
| `src/wire.ts` | Pure translation to and from OpenAI Chat Completions and Anthropic Messages, plus SSE parsing. No `vscode` import. |
| `test/` | Unit tests for the pure modules. |
| `.claude/skills/verify-opencode-models/` | End-to-end verification harness. |

## Checks

Run these before opening a pull request. CI runs the first four on every push.

```sh
npm run typecheck   # TypeScript, no emit
npm test            # unit tests (node:test)
npm run build       # bundle to dist/
npm run package     # build a .vsix to install locally
npm run verify      # end-to-end: isolated VS Code + real OpenCode + real providers
```

`npm run verify` launches a separate VS Code instance with an empty profile and drives the extension through the public `vscode.lm` API: model list, chat, tool calling, token usage and refresh. It sends a few small real requests to your configured providers. See [`.claude/skills/verify-opencode-models/SKILL.md`](.claude/skills/verify-opencode-models/SKILL.md) for the details and the evidence it produces.

## Pull requests

- Keep each pull request focused on one change.
- Add or update tests in `test/` when you change `src/wire.ts` or `src/opencode.ts`.
- Add an entry under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md) for user-visible changes.
- Describe how you verified the change, and paste the `npm run verify` summary when the change touches the provider.

## Releasing (maintainers)

Releases are automated by [`.github/workflows/release.yml`](.github/workflows/release.yml).

1. Move the `[Unreleased]` entries in `CHANGELOG.md` under a new version heading.
2. Bump the version: `npm version <patch|minor|major> --no-git-tag-version`.
3. Commit, then tag and push: `git tag v<version> && git push origin main v<version>`.

The workflow checks that the tag matches `package.json`, runs the checks, and packages the `.vsix`. It then publishes to the VS Code Marketplace, to Open VSX (secret `OVSX_PAT`, skipped when unset), and creates a GitHub Release with the `.vsix` and the changelog section attached.

The Marketplace step uses [Trusted Publishing](https://code.visualstudio.com/api/working-with-extensions/publishing-extension), so no Marketplace token is stored in the repository. The publisher has a policy for repository owner `irsooti`, repository `opencode-vscode-models`, workflow `release.yml` and no environment. Renaming the workflow file breaks publishing until the policy is updated.

To rehearse a release, run the **Release** workflow manually from the Actions tab. Manual runs do everything except publish, and leave the packaged `.vsix` as a workflow artifact.
