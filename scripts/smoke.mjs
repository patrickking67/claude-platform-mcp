/**
 * Start the built server over stdio, complete the MCP handshake, list tools, and
 * exercise the confirmation gate, the allowlist, and argv encoding. Exits
 * non-zero on any failure.
 *
 * Run with `npm run smoke`. It never runs the real `ant` binary and never calls
 * the platform: every server instance here is pointed at `scripts/stub-ant.mjs`
 * through ANT_MCPB_BINARY, and starts from an environment with every
 * ANT_MCPB_* and ANTHROPIC_* variable removed, so no local credential or
 * setting can leak in.
 *
 * The stub echoes its argv, so the exact command line a tool builds becomes
 * assertable. That is what covers the array-encoding rules in src/args.ts,
 * which are otherwise only enforced by a 400 from the API. It also appends each
 * invocation to ANT_STUB_LOG, which is how the confirm sweep proves a refused
 * write never spawned anything.
 */

import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const entry = join(root, "server", "index.js");
const stubBinary = join(root, "scripts", "stub-ant.mjs");
const scratch = mkdtempSync(join(tmpdir(), "ant-mcpb-smoke-"));
const stubLog = join(scratch, "stub-calls.jsonl");
const envLog = join(scratch, "stub-env.log");

/** The caller's environment minus anything that could select a real credential. */
function hermeticEnv(extra) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith("ANT_MCPB_") || key.startsWith("ANTHROPIC_")) continue;
    env[key] = value;
  }
  return {
    ...env,
    ANT_MCPB_ALLOW_RAW_COMMAND: "true",
    ANT_MCPB_MODE: "write",
    ANT_MCPB_ALLOW_DESTRUCTIVE: "true",
    ANT_MCPB_BINARY: stubBinary,
    ANT_STUB_LOG: stubLog,
    ANT_STUB_ENV_LOG: envLog,
    ...extra,
  };
}

/** Every argv the stub has been handed so far. */
function stubCalls() {
  if (!existsSync(stubLog)) return [];
  return readFileSync(stubLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

const child = spawn(process.execPath, [entry], {
  stdio: ["pipe", "pipe", "pipe"],
  env: hermeticEnv(),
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
 * A second server instance for the argv-encoding checks. Same stub and the same
 * hermetic environment as the first; a separate child so the two cannot
 * interfere.
 */
function connectStubbed() {
  const stub = spawn(process.execPath, [entry], {
    stdio: ["pipe", "pipe", "pipe"],
    env: hermeticEnv(),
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

/** Verbs that read. A read-only tool reaching anything else is a bug. */
const READ_VERBS = new Set(["status", "list", "retrieve", "retrieve-metadata", "results", "stats", "count-tokens"]);

/** argv with the leading global flags (`--format json`) stripped, up to the first flag. */
function subcommandOf(argv) {
  let index = 0;
  while (argv[index]?.startsWith("-")) index += argv[index].includes("=") ? 1 : 2;
  const parts = [];
  while (index < argv.length && !argv[index].startsWith("-")) parts.push(argv[index++]);
  return parts;
}

/** Placeholder values for a tool's required arguments, from its JSON schema. */
function requiredArgs(tool) {
  const schema = tool.inputSchema ?? {};
  const args = {};
  for (const key of schema.required ?? []) {
    if (key === "confirm") continue;
    const prop = schema.properties?.[key] ?? {};
    if (Array.isArray(prop.enum)) args[key] = prop.enum[0];
    else if (prop.type === "string") args[key] = (prop.minLength ?? 0) >= 3 ? "smoke@example.com" : "x_smoke";
    else if (prop.type === "number" || prop.type === "integer") args[key] = prop.minimum ?? 1;
    else if (prop.type === "boolean") args[key] = false;
    else if (prop.type === "array") args[key] = (prop.minItems ?? 0) > 0 ? [requiredArgs({ inputSchema: prop.items ?? {} })] : [];
    else args[key] = "x_smoke";
  }
  return args;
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
    name: "ant_archive_agent",
    arguments: { agent_id: "agnt_smoke_test", confirm: false },
  });
  const refusalText = refusal.result?.content?.[0]?.text ?? "";
  if (refusal.result?.isError !== true || !/confirm: Invalid input: expected true|requires confirm: true/.test(refusalText)) {
    fail(`ant_archive_agent did not refuse without confirmation: ${JSON.stringify(refusal)}`);
  }
  console.log("  confirm gate ok (ant_archive_agent refused with confirm: false)");

  const blocked = await request("tools/call", {
    name: "ant_run_command",
    arguments: { subcommand: "auth print-credentials", confirm: true },
  });
  const blockedText = blocked.result?.content?.[0]?.text ?? "";
  if (blocked.result?.isError !== true || !blockedText.includes("not on the allowlist")) {
    fail(`ant_run_command did not reject a non-allowlisted subcommand: ${JSON.stringify(blocked)}`);
  }
  console.log("  allowlist ok (ant_run_command refused `auth print-credentials`)");

  // ant parses Go-style flags, so a long flag also works with one dash. Both
  // spellings, with and without an attached value, must be refused.
  for (const flag of ["--base-url=https://example.invalid", "-base-url=https://example.invalid", "--aws-base-url", "-google-cloud-base-url", "--api-key-stdin"]) {
    const refused = await request("tools/call", {
      name: "ant_run_command",
      arguments: { subcommand: "models list", args: [flag, "x"], confirm: true },
    });
    const refusedText = refused.result?.content?.[0]?.text ?? "";
    if (refused.result?.isError !== true || !refusedText.includes("is refused in ant_run_command")) {
      fail(`ant_run_command did not refuse ${flag}: ${JSON.stringify(refused)}`);
    }
  }
  console.log("  blocked flags ok (credential-redirecting globals refused in either spelling)");

  // ---- confirm gate, every write tool ---------------------------------------
  // The annotation check above proves every destructive tool *declares*
  // confirm. This proves each one refuses at runtime with confirm: false and
  // spawns nothing, so a tool registered around the helper cannot hide.
  const spawnedBefore = stubCalls().length;
  let gated = 0;
  for (const tool of destructive) {
    const args = { ...requiredArgs(tool), confirm: false };
    const response = await request("tools/call", { name: tool.name, arguments: args });
    const text = response.result?.content?.[0]?.text ?? "";
    if (response.result?.isError !== true || !/confirm: Invalid input: expected true|requires confirm: true/.test(text)) {
      fail(`${tool.name} did not refuse with confirm: false. Got: ${text.slice(0, 300)}`);
    }
    gated += 1;
  }
  if (stubCalls().length !== spawnedBefore) {
    fail(`a refused write still spawned ant: ${JSON.stringify(stubCalls().slice(spawnedBefore))}`);
  }
  console.log(`  confirm sweep ok: ${gated} write tools refused confirm: false, nothing spawned`);

  // ---- read tools only run read verbs -----------------------------------------
  // A tool annotated read-only must never reach a mutating subcommand. HTTPS
  // read tools are covered by the same check in scripts/unit-entry.ts.
  let readsChecked = 0;
  for (const tool of readOnly) {
    const before = stubCalls().length;
    await request("tools/call", { name: tool.name, arguments: requiredArgs(tool) });
    for (const argv of stubCalls().slice(before)) {
      const sub = subcommandOf(argv);
      if (!READ_VERBS.has(sub.at(-1))) {
        fail(`read-only tool ${tool.name} ran a non-read subcommand: ${sub.join(" ")}`);
      }
      readsChecked += 1;
    }
  }
  if (readsChecked < 35) fail(`expected at least 35 CLI read tools to reach the stub, saw ${readsChecked}`);
  console.log(`  read verbs ok: ${readsChecked} read-only CLI calls, all read verbs`);

  const status = await request("tools/call", {
    name: "ant_status_auth",
    arguments: {},
  });
  if (status.error) fail(`ant_status_auth returned a protocol error: ${JSON.stringify(status.error)}`);
  const statusText = status.result?.content?.[0]?.text ?? "";
  if (/sk-ant-[A-Za-z0-9]{6,}/.test(statusText)) fail("ant_status_auth output contains an unredacted token");
  console.log("  ant_status_auth ok, no unredacted token in output");
  console.log(`\n--- ant_status_auth output ---\n${statusText}\n--- end ---`);

  // ---- argv encoding, against the stub binary -----------------------------
  const specs = scratch;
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
  const updateArgv = await stub.argv("ant_update_agent", {
    agent_id: "agnt_smoke",
    spec_path: agentSpec,
    confirm: true,
  });
  const toolAt = soleFlag(updateArgv, "--tool", "ant_update_agent");
  const updateTools = JSON.parse(updateArgv[toolAt + 1]);
  if (!Array.isArray(updateTools) || updateTools.length !== 2) {
    fail(`ant_update_agent --tool must carry the whole array. Got: ${updateArgv[toolAt + 1]}`);
  }
  soleFlag(updateArgv, "--skill", "ant_update_agent");
  console.log("  ant_update_agent ok: --tool sent once as a whole JSON array");

  // create: the same fields repeat once per element. ant refuses a whole array.
  const createArgv = await stub.argv("ant_create_agent", { spec_path: agentSpec, confirm: true });
  const createToolCount = createArgv.filter((arg) => arg === "--tool").length;
  if (createToolCount !== 2) {
    fail(`ant_create_agent must repeat --tool per element, saw ${createToolCount}. argv: ${JSON.stringify(createArgv)}`);
  }
  console.log("  ant_create_agent ok: --tool repeated once per element");

  // A plain model string is wrapped into the object form the CLI flag demands.
  const modelAt = soleFlag(createArgv, "--model", "ant_create_agent");
  if (createArgv[modelAt + 1] !== JSON.stringify({ id: "claude-fable-5" })) {
    fail(`ant_create_agent should wrap a plain model string. Got: ${createArgv[modelAt + 1]}`);
  }
  console.log("  ant_create_agent ok: plain model string wrapped as {id}");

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
  const deploymentArgv = await stub.argv("ant_update_deployment", {
    deployment_id: "depl_smoke",
    spec_path: deploymentSpec,
    confirm: true,
  });
  const vaultAt = soleFlag(deploymentArgv, "--vault-id", "ant_update_deployment");
  if (JSON.parse(deploymentArgv[vaultAt + 1]).length !== 2) {
    fail(`ant_update_deployment --vault-id must carry the whole array. Got: ${deploymentArgv[vaultAt + 1]}`);
  }
  const eventCount = deploymentArgv.filter((arg) => arg === "--initial-event").length;
  if (eventCount !== 2) {
    fail(`ant_update_deployment must repeat --initial-event, saw ${eventCount}. argv: ${JSON.stringify(deploymentArgv)}`);
  }
  console.log("  ant_update_deployment ok: --vault-id whole array, --initial-event repeated");

  // ---- error paths must not echo flag values ------------------------------
  const leaky = "https://mcp.example.com/sse?access_token=abcdef0123456789";
  const failure = await stub.text("ant_run_command", {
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

  // workspace_id travels as ANTHROPIC_WORKSPACE_ID, never in argv.
  const scopedArgv = await stub.argv("ant_list_agents", { workspace_id: "wrkspc_01SMOKE", limit: 1 });
  if (scopedArgv.some((a) => a.includes("wrkspc_01SMOKE"))) fail("workspace_id leaked into argv");
  const envLines = readFileSync(envLog, "utf8").trimEnd().split("\n");
  if (envLines.at(-1) !== "wrkspc_01SMOKE") fail(`workspace_id did not reach ANTHROPIC_WORKSPACE_ID (got "${envLines.at(-1)}")`);
  const badScope = await stub.text("ant_list_agents", { workspace_id: "not-a-workspace" });
  if (!/wrkspc_|Invalid|invalid/.test(badScope)) fail(`a malformed workspace_id was not rejected: ${badScope.slice(0, 200)}`);
  console.log("  workspace_id: sent as ANTHROPIC_WORKSPACE_ID, kept out of argv, malformed values rejected");

  stub.stop();

  child.kill("SIGTERM");
  console.log("\nPASS");
  process.exit(0);
} catch (error) {
  fail(error.message);
}
