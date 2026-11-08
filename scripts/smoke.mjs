/**
 * Start the built server over stdio, complete the MCP handshake, list tools, and
 * call one read-only tool. Exits non-zero on any failure.
 *
 * Run with `npm run smoke`. It talks to the local `ant` binary but only through
 * `auth_status`, which is read-only.
 *
 * The second half swaps in `scripts/stub-ant.mjs` via ANT_MCPB_BINARY. The stub
 * echoes its argv, so the exact command line a tool builds becomes assertable
 * without touching the platform. That is what covers the array-encoding rules in
 * src/args.ts, which are otherwise only enforced by a 400 from the API.
 */

import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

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

/**
 * A second server instance wired to the argv-echoing stub instead of the real
 * `ant`. Same JSON-RPC plumbing as above, scoped to its own child so the two
 * cannot interfere.
 */
function connectStubbed() {
  const stub = spawn(process.execPath, [entry], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      ANT_MCPB_ALLOW_RAW_COMMAND: "true",
      ANT_MCPB_BINARY: join(root, "scripts", "stub-ant.mjs"),
    },
  });

  const waiting = new Map();
  let id = 1;
  let buf = "";

  stub.stdout.on("data", (chunk) => {
    buf += String(chunk);
    let index;
    while ((index = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, index).trim();
      buf = buf.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      const resolver = waiting.get(message.id);
      if (resolver) {
        waiting.delete(message.id);
        resolver(message);
      }
    }
  });

  const send = (method, params) => {
    const current = id++;
    stub.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: current, method, ...(params ? { params } : {}) })}\n`);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 30_000);
      waiting.set(current, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
    });
  };

  return {
    async start() {
      await send("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "smoke-stub", version: "0.0.0" },
      });
      stub.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    },
    /**
     * Call a tool and return the argv the stub was handed. A tool may prepend an
     * advisory note to the child's output, so the argv is the last line.
     */
    async argv(name, args) {
      const response = await send("tools/call", { name, arguments: args });
      const text = response.result?.content?.[0]?.text ?? "";
      const last = text.trimEnd().split("\n").at(-1) ?? "";
      try {
        return JSON.parse(last);
      } catch {
        throw new Error(`${name} did not return stub argv. Got: ${text.slice(0, 400)}`);
      }
    },
    async text(name, args) {
      const response = await send("tools/call", { name, arguments: args });
      return response.result?.content?.[0]?.text ?? "";
    },
    stop() {
      stub.kill("SIGTERM");
    },
  };
}

/** Index of `flag` in argv, asserting it appears exactly once. */
function soleFlag(argv, flag, label) {
  const hits = argv.reduce((acc, arg, index) => (arg === flag ? [...acc, index] : acc), []);
  if (hits.length !== 1) {
    fail(`${label}: expected ${flag} exactly once, saw ${hits.length}. argv: ${JSON.stringify(argv)}`);
  }
  return hits[0];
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

  // ant parses Go-style flags, so a long flag also works with one dash. Both
  // spellings, with and without an attached value, must be refused.
  for (const flag of ["--base-url=https://example.invalid", "-base-url=https://example.invalid", "--aws-base-url", "-google-cloud-base-url", "--api-key-stdin"]) {
    const refused = await request("tools/call", {
      name: "ant_run",
      arguments: { subcommand: "models list", args: [flag, "x"], confirm: true },
    });
    const refusedText = refused.result?.content?.[0]?.text ?? "";
    if (refused.result?.isError !== true || !refusedText.includes("is refused in ant_run")) {
      fail(`ant_run did not refuse ${flag}: ${JSON.stringify(refused)}`);
    }
  }
  console.log("  blocked flags ok (credential-redirecting globals refused in either spelling)");

  const status = await request("tools/call", {
    name: "auth_status",
    arguments: {},
  });
  if (status.error) fail(`auth_status returned a protocol error: ${JSON.stringify(status.error)}`);
  const statusText = status.result?.content?.[0]?.text ?? "";
  if (/sk-ant-[A-Za-z0-9]{6,}/.test(statusText)) fail("auth_status output contains an unredacted token");
  console.log("  auth_status ok, no unredacted token in output");
  console.log(`\n--- auth_status output ---\n${statusText}\n--- end ---`);

  // ---- argv encoding, against the stub binary -----------------------------
  const specs = mkdtempSync(join(tmpdir(), "ant-mcpb-smoke-"));
  const stub = connectStubbed();
  await stub.start();

  const agentSpec = join(specs, "agent.yaml");
  writeFileSync(
    agentSpec,
    JSON.stringify({
      name: "smoke",
      model: "claude-fable-5",
      tools: [{ type: "bash_20250124", name: "bash" }, { type: "text_editor_20250124", name: "str_replace" }],
      skills: [{ type: "custom", skill_id: "skl_smoke", version: "1" }],
    }),
  );

  // update: one --tool carrying the whole array. Repeating it makes ant keep
  // only the last element and send a bare object the API rejects.
  const updateArgv = await stub.argv("agents_update", {
    agent_id: "agnt_smoke",
    spec_path: agentSpec,
    confirm: true,
  });
  const toolAt = soleFlag(updateArgv, "--tool", "agents_update");
  const updateTools = JSON.parse(updateArgv[toolAt + 1]);
  if (!Array.isArray(updateTools) || updateTools.length !== 2) {
    fail(`agents_update --tool must carry the whole array. Got: ${updateArgv[toolAt + 1]}`);
  }
  soleFlag(updateArgv, "--skill", "agents_update");
  console.log("  agents_update ok: --tool sent once as a whole JSON array");

  // create: the same fields repeat once per element. ant refuses a whole array.
  const createArgv = await stub.argv("agents_create", { spec_path: agentSpec, confirm: true });
  const createToolCount = createArgv.filter((arg) => arg === "--tool").length;
  if (createToolCount !== 2) {
    fail(`agents_create must repeat --tool per element, saw ${createToolCount}. argv: ${JSON.stringify(createArgv)}`);
  }
  console.log("  agents_create ok: --tool repeated once per element");

  // A plain model string is wrapped into the object form the CLI flag demands.
  const modelAt = soleFlag(createArgv, "--model", "agents_create");
  if (createArgv[modelAt + 1] !== JSON.stringify({ id: "claude-fable-5" })) {
    fail(`agents_create should wrap a plain model string. Got: ${createArgv[modelAt + 1]}`);
  }
  console.log("  agents_create ok: plain model string wrapped as {id}");

  // deployments update: --vault-id and --resource take the whole array, but
  // --initial-event stays repeatable. Verified against ant 1.21.0.
  const deploymentSpec = join(specs, "deployment.yaml");
  writeFileSync(
    deploymentSpec,
    JSON.stringify({
      agent: { id: "agnt_smoke", version: 3 },
      vault_ids: ["vlt_one", "vlt_two"],
      initial_events: [
        { type: "message", role: "user", content: [{ type: "text", text: "one" }] },
        { type: "message", role: "user", content: [{ type: "text", text: "two" }] },
      ],
    }),
  );
  const deploymentArgv = await stub.argv("deployments_update", {
    deployment_id: "depl_smoke",
    spec_path: deploymentSpec,
    confirm: true,
  });
  const vaultAt = soleFlag(deploymentArgv, "--vault-id", "deployments_update");
  if (JSON.parse(deploymentArgv[vaultAt + 1]).length !== 2) {
    fail(`deployments_update --vault-id must carry the whole array. Got: ${deploymentArgv[vaultAt + 1]}`);
  }
  const eventCount = deploymentArgv.filter((arg) => arg === "--initial-event").length;
  if (eventCount !== 2) {
    fail(`deployments_update must repeat --initial-event, saw ${eventCount}. argv: ${JSON.stringify(deploymentArgv)}`);
  }
  console.log("  deployments_update ok: --vault-id whole array, --initial-event repeated");

  // ---- error paths must not echo flag values ------------------------------
  const leaky = "https://mcp.example.com/sse?access_token=abcdef0123456789";
  const failure = await stub.text("ant_run", {
    subcommand: "beta:sessions update",
    args: ["--session-id", "ses_smoke", "--title", leaky, "--smoke-fail"],
    confirm: true,
  });
  if (failure.includes("abcdef0123456789")) {
    fail(`a failing command echoed a flag value into its output:\n${failure.slice(0, 600)}`);
  }
  if (!failure.includes("beta:sessions update")) {
    fail(`a failing command should still name the subcommand it ran. Got:\n${failure.slice(0, 600)}`);
  }
  console.log("  error path ok: subcommand shown, flag values elided");

  stub.stop();

  child.kill("SIGTERM");
  console.log("\nPASS");
  process.exit(0);
} catch (error) {
  fail(error.message);
}
