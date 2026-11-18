/**
 * Guard every tool's input contract.
 *
 * The JSON Schema a client sees for each tool is generated from zod at runtime,
 * so a zod or SDK upgrade can change a tool's contract without any change in
 * src/. This asks the built server for tools/list and compares each tool's
 * inputSchema with the committed snapshot in scripts/tool-schemas.json.
 *
 *   node scripts/schemas.mjs          compare; exit 1 on any difference
 *   node scripts/schemas.mjs --write  rewrite the snapshot from the built server
 *
 * Rewrite the snapshot only when a contract change is intended, and review the
 * diff of scripts/tool-schemas.json as part of that change.
 */

import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const entry = join(root, "server", "index.js");
const snapshotPath = join(root, "scripts", "tool-schemas.json");
const write = process.argv.includes("--write");

/** Same scrubbing as the other runners: no real credential or binary. */
function hermeticEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith("ANT_MCPB_") || key.startsWith("ANTHROPIC_")) continue;
    env[key] = value;
  }
  return env;
}

const tools = await new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [entry], {
    stdio: ["pipe", "pipe", "inherit"],
    env: {
      ...hermeticEnv(),
      ANT_MCPB_BINARY: join(root, "scripts", "stub-ant.mjs"),
      // `ant_run_command` registers only when enabled; cover it too.
      ANT_MCPB_ALLOW_RAW_COMMAND: "true",
    },
  });

  let buffer = "";
  const timer = setTimeout(() => {
    child.kill("SIGKILL");
    reject(new Error("timed out waiting for tools/list"));
  }, 30_000);

  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let index;
    while ((index = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.id === 2 && message.result?.tools) {
        clearTimeout(timer);
        child.kill("SIGTERM");
        resolve(message.result.tools);
      }
    }
  });

  child.on("error", reject);

  const send = (payload) => child.stdin.write(`${JSON.stringify(payload)}\n`);
  send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "schemas", version: "0" },
    },
  });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
});

const current = Object.fromEntries(tools.map((tool) => [tool.name, tool.inputSchema]));

/**
 * Key order carries no meaning in JSON Schema and the comparison ignores it, but
 * converters differ in the order they emit. Sorting object keys keeps a rewrite
 * of the snapshot down to the lines whose content changed.
 */
function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortKeys(value[key])]),
  );
}

if (write) {
  // Tool order is registration order, as in the manifest; only schema keys are sorted.
  const sorted = Object.fromEntries(Object.entries(current).map(([name, schema]) => [name, sortKeys(schema)]));
  await writeFile(snapshotPath, `${JSON.stringify(sorted, null, 2)}\n`);
  console.log(`scripts/tool-schemas.json: ${tools.length} tool schemas written`);
  process.exit(0);
}

const snapshot = JSON.parse(await readFile(snapshotPath, "utf8"));
const problems = [];

for (const name of Object.keys(snapshot)) {
  if (!(name in current)) problems.push(`${name}: in the snapshot, not registered`);
}
for (const [name, schema] of Object.entries(current)) {
  if (!(name in snapshot)) {
    problems.push(`${name}: registered, not in the snapshot`);
  } else if (!isDeepStrictEqual(schema, snapshot[name])) {
    problems.push(
      `${name}: inputSchema differs\n    expected ${JSON.stringify(snapshot[name])}\n    actual   ${JSON.stringify(schema)}`,
    );
  }
}

if (problems.length > 0) {
  console.error(`SCHEMA FAIL: ${problems.length} tool contract(s) changed`);
  for (const problem of problems) console.error(`  ${problem}`);
  console.error("If the change is intended, run `node scripts/schemas.mjs --write` and review the diff.");
  process.exit(1);
}

console.log(`schemas ok: ${tools.length} tool input schemas match scripts/tool-schemas.json`);
