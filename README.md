<img src="assets/claude-platform-256.png" alt="" width="96" align="right">

# claude-platform-mcp

[![CI](https://github.com/patrickking67/claude-platform-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/patrickking67/claude-platform-mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

An [MCPB](https://github.com/anthropics/mcpb) bundle that lets Claude manage Claude Developer Platform resources (agents, sessions, deployments, environments, credential vaults, memory stores, skills, files, batches, plus organization analytics, identity and access, and workload identity federation) by driving the `ant` CLI already installed on your machine.

There is also a [hosted version](docs/deploy-cloudflare.md): the same tools as a remote MCP server on Cloudflare Workers. You connect to a URL and sign in. It can hold the keys for several organizations behind Cloudflare Access, or let each person enter their own. The rest of this page is about the local bundle.

## Features

- 142 tools (143 with the `ant_run_command` escape hatch on) across three credential paths: the `ant` CLI, the Admin API, and an `org:admin` OAuth profile.
- Every tool that changes platform state requires `confirm: true`; read tools never mutate anything. Both are enforced by tests.
- No shell, a static subcommand allowlist, secrets passed by file path only, and redaction on every byte returned.
- Works in Claude Desktop, Claude Code, Cowork, and any client that reads `mcpServers` JSON.

## What the local bundle gives you over the hosted server

**No API key travels anywhere. The bundle inherits the session you already established on your own machine.**

That is the entire design. `ant auth login` writes an OAuth profile to `~/.config/anthropic`. This server shells out to the local `ant` binary, which reads that profile itself. Nothing in this bundle asks you for a credential, stores one, or sends one to a third party. The [hosted server](docs/deploy-cloudflare.md) works without an install, but you hand it an API key, which it keeps encrypted. The bundle runs locally against a CLI that already holds your auth state, so there is nothing to hand over. It is also the only one of the two that reaches service accounts and workload identity federation.

The optional API key field exists only for people who want to *override* their local login. Leave it blank and the bundle uses the identity you already have.

## Requirements

- The `ant` CLI on your PATH
  - macOS / Linux: `brew install --cask ant`
  - Windows: download `ant_<version>_windows_amd64.zip` from <https://github.com/anthropics/anthropic-cli/releases> and put `ant.exe` on your PATH
- A working login: `ant auth login`
- Node.js 20+ if you are building the bundle yourself (not needed to *use* a packed `.mcpb` in Claude Desktop)

Verify with `ant auth status`. The bundle's `ant_status_auth` tool reports the same thing, with token fragments redacted.

## Authentication and precedence

`ant` resolves credentials in this order, **first match wins**:

| # | Source | How this bundle affects it |
|---|---|---|
| 1 | `ANTHROPIC_API_KEY` | Set only if you fill in **Anthropic API key**. Blank = not set at all. |
| 2 | `ANTHROPIC_AUTH_TOKEN` | Untouched. Inherited from your environment. |
| 3 | Profile selected by `ANTHROPIC_PROFILE`, or the active profile from `ant auth login` (`~/.config/anthropic`) | Untouched. This is the normal path. |
| 4 | Workload Identity Federation env vars | Untouched. |
| 5 | Default on-disk profile | Untouched. |

Leaving the API key blank means the bundle sets no key and `ant` falls through to your existing local profile. That is the intended configuration.

The **Admin API key** is separate and is used only by the analytics and identity/access tools (usage, cost, Claude Code analytics, rate limits, the activity log, members, invites, workspaces, workspace members, API keys, RBAC). It is never placed in the environment of the `ant` child process. Without it, those tools return setup instructions instead of data; everything else works normally.

## Install

Build the bundle, then install it on whichever surface you use.

```bash
git clone https://github.com/patrickking67/claude-platform-mcp.git
cd claude-platform-mcp
npm ci
npm run pack        # builds, validates, writes dist/claude-platform-mcp.mcpb
```

### Claude Desktop

Drag `dist/claude-platform-mcp.mcpb` onto the Claude Desktop window, or **Settings → Extensions → Install Extension**. The install dialog shows the eight configuration fields; all are optional. Values marked sensitive go to the OS keychain (Keychain on macOS, Credential Manager on Windows).

### Claude Code

```bash
claude mcp add claude-platform --scope user -- node /absolute/path/to/claude-platform-mcp/server/index.js
```

Configuration comes from the environment rather than the MCPB install dialog:

```bash
claude mcp add claude-platform --scope user \
  --env ANT_MCPB_WORKSPACE_ID=wrkspc_01ABC \
  --env ANT_MCPB_TIMEOUT_SECONDS=180 \
  -- node /absolute/path/to/claude-platform-mcp/server/index.js
```

### Codex and the ChatGPT desktop app

```bash
npm run pack && npm run codex:pack   # writes dist/ant-platform-mcp-codex-plugin-<version>.zip
```

Unzip it into a local plugin marketplace folder (for example `<marketplace>/plugins/ant-platform-mcp`), add an entry for it to that marketplace's `.agents/plugins/marketplace.json`, restart the app, and install it from the Plugins Directory. The plugin runs the same server from the unpacked bundle in `runtime/`. Settings come from `python3 configure.py` in the plugin folder, saved outside the plugin; a non-empty environment variable wins. It needs the `ant` CLI and Node.js 20 or newer on the host.

The same folder is also a Claude Code plugin (`.claude-plugin/plugin.json`, skills and `.mcp.json`), so one build serves both. Both plugins are named `ant-platform-mcp`, because Claude Code refuses third-party plugin names that start with `claude-`; the name is set once, as `mcpServer.pluginName` in `package.json`. Check it with `claude plugin validate <folder>`.

### Claude Cowork

Cowork loads MCPB bundles the same way Claude Desktop does: **Settings → Extensions → Install Extension**, then pick `dist/claude-platform-mcp.mcpb`. The same configuration fields appear, and sensitive values go to the OS keychain.

### Any client that reads `mcpServers` JSON

```json
{
  "mcpServers": {
    "claude-platform": {
      "command": "node",
      "args": ["/absolute/path/to/claude-platform-mcp/server/index.js"],
      "env": {
        "ANT_MCPB_WORKSPACE_ID": "wrkspc_01ABC",
        "ANT_MCPB_TIMEOUT_SECONDS": "180",
        "ANT_MCPB_ALLOW_RAW_COMMAND": "false"
      }
    }
  }
}
```

### Terminal, for debugging

```bash
npm run inspect     # MCP Inspector against the built server
npm run smoke       # handshake, tools/list, confirm-gate and argv assertions (stub ant, offline)
node server/index.js   # raw stdio; type JSON-RPC at it if you enjoy that
```

## Configuration

**Codex plugin and 1Password.** On macOS the Codex plugin's launcher can fetch `apiKey` and `adminApiKey` at start from a 1Password Environment when neither the saved settings nor the environment set them. It reads the owner-only file `~/Library/Application Support/Patrick King MCP/sources.json` (folder `chmod 700`, file `chmod 600`), entry `vendors["claude-platform"]`, with fields `ANTHROPIC_API_KEY` and `ANTHROPIC_ADMIN_KEY`, and runs `op run` in a short-lived child that returns only those two values. They stay in the server's memory. Set `ANT_MCPB_1PASSWORD=off` to skip it. The .mcpb does not do this; set its keys in the host's settings.

| Field | Env var | Type | Default | Notes |
|---|---|---|---|---|
| Mode | `ANT_MCPB_MODE` | string | `read` | `read` or `write`. Writes refuse until this is `write`. See [Write gate](#write-gate). |
| Allow destructive | `ANT_MCPB_ALLOW_DESTRUCTIVE` | boolean | false | Also allows the destructive tier. No effect unless Mode is `write`. |
| Anthropic API key | `ANT_MCPB_API_KEY` | string, sensitive | blank | Blank = use local `ant` login. Overrides everything when set, including every profile. |
| Admin API key | `ANT_MCPB_ADMIN_API_KEY` | string, sensitive | blank | Every analytics and identity/access tool. Never passed to `ant`. |
| Org admin profile name | `ANT_MCPB_ORG_ADMIN_PROFILE` | string | blank | Name of an `ant` profile holding `org:admin`. Enables the federation and service-account tools. A name, not a secret. |
| Workspace ID | `ANT_MCPB_WORKSPACE_ID` | string | blank | Sets `ANTHROPIC_WORKSPACE_ID`. Required on Claude Platform on AWS. |
| Organization ID | `ANT_MCPB_ORGANIZATION_ID` | string | blank | Applied **only** under workload identity federation. Ignored otherwise, deliberately. |
| API base URL | `ANT_MCPB_BASE_URL` | string | blank | Blank = first-party API. Set only for Claude Platform on AWS. Validated: https origin (or http to a loopback address), no path, no userinfo. |
| Command timeout | `ANT_MCPB_TIMEOUT_SECONDS` | number | 180 | 5–900. Applies to every child process and HTTPS request. |
| Allow raw ant commands | `ANT_MCPB_ALLOW_RAW_COMMAND` | boolean | false | Registers the `ant_run_command` escape hatch. |
| Confirmation dialogs | `ANT_MCPB_CONFIRM_DIALOGS` | string | `destructive` | `destructive`, `all` or `off`. See [Confirmation dialogs](#confirmation-dialogs). |
| Organization name | `ANT_MCPB_ORGANIZATION_NAME` | string | blank | What to call the organization above. Used only with a second one. |
| Second organization: name | `ANT_MCPB_ORGANIZATION_2_NAME` | string | blank | See [Two organizations](#two-organizations). |
| Second organization: Admin API key | `ANT_MCPB_ORGANIZATION_2_ADMIN_API_KEY` | string, sensitive | blank | Its analytics and identity/access tools. |
| Second organization: API key | `ANT_MCPB_ORGANIZATION_2_API_KEY` | string, sensitive | blank | Its CLI tools. Never replaced by the local login. |
| Second organization: workspace ID | `ANT_MCPB_ORGANIZATION_2_WORKSPACE_ID` | string | blank | Default workspace for that API key. |
| Second organization: org admin profile name | `ANT_MCPB_ORGANIZATION_2_ORG_ADMIN_PROFILE` | string | blank | Its federation and service account tools. |

`ANT_MCPB_BINARY` overrides CLI discovery. It is for tests and CI, not for normal use.

### Two organizations

Fill in any credential of the second organization and every tool that reaches the API takes a required `organization`. A call runs with that organization's settings only, and a call that names none is refused.

- A tool lists only the organizations that have the credential it needs. If neither has it, the tool is left out.
- The local `ant` login belongs to the first organization. The second one needs its own API key for the CLI tools.
- Mode, Allow destructive, the base URL and the timeout apply to both.
- `ant_status_server` and `ant_test_connection` report on both.

### Write gate

The server starts read-only, following [mcp-server-standards](https://github.com/patrickking67/mcp-server-standards) STANDARD.md v1.0. Two settings open it:

| Mode | Allow destructive | What runs |
|---|---|---|
| `read` (default) | any | Read tools only. Write tools stay listed and refuse, naming the setting, before anything reaches `ant` or the API. |
| `write` | off (default) | Reads and the write tier: create, update, rename, add, send, run, pause, unpause, upload, download. |
| `write` | on | Everything, including the destructive tier: archive, delete, remove, redact, cancel, rotate, `ant_update_api_key` and `ant_run_command`. |

`ant_status_gate` lists every write tool and whether it would run now. Each write still needs `confirm: true`, and the confirmation dialogs below still apply. Every write attempt is logged to stderr with the tool name, tier and outcome, never the arguments.

### Confirmation dialogs

Every tool that changes state requires `confirm: true`. That argument is set by the model, so it shows the model decided to go ahead, not that you did. Where the app supports MCP elicitation, the server also asks you directly and waits: a dialog naming the tool and its arguments, with one checkbox. Anything other than ticking it and submitting refuses the call, including a timeout (5 minutes) and a client error.

| Setting | Dialog before |
|---|---|
| `destructive` (default) | `ant_archive_*`, `ant_delete_*`, `ant_remove_*`, `ant_redact_*`, `ant_cancel_*` and `ant_rotate_*`, plus `ant_update_api_key` and `ant_run_command` |
| `all` | every write tool |
| `off` | nothing |

An app that does not declare elicitation shows no dialog and behaves as before; `confirm: true` remains the gate. Claude Code shows the dialog in the terminal (v2.1.287 or later for a server in your own MCP configuration). To answer it from a script instead, for unattended runs, use Claude Code's [`Elicitation` hook](https://code.claude.com/docs/en/hooks#elicitation).

### Interactive tools

Three tools render a view of their own in apps that support MCP Apps (Claude Desktop lists them under "Interactive tools"). Elsewhere they return the same data as text.

| Tool | View |
|---|---|
| `ant_view_usage` | Daily stacked token bars for the last 7, 14 or 30 days, totals, cache read share and a breakdown table. Regroup by model, workspace, API key or service tier. Needs the Admin API key. |
| `ant_view_costs` | Daily stacked spend in dollars for the last 7, 14 or 30 days, against list price, with a breakdown table. Regroup by model, workspace, person or key, API key, product or cost type. Needs the Admin API key. |
| `ant_view_resources` | A filterable table of agents, sessions, deployments, environments, vaults, memory stores, skills or files, with a workspace picker and an Archived toggle. Click a row to load its detail. |
| `ant_view_workspaces` | Every workspace with its color, tags, data residency and status, a tag-coverage check that flags missing keys, and each workspace's rate limit overrides. Needs the Admin API key. |

The view is one static HTML page shipped inside the bundle. It loads nothing from the network, holds no credential, and can only call read tools. Every view has an "Ask Claude" button that puts a question about what you are looking at into the chat.

`ant_create_message` is the Workbench equivalent: it sends a prompt to a model and returns the reply and token usage. It is billed, so it is a write tool and needs `confirm: true`. It uses the `ant` credential, which must carry an inference scope; a profile logged in only for administration returns a 403.

### Prompts

Six workflows are published as MCP prompts. In Claude Code they are commands, `/claude-platform:<name>` if the server is named `claude-platform`; other apps list them in their prompt or attachment menu. A prompt is text that tells the model which tools to call. It runs nothing by itself, and every tool it names still goes through the same gates.

| Prompt | Argument | What it does |
|---|---|---|
| `setup_check` | | Tests each of the three credential paths and says what a missing one would unlock. |
| `usage_summary` | `days` (default 7) | Token usage by model, cost by workspace and top consumers for the period, from the Usage and Cost Analytics API. |
| `access_review` | | Members, invites, workspace membership and API keys, with findings ordered by risk. Changes nothing. |
| `agent_overview` | `agent_id` | Definition, versions and dependent deployments for one agent, and what archiving it would take down. |
| `cleanup_candidates` | | Sweeps every workspace for resources that look unused, then asks which to archive. |
| `workspace_hygiene` | | Checks workspace names, tags, colors, residency, rate limit overrides and keys against one standard and drafts the fixes. Changes nothing. |

### Skills

Four Agent Skills ship with the server, in `skills/<name>/SKILL.md`. The server serves them as resources at `skill://claude-platform/<name>/SKILL.md` and through `ant_list_playbooks` and `ant_get_playbook` (the names `ant_list_skills` and `ant_get_skill` belong to the Platform's own Skills API). The Codex plugin carries the same files in its `skills/` folder, where Codex loads them natively.

| Skill | Use it for |
|---|---|
| `ant-setup-check` | First install, and any authentication, permission or write-gate refusal. |
| `ant-usage-cost` | Spend reviews, month-to-date checks, top consumers and chargeback. |
| `ant-access-review` | Members, invites, workspaces, API keys, RBAC and workloads, with drafted fixes. Changes nothing. |
| `ant-managed-agents` | Inspecting and safely changing agents, environments, deployments, sessions, vaults and memory stores. |

Skill names avoid the reserved words `claude` and `anthropic`, as the Agent Skills rules require. `npm run unit` checks the front matter and that every tool a skill names is registered.

### Three credential paths

The platform does not accept one credential everywhere, so coverage splits three ways. A tool whose credential is missing returns setup instructions rather than failing obscurely.

| Path | Credential | Covers | Configure |
|---|---|---|---|
| `ant` CLI | your local login, or the API key above | agents, sessions, deployments, environments, vaults, memory, skills, files, batches, models, token counting | `ant auth login` |
| Admin API | Admin API key | usage and cost (legacy and analytics), Claude Code analytics, rate limits, activity log, members, invites, workspaces, workspace members, API keys, RBAC (Enterprise) | paste the key above |
| `org:admin` OAuth | bearer token minted on demand from a local profile | service accounts, federation issuers, federation rules | see below |

Service-account and federation endpoints **reject Admin API keys**, for reads as well as writes. An `org:admin` OAuth token is the only credential they accept, so those tools need a dedicated profile:

```bash
ant auth login --profile admin --scope "org:admin"
```

Then set **Org admin profile name** to `admin`. The bundle mints a short-lived token from that profile when one of those tools runs, sends it in an `Authorization` header, and never places it in a command line, a log, or a tool result. Only members with the admin, owner, or primary owner role can obtain the scope. Keeping it in a separate profile means your routine commands do not run with organization-wide access.

### Working across several organizations

An interactive login is bound to one organization and one workspace. Use one `ant` profile per organization rather than retargeting a working one:

```bash
ant auth login --profile acme
ant auth status
```

`ant_status_auth` reports which profile, organization, and workspace won, and explains the fixes when they are not what you expected. Two failure modes worth naming:

- **"Can't access this organization"** usually means the active profile is pinned to a different organization. `ant profile set organization_id <uuid> --profile <name>` records the change but does **not** rebind an already-issued token. Re-run `ant auth login --profile <name>` afterwards.
- The same error also appears when the organization is a Claude Enterprise (claude.ai) organization. Those cannot be used with the `ant` CLI at all, and no profile change fixes it; a Console organization is required.

A set `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` silently overrides every profile. Unset it before switching.

### Claude Platform on AWS

Set **API base URL** to the workspace's regional origin, plus an API key generated in the AWS Console and the workspace ID:

```
API base URL   https://aws-external-anthropic.us-west-2.api.aws
Workspace ID   wrkspc_...
API key        (generated in the AWS Console, not the Claude Console)
```

`ant` supports only the API-key path there, not SigV4, and OAuth is not supported on that platform at all. An `ant` profile cannot carry just an endpoint (a profile with no `authentication` block is rejected and its `base_url` is ignored), so this is configured on the bundle, not in a profile.

Coverage differs there, and the tools surface the API's own 404 or 403 rather than pre-judging:

| Surface | Claude Platform on AWS |
|---|---|
| Agents, sessions, deployments, environments, vaults, memory, skills, files, batches | Available (beta) |
| `ant_list_environment_work` | Not supported; other work endpoints are |
| Admin API: workspaces | Available |
| Admin API: members, invites, workspace members, API keys, usage, cost, rate limits | Not available |
| Service accounts, federation (all of Tier C) | Not available (OAuth unsupported) |
| `ant_report_claude_code_analytics` | Not available |

### What the platform does not expose

These are absent from the API, not from this bundle. No tool pretends otherwise:

- **Federation auth events** and **workloads**: the Console shows both, but only service accounts, issuers, and rules have endpoints. `ant_list_activity_log` is the nearest audit surface; `ant_list_federation_rules` doubles as the workload inventory, since one rule is one connected workload.
- **Caching analytics**: not a separate report. Cache behaviour comes back as token fields inside `ant_report_usage` (uncached input, cached input, cache creation), so `ant_report_usage` with the right `group_by` *is* the caching tool.
- **Workbench**: a web UI with no API. `ant_get_token_count` is the nearest equivalent.
- **Creating API keys**: Console-only by design. `ant_update_api_key` can disable an existing key immediately, which is what a leak response needs.
- **Webhooks**: the endpoints exist (`ant` 2.x also wraps `beta:organization:webhooks`), but this bundle has no webhook tools yet. Left out deliberately until the credential each endpoint accepts is verified.

## Security model

MCPB has no sandbox. The manifest has no `permissions` block, and the server runs with your full user privileges. Everything below is enforced in code, in this repository, because nothing at the platform level enforces it.

**No shell, ever.** Every invocation goes through `execFile` with an argv array and `shell: false`. No tool argument is ever concatenated into a command string. An `agent_id` of `agnt_1; rm -rf ~` is transmitted as a literal path segment; there is no interpreter to misread it.

**Static subcommand allowlist.** `src/allowlist.ts` lists every `ant` subcommand this server may run, as exact `resource verb` pairs. Anything absent cannot be spawned. `auth login`, `auth logout`, `auth print-credentials`, `profile *`, `beta:worker`, and the tunnel token commands are excluded from every list.

**Confirmation on every mutation.** Tools that change platform state are annotated `readOnlyHint: false, destructiveHint: true` and take a required `confirm` argument. The handler refuses to run unless it is `true`, with a message telling the model to get user approval first. Read-only tools are annotated `readOnlyHint: true` and take no confirmation.

**Secrets never enter argv.** The `ant_create_vault_*_credential` tools take a *path*, not a value. The server hands `ant` an `@file://<path>` reference and `ant` reads the file when it builds the request. The secret never appears in the process argument list (visible to any process via `ps`), never enters this server's memory, and never enters the conversation. Verified: the secret arrives in the request body while `ps axww` shows no trace of it.

Correspondingly, an `@file://`, `@data://`, or `@-` reference appearing in *any other* argument is refused, because that expansion is otherwise a read-any-local-file-and-upload-it primitive.

**Output redaction.** Every byte returned (stdout, stderr, error messages, admin API responses) passes through `redact()` first: Anthropic keys and OAuth tokens (including the truncated form `ant auth status` prints), bearer headers, JWTs, GitHub/Slack/AWS/Google keys, PEM private key blocks, credentials embedded in connection strings, and any `key=value` pair whose key names itself a secret. Configured key values are additionally scrubbed verbatim. It is a denylist and therefore not a guarantee, which is why tools are designed so secrets do not reach output in the first place.

**Resource limits.** Every child process has a wall-clock timeout (default 180s) and an 8 MB buffer cap. Returned output is truncated at 120,000 characters with an explicit note. Spec files are capped at 2 MB, skill uploads at 200 files / 20 MB, batch files at 32 MB / 10,000 requests, memories at the platform's 100 kB.

**Filesystem writes are validated.** `ant_download_file` requires an absolute path whose parent directory already exists, and refuses to overwrite unless `overwrite: true`. Skill directory walks skip symlinks, dotfiles, `.git`, and `node_modules`, and reject any entry that resolves outside the directory.

**The escape hatch is opt-in.** `ant_run_command` is registered only when **Allow raw ant commands** is enabled. Even then it is not a shell: the subcommand goes through the same allowlist, arguments go through the same argv array, it is confirm-gated and annotated destructive, and the global flags that redirect where credentials go, switch which credential or platform is used, write arbitrary files, or dump live tokens into the transcript are refused, in either the `--flag` or the Go-style `-flag` spelling. That covers `--base-url`, `--aws-base-url`, `--google-cloud-base-url`, the other `--aws-*` and `--google-cloud-*` selectors, `--api-key`, `--auth-token`, the `*-stdin` credential readers, `--profile`, the federation flags, `--workspace-id`, `--output`/`-o`, and `--debug`. The full list is `BLOCKED_RAW_FLAGS` in `src/allowlist.ts`.

**Nothing is logged.** No configuration value is written to stderr. The single startup diagnostic reports only whether the CLI was found.

### Threat model, stated plainly

Tool arguments are untrusted even though they arrive from an AI the user trusts: a prompt-injected web page can get Claude to call a tool with arguments you did not intend. The confirmation gate on every mutating tool exists for exactly that case, and it is only as good as the human reading the confirmation. `ant_archive_agent` is permanent and cascades to dependent deployments. Read what it is about to destroy before approving it.

## Tools

<!-- TOOLS:BEGIN (generated by scripts/sync-manifest.mjs — do not edit by hand) -->

144 tools with every feature enabled (143 without the `ant_run_command` escape hatch).
77 read, 67 write. Read tools are safe to call freely; every write tool requires `confirm: true`.

Tools whose description says an Admin API key or an org:admin profile is required return setup
instructions instead of data until that credential is configured.

| Tool | Kind | What it does |
|---|---|---|
| `ant_status_server` | read | Report this server's configuration without calling any API: version, base URL, which credentials are set (never their values), the ant CLI location, scoping defaults, unusable settings and the write gate. |
| `ant_status_gate` | read | Report the write gate: mode, whether destructive tools are allowed, every write and destructive tool with whether it would run now, and the settings that change it. |
| `ant_test_connection` | read | Prove the credentials work with one cheap authenticated call each: the ant CLI lists one model, the Admin API key returns the organization it belongs to, and the org:admin profile lists service accounts. |
| `ant_status_auth` | read | Report which identity the ant CLI will use for every other tool in this bundle: the active profile, the organization it belongs to, the base URL, and whether the credential has expired. |
| `ant_list_models` | read | List the Claude models this account can call, with their IDs and display names. |
| `ant_get_model` | read | Fetch one model's live capabilities: context window (max_input_tokens), output cap (max_tokens), display name, and capability flags. |
| `ant_get_token_count` | read | Count how many input tokens a prompt would consume, without running inference or being billed for it. |
| `ant_create_message` | write | Send a prompt to a Claude model through the Messages API and return its reply, with token usage. |
| `ant_list_agents` | read | List agent definitions in the workspace. |
| `ant_get_agent` | read | Fetch one agent's full definition: model, system prompt, tools, skills, MCP servers, and metadata. |
| `ant_list_agent_versions` | read | List the version history of one agent. |
| `ant_create_agent` | write | Create a new agent from a YAML or JSON definition file on this machine. |
| `ant_update_agent` | write | Update an existing agent from a YAML or JSON definition file. |
| `ant_rename_agent` | write | Change an agent's name and nothing else. |
| `ant_archive_agent` | write | Archive an agent. |
| `ant_list_sessions` | read | List agent sessions, newest first. |
| `ant_get_session` | read | Fetch one session's current state: status, agent and environment binding, mounted resources, title, and metadata. |
| `ant_list_session_events` | read | List the event stream of one session in chronological order — user messages, agent messages, tool use, tool results, status changes. |
| `ant_create_session` | write | Start a new agent session. |
| `ant_send_session_event` | write | Send one or more events into a running session — typically a user message that steers or answers the agent. |
| `ant_archive_session` | write | Archive a session. |
| `ant_update_session` | write | Retitle a running session, patch its metadata, or attach additional vaults. |
| `ant_list_session_resources` | read | List the files mounted into a session's container, with their mount paths. |
| `ant_add_session_resource` | write | Mount an already-uploaded file into a running session's container so the agent can read it. |
| `ant_remove_session_resource` | write | Unmount a file from a running session's container. |
| `ant_list_session_threads` | read | List the threads inside a multiagent session. |
| `ant_list_session_thread_events` | read | Read the event stream of ONE thread in a multiagent session. |
| `ant_list_deployments` | read | List deployments — the scheduled, recurring runs of an agent. |
| `ant_get_deployment` | read | Fetch one deployment: its cron schedule and timezone, the agent and environment it runs, the initial events it sends, its mounted resources, and whether it is currently paused. |
| `ant_list_deployment_runs` | read | List individual executions of deployments. |
| `ant_create_deployment` | write | Create a scheduled deployment from a YAML or JSON file. |
| `ant_update_deployment` | write | Change an existing deployment from a YAML or JSON file: re-pin its agent, move its schedule, or replace its initial events. |
| `ant_pause_deployment` | write | Pause a deployment so its schedule stops firing. |
| `ant_unpause_deployment` | write | Resume a paused deployment so its cron schedule fires again. |
| `ant_run_deployment` | write | Trigger a deployment immediately, outside its schedule. |
| `ant_archive_deployment` | write | Archive a deployment. |
| `ant_get_deployment_run` | read | Fetch one deployment run: its status, timing, the session it started, and any error. |
| `ant_list_environments` | read | List environments — the container configurations sessions run inside. |
| `ant_get_environment` | read | Fetch one environment's full configuration — image, resources, network policy, and visibility scope. |
| `ant_create_environment` | write | Create an environment from a YAML or JSON file. |
| `ant_update_environment` | write | Change an existing environment from a YAML or JSON file. |
| `ant_archive_environment` | write | Archive an environment. |
| `ant_list_environment_work` | read | List queued work items for a self-hosted environment. |
| `ant_get_environment_work_stats` | read | Summarize the work queue for a self-hosted environment: how much is pending, in flight, and completed. |
| `ant_list_vaults` | read | List credential vaults in the workspace. |
| `ant_get_vault` | read | Fetch one vault's name and metadata. |
| `ant_create_vault` | write | Create an empty credential vault. |
| `ant_update_vault` | write | Rename a vault or patch its metadata. |
| `ant_archive_vault` | write | Archive a vault. |
| `ant_list_vault_credentials` | read | List a vault's credentials: display names, auth types, keys (mcp_server_url or secret_name), and IDs. |
| `ant_get_vault_credential` | read | Fetch one credential's metadata: auth type, key, display name, and for environment_variable credentials the resolved injection_location and networking rules. |
| `ant_run_vault_oauth_validation` | write | Diagnose why an mcp_oauth credential is failing. |
| `ant_create_vault_mcp_oauth_credential` | write | Store an OAuth 2.0 credential for an MCP server, so an agent connecting to that server is authenticated automatically. |
| `ant_create_vault_bearer_credential` | write | Store a fixed bearer token for an MCP server: an API key, personal access token, or similar, with no refresh flow. |
| `ant_create_vault_env_var_credential` | write | Store a secret the agent's sandbox sees as an environment variable, for any service that authenticates that way — CLIs, SDKs, or plain HTTP calls. |
| `ant_rotate_vault_credential` | write | Rotate a credential's secret in place, or change an environment_variable credential's injection locations. |
| `ant_archive_vault_credential` | write | Archive one credential, purging its secret payload. |
| `ant_list_memory_stores` | read | List memory stores — the persistent, agent-writable filesystems mounted under /mnt/memory in a session. |
| `ant_get_memory_store` | read | Fetch one memory store's name, description, mount path, and metadata. |
| `ant_create_memory_store` | write | Create a memory store. |
| `ant_update_memory_store` | write | Change a memory store's name, description, or metadata. |
| `ant_list_memories` | read | List memories inside a store. |
| `ant_get_memory` | read | Read one memory's content by ID. |
| `ant_create_memory` | write | Write a new memory into a store — the agent will read it on its next session. |
| `ant_list_memory_versions` | read | List the mutation history of a memory store — one row per create, update, or delete, with the session and API key that made it. |
| `ant_archive_memory_store` | write | Archive a memory store. |
| `ant_update_memory` | write | Rewrite a memory's content or rename its path. |
| `ant_delete_memory` | write | Delete one memory from a store. |
| `ant_get_memory_version` | read | Fetch one entry from a memory store's mutation history: what changed, when, and by which session. |
| `ant_redact_memory_version` | write | Purge the content of one entry in a memory store's audit history, leaving the record that a change happened but removing what it said. |
| `ant_list_skills` | read | List skills available to agents in this workspace. |
| `ant_get_skill` | read | Fetch one skill's metadata and its current version. |
| `ant_create_skill` | write | Upload a new skill from a local directory. |
| `ant_create_skill_version` | write | Publish a new version of an existing skill from a local directory. |
| `ant_list_skill_versions` | read | List a skill's version history. |
| `ant_get_skill_version` | read | Fetch one specific version of a skill: its metadata and creation time. |
| `ant_delete_skill` | write | Delete a skill and every version of it. |
| `ant_list_files` | read | List files stored on the platform. |
| `ant_download_file` | write | Download a platform file to a path on this machine. |
| `ant_get_file_metadata` | read | Fetch one platform file's metadata: filename, MIME type, size, and creation time. |
| `ant_upload_file` | write | Upload a local file to the Files API so agents and messages can reference it by ID instead of re-sending the bytes. |
| `ant_delete_file` | write | Delete a platform file. |
| `ant_create_batch` | write | Submit a Message Batch from a local JSONL file — one JSON object per line, each with a custom_id and a params object. |
| `ant_get_batch` | read | Check a Message Batch's processing status and per-request counts. |
| `ant_get_batch_results` | read | Stream a finished Message Batch's results as JSONL. |
| `ant_list_batches` | read | List Message Batches with their processing status and request counts. |
| `ant_cancel_batch` | write | Cancel a Message Batch that is still processing. |
| `ant_report_usage` | read | Token usage for the whole organization over a date range, bucketed by day, hour, or minute, from the legacy usage report (data within about 5 minutes, empty buckets included). |
| `ant_report_costs` | read | Actual spend for the whole organization over a date range, in daily buckets, from the legacy cost report. |
| `ant_report_claude_code_analytics` | read | Per-user Claude Code metrics for ONE day: sessions, lines added and removed, commits, pull requests, per-tool accept/reject counts, and estimated cost per model. |
| `ant_get_rate_limits` | read | Read the rate limits configured for the organization, or the overrides on one workspace. |
| `ant_update_workspace_rate_limits` | write | Set or clear one workspace's rate limit overrides for one rate limit group. |
| `ant_list_activity_log` | read | Read the organization's compliance activity feed: per-event audit records with actor, IP, user agent, event type, and timestamp. |
| `ant_report_analytics_usage` | read | Token and request counts from the Usage and Cost Analytics API, ranked or bucketed by the dimensions you choose. |
| `ant_report_analytics_cost` | read | Cost in USD from the Usage and Cost Analytics API, by the same dimensions as ant_report_analytics_usage plus cost_type and token_type. |
| `ant_get_organization` | read | Show which organization the configured Admin API key belongs to: its UUID and name. |
| `ant_list_users` | read | List organization members with their roles and email addresses. |
| `ant_get_user` | read | Fetch one organization member's role, email, and join date. |
| `ant_update_user_role` | write | Change an organization member's role. |
| `ant_remove_user` | write | Remove a member from the organization. |
| `ant_list_invites` | read | List organization invites with their roles, status, and expiry. |
| `ant_create_invite` | write | Invite someone to the organization at a given role. |
| `ant_delete_invite` | write | Revoke a pending invite. |
| `ant_list_workspaces` | read | List the organization's workspaces with ID, name, tags, display color, data residency and archive status. |
| `ant_get_workspace` | read | Fetch one workspace: name, tags, display color, data residency, encryption key and user profile bindings, and archive status. |
| `ant_create_workspace` | write | Create a workspace, optionally with tags, a Console display color and data residency. |
| `ant_update_workspace` | write | Rename a workspace, replace its tags, change its Console color, or change where it may run inference. |
| `ant_archive_workspace` | write | Archive a workspace. |
| `ant_list_workspace_members` | read | List the members of one workspace and their workspace roles. |
| `ant_add_workspace_member` | write | Add an existing organization member to a workspace at a given workspace role. |
| `ant_update_workspace_member` | write | Change a member's role within one workspace. |
| `ant_remove_workspace_member` | write | Remove a member from one workspace. |
| `ant_list_api_keys` | read | List the organization's API keys with status, workspace, creator, and expiry. |
| `ant_get_api_key` | read | Fetch one API key's metadata: name, status, workspace, creator, and expiry. |
| `ant_update_api_key` | write | Rename an API key or change its status. |
| `ant_list_rbac_groups` | read | List RBAC groups: named collections of members that a role can be granted to, so access is managed per group instead of per person. |
| `ant_list_rbac_group_members` | read | List the members of one RBAC group. |
| `ant_list_rbac_roles` | read | List the roles defined for the organization. |
| `ant_get_rbac_role_permissions` | read | List the permissions a role grants. |
| `ant_list_service_accounts` | read | List service accounts: the non-human identities that federated tokens act as. |
| `ant_get_service_account` | read | Fetch one service account's name, organization role, and status. |
| `ant_create_service_account` | write | Create a service account for a workload to authenticate as. |
| `ant_archive_service_account` | write | Archive a service account. |
| `ant_list_service_account_workspaces` | read | List the workspaces a service account is an explicit member of. |
| `ant_add_service_account_workspace` | write | Give a service account membership in a workspace, so federated tokens for it can act there. |
| `ant_remove_service_account_workspace` | write | Remove a service account's membership in a workspace. |
| `ant_list_federation_issuers` | read | List registered OIDC identity providers (fdis_) whose tokens may assert workload identity for this organization. |
| `ant_get_federation_issuer` | read | Fetch one federation issuer's URL and JWKS configuration. |
| `ant_create_federation_issuer` | write | Register an OIDC provider so its tokens can be used for workload identity. |
| `ant_archive_federation_issuer` | write | Archive a federation issuer. |
| `ant_list_federation_rules` | read | List federation rules (fdrl_): the bindings from issuer tokens to service accounts. |
| `ant_get_federation_rule` | read | Fetch one federation rule: its match conditions, target service account, scope, and token lifetime. |
| `ant_create_federation_rule` | write | Create a federation rule: allow tokens from one issuer that match specific conditions to act as a service account. |
| `ant_archive_federation_rule` | write | Archive a federation rule, revoking a workload's ability to mint tokens. |
| `ant_list_federation_rule_workspaces` | read | List the workspaces a federation rule can mint tokens in. |
| `ant_add_federation_rule_workspace` | write | Let a federation rule mint tokens in an additional workspace. |
| `ant_remove_federation_rule_workspace` | write | Stop a federation rule from minting tokens in one workspace. |
| `ant_run_command` | write | Run an allowlisted `ant` subcommand that this bundle does not wrap with a dedicated tool — for example updating a session, listing session threads, or managing user profiles. |
| `ant_view_usage` | read | Show organization token usage for the last N full days (UTC, today not included) as an interactive chart: daily stacked bars, totals, cache read share, and a breakdown table, with buttons to change the range and grouping. |
| `ant_view_costs` | read | Show what the organization spent over the last N days as an interactive chart: daily stacked bars in dollars, totals against list price, and a breakdown table, with buttons to change the range and grouping. |
| `ant_view_resources` | read | Open an interactive browser over one kind of Claude Platform resource: agents, sessions, deployments, environments, vaults, memory stores, skills or files. |
| `ant_view_workspaces` | read | Show every workspace as an interactive table: Console color, name, tags, data residency and status, with a tag-coverage check that flags workspaces missing a tag key the others use. |
| `ant_list_playbooks` | read | List the step-by-step playbooks (Agent Skills) that ship with this server: a setup check, usage and cost reports, an access review and others. |
| `ant_get_playbook` | read | Return one bundled playbook as Markdown (its SKILL.md), to follow step by step. |
<!-- TOOLS:END -->

### Spec files

`ant_create_agent`, `ant_update_agent`, `ant_create_deployment`, `ant_update_deployment`, `ant_create_environment`, `ant_update_environment`, and `ant_create_session` take an absolute path to a YAML or JSON file rather than a wall of arguments. Keys are checked against a fixed table per command and an unknown key is an error, so a malformed file cannot become an unexpected CLI flag.

The same spec file is encoded differently for a create than for an update, because `ant` types the same flag as repeatable on one and single-valued on the other. On `ant_update_agent`, `tools`/`skills`/`mcp_servers` are sent as one flag holding the whole JSON array; on `ant_create_agent` they repeat once per element. The server picks the encoding per flag, so a spec file written once works for both. See `WHOLE_ARRAY_FLAGS` in `src/args.ts` for the table and what each wrong direction fails with.

Update semantics are not uniform, and the tool descriptions say which is which: an omitted key is preserved, a present key replaces the stored value outright, and `metadata` alone is a patch where a key set to null is deleted.

```yaml
# agent.yaml
name: Release notes drafter
model: claude-opus-4-6
description: Turns merged PRs into release notes.
system: |
  You draft release notes from merged pull requests.
  Group by user-visible impact, not by file.
tools:
  - type: bash_20250124
    name: bash
metadata:
  owner: platform-team
```

```
ant_create_agent(spec_path: "/Users/you/agents/agent.yaml", confirm: true)
```

`ant_update_agent` replaces rather than merges: `tools`, `skills`, and `mcp_servers` are full replacements. Call `ant_get_agent` first and edit what it returns.

### Tools that do not use the CLI

The analytics, identity/access, service-account and federation tools call the API over HTTPS directly from this process. They were written when `ant` 1.21.0 had no subcommand for any of them; `ant` 2.x now wraps `organization:*` resources, but the bundle still uses its own HTTPS client so it controls which credential each endpoint gets. These are the only tools that touch the Admin API key or the `org:admin` token. `ant_report_usage` and `ant_report_costs` use the endpoints the API reference now labels legacy; they still work.

## Architecture

```
Claude host ──stdio──> server/index.js (built from src/)
                         ├─ CLI tools ──execFile, argv only──> local `ant` ──> Claude API
                         └─ HTTPS tools ──fetch, header auth──> Admin API / org:admin endpoints
```

- `src/server.ts` builds the server and registers every tool; `src/index.ts` connects it to stdio.
- `src/register.ts` is the only place a tool is registered. Write tools get a required `confirm` and are refused without it.
- `src/ant.ts` is the only place a process is spawned. `src/admin/client.ts` is the only place an HTTPS request is made.
- `src/allowlist.ts` lists every `ant` subcommand that may run.

## Tests

```bash
npm run check       # typecheck + unit + smoke + manifest/README drift check + tool schema snapshot
```

The tests never call the platform and never run the real `ant`:

- `npm run smoke` drives the built server over stdio against `scripts/stub-ant.mjs`, a fake `ant` that echoes its argv. It checks argv encoding, that every write tool refuses `confirm: false` without spawning anything, that read tools only run read verbs, and that `ant_run_command` refuses credential-redirecting flags.
- `npm run unit` runs the server in-process with `fetch` stubbed. It checks query encoding, credential gating, redaction, that every write refuses `confirm: false` without an HTTP request, and that every read issues only `GET`.
- Both strip `ANT_MCPB_*` and `ANTHROPIC_*` from the environment first, so a local key or profile cannot leak in.

CI runs `npm run check` on Node 20 and 22, fails if the committed `server/index.js` is stale, and validates the manifest with the MCPB CLI.

## Development

```bash
npm ci
npm run typecheck      # tsc --noEmit
npm run build          # esbuild src/index.ts -> server/index.js
npm run unit           # in-process HTTPS and gate checks
npm run smoke          # stdio checks against the stub ant
npm run check          # all of the above plus the drift and tool schema checks
npm run sync-manifest  # regenerate the manifest tools array and the README table
npm run validate       # build + sync-manifest + mcpb validate (fetches mcpb with npx)
npm run pack           # validate + write dist/claude-platform-mcp.mcpb
npm run codex:pack     # Codex plugin zip from dist/*.mcpb (run pack first)
npm run inspect        # MCP Inspector
```

`server/index.js` is a committed build artifact so the repository can be packed without a build step. Rebuild it whenever `src/` changes.

Adding a tool: put the handler in `src/tools/`, register it with `registerReadTool` or `registerWriteTool` so it cannot miss its annotations or its confirmation gate, add its subcommand to `WRAPPED_SUBCOMMANDS` in `src/allowlist.ts`, then run `npm run sync-manifest`. A subcommand that is not in the allowlist will not run.

Schemas use zod 4 (the MCP SDK accepts zod 4 from 1.23.0; this repo requires 1.32.2 or later). `scripts/tool-schemas.json` records the JSON Schema each tool publishes, and `npm run check` fails if a dependency change alters one. The SDK's HTTP transports are not used: this bundle is stdio only.

## Deploy

There is nothing to deploy. `npm run pack` writes `dist/claude-platform-mcp.mcpb` and `npm run codex:pack` the Codex plugin zip (both gitignored); installing either is a manual step in the host app. See [Install](#install).

See [CONTRIBUTING.md](CONTRIBUTING.md) for the workflow, [SECURITY.md](SECURITY.md) for reporting a vulnerability, and [CHANGELOG.md](CHANGELOG.md) for history.

## License

MIT. See [LICENSE](LICENSE). Copyright (c) 2026 Patrick King.

The icon (`icon.png`) is the Claude mark, taken from Anthropic's official brand assets and used here only to identify the platform this server manages. The trademark belongs to Anthropic; this project is not affiliated with or endorsed by Anthropic.
