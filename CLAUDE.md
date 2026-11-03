@AGENTS.md

# Claude Code notes

- `npm run test` is the done check. The smoke test's first half calls the local `ant` binary once through the read-only `auth_status` tool; the argv checks use `scripts/stub-ant.mjs` and never touch the platform.
- After any `src/` change, rebuild and run `npm run sync-manifest`, then check `git status`: `server/index.js` and the manifest `tools` array must be committed in sync.
