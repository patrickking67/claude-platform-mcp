# AGENTS.md

Canonical instructions for AI coding agents working in this repository.

## What this is

An MCPB bundle covering the Claude Developer Platform. Most tools wrap the local `ant` CLI (`brew install --cask ant`) by building argv arrays and handing them over, so the CLI resolves credentials from the user's own local auth state. The rest talk HTTPS directly, because the CLI wraps no equivalent. Written against `ant` 1.21.0; every wrapped subcommand and every flag the CLI tools send was re-checked against `ant` 2.5.0 `--help` on 2026-11-07.

### Three credential paths

Which one a tool uses is not a style choice: the API refuses the wrong credential.

| Path | Credential | Covers |
|---|---|---|
| `ant` CLI | local profile, or `apiKey` config | agents, sessions, deployments, environments, vaults, memory, skills, files, batches, models, token counting |
| Admin API | `adminApiKey` (`x-api-key`) | usage, cost, Claude Code analytics, rate limits, activity log, members, invites, workspaces, workspace members, API keys, RBAC |
| `org:admin` OAuth | bearer token minted from `orgAdminProfile` | service accounts, federation issuers, federation rules |

Admin API keys are rejected on the federation and service-account endpoints, for **reads as well as writes**. There is no fallback to attempt.

## Layout

| Path | Purpose |
|---|---|
| `manifest.json` | MCPB manifest, schema version 0.4. Env var names here must match `src/config.ts`. The `tools` array is **generated**; see `scripts/sync-manifest.mjs`. |
| `src/index.ts` | Startup: builds the server and connects it to stdio. |
| `src/server.ts` | `createServer()`: server construction and tool registration, with no transport. The unit tests drive it in-process. |
| `src/config.ts` | Install-time config from env, plus base-URL validation. |
| `src/ant.ts` | Binary resolution, the single `execFile` spawn site, and `orgAdminToken()`. |
| `src/allowlist.ts` | Static subcommand allowlist. |
| `src/args.ts` | Argv builders, spec-file parsing, path validation. |
| `src/register.ts` | `registerReadTool` / `registerWriteTool`. Dispatches a `Plan` to the CLI, to HTTPS, or to plain text. |
| `src/interactive.ts` | The user-facing approval dialog (MCP elicitation) that `registerWriteTool` runs after `confirm: true`. Fail-closed once a dialog is requested. |
| `src/ui/view.html` | The MCP Apps view for `ant_view_usage` and `ant_view_resources`: one static page, inlined into the bundle by esbuild's text loader and served as a `ui://` resource by `src/ui/index.ts`. |
| `src/prompts.ts` | MCP prompts: workflows that name this server's tools. Arguments are identifiers only. |
| `skills/<name>/SKILL.md` | Agent Skills shipped with the server. `src/skills.ts` inlines them (esbuild text loader) and serves them as `skill://claude-platform/<name>/SKILL.md` resources and through `ant_list_playbooks` / `ant_get_playbook`. The Codex plugin copies the folder. Names must not contain `claude` or `anthropic`. |
| `scripts/build-codex-plugin.mjs`, `packaging/codex/` | Codex / ChatGPT desktop plugin built from `dist/*.mcpb`: the unpacked bundle in `runtime/`, a launcher that maps saved settings to the manifest env, and the repo's `skills/`. |
| `src/admin/client.ts` | HTTPS client for both non-CLI credential paths. Holds the `setFetchImpl` test seam. |
| `src/tools/` | One module per resource group. |
| `server/index.js` | Committed esbuild output. Rebuild after any `src/` change. |
| `scripts/stub-ant.mjs` | Fake `ant` that echoes its argv, logs each call to `ANT_STUB_LOG`, and hands out a fake token for `auth print-credentials`. Every test server uses it via `ANT_MCPB_BINARY`; no test runs the real CLI. |
| `scripts/unit-entry.ts` | Assertions for the HTTPS path, which the stdio smoke test structurally cannot reach, plus the in-process gate sweep. |
| `scripts/unit.mjs` | Bundles and runs `unit-entry.ts` once per phase (`unconfigured`, `configured`, `gates`, `dialogs`, `dialogs-all`, `dialogs-off`) in a scrubbed environment. |
| `scripts/sync-manifest.mjs` | Regenerates the manifest `tools` array and the README table by asking the built server. `--check` only compares. Both modes fail if the version in `package.json`, `manifest.json` and `src/server.ts` differ. |
| `scripts/schemas.mjs` | Compares every tool's `inputSchema` from the built server with `scripts/tool-schemas.json`, so a zod or SDK change cannot alter a tool contract unnoticed. `--write` regenerates the snapshot. |
| `.github/workflows/ci.yml` | CI: `npm run check` on Node 20 and 22, a stale-bundle check, and `mcpb validate`. |
| `assets/` | Earlier custom marks, kept for reference. `icon.png` in the repo root is what ships: the coral Claude mark on a transparent background. |

## Commands

```bash
npm ci                 # from package-lock.json
npm run typecheck      # tsc --noEmit
npm run build          # esbuild -> server/index.js
npm run unit           # HTTPS-path assertions and the in-process gate sweep
npm run smoke          # stdio handshake, argv encoding, confirm and read-verb sweeps
npm run conformance    # mcp-server-standards STANDARD.md v1.0 checks (needs npm run build)
npm run codex:pack     # Codex / ChatGPT desktop plugin zip from dist/*.mcpb
npm run test           # typecheck + unit + smoke
npm run check          # test + sync-manifest --check + schemas (the one check command; CI runs it)
npm run schemas        # build, then compare tool input schemas with scripts/tool-schemas.json
npm run sync-manifest  # regenerate the manifest tools array and README table
npm run validate       # build + sync-manifest + mcpb validate (npx, needs network)
npm run pack           # validate + dist/claude-platform-mcp.mcpb (npx, needs network)
npm run inspect        # MCP Inspector (npx, needs network)
```

Run `npm run check` before declaring any change done. `npm run smoke` alone is not sufficient: it asserts argv encoding through the fake `ant`, so it sees **nothing** of any tool that talks HTTPS. Those are covered only by `npm run unit`.

Tests are offline by construction. Both runners strip `ANT_MCPB_*` and `ANTHROPIC_*` from the environment, point every server at `scripts/stub-ant.mjs`, and the unit run replaces `fetch` through `setFetchImpl`. Never add a test that runs the real `ant`, uses a real key, or reaches the network.

## Shipping

CI (`.github/workflows/ci.yml`) runs `npm run check` on every pull request and on pushes to `main`, then fails if `server/index.js` differs from a fresh build and runs `mcpb validate`. Nothing publishes automatically. `npm run pack` writes `dist/claude-platform-mcp.mcpb` locally (gitignored); installing it in a host app is a manual step. Because `server/index.js` is committed, a `src/` change without `npm run build` ships stale code.

Work on a branch (`feat/`, `fix/`, `docs/`, `chore/`), use Conventional Commits, and open a PR against `main`. See `CONTRIBUTING.md`.

## Definition of done

- `npm run check` passes.
- `server/index.js`, `manifest.json` and the README tool table are rebuilt and committed together with the `src/` change.
- A new tool that changes state uses `registerWriteTool`; the sweeps in smoke and unit will fail otherwise.
- `CHANGELOG.md` has an entry under `[Unreleased]`.

## What not to touch

- `server/index.js` and the manifest `tools` array by hand. Regenerate them.
- The deliberate exclusions in `src/allowlist.ts` and the gates in `src/register.ts`. Do not relax them to make a test pass.
- `icon.png` and `assets/`, unless the change is about the icon.

## Non-negotiable rules

These are security properties, not style preferences. Do not relax them.

1. **No shell.** `execFile` with an argv array and `shell: false`. Never build a command string from any input. `src/ant.ts` is the only place a process may be spawned.
2. **Allowlist first.** Every subcommand must be in `src/allowlist.ts` before it can run. Adding a tool means adding its subcommand to `WRAPPED_SUBCOMMANDS`.
3. **Register through the helpers.** Use `registerReadTool` (`readOnlyHint: true`) or `registerWriteTool` (`readOnlyHint: false`, `destructiveHint` set by `kindOf` for the destructive tier, required `confirm` as `const: true`, and the `ANT_MCPB_MODE` / `ANT_MCPB_ALLOW_DESTRUCTIVE` gate checked before anything else). Tool names are `ant_<verb>_<noun>` with a verb from STANDARD.md N2; `npm run conformance` enforces it. Never call `server.registerTool` directly; that bypasses the confirmation gate. This holds for HTTPS tools too: they return a `Plan` with a `path`, and `register.ts` routes it, so they inherit the same gate and the same redaction.
4. **Secrets never enter argv.** Secret-bearing flags take a file path and pass `ant` an `@file://` reference. `Args.rawPair` is the only method that bypasses the file-reference guard and exists for that one case. On the HTTPS path the equivalent rule is that a credential goes in a header and never in a URL; `npm run unit` asserts this.
5. **`@file://` / `@data://` / `@-` is refused everywhere else.** `assertNoFileReference` guards every other value. That expansion is a read-any-file-and-upload-it primitive.
6. **Redact all output.** Everything returned goes through `redact()`. Never log or return a configuration value. `redact()` is a denylist and cannot be the only defence: never echo a flag **value** back, even redacted. `runAnt` renders a failing command with flag names only (`displayCommandLine`), and `error.message` from `execFile` is deliberately unused because it concatenates the whole spawned command.
7. **Cap everything.** Timeouts on child processes and HTTP requests, byte caps on files read, character caps on returned output.
8. **Absolute paths only** for any filesystem argument, validated before use. Never overwrite an existing file without an explicit flag.
9. **`auth print-credentials` has exactly one caller.** It prints a live token, so it stays out of both allowlists and is unreachable from `ant_run_command`. `orgAdminToken()` in `src/ant.ts` is the sole exception, and it is bounded on every side: the profile **name** comes from install-time config and never from a tool argument, it is validated against `PROFILE_NAME` so it cannot become a flag, the token goes straight into an `authorization` header, it is `registerSecret()`'d for redaction, and on failure the CLI's stderr is deliberately discarded in favour of a fixed remediation string. Do not add a second caller, and do not plumb the profile name through a tool parameter.
10. **`--base-url` stays blocked in `ant_run_command`**, and so do `--aws-base-url`, `--google-cloud-base-url` and the other platform selectors `ant` 2.x added. Redirecting where credentials are sent is an exfiltration primitive when the value comes from the model. `ant` accepts Go-style single-dash long flags (`-base-url`), so `blockedRawFlag` normalises dashes before the lookup. The `baseUrl` **config** field is a different trust level (a value the user typed into the bundle's settings) and is still validated to an https origin with no userinfo, path, query, or fragment (`envBaseUrl` in `src/config.ts`). It reaches the CLI through `ANTHROPIC_BASE_URL`, never as an argv flag, so it never lands in a rendered command line. The same distinction applies to `--profile`.
11. **The approval dialog only adds a check.** `confirmWithUser` in `src/interactive.ts` runs after `confirm: true`, never instead of it. Once a dialog has been requested, only an explicit approval lets the call through: decline, cancel, an unticked box, a timeout and a client error all refuse. Do not turn any of those into a fallback to "proceed". The dialog text goes through `redact()` and is capped. A new tool whose effect cannot be undone must match `isIrreversible`.
12. **Prompt arguments are identifiers.** They are interpolated into text the model reads, so `src/prompts.ts` holds each one to a narrow regex. Do not add a free-text prompt argument. `npm run unit` fails if a prompt names a tool that is not registered.
13. **A view is read-only and self-contained.** Only `registerReadTool` accepts a `ui` resource. `src/ui/view.html` loads nothing from the network, writes API data to the DOM as text only (`textContent`, never `innerHTML`), and calls read tools only; it never sends `confirm`. `npm run unit` asserts each of those against the served page. Do not attach a view to a write tool or give the view a way to call one.

## CLI facts worth knowing

Learned by probing `ant` 1.21.0 against a local capture server. Re-verify after a CLI upgrade.

- `ant` 2.5.0 (checked 2026-11-07): every subcommand in `WRAPPED_SUBCOMMANDS` and every flag the CLI tools send still exists. `completions create` (raw-only) is gone. 2.x adds global flags that change where requests go (`--aws-*`, `--google-cloud-*`, `--*-stdin`); they are on `BLOCKED_RAW_FLAGS`. It also adds `organization:*` and `beta:organization:*` resources; this bundle still reaches those endpoints over its own HTTPS client.
- Long flags also parse with one dash: `ant -version` works.

- Global flags go **before** the subcommand: `ant --format json beta:agents list`.
- Subcommands are colon-namespaced resources plus a verb: `beta:memory-stores:memories create`.
- Object-typed flags (`--auth`, `--metadata`, `--config`, `--schedule`) accept a whole JSON/YAML mapping as one argv element, not `key=value` pairs.
- Array-typed flags repeat on **create**: `--type a --type b` becomes `types[]=a&types[]=b`.
- Array-typed flags on **update** are usually single-valued and take the whole JSON array as one
  element: `--tool '[{…},{…}]'`. `--help` is the tell: a repeatable flag prints as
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
- In 1.21.0 there is **no** usage, cost, rate-limit, admin, compliance, or federation subcommand. Everything in those areas is direct HTTPS, and still is on 2.x.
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

- **Federation auth events** and **workloads**: visible in the Console's Workload identity page, but only `service_accounts`, `federation_issuers`, and `federation_rules` have endpoints. `ant_list_activity_log` is the nearest audit surface; `ant_list_federation_rules` is the nearest workload inventory. Re-check the reference index after a platform update.
- **Caching analytics**: not a separate report. Cache behaviour is token fields inside `ant_report_usage/messages`. (`cache-diagnosis` is a per-request Messages API beta, a different thing.)
- **Workbench**: a web UI with no API surface. `ant_get_token_count` is the nearest equivalent.
- **API key creation**: Console-only, by design. The Admin API can only list and update existing keys.
- **Webhooks**: `/v1/webhooks` (workspace) and `/v1/organizations/webhooks` (organization, beta header `webhooks-2026-10-07`) exist. `ant` 1.21.0 wrapped neither; 2.x wraps `beta:organization:webhooks`. Left unimplemented on purpose until the credential each accepts is verified.

## Claude Platform on AWS

Set `baseUrl` to the workspace's regional origin (`https://aws-external-anthropic.<region>.api.aws`), plus an AWS-Console-generated API key and the workspace ID. `ant` supports only the API-key path there, not SigV4.

- Managed Agents resources: available (beta).
- Admin API: **workspaces only**. Members, invites, workspace members, API keys, usage, cost, and rate limits are all unavailable.
- Federation and service accounts: unavailable. OAuth is not supported on that platform at all.
- Claude Code analytics: unavailable.

Tools do not pre-judge availability; they surface the API's own 404/403 and `explain()` in `src/admin/client.ts` names this as a likely cause.

## Adding a tool

1. Handler in the relevant `src/tools/*.ts`, registered with `registerReadTool` or `registerWriteTool`. Use `registerReadTool` only for a pure read: anything that is a POST, calls a third party, or can rotate a token goes through `registerWriteTool` (see `ant_run_vault_oauth_validation`).
2. For a CLI tool, add its subcommand to `WRAPPED_SUBCOMMANDS` in `src/allowlist.ts`. Verify the verb exists first (`ant <resource> --help`); `beta:agents:versions` has only `list`, for instance.
3. `npm run sync-manifest` (rewrites the manifest `tools` array and the README table), then `npm run check`. Do **not** hand-edit either.
4. Add a line under `[Unreleased]` in `CHANGELOG.md`.

Keep the deliberate exclusions in `src/allowlist.ts`. Widening scope does not mean reaching them: the streaming and long-poll subcommands never terminate, the `delete` verbs are unrecoverable where an `archive` exists, and the token-printing subcommands are a credential surface.

Tool descriptions must state **when** to use the tool, not just what it wraps. Name the failure mode if there is one ("archive is permanent and cascades", "works even while paused").

## Git

Commits are authored by the repository's configured git identity only. Never add Claude, Anthropic, or any AI as author, co-author, or contributor, and never add generated-by or built-with lines anywhere.
