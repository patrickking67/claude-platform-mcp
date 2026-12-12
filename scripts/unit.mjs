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
  // The write gate shut, then half open (STANDARD.md G1/G2). Every other phase runs fully open.
  { name: "readonly", env: { ANT_MCPB_MODE: "read", ANT_MCPB_ALLOW_DESTRUCTIVE: "true" } },
  { name: "writeonly", env: { ANT_MCPB_ALLOW_DESTRUCTIVE: "false" } },
  { name: "configured", env: { ANT_MCPB_ADMIN_API_KEY: "sk-ant-admin01-unit-test-key-not-real" } },
  {
    name: "gates",
    env: {
      ANT_MCPB_ADMIN_API_KEY: "sk-ant-admin01-unit-test-key-not-real",
      ANT_MCPB_ORG_ADMIN_PROFILE: "unit-profile",
      ANT_MCPB_ALLOW_RAW_COMMAND: "true",
      ANT_MCPB_BINARY: join(root, "scripts", "stub-ant.mjs"),
    },
  },
  // A client that can show approval dialogs, under each setting.
  { name: "dialogs", env: { ANT_MCPB_ADMIN_API_KEY: "sk-ant-admin01-unit-test-key-not-real" } },
  {
    name: "dialogs-all",
    env: { ANT_MCPB_ADMIN_API_KEY: "sk-ant-admin01-unit-test-key-not-real", ANT_MCPB_CONFIRM_DIALOGS: "all" },
  },
  {
    name: "dialogs-off",
    env: { ANT_MCPB_ADMIN_API_KEY: "sk-ant-admin01-unit-test-key-not-real", ANT_MCPB_CONFIRM_DIALOGS: "off" },
  },
];

/**
 * The caller's environment minus anything that could select a real credential
 * or a real binary. Without this, a developer's own ANT_MCPB_ORG_ADMIN_PROFILE
 * would turn the "unconfigured" phase into a real `ant auth print-credentials`.
 */
function hermeticEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith("ANT_MCPB_") || key.startsWith("ANTHROPIC_")) continue;
    env[key] = value;
  }
  return env;
}

function run(phase) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [outfile], {
      stdio: "inherit",
      env: {
        ...hermeticEnv(),
        ANT_MCPB_MODE: "write",
        ANT_MCPB_ALLOW_DESTRUCTIVE: "true",
        ANT_MCPB_UNIT_PHASE: phase.name,
        ...phase.env,
      },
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
    // The MCP Apps view is one HTML file, inlined as a string.
    loader: { ".html": "text", ".md": "text" },
    logLevel: "warning",
    // Everything is bundled, because the output lives in a temp directory with
    // no node_modules beside it. The same CJS interop banner as the real build
    // covers the SDK's CommonJS dependencies.
    banner: {
      js: [
        "import { createRequire as __createRequire } from 'node:module';",
        "const require = __createRequire(import.meta.url);",
      ].join("\n"),
    },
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
