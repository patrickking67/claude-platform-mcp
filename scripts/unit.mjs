/**
 * Bundle and run scripts/unit-entry.ts.
 *
 * esbuild rather than node's type stripping: the source uses TypeScript's
 * `./foo.js`-means-`./foo.ts` specifier style, which node does not rewrite.
 * Bundling with the same resolver the real build uses keeps the test exercising
 * the same module graph that ships.
 */

import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dir = await mkdtemp(join(tmpdir(), "ant-mcpb-unit-"));
const outfile = join(dir, "unit.mjs");

/**
 * `config` freezes at module load, so each phase needs its own process. Running
 * both in one would leave the configured-credential assertions silently skipped,
 * which is worse than not having them.
 */
const PHASES = [
  { name: "unconfigured", env: {} },
  { name: "configured", env: { ANT_MCPB_ADMIN_API_KEY: "sk-ant-admin01-unit-test-key-not-real" } },
];

function run(phase) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [outfile], {
      stdio: "inherit",
      env: { ...process.env, ANT_MCPB_UNIT_PHASE: phase.name, ...phase.env },
    });
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

try {
  await build({
    entryPoints: [join(root, "scripts", "unit-entry.ts")],
    outfile,
    bundle: true,
    platform: "node",
    target: "node20",
    format: "esm",
    logLevel: "warning",
    // Keep the SDK external: this entry never touches it, and bundling it pulls
    // in the CJS interop the server bundle needs a banner for.
    external: ["@modelcontextprotocol/sdk/*", "zod", "yaml"],
  });

  let failed = 0;
  for (const phase of PHASES) {
    if ((await run(phase)) !== 0) failed += 1;
  }
  if (failed > 0) {
    console.error(`\nUNIT FAIL: ${failed} phase(s) failed`);
    process.exit(1);
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
