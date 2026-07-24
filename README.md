<img src="assets/claude-platform-256.png" alt="" width="96" align="right">

# claude-platform-mcpb

An [MCPB](https://github.com/anthropics/mcpb) bundle that lets Claude manage Claude Developer Platform resources — agents, sessions, deployments, environments, credential vaults, memory stores, skills, files, and batches — by driving the `ant` CLI already installed on your machine.

## Why this is a local bundle and not a remote server

**No API key travels anywhere. The bundle inherits the session you already established on your own machine.**

That is the entire design. `ant auth login` writes an OAuth profile to `~/.config/anthropic`. This server shells out to the local `ant` binary, which reads that profile itself. Nothing in this bundle asks you for a credential, stores one, or sends one to a third party, and there is no hosted component to trust. If it were a remote MCP server you would have to hand it an API key and let someone else's infrastructure hold it; because it runs locally against a CLI that already holds your auth state, there is nothing to hand over.

The optional API key field exists only for people who want to *override* their local login. Leave it blank and the bundle uses the identity you already have.

## Requirements

- The `ant` CLI on your PATH
  - macOS / Linux: `brew install --cask ant`
  - Windows: download `ant_<version>_windows_amd64.zip` from <https://github.com/anthropics/anthropic-cli/releases> and put `ant.exe` on your PATH
- A working login: `ant auth login`
- Node.js 20+ if you are building the bundle yourself (not needed to *use* a packed `.mcpb` in Claude Desktop)

Verify with `ant auth status`. The bundle's `auth_status` tool reports the same thing, with token fragments redacted.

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

The **Admin API key** is separate and is used by `usage_report` and `cost_report` only. It is never placed in the environment of the `ant` child process and never reaches any other tool. Without it, those two tools return an explanation instead of data; everything else works normally.

## Install

Build the bundle, then install it on whichever surface you use.

```bash
git clone https://github.com/patrickking67/claude-platform-mcpb.git
cd claude-platform-mcpb
npm install
npm run pack        # builds, validates, writes dist/claude-platform-mcpb.mcpb
```

### Claude Desktop

Drag `dist/claude-platform-mcpb.mcpb` onto the Claude Desktop window, or **Settings → Extensions → Install Extension**. The install dialog shows the five configuration fields; all are optional. Values marked sensitive go to the OS keychain (Keychain on macOS, Credential Manager on Windows).

### Claude Code

```bash
claude mcp add claude-platform --scope user -- node /absolute/path/to/claude-platform-mcpb/server/index.js
```

Configuration comes from the environment rather than the MCPB install dialog:

```bash
claude mcp add claude-platform --scope user \
  --env ANT_MCPB_WORKSPACE_ID=wrkspc_01ABC \
  --env ANT_MCPB_TIMEOUT_SECONDS=180 \
  -- node /absolute/path/to/claude-platform-mcpb/server/index.js
```

### Claude Cowork

Cowork loads MCPB bundles the same way Claude Desktop does: **Settings → Extensions → Install Extension**, then pick `dist/claude-platform-mcpb.mcpb`. The same configuration fields appear, and sensitive values go to the OS keychain.

### Any client that reads `mcpServers` JSON

```json
{
  "mcpServers": {
    "claude-platform": {
      "command": "node",
      "args": ["/absolute/path/to/claude-platform-mcpb/server/index.js"],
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
npm run smoke       # handshake, tools/list, annotation and confirm-gate assertions
node server/index.js   # raw stdio; type JSON-RPC at it if you enjoy that
```

## Configuration

| Field | Env var | Type | Default | Notes |
|---|---|---|---|---|
| Anthropic API key | `ANT_MCPB_API_KEY` | string, sensitive | blank | Blank = use local `ant` login. Overrides everything when set. |
| Admin API key | `ANT_MCPB_ADMIN_API_KEY` | string, sensitive | blank | `usage_report` and `cost_report` only. Never passed to `ant`. |
| Workspace ID | `ANT_MCPB_WORKSPACE_ID` | string | blank | Sets `ANTHROPIC_WORKSPACE_ID`. |
| Command timeout | `ANT_MCPB_TIMEOUT_SECONDS` | number | 180 | 5–900. Applies to every child process and admin request. |
| Allow raw ant commands | `ANT_MCPB_ALLOW_RAW_COMMAND` | boolean | false | Registers the `ant_run` escape hatch. |

`ANT_MCPB_BINARY` overrides CLI discovery. It is for tests and CI, not for normal use.

## Security model

MCPB has no sandbox. The manifest has no `permissions` block, and the server runs with your full user privileges. Everything below is enforced in code, in this repository, because nothing at the platform level enforces it.

**No shell, ever.** Every invocation goes through `execFile` with an argv array and `shell: false`. No tool argument is ever concatenated into a command string. An `agent_id` of `agnt_1; rm -rf ~` is transmitted as a literal path segment; there is no interpreter to misread it.

**Static subcommand allowlist.** `src/allowlist.ts` lists every `ant` subcommand this server may run, as exact `resource verb` pairs. Anything absent cannot be spawned. `auth login`, `auth logout`, `auth print-credentials`, `profile *`, `beta:worker`, and the tunnel token commands are excluded from every list.

**Confirmation on every mutation.** Tools that change platform state are annotated `readOnlyHint: false, destructiveHint: true` and take a required `confirm` argument. The handler refuses to run unless it is `true`, with a message telling the model to get user approval first. Read-only tools are annotated `readOnlyHint: true` and take no confirmation.

**Secrets never enter argv.** `vault_credentials_create` takes a *path*, not a value. The server hands `ant` an `@file://<path>` reference and `ant` reads the file when it builds the request. The secret never appears in the process argument list (visible to any process via `ps`), never enters this server's memory, and never enters the conversation. Verified: the secret arrives in the request body while `ps axww` shows no trace of it.

Correspondingly, an `@file://`, `@data://`, or `@-` reference appearing in *any other* argument is refused, because that expansion is otherwise a read-any-local-file-and-upload-it primitive.

**Output redaction.** Every byte returned — stdout, stderr, error messages, admin API responses — passes through `redact()` first: Anthropic keys and OAuth tokens (including the truncated form `ant auth status` prints), bearer headers, JWTs, GitHub/Slack/AWS/Google keys, PEM private key blocks, credentials embedded in connection strings, and any `key=value` pair whose key names itself a secret. Configured key values are additionally scrubbed verbatim. It is a denylist and therefore not a guarantee, which is why tools are designed so secrets do not reach output in the first place.

**Resource limits.** Every child process has a wall-clock timeout (default 180s) and an 8 MB buffer cap. Returned output is truncated at 120,000 characters with an explicit note. Spec files are capped at 2 MB, skill uploads at 200 files / 20 MB, batch files at 32 MB / 10,000 requests, memories at the platform's 100 kB.

**Filesystem writes are validated.** `files_download` requires an absolute path whose parent directory already exists, and refuses to overwrite unless `overwrite: true`. Skill directory walks skip symlinks, dotfiles, `.git`, and `node_modules`, and reject any entry that resolves outside the directory.

**The escape hatch is opt-in.** `ant_run` is registered only when **Allow raw ant commands** is enabled. Even then it is not a shell: the subcommand goes through the same allowlist, arguments go through the same argv array, it is confirm-gated and annotated destructive, and these flags are refused — `--api-key`, `--auth-token`, `--webhook-key`, `--profile`, `--base-url`, `--identity-token`, `--identity-token-file`, `--federation-rule`, `--organization-id`, `--service-account-id`, `--workspace-id`, `--output`, `-o`, `--debug` — because they redirect where credentials go, write arbitrary files, or dump live tokens into the transcript.

**Nothing is logged.** No configuration value is written to stderr. The single startup diagnostic reports only whether the CLI was found.

### Threat model, stated plainly

Tool arguments are untrusted even though they arrive from an AI the user trusts: a prompt-injected web page can get Claude to call a tool with arguments you did not intend. The confirmation gate on every mutating tool exists for exactly that case, and it is only as good as the human reading the confirmation. `agents_archive` is permanent and cascades to dependent deployments — read what it is about to destroy before approving it.

## Tools

46 tools by default, 47 with the escape hatch enabled. Read tools are safe to call freely; write tools require `confirm: true`.

| Tool | Kind | What it does |
|---|---|---|
| `auth_status` | read | Which identity, org, and workspace the CLI will use. Token fragments redacted. |
| `models_list` | read | Models this account can call. |
| `agents_list` | read | Agent definitions in the workspace. |
| `agents_get` | read | One agent's full definition. |
| `agents_versions_list` | read | An agent's version history. |
| `agents_create` | write | Create an agent from a local YAML/JSON file. |
| `agents_update` | write | Replace agent fields from a local YAML/JSON file. |
| `agents_archive` | write | **Permanent.** Also archives dependent deployments. |
| `sessions_list` | read | Sessions, filterable by agent, deployment, memory store, status. |
| `sessions_get` | read | One session's current state. |
| `sessions_events` | read | A session's event stream, filterable by event type. |
| `sessions_create` | write | Start a session. Spends tokens. |
| `sessions_send_event` | write | Send events into a running session from a local file. |
| `sessions_archive` | write | Archive a session. |
| `deployments_list` | read | Scheduled deployments. |
| `deployments_get` | read | One deployment's schedule and configuration. |
| `deployment_runs_list` | read | Executions, with a `has_error` filter for failures only. |
| `deployments_create` | write | Create a scheduled deployment from a local file. |
| `deployments_pause` | write | Stop the schedule firing. |
| `deployments_unpause` | write | Resume the schedule. |
| `deployments_run` | write | Trigger now — works even while paused. |
| `environments_list` | read | Container environments. |
| `environments_get` | read | One environment's configuration. |
| `environments_create` | write | Create an environment from a local file. |
| `vaults_list` | read | Credential vaults. |
| `vaults_get` | read | One vault's name and metadata. |
| `vaults_create` | write | Create an empty vault. |
| `vault_credentials_create` | write | Store a secret read from a file. Write-only on the platform. |
| `memory_stores_list` | read | Memory stores. |
| `memory_stores_get` | read | One store's configuration. |
| `memory_stores_create` | write | Create a memory store. |
| `memories_list` | read | Browse memories, `ls`- or `find`-style. |
| `memories_get` | read | One memory's content. |
| `memories_create` | write | Write a memory into a store. |
| `memory_versions_list` | read | A store's mutation audit trail. |
| `skills_list` | read | Skills available to agents. |
| `skills_get` | read | One skill's metadata and current version. |
| `skills_create` | write | Upload a skill from a local directory. |
| `skills_versions_create` | write | Publish a new version of a skill. |
| `files_list` | read | Platform files; pass `scope_id` for one session's outputs. |
| `files_download` | write | Write a platform file to a local path. |
| `batches_create` | write | Submit a Message Batch from a local JSONL file. |
| `batches_get` | read | Poll batch status. |
| `batches_results` | read | Stream finished batch results. |
| `usage_report` | read | Org token usage. Needs the Admin API key. |
| `cost_report` | read | Org spend. Needs the Admin API key. |
| `ant_run` | write | Allowlisted subcommands this bundle does not wrap. Off by default. |

### Spec files

`agents_create`, `agents_update`, `deployments_create`, `environments_create`, and `sessions_create` take an absolute path to a YAML or JSON file rather than a wall of arguments. Keys are checked against a fixed table per command and an unknown key is an error, so a malformed file cannot become an unexpected CLI flag.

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
agents_create(spec_path: "/Users/you/agents/agent.yaml", confirm: true)
```

`agents_update` replaces rather than merges — `tools`, `skills`, and `mcp_servers` are full replacements. Call `agents_get` first and edit what it returns.

### Two tools do not use the CLI

`usage_report` and `cost_report` call the Anthropic Admin API over HTTPS directly, because as of `ant` 1.21.0 the CLI has no usage or cost subcommand. They are the only tools that touch the Admin API key, and the only ones that make a network request from this process.

## Development

```bash
npm install
npm run typecheck   # tsc --noEmit
npm run build       # esbuild src/index.ts -> server/index.js
npm run smoke       # start the server over stdio and assert its invariants
npm run validate    # build + mcpb validate
npm run pack        # validate + write dist/claude-platform-mcpb.mcpb
npm run inspect     # MCP Inspector
```

`server/index.js` is a committed build artifact so the repository can be packed without a build step. Rebuild it whenever `src/` changes.

Adding a tool: put the handler in `src/tools/`, register it with `registerReadTool` or `registerWriteTool` so it cannot miss its annotations or its confirmation gate, and add its subcommand to `WRAPPED_SUBCOMMANDS` in `src/allowlist.ts`. A subcommand that is not in the allowlist will not run.

`npm audit` reports a moderate advisory in `@hono/node-server`, a transitive dependency of the MCP SDK's HTTP transport. This bundle uses the stdio transport only; esbuild tree-shakes that code out, and `server/index.js` contains no reference to it.

## License

MIT. See [LICENSE](LICENSE).
