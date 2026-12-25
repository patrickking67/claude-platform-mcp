@AGENTS.md

# Claude Code notes

- `npm run check` is the done check. No test runs the real `ant` or reaches the network; keep it that way.
- After any `src/` change, run `npm run sync-manifest` and check `git status`: `server/index.js`, the manifest `tools` array and the README table must be committed together.
- The bundle is stdio only, so there is no `.claude/launch.json`. The hosted server runs locally with `npm run worker:dev`.
