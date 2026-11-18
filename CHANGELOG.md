# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.5.0] - 2026-11-18

### Added

- Confirmation dialogs: where the client supports MCP elicitation, irreversible write tools ask the user directly after `confirm: true` and refuse on anything but an explicit approval. New setting `confirmDialogs` (`destructive`, `all`, `off`; env `ANT_MCPB_CONFIRM_DIALOGS`). Clients without elicitation are unchanged.
- Interactive tools (MCP Apps): `usage_dashboard` and `resource_explorer` render a chart and a browsable table in hosts that support it, and return text elsewhere. One static, self-contained view; read tools only.
- `messages_create`: send a prompt to a model through the Messages API. Billed, so it requires `confirm: true`.
- Five MCP prompts: `setup_check`, `usage_summary`, `access_review`, `agent_overview`, `cleanup_candidates`. Claude Code lists them as `/claude-platform:<name>`.
- `sync-manifest` fails when the version in `package.json`, `manifest.json` and the server handshake differ.
- Unit phases `dialogs`, `dialogs-all` and `dialogs-off`.

### Changed

- CLI failures the bundle can fix are explained in its own terms: an organization-level key with no workspace points at the Workspace ID setting, the CLI's "unset ANTHROPIC_API_KEY" advice is translated to the API key setting, and a profile without an inference scope is named. `auth_status` flags an API key with no Workspace ID.
- Icon is the coral Claude mark on a transparent background.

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

### Added (tooling)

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
