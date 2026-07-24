/**
 * Start the built server over stdio, complete the MCP handshake, list tools, and
 * call one read-only tool. Exits non-zero on any failure.
 *
 * Run with `npm run smoke`. It talks to the local `ant` binary but only through
 * `auth_status`, which is read-only.
 */

import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const entry = join(root, "server", "index.js");

const child = spawn(process.execPath, [entry], {
  stdio: ["pipe", "pipe", "pipe"],
  env: { ...process.env, ANT_MCPB_ALLOW_RAW_COMMAND: "true" },
});

let stderr = "";
child.stderr.on("data", (chunk) => {
  stderr += String(chunk);
});

const pending = new Map();
let buffer = "";

child.stdout.on("data", (chunk) => {
  buffer += String(chunk);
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
    const resolver = pending.get(message.id);
    if (resolver) {
      pending.delete(message.id);
      resolver(message);
    }
  }
});

let nextId = 1;

function request(method, params) {
  const id = nextId++;
  const payload = { jsonrpc: "2.0", id, method, ...(params ? { params } : {}) };
  child.stdin.write(`${JSON.stringify(payload)}\n`);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 30_000);
    pending.set(id, (message) => {
      clearTimeout(timer);
      resolve(message);
    });
  });
}

function notify(method, params) {
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, ...(params ? { params } : {}) })}\n`);
}

function fail(message) {
  console.error(`FAIL: ${message}`);
  if (stderr.trim()) console.error(`server stderr:\n${stderr.trim()}`);
  child.kill("SIGTERM");
  process.exit(1);
}

try {
  const init = await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "smoke", version: "0.0.0" },
  });
  if (init.error) fail(`initialize returned an error: ${JSON.stringify(init.error)}`);
  console.log(`initialize ok: ${init.result.serverInfo.name} ${init.result.serverInfo.version}`);

  notify("notifications/initialized");

  const listed = await request("tools/list");
  if (listed.error) fail(`tools/list returned an error: ${JSON.stringify(listed.error)}`);

  const tools = listed.result.tools;
  console.log(`tools/list ok: ${tools.length} tools`);

  const readOnly = tools.filter((tool) => tool.annotations?.readOnlyHint === true);
  const destructive = tools.filter((tool) => tool.annotations?.destructiveHint === true);
  console.log(`  read-only: ${readOnly.length}, destructive: ${destructive.length}`);

  for (const tool of destructive) {
    const required = tool.inputSchema?.required ?? [];
    if (!required.includes("confirm")) fail(`${tool.name} is destructive but does not require confirm`);
    if (tool.annotations?.readOnlyHint !== false) fail(`${tool.name} is destructive but readOnlyHint is not false`);
  }
  for (const tool of readOnly) {
    if (tool.annotations?.destructiveHint === true) fail(`${tool.name} is both read-only and destructive`);
  }
  console.log("  annotation invariants ok");

  const refusal = await request("tools/call", {
    name: "agents_archive",
    arguments: { agent_id: "agnt_smoke_test", confirm: false },
  });
  const refusalText = refusal.result?.content?.[0]?.text ?? "";
  if (refusal.result?.isError !== true || !refusalText.includes("confirm=true")) {
    fail(`agents_archive did not refuse without confirmation: ${JSON.stringify(refusal)}`);
  }
  console.log("  confirm gate ok (agents_archive refused with confirm: false)");

  const blocked = await request("tools/call", {
    name: "ant_run",
    arguments: { subcommand: "auth print-credentials", confirm: true },
  });
  const blockedText = blocked.result?.content?.[0]?.text ?? "";
  if (blocked.result?.isError !== true || !blockedText.includes("not on the allowlist")) {
    fail(`ant_run did not reject a non-allowlisted subcommand: ${JSON.stringify(blocked)}`);
  }
  console.log("  allowlist ok (ant_run refused `auth print-credentials`)");

  const status = await request("tools/call", {
    name: "auth_status",
    arguments: {},
  });
  if (status.error) fail(`auth_status returned a protocol error: ${JSON.stringify(status.error)}`);
  const statusText = status.result?.content?.[0]?.text ?? "";
  if (/sk-ant-[A-Za-z0-9]{6,}/.test(statusText)) fail("auth_status output contains an unredacted token");
  console.log("  auth_status ok, no unredacted token in output");
  console.log(`\n--- auth_status output ---\n${statusText}\n--- end ---`);

  child.kill("SIGTERM");
  console.log("\nPASS");
  process.exit(0);
} catch (error) {
  fail(error.message);
}
