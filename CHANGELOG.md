# Changelog

All notable changes to this project are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.3.1] - 2026-11-30

### Fixed

- The Marketplace version badge in the README, which Shields.io had retired.

## [0.3.0] - 2026-11-30

### Added

- Reasoning is shown as a *Thinking* block, and sent back to OpenAI-compatible reasoning models on later turns.
- Anthropic prompt caching: tools, system prompt and the latest user turn are cache breakpoints, and Copilot Chat's own breakpoints are honoured when present.
- `OpenCode: Show Status` command.
- Ko-fi sponsor link on the Marketplace page and in the README.
- CI and release pipelines that publish to the VS Code Marketplace (Trusted Publishing, no stored token) and Open VSX.
- End-to-end verification harness (`npm run verify`) that drives the extension in an isolated VS Code instance.

### Changed

- Rate limits, overloads and network errors are retried up to three times with backoff, honouring `Retry-After`. Permanent errors fail immediately.
- Errors show the provider's own message (unwrapped from gateway envelopes) and map to VS Code's error kinds: not found, no permissions, blocked.
- A model that rejects chat requests is hidden from the picker and stays hidden until `OpenCode: Refresh Models`.
- The advertised input window now reserves only the output actually requested, not the model's full output limit. Some models gain up to 900k tokens of usable context.
- Token estimates are calibrated per model from real usage.
- OpenCode's catalog and keys are cached for 30 seconds. The key cache is dropped on an authentication error.

## [0.2.3] - 2026-11-30

### Added

- Token usage is reported at the end of each response, so VS Code's context-window indicator updates.
- OpenCode icon for the extension and for the model picker group.

## [0.2.1] - 2026-11-30

### Fixed

- Models now appear without opening the picker first: the provider announces its models as soon as it registers.
- Duplicate model entries from OpenCode are merged into one.

## [0.2.0] - 2026-11-30

### Added

- First release: OpenCode's models are exposed as a VS Code language model provider, with streaming and tool calling over the OpenAI-compatible and Anthropic wire formats.

[Unreleased]: https://github.com/irsooti/opencode-vscode-models/compare/v0.3.1...HEAD
[0.3.1]: https://github.com/irsooti/opencode-vscode-models/releases/tag/v0.3.1
[0.3.0]: https://github.com/irsooti/opencode-vscode-models/releases/tag/v0.3.0
[0.2.3]: https://github.com/irsooti/opencode-vscode-models/releases/tag/v0.2.3
[0.2.1]: https://github.com/irsooti/opencode-vscode-models/releases/tag/v0.2.1
[0.2.0]: https://github.com/irsooti/opencode-vscode-models/releases/tag/v0.2.0
