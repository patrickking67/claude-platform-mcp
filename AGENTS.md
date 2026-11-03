# AGENTS.md

Canonical instructions for AI coding agents working in this repository.

## What this is

An MCPB bundle covering the Claude Developer Platform. Most tools wrap the local `ant` CLI (`brew install --cask ant`) by building argv arrays and handing them over, so the CLI resolves credentials from the user's own local auth state. The rest talk HTTPS directly, because the CLI wraps no equivalent. Written against `ant` 1.21.0.

### Three credential paths

Which one a tool uses is not a style choice — the API refuses the wrong credential.

| Path | Credential | Covers |
|---|---|---|
| `ant` CLI | local profile, or `apiKey` config | agents, sessions, deployments, environments, vaults, memory, skills, files, batches, models, token counting |
| Admin API | `adminApiKey` (`x-api-key`) | usage, cost, Claude Code analytics, rate limits, activity log, members, invites, workspaces, workspace members, API keys, RBAC |
| `org:admin` OAuth | bearer token minted from `orgAdminProfile` | service accounts, federation issuers, federation rules |

Admin API keys are rejected on the federation and service-account endpoints, for **reads as well as writes**. There is no fallback to attempt.

## Layout

| Path | Purpose |
|---|---|
| `manifest.json` | MCPB manifest, schema version 0.4. Env var names here must match `src/config.ts`. The `tools` array is **generated** — see `scripts/sync-manifest.mjs`. |
| `src/index.ts` | Server construction and tool registration. |
| `src/config.ts` | Install-time config from env, plus base-URL validation. |
| `src/ant.ts` | Binary resolution, the single `execFile` spawn site, and `orgAdminToken()`. |
| `src/allowlist.ts` | Static subcommand allowlist. |
| `src/args.ts` | Argv builders, spec-file parsing, path validation. |
| `src/register.ts` | `registerReadTool` / `registerWriteTool`. Dispatches a `Plan` to the CLI, to HTTPS, or to plain text. |
| `src/admin/client.ts` | HTTPS client for both non-CLI credential paths. Holds the `setFetchImpl` test seam. |
| `src/tools/` | One module per resource group. |
| `server/index.js` | Committed esbuild output. Rebuild after any `src/` change. |
| `scripts/stub-ant.mjs` | Fake `ant` that echoes its argv. Used by the smoke test via `ANT_MCPB_BINARY` to assert argv encoding without calling the platform. |
| `scripts/unit-entry.ts` | Assertions for the HTTPS path, which the stdio smoke test structurally cannot reach. |
| `scripts/unit.mjs` | Bundles and runs `unit-entry.ts` twice, once per credential phase. |
| `scripts/sync-manifest.mjs` | Regenerates the manifest `tools` array by asking the built server. |
| `assets/` | Icon sources. `icon.png` is `assets/claude-mark-coral-512.png`, the official Claude mark. `assets/claude-platform-sunburst-*.png` is the earlier custom mark, kept for reference. |

## Commands

```bash
npm ci                 # from package-lock.json
npm run typecheck      # tsc --noEmit
npm run build          # esbuild -> server/index.js
npm run unit           # HTTPS-path assertions, both credential phases
npm run smoke          # stdio handshake + argv-encoding invariants
npm run test           # typecheck + unit + smoke
npm run sync-manifest  # regenerate the manifest tools array
npm run validate       # build + sync-manifest + mcpb validate
npm run pack           # validate + dist/claude-platform-mcp.mcpb
npm run inspect        # MCP Inspector
```

Run `npm run test` before declaring any change done. `npm run smoke` alone is not sufficient: it asserts argv encoding through the fake `ant`, so it sees **nothing** of any tool that talks HTTPS. Those are covered only by `npm run unit`.

## Shipping

There is no CI and nothing publishes automatically. `npm run pack` writes `dist/claude-platform-mcp.mcpb` locally (gitignored); installing it in Claude Desktop is a manual step. `validate`, `pack` and `inspect` fetch their tools with `npx --yes`, so they need network access. Because `server/index.js` is committed, a `src/` change without `npm run build` ships stale code.

## Non-negotiable rules

These are security properties, not style preferences. Do not relax them.

1. **No shell.** `execFile` with an argv array and `shell: false`. Never build a command string from any input. `src/ant.ts` is the only place a process may be spawned.
2. **Allowlist first.** Every subcommand must be in `src/allowlist.ts` before it can run. Adding a tool means adding its subcommand to `WRAPPED_SUBCOMMANDS`.
3. **Register through the helpers.** Use `registerReadTool` (`readOnlyHint: true`) or `registerWriteTool` (`readOnlyHint: false`, `destructiveHint: true`, required `confirm`). Never call `server.registerTool` directly — that bypasses the confirmation gate. This holds for HTTPS tools too: they return a `Plan` with a `path`, and `register.ts` routes it, so they inherit the same gate and the same redaction.
4. **Secrets never enter argv.** Secret-bearing flags take a file path and pass `ant` an `@file://` reference. `Args.rawPair` is the only method that bypasses the file-reference guard and exists for that one case. On the HTTPS path the equivalent rule is that a credential goes in a header and never in a URL; `npm run unit` asserts this.
5. **`@file://` / `@data://` / `@-` is refused everywhere else.** `assertNoFileReference` guards every other value. That expansion is a read-any-file-and-upload-it primitive.
6. **Redact all output.** Everything returned goes through `redact()`. Never log or return a configuration value. `redact()` is a denylist and cannot be the only defence: never echo a flag **value** back, even redacted. `runAnt` renders a failing command with flag names only (`displayCommandLine`), and `error.message` from `execFile` is deliberately unused because it concatenates the whole spawned command.
7. **Cap everything.** Timeouts on child processes and HTTP requests, byte caps on files read, character caps on returned output.
8. **Absolute paths only** for any filesystem argument, validated before use. Never overwrite an existing file without an explicit flag.
9. **`auth print-credentials` has exactly one caller.** It prints a live token, so it stays out of both allowlists and is unreachable from `ant_run`. `orgAdminToken()` in `src/ant.ts` is the sole exception, and it is bounded on every side: the profile **name** comes from install-time config and never from a tool argument, it is validated against `PROFILE_NAME` so it cannot become a flag, the token goes straight into an `authorization` header, it is `registerSecret()`'d for redaction, and on failure the CLI's stderr is deliberately discarded in favour of a fixed remediation string. Do not add a second caller, and do not plumb the profile name through a tool parameter.
10. **`--base-url` stays blocked in `ant_run`.** Redirecting where credentials are sent is an exfiltration primitive when the value comes from the model. The `baseUrl` **config** field is a different trust level — a value the user typed into the bundle's settings — and is still validated to an https origin with no userinfo, path, query, or fragment (`envBaseUrl` in `src/config.ts`). It reaches the CLI through `ANTHROPIC_BASE_URL`, never as an argv flag, so it never lands in a rendered command line. The same distinction applies to `--profile`.

## CLI facts worth knowing

Learned by probing `ant` 1.21.0 against a local capture server. Re-verify after a CLI upgrade.

- Global flags go **before** the subcommand: `ant --format json beta:agents list`.
- Subcommands are colon-namespaced resources plus a verb: `beta:memory-stores:memories create`.
- Object-typed flags (`--auth`, `--metadata`, `--config`, `--schedule`) accept a whole JSON/YAML mapping as one argv element, not `key=value` pairs.
- Array-typed flags repeat on **create**: `--type a --type b` becomes `types[]=a&types[]=b`.
- Array-typed flags on **update** are usually single-valued and take the whole JSON array as one
  element: `--tool '[{…},{…}]'`. `--help` is the tell — a repeatable flag prints as
  `--tool any [ --tool any ]`, a single-valued one as `--tool value`. It is per flag, not per
  resource: on `beta:deployments update`, `--initial-event` still repeats while `--vault-id` and
  `--resource` do not. Both wrong directions fail, and only one of them fails loudly:
  create + whole array is refused locally ("sequence was used where mapping is expected"), while
  update + repeated silently keeps the **last** occurrence and sends a bare object, which the API
  answers with "Failed to parse request body: unexpected token {". The table is `WHOLE_ARRAY_FLAGS`
  in `src/args.ts`.
- `--model` is typed as a mapping and refuses a bare string, despite the help text saying it accepts
  a model string. `src/tools/agents.ts` wraps a plain string as `{id: "<model>"}`.
- Bool flags accept `--flag=true` / `--flag=false` as a single element. Omit for "unset".
- `@file://<path>`, `@data://…`, and `@-` are expanded **anywhere inside** a string flag value, including inside a JSON object value. This is how vault secrets stay out of argv.
- `beta:skills create --file` takes plain paths and uploads each under its **basename**, so nested files with colliding names are rejected by `src/tools/skills.ts` before upload.
- `ANTHROPIC_WORKSPACE_ID` becomes the `Anthropic-Workspace-Id` header.
- There is **no** usage, cost, rate-limit, admin, compliance, or federation subcommand. Everything in those areas is direct HTTPS.
- A profile config with no `authentication` block is **rejected**, and its `base_url` is silently ignored (`ant auth status` falls back to the default origin). A profile cannot be used to carry only an endpoint.
- `ant profile set` fails if the profile's config file does not already exist; `ant auth login --profile <name>` is what creates it.

## Vault credential auth types

There is no generic `api_key` credential type. Exactly three shapes exist, and a wrong `type` is a 400:

| `type` | Unique key | Secret fields |
|---|---|---|
| `mcp_oauth` | `mcp_server_url` | `access_token`, `refresh.refresh_token`, `refresh.token_endpoint_auth.client_secret` |
| `static_bearer` | `mcp_server_url` | `token` |
| `environment_variable` | `secret_name` | `secret_value` |

The unique key is immutable and must be unique among *active* credentials in a vault (duplicate → 409). Max 20 credentials per vault. On **create**, supplying `injection_location` defaults its omitted fields to `false`; omitting the object entirely enables both locations. On **update** the fields merge individually, and an explicit `null` is a 400.

## What the API does not expose

Do not invent endpoints for these. Each was checked against the generated Admin API reference index.

- **Federation auth events** and **workloads** — visible in the Console's Workload identity page, but only `service_accounts`, `federation_issuers`, and `federation_rules` have endpoints. `activity_log` is the nearest audit surface; `federation_rules_list` is the nearest workload inventory. Re-check the reference index after a platform update.
- **Caching analytics** — not a separate report. Cache behaviour is token fields inside `usage_report/messages`. (`cache-diagnosis` is a per-request Messages API beta, a different thing.)
- **Workbench** — a web UI with no API surface. `count_tokens` is the nearest equivalent.
- **API key creation** — Console-only, by design. The Admin API can only list and update existing keys.
- **Webhooks** — `/v1/webhooks` exists on the API (per the Claude Platform on AWS IAM action reference) but `ant` 1.21.0 wraps no `webhooks` resource, and the endpoint needs a workspace API key rather than either credential this bundle holds for HTTPS. Left unimplemented on purpose.

## Claude Platform on AWS

Set `baseUrl` to the workspace's regional origin (`https://aws-external-anthropic.<region>.api.aws`), plus an AWS-Console-generated API key and the workspace ID. `ant` supports only the API-key path there, not SigV4.

- Managed Agents resources: available (beta).
- Admin API: **workspaces only**. Members, invites, workspace members, API keys, usage, cost, and rate limits are all unavailable.
- Federation and service accounts: unavailable — OAuth is not supported on that platform at all.
- Claude Code analytics: unavailable.

Tools do not pre-judge availability; they surface the API's own 404/403 and `explain()` in `src/admin/client.ts` names this as a likely cause.

## Adding a tool

1. Handler in the relevant `src/tools/*.ts`, registered with `registerReadTool` or `registerWriteTool`.
2. For a CLI tool, add its subcommand to `WRAPPED_SUBCOMMANDS` in `src/allowlist.ts`. Verify the verb exists first (`ant <resource> --help`) — `beta:agents:versions` has only `list`, for instance.
3. Add a row to the table in `README.md`.
4. `npm run test`, then `npm run sync-manifest`. Do **not** hand-edit the manifest `tools` array.

Keep the deliberate exclusions in `src/allowlist.ts`. Widening scope does not mean reaching them: the streaming and long-poll subcommands never terminate, the `delete` verbs are unrecoverable where an `archive` exists, and the token-printing subcommands are a credential surface.

Tool descriptions must state **when** to use the tool, not just what it wraps. Name the failure mode if there is one ("archive is permanent and cascades", "works even while paused").

## Git

Commits are authored by the repository's configured git identity only. Never add Claude, Anthropic, or any AI as author, co-author, or contributor, and never add generated-by or built-with lines anywhere.
