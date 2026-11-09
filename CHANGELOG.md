# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Security

- `ant_run` refuses the global flags `ant` 2.x added that move requests to another platform or read a credential from stdin (`--aws-*`, `--google-cloud-*`, `--api-key-stdin`, `--auth-token-stdin`).
- `ant_run` normalises flag dashes, so `-base-url=...` (which `ant` accepts) is refused like `--base-url`.
- `vault_credentials_validate_oauth` now requires `confirm: true`. It probes the MCP server and can run a refresh-token exchange that rotates the stored token.
- Lockfile updated for advisories in `@modelcontextprotocol/sdk` (1.29.0 to 1.32.2) and transitive packages.
- `zod` 3.25.76 to 4.6.7 for GHSA-mrhx-c7xc-m3w5 (memory exhaustion validating oversized constrained collections). `@modelcontextprotocol/sdk` now requires `^1.32.2`, since releases before 1.23.0 do not accept zod 4.

### Changed

- Tool input schemas under zod 4 match the zod 3 ones apart from two additions: integer fields without explicit bounds now publish the safe-integer range (`-9007199254740991` to `9007199254740991`), which zod 4 enforces, and string-keyed maps publish `propertyNames: {"type": "string"}`, which every JSON object already satisfies. `additionalProperties: false` is kept; unknown keys are still stripped, not rejected.
- `npm run check` compares every tool's input schema with `scripts/tool-schemas.json` (`scripts/schemas.mjs`), so a dependency change cannot alter a tool contract unnoticed.
- Server construction moved to `src/server.ts` (`createServer()`); `src/index.ts` only connects stdio.
- Tests are offline by construction: smoke and unit strip `ANT_MCPB_*` and `ANTHROPIC_*` and use the stub `ant`. Smoke no longer runs the real CLI for `auth_status`.

### Added

- Confirm sweep over every write tool and read-verb / GET-only sweep over every read tool, in both smoke and unit.
- `npm run check` and `sync-manifest --check`.
- CI on Node 20 and 22, with a stale-bundle check and `mcpb validate`.
- CONTRIBUTING, SECURITY, CHANGELOG, `llms.txt`, `.editorconfig`, `.gitattributes`, issue and PR templates, CODEOWNERS, Dependabot.

## [0.4.0] - 2026-07-28

### Added

- Platform coverage expanded to 131 tools: organization analytics (usage, cost, Claude Code, rate limits, activity log), identity and access (members, invites, workspaces, workspace members, API keys, RBAC), and service accounts and workload identity federation through an `org:admin` profile.
- Generated manifest `tools` array and README tool table (`npm run sync-manifest`).
- Official Claude mark as the icon.

### Changed

- Shipped docs and comments use illustrative identifiers only.

## [0.2.0] - 2026-07-24

### Added

- Organization ID setting, applied only under workload identity federation.

### Changed

- Renamed to `claude-platform-mcp`.

## [0.1.0] - 2026-07-24

### Added

- First release: an MCPB bundle that drives the local `ant` CLI for agents, sessions, deployments, environments, vaults, memory stores, skills, files and batches.

[Unreleased]: https://github.com/patrickking67/claude-platform-mcp/compare/4c8b1d5...HEAD
[0.4.0]: https://github.com/patrickking67/claude-platform-mcp/compare/799e500...4c8b1d5
[0.2.0]: https://github.com/patrickking67/claude-platform-mcp/compare/b8f896b...799e500
[0.1.0]: https://github.com/patrickking67/claude-platform-mcp/commit/b8f896b
