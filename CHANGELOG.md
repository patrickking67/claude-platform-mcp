# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.4.1] - 2026-12-30

### Fixed

- Bundle: the first API call after startup could fail with "fetch failed" where IPv6 does not work, because Node gives a connection only 250 ms. It now gets 5 seconds.
- Admin API and org:admin reads are tried once more when the connection fails. Changes are never repeated; the error says the change may have been applied.
- A failed connection names its cause, such as ETIMEDOUT.

## [1.4.0] - 2026-12-29

### Added

- Bundle, two organizations: the settings take a second organization's name, Admin API key, API key, workspace and org:admin profile. Once one of its credentials is set, every tool that reaches the API takes a required `organization` and runs on that organization's credentials only. The local `ant` login belongs to the first organization. With one organization nothing changes.
- Bundle: it speaks the 2026-07-28 MCP protocol as well as the 2025 ones, and serves the playbooks through the MCP Skills extension. Approval dialogs work on both.
- `ant_test_connection` checks the org:admin profile, and every organization that is set up.
- `npm run bundle:test`, part of `npm run check`: drives the built bundle over stdio with two organizations and on both protocols.
- The manifest links to the homepage, documentation and support pages.

### Fixed

- The bundle's server instructions were 3,110 characters, and clients cut them off at about 2,048. They now fit, with the rules that matter most first.
- A 401 for a missing scope, and an `ant` too old for a command or flag, now say what to do about it.

### Changed

- The bundle runs on `@modelcontextprotocol/server` 2.x, which the hosted server already used. Tool input schemas declare JSON Schema 2020-12 instead of draft-07 and are otherwise unchanged.

## [1.3.0] - 2026-12-30

### Added

- Hosted server: the tools as a remote MCP server on Cloudflare Workers (`src/worker/`, `wrangler.jsonc`). Clients find it from the URL alone and sign in through OAuth; the user enters a Claude API key, an Admin API key or both and picks which changes are allowed. Vault secrets and files go through one-time pages. Service account, federation and raw command tools are not available there. See `docs/deploy-cloudflare.md`.
- Hosted server, several organizations: with `ORGANIZATIONS` set, the Worker holds each organization's keys and people sign in through Cloudflare Access with nothing to enter. Every tool then takes a required `organization`, and is offered only for organizations that have the key it needs. Replacing a key does not need a reconnect.
- Hosted server: the playbooks are served through the MCP Skills extension (`io.modelcontextprotocol/skills`), so Claude lists them as skills.
- `ant_view_costs`: interactive spend dashboard in dollars, by model, workspace, person or key, product or cost type.
- The Admin API client refuses an ID made only of dots, which a URL parser would turn into a different endpoint.
- `npm run worker:check`, part of `npm run check`: replays requests recorded from the real `ant` CLI and tests the running Worker offline.
- Codex plugin launcher: optional 1Password source for `apiKey` and `adminApiKey` (`op run` against the Environment named in the private sources file, entry `claude-platform`). Saved settings and environment values still win.

### Fixed

- `ant_view_usage` was a day short, and empty for one day, because the report has no bucket for the current day. It now shows the last N full days.
- `ant_list_invites` said it lists pending invites; it returns accepted and expired ones too.
- `ant_create_skill` and `ant_list_files` sent flags that current `ant` releases refuse. They now send `--display-name` and `--page`. `ant_list_files` takes `page` instead of `before_id` and `after_id`.

### Changed

- Hosted server: a Claude key sent as the bearer token is refused, as the MCP authorization specification requires. Calls are limited to 300 a minute for each connection.
- Hosted server: it moves to `claude.warp23.io`, and the workers.dev address is off.
- The tools run through an installed runtime (`src/runtime.ts`), so the bundle uses the `ant` CLI and the Worker uses HTTPS. Bundle behaviour and tool schemas are unchanged.
- Refusals and approval dialogs say "cannot be undone with these tools" instead of "from this bundle".
- `long_description` rewritten as four plain paragraphs about the server; the Codex plugin's `longDescription` now uses the same text.
- README notes the icon's source (the Claude mark from Anthropic's official brand assets) and the copyright line.

- Tool titles are sentence case with no vendor name ("List API keys", not "List API Keys"), and `annotations.title` carries the same text. Acronyms and product names keep their casing. Tool names are unchanged. `npm run unit` enforces it.

## [1.2.0] - 2026-12-11

### Added

- Four Agent Skills in `skills/`: `ant-setup-check`, `ant-usage-cost`, `ant-access-review` and `ant-managed-agents`. The server serves them as `skill://claude-platform/<name>/SKILL.md` resources and through two new read tools, `ant_list_playbooks` and `ant_get_playbook`; the .mcpb and the Codex plugin both carry them. `npm run unit` checks their front matter and that every tool they name is registered.
- README: Codex and ChatGPT desktop install steps.

### Changed

- `ant_report_analytics_usage` and `ant_report_analytics_cost` accept the `office_agent` and `chat_cowork_unified` product filters the API now lists.
- The Codex plugin build copies the repository's `skills/` instead of generating a generic skill, and its usage note names `npm run pack`.
- Server instructions and the view resource name all three views.
- The Codex plugin zip is also a valid Claude Code plugin, and both are named `ant-platform-mcp` (`mcpServer.pluginName` in package.json), because Claude Code reserves plugin names starting with `claude-`. Both manifests carry the license, and the folder includes LICENSE. Saved settings keep their `claude-platform-mcp` file name.

## [1.1.1] - 2026-11-21

### Fixed

- List tools returned more rows than `limit`: `ant` auto-paginates, so `--limit` was only a page size. A list's `--limit` now also sets `--max-items` unless the call sets it.
- An empty list returned only an `[ant stderr]` note. It now says the list is empty in this workspace.
- The "ANTHROPIC_API_KEY overrides profile" note is dropped when the key is this bundle's own setting.
- `ant_report_analytics_usage` and `ant_report_analytics_cost` default `ending_at` to now (to the hour) when `time_bucket_width` is set, instead of refusing.

## [1.1.0] - 2026-11-21

Aligned with the Claude Platform docs and Claude Code's MCP guidance as of 2026-11-21.

### Added

- `workspace_id` on every CLI tool: runs one call in another workspace, and makes organization-level and personal keys (`sk-ant-usr...`) usable without changing settings. Sent as `ANTHROPIC_WORKSPACE_ID`, never argv.
- `ant_report_analytics_usage` and `ant_report_analytics_cost`: the Usage and Cost Analytics API (beta `analytics-usage-cost-2026-08-24`), with actor, product and Managed Agents (agent, session, deployment, environment) attribution. Null dimensions are dropped from each row.
- `ant_update_workspace_rate_limits`: set or clear a workspace's overrides for one rate limit group (write tier, idempotent).
- `ant_view_workspaces`: interactive workspace table with color, tags, data residency, a tag-coverage check, and per-workspace rate limit overrides.
- `workspace_hygiene` prompt: tag and configuration standard review that drafts `ant_update_workspace` calls.
- Resource explorer: workspace picker and an Archived toggle (`include_archived` on `ant_view_resources`).

### Changed

- `ant_create_workspace` and `ant_update_workspace` take `tags`, `display_color` and `data_residency`; update sends only the fields given.
- `ant_list_workspaces` takes `include_default`; descriptions name tags and residency.
- `ant_get_rate_limits` takes `include_inherited` and documents the `rlt_` ID used for updates; the "set in the Console" note is gone because the API can set workspace limits.
- Admin errors: a 403 that names missing scopes now says why (Activity Feed needs the Compliance API enabled before the key was created; RBAC groups and roles are Claude Enterprise only) instead of blaming federation endpoints. 404 mentions Claude Platform on AWS only when a base URL is set. New hints for 410 (expired cursor) and 429.
- `ant_status_server` warns when an API key is set without a Workspace ID, and no longer prints the organization ID.
- Read tools declare `_meta["anthropic/maxResultSizeChars"]` at the server's 120,000-character cap, so Claude Code keeps results inline instead of spilling them to a file at 50,000.
- Legacy `ant_report_usage` and `ant_report_costs` point to the analytics tools for attribution; `usage_summary` and `cleanup_candidates` prompts use them and sweep every workspace.
- Server instructions explain workspace scoping, which usage tool to pick, and that scope 403s should not be retried.
- Settings text for API key, Admin API key, Workspace ID and Organization ID matches current key types.

## [1.0.0] - 2026-11-18

Conforms to mcp-server-standards STANDARD.md v1.0. Breaking: every tool is renamed, and the server starts read-only.

### Changed

- Tool names follow `ant_<verb>_<noun>` (one prefix, verb first) and every tool has a Title Case `title`. Saved approvals and prompts that use the old names need updating; the full map is below.
- Write gate: `ANT_MCPB_MODE=write` enables writes and `ANT_MCPB_ALLOW_DESTRUCTIVE=true` additionally enables the destructive tier (archive, delete, remove, redact, cancel, rotate, `ant_update_api_key`, `ant_run_command`). Default read-only. New settings `mode` and `allowDestructive`. Gated tools stay listed and refuse with the setting to change; nothing reaches `ant` or the API.
- `confirm` is declared `const: true`, so `confirm: false` fails schema validation.
- Annotations: all four hints on every tool. `destructiveHint` only on the destructive tier, `idempotentHint` on repeat-safe writes, `openWorldHint` only on `ant_run_vault_oauth_validation`.
- Refusals end with a `Next step:` line, and every write attempt is logged to stderr with tool, tier and outcome (never arguments).
- `ANT_MCPB_BASE_URL` also accepts http to a loopback address (127.0.0.1, localhost, [::1]).

### Added

- `ant_status_server`, `ant_status_gate`, `ant_test_connection` diagnostics.
- `mutations.json`, `.env.example`, `npm run conformance`, `npm run mutations`, and the Codex / ChatGPT desktop plugin build (`npm run codex:pack`).
- Unit phases `readonly` and `writeonly` for the gate.

### Renamed

| Before | After |
|---|---|
| `auth_status` | `ant_status_auth` |
| `models_list` | `ant_list_models` |
| `models_get` | `ant_get_model` |
| `count_tokens` | `ant_get_token_count` |
| `messages_create` | `ant_create_message` |
| `agents_list` | `ant_list_agents` |
| `agents_get` | `ant_get_agent` |
| `agents_versions_list` | `ant_list_agent_versions` |
| `agents_create` | `ant_create_agent` |
| `agents_update` | `ant_update_agent` |
| `agents_rename` | `ant_rename_agent` |
| `agents_archive` | `ant_archive_agent` |
| `sessions_list` | `ant_list_sessions` |
| `sessions_get` | `ant_get_session` |
| `sessions_events` | `ant_list_session_events` |
| `sessions_create` | `ant_create_session` |
| `sessions_send_event` | `ant_send_session_event` |
| `sessions_archive` | `ant_archive_session` |
| `sessions_update` | `ant_update_session` |
| `session_resources_list` | `ant_list_session_resources` |
| `session_resources_add` | `ant_add_session_resource` |
| `session_resources_remove` | `ant_remove_session_resource` |
| `session_threads_list` | `ant_list_session_threads` |
| `session_thread_events` | `ant_list_session_thread_events` |
| `deployments_list` | `ant_list_deployments` |
| `deployments_get` | `ant_get_deployment` |
| `deployment_runs_list` | `ant_list_deployment_runs` |
| `deployments_create` | `ant_create_deployment` |
| `deployments_update` | `ant_update_deployment` |
| `deployments_pause` | `ant_pause_deployment` |
| `deployments_unpause` | `ant_unpause_deployment` |
| `deployments_run` | `ant_run_deployment` |
| `deployments_archive` | `ant_archive_deployment` |
| `deployment_run_get` | `ant_get_deployment_run` |
| `environments_list` | `ant_list_environments` |
| `environments_get` | `ant_get_environment` |
| `environments_create` | `ant_create_environment` |
| `environments_update` | `ant_update_environment` |
| `environments_archive` | `ant_archive_environment` |
| `environment_work_list` | `ant_list_environment_work` |
| `environment_work_stats` | `ant_get_environment_work_stats` |
| `vaults_list` | `ant_list_vaults` |
| `vaults_get` | `ant_get_vault` |
| `vaults_create` | `ant_create_vault` |
| `vaults_update` | `ant_update_vault` |
| `vaults_archive` | `ant_archive_vault` |
| `vault_credentials_list` | `ant_list_vault_credentials` |
| `vault_credentials_get` | `ant_get_vault_credential` |
| `vault_credentials_validate_oauth` | `ant_run_vault_oauth_validation` |
| `vault_credentials_create_mcp_oauth` | `ant_create_vault_mcp_oauth_credential` |
| `vault_credentials_create_bearer` | `ant_create_vault_bearer_credential` |
| `vault_credentials_create_env_var` | `ant_create_vault_env_var_credential` |
| `vault_credentials_rotate` | `ant_rotate_vault_credential` |
| `vault_credentials_archive` | `ant_archive_vault_credential` |
| `memory_stores_list` | `ant_list_memory_stores` |
| `memory_stores_get` | `ant_get_memory_store` |
| `memory_stores_create` | `ant_create_memory_store` |
| `memory_stores_update` | `ant_update_memory_store` |
| `memory_stores_archive` | `ant_archive_memory_store` |
| `memories_list` | `ant_list_memories` |
| `memories_get` | `ant_get_memory` |
| `memories_create` | `ant_create_memory` |
| `memories_update` | `ant_update_memory` |
| `memories_delete` | `ant_delete_memory` |
| `memory_versions_list` | `ant_list_memory_versions` |
| `memory_versions_get` | `ant_get_memory_version` |
| `memory_versions_redact` | `ant_redact_memory_version` |
| `skills_list` | `ant_list_skills` |
| `skills_get` | `ant_get_skill` |
| `skills_create` | `ant_create_skill` |
| `skills_versions_create` | `ant_create_skill_version` |
| `skills_versions_list` | `ant_list_skill_versions` |
| `skills_versions_get` | `ant_get_skill_version` |
| `skills_delete` | `ant_delete_skill` |
| `files_list` | `ant_list_files` |
| `files_download` | `ant_download_file` |
| `files_get_metadata` | `ant_get_file_metadata` |
| `files_upload` | `ant_upload_file` |
| `files_delete` | `ant_delete_file` |
| `batches_create` | `ant_create_batch` |
| `batches_get` | `ant_get_batch` |
| `batches_results` | `ant_get_batch_results` |
| `batches_list` | `ant_list_batches` |
| `batches_cancel` | `ant_cancel_batch` |
| `usage_report` | `ant_report_usage` |
| `cost_report` | `ant_report_costs` |
| `claude_code_analytics` | `ant_report_claude_code_analytics` |
| `rate_limits_get` | `ant_get_rate_limits` |
| `activity_log` | `ant_list_activity_log` |
| `organization_get` | `ant_get_organization` |
| `users_list` | `ant_list_users` |
| `users_get` | `ant_get_user` |
| `users_update_role` | `ant_update_user_role` |
| `users_remove` | `ant_remove_user` |
| `invites_list` | `ant_list_invites` |
| `invites_create` | `ant_create_invite` |
| `invites_delete` | `ant_delete_invite` |
| `workspaces_list` | `ant_list_workspaces` |
| `workspaces_get` | `ant_get_workspace` |
| `workspaces_create` | `ant_create_workspace` |
| `workspaces_update` | `ant_update_workspace` |
| `workspaces_archive` | `ant_archive_workspace` |
| `workspace_members_list` | `ant_list_workspace_members` |
| `workspace_members_add` | `ant_add_workspace_member` |
| `workspace_members_update` | `ant_update_workspace_member` |
| `workspace_members_remove` | `ant_remove_workspace_member` |
| `api_keys_list` | `ant_list_api_keys` |
| `api_keys_get` | `ant_get_api_key` |
| `api_keys_update` | `ant_update_api_key` |
| `rbac_groups_list` | `ant_list_rbac_groups` |
| `rbac_group_members_list` | `ant_list_rbac_group_members` |
| `rbac_roles_list` | `ant_list_rbac_roles` |
| `rbac_role_permissions_get` | `ant_get_rbac_role_permissions` |
| `service_accounts_list` | `ant_list_service_accounts` |
| `service_accounts_get` | `ant_get_service_account` |
| `service_accounts_create` | `ant_create_service_account` |
| `service_accounts_archive` | `ant_archive_service_account` |
| `service_account_workspaces_list` | `ant_list_service_account_workspaces` |
| `service_account_workspaces_add` | `ant_add_service_account_workspace` |
| `service_account_workspaces_remove` | `ant_remove_service_account_workspace` |
| `federation_issuers_list` | `ant_list_federation_issuers` |
| `federation_issuers_get` | `ant_get_federation_issuer` |
| `federation_issuers_create` | `ant_create_federation_issuer` |
| `federation_issuers_archive` | `ant_archive_federation_issuer` |
| `federation_rules_list` | `ant_list_federation_rules` |
| `federation_rules_get` | `ant_get_federation_rule` |
| `federation_rules_create` | `ant_create_federation_rule` |
| `federation_rules_archive` | `ant_archive_federation_rule` |
| `federation_rule_workspaces_list` | `ant_list_federation_rule_workspaces` |
| `federation_rule_workspaces_add` | `ant_add_federation_rule_workspace` |
| `federation_rule_workspaces_remove` | `ant_remove_federation_rule_workspace` |
| `usage_dashboard` | `ant_view_usage` |
| `resource_explorer` | `ant_view_resources` |
| `ant_run` | `ant_run_command` |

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
