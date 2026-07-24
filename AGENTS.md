# AGENTS.md

Canonical instructions for AI coding agents working in this repository.

## What this is

An MCPB bundle wrapping the local `ant` CLI (Claude Developer Platform, `brew install --cask ant`). The server builds argv arrays and hands them to the CLI, which resolves credentials from the user's own local auth state. Written against `ant` 1.21.0.

## Layout

| Path | Purpose |
|---|---|
| `manifest.json` | MCPB manifest, schema version 0.4. Env var names here must match `src/config.ts`. |
| `src/index.ts` | Server construction and tool registration. |
| `src/config.ts` | Install-time config from env. |
| `src/ant.ts` | Binary resolution and the single `execFile` spawn site. |
| `src/allowlist.ts` | Static subcommand allowlist. |
| `src/args.ts` | Argv builders, spec-file parsing, path validation. |
| `src/register.ts` | `registerReadTool` / `registerWriteTool`. |
| `src/tools/` | One module per resource group. |
| `server/index.js` | Committed esbuild output. Rebuild after any `src/` change. |
| `assets/` | Icon source. `icon.png` is a copy of `assets/claude-platform-512.png`. |

## Commands

```bash
npm install
npm run typecheck   # tsc --noEmit
npm run build       # esbuild -> server/index.js
npm run smoke       # stdio handshake + invariant assertions
npm run validate    # build + mcpb validate
npm run pack        # validate + dist/claude-platform-mcpb.mcpb
npm run inspect     # MCP Inspector
```

Run `npm run typecheck && npm run smoke` before declaring any change done.

## Non-negotiable rules

These are security properties, not style preferences. Do not relax them.

1. **No shell.** `execFile` with an argv array and `shell: false`. Never build a command string from any input. `src/ant.ts` is the only place a process may be spawned.
2. **Allowlist first.** Every subcommand must be in `src/allowlist.ts` before it can run. Adding a tool means adding its subcommand to `WRAPPED_SUBCOMMANDS`.
3. **Register through the helpers.** Use `registerReadTool` (`readOnlyHint: true`) or `registerWriteTool` (`readOnlyHint: false`, `destructiveHint: true`, required `confirm`). Calling `server.registerTool` directly bypasses the confirmation gate — the two admin tools do so only because they are read-only and do not touch the CLI.
4. **Secrets never enter argv.** Secret-bearing flags take a file path and pass `ant` an `@file://` reference. `Args.rawPair` is the only method that bypasses the file-reference guard and exists for that one case.
5. **`@file://` / `@data://` / `@-` is refused everywhere else.** `assertNoFileReference` guards every other value. That expansion is a read-any-file-and-upload-it primitive.
6. **Redact all output.** Everything returned goes through `redact()`. Never log or return a configuration value.
7. **Cap everything.** Timeouts on child processes and HTTP requests, byte caps on files read, character caps on returned output.
8. **Absolute paths only** for any filesystem argument, validated before use. Never overwrite an existing file without an explicit flag.

## CLI facts worth knowing

Learned by probing `ant` 1.21.0 against a local capture server. Re-verify after a CLI upgrade.

- Global flags go **before** the subcommand: `ant --format json beta:agents list`.
- Subcommands are colon-namespaced resources plus a verb: `beta:memory-stores:memories create`.
- Object-typed flags (`--auth`, `--metadata`, `--config`, `--schedule`) accept a whole JSON/YAML mapping as one argv element, not `key=value` pairs.
- Array-typed flags repeat: `--type a --type b` becomes `types[]=a&types[]=b`.
- Bool flags accept `--flag=true` / `--flag=false` as a single element. Omit for "unset".
- `@file://<path>`, `@data://…`, and `@-` are expanded **anywhere inside** a string flag value, including inside a JSON object value. This is how vault secrets stay out of argv.
- `beta:skills create --file` takes plain paths and uploads each under its **basename**, so nested files with colliding names are rejected by `src/tools/skills.ts` before upload.
- `ANTHROPIC_WORKSPACE_ID` becomes the `Anthropic-Workspace-Id` header.
- There is **no** usage or cost subcommand. `usage_report` and `cost_report` call the Admin API directly.

## Adding a tool

1. Handler in the relevant `src/tools/*.ts`, registered with `registerReadTool` or `registerWriteTool`.
2. Subcommand added to `WRAPPED_SUBCOMMANDS` in `src/allowlist.ts`.
3. Entry added to the `tools` array in `manifest.json` and to the table in `README.md`.
4. `npm run typecheck && npm run smoke`.

Tool descriptions must state **when** to use the tool, not just what it wraps. Name the failure mode if there is one ("archive is permanent and cascades", "works even while paused").

## Git

Commits are authored by the repository's configured git identity only. Never add Claude, Anthropic, or any AI as author, co-author, or contributor, and never add generated-by or built-with lines anywhere.
