# Contributing

## Setup

```bash
git clone git@github.com:patrickking67/claude-platform-mcp.git
cd claude-platform-mcp
npm ci
npm run check
```

Node.js 20 or later. The `ant` CLI is needed to use the bundle, not to run the tests: every test uses the stub in `scripts/stub-ant.mjs`.

## Branches

Branch from `main` and name the branch by kind:

- `feat/<topic>` for a new tool or capability
- `fix/<topic>` for a bug fix
- `docs/<topic>` for documentation only
- `chore/<topic>` for tooling, CI and dependencies

## Commits

[Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`, `docs:`, `test:`, `build:`, `ci:`, `chore:`, with an optional scope such as `fix(vaults):`. One logical change per commit, and each commit passes `npm run check`.

## Checks

```bash
npm run check   # typecheck, unit, smoke, manifest and README drift check, tool schema snapshot
```

CI runs the same command on Node 20 and 22, then fails if the committed `server/index.js` is stale and runs `mcpb validate`.

## Pull request checklist

- [ ] `npm run check` passes
- [ ] `server/index.js` rebuilt and committed if `src/` changed
- [ ] `npm run sync-manifest` run if a tool was added, removed or renamed
- [ ] State-changing tools use `registerWriteTool`
- [ ] Docs updated (`README.md`, `AGENTS.md`) and an entry added under `[Unreleased]` in `CHANGELOG.md`
- [ ] No secrets, real IDs or customer data anywhere

Read `AGENTS.md` before changing anything under `src/`. Its non-negotiable rules are security properties.
