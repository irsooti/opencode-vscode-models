# Changelog

All notable changes to this project are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Ko-fi sponsor link on the Marketplace page and in the README.
- CI and release pipelines that publish to the VS Code Marketplace and Open VSX.
- End-to-end verification harness (`npm run verify`) that drives the extension in an isolated VS Code instance.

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

[Unreleased]: https://github.com/irsooti/opencode-vscode-models/compare/v0.2.3...HEAD
[0.2.3]: https://github.com/irsooti/opencode-vscode-models/releases/tag/v0.2.3
[0.2.1]: https://github.com/irsooti/opencode-vscode-models/releases/tag/v0.2.1
[0.2.0]: https://github.com/irsooti/opencode-vscode-models/releases/tag/v0.2.0
