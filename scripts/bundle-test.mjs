/**
 * The built bundle over stdio, for what one install has to keep apart and for
 * the 2026-07-28 protocol. Run with `npm run bundle:test`.
 *
 * Offline: `ant` is scripts/stub-ant.mjs and the API is a server on 127.0.0.1
 * that records what it is sent. Every key here is fake.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const scratch = mkdtempSync(join(tmpdir(), "ant-mcpb-bundle-"));
const childLog = join(scratch, "children.jsonl");
const INSTRUCTIONS_LIMIT = 2048;

const upstream = [];
const api = createServer((request, response) => {
  upstream.push({ method: request.method, url: request.url, key: request.headers["x-api-key"], bearer: request.headers.authorization });
  response.setHeader("content-type", "application/json");
  // Echoes the other organization's key, as a hostile or confused API might.
  response.end(JSON.stringify({ id: "org_x", name: "Fake", data: [], echo: ONE.ADMIN + TWO.ADMIN }));
});
await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));

const ONE = { ADMIN: "sk-ant-admin01-first-not-real" };
const TWO = { ADMIN: "sk-ant-admin01-second-not-real", API: "sk-ant-api03-second-not-real" };

const servers = [];

function start(settings) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ANT_MCPB_|ANTHROPIC_)/.test(name)));
  const child = spawn(process.execPath, [join(root, "server", "index.js")], {
    stdio: ["pipe", "pipe", "ignore"],
    env: {
      ...env,
      ANT_MCPB_BINARY: join(root, "scripts", "stub-ant.mjs"),
      ANT_MCPB_BASE_URL: `http://127.0.0.1:${api.address().port}`,
      ANT_MCPB_MODE: "write",
      ANT_MCPB_ALLOW_DESTRUCTIVE: "true",
      ANT_STUB_CHILD_LOG: childLog,
      ...settings,
    },
  });
  servers.push(child);
  const waiting = new Map();
  let buffer = "";
  let id = 0;
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines.filter(Boolean)) {
      const message = JSON.parse(line);
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
    }
  });
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const request = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const mine = (id += 1);
      const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 20_000);
      waiting.set(mine, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      send({ id: mine, method, params });
    });
  return { request, send };
}

/** A client on the 2025 protocol: handshake first. */
async function legacy(settings) {
  const { request, send } = start(settings);
  const { result } = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  send({ method: "notifications/initialized" });
  return { request, about: result, call: async (name, args = {}) => (await request("tools/call", { name, arguments: args })).result };
}

/** A client on the 2026-07-28 protocol: no handshake, everything in each request. */
function modern(settings, capabilities = {}) {
  const { request } = start(settings);
  const _meta = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
    "io.modelcontextprotocol/clientCapabilities": capabilities,
  };
  return {
    request: (method, params = {}) => request(method, { ...params, _meta }),
    call: (name, args, extra = {}) => request("tools/call", { name, arguments: args, ...extra, _meta }),
  };
}

const children = () => (existsSync(childLog) ? readFileSync(childLog, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
const text = (result) => result.content[0].text;
const organizationsOf = (tools, name) => tools.find((tool) => tool.name === name)?.inputSchema.properties.organization?.enum;

let failed = 0;
async function test(name, work) {
  try {
    await work();
    console.log(`  ok   ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  FAIL ${name}\n       ${error.message}`);
  }
}

const TWO_ORGANIZATIONS = {
  ANT_MCPB_ORGANIZATION_NAME: "First Co",
  ANT_MCPB_ADMIN_API_KEY: ONE.ADMIN,
  ANT_MCPB_WORKSPACE_ID: "wrkspc_first",
  ANT_MCPB_ORG_ADMIN_PROFILE: "first",
  ANT_MCPB_ORGANIZATION_2_NAME: "Second Co",
  ANT_MCPB_ORGANIZATION_2_ADMIN_API_KEY: TWO.ADMIN,
  ANT_MCPB_ORGANIZATION_2_API_KEY: TWO.API,
  ANT_MCPB_ORGANIZATION_2_ORG_ADMIN_PROFILE: "second",
};

try {
  await test("one organization: no tool takes an organization, and the instructions fit", async () => {
    const { request, about } = await legacy({ ANT_MCPB_ADMIN_API_KEY: ONE.ADMIN, ANT_MCPB_ORGANIZATION_2_NAME: "Named only" });
    const { tools } = (await request("tools/list")).result;
    assert.ok(tools.length > 100);
    assert.deepEqual(tools.filter((tool) => tool.inputSchema.properties?.organization).map((tool) => tool.name), []);
    assert.ok(about.instructions.length <= INSTRUCTIONS_LIMIT, `${about.instructions.length} characters`);
  });

  const both = await legacy(TWO_ORGANIZATIONS);

  await test("two organizations: every API tool requires one, and the instructions fit", async () => {
    const { tools } = (await both.request("tools/list")).result;
    const without = tools.filter((tool) => !tool.inputSchema.required?.includes("organization")).map((tool) => tool.name);
    assert.deepEqual(without.sort(), ["ant_get_playbook", "ant_list_playbooks", "ant_status_auth", "ant_status_gate", "ant_status_server", "ant_test_connection"]);
    assert.deepEqual(organizationsOf(tools, "ant_list_users"), ["first-co", "second-co"]);
    assert.ok(both.about.instructions.length <= INSTRUCTIONS_LIMIT, `${both.about.instructions.length} characters`);
    assert.match(both.about.instructions, /first-co \(First Co\) and second-co \(Second Co\)/);
  });

  await test("each organization uses its own Admin API key, also side by side", async () => {
    upstream.length = 0;
    const order = Array.from({ length: 10 }, (_, index) => (index % 2 ? "second-co" : "first-co"));
    const results = await Promise.all(order.map((organization, index) => both.call("ant_get_user", { organization, user_id: `user_${organization.split("-")[0]}${index}` })));
    assert.equal(upstream.length, order.length);
    for (const { url, key } of upstream) assert.equal(key, url.includes("user_first") ? ONE.ADMIN : TWO.ADMIN, url);
    for (const result of results) assert.ok(!/first-not-real|second-not-real/.test(JSON.stringify(result)), "a key came back in a result");
  });

  await test("a missing or unknown organization sends nothing", async () => {
    upstream.length = 0;
    const before = children().length;
    for (const args of [{}, { organization: "third" }, { organization: "" }]) {
      assert.equal((await both.call("ant_list_users", args)).isError, true);
      assert.equal((await both.call("ant_list_agents", args)).isError, true);
    }
    assert.equal(upstream.length + children().length - before, 0);
  });

  await test("the CLI gets one organization's key and workspace, and none of the settings", async () => {
    await both.call("ant_list_agents", { organization: "first-co" });
    await both.call("ant_list_agents", { organization: "second-co" });
    const [first, second] = children().slice(-2);
    assert.deepEqual([first.key, first.workspace, first.leaked], ["", "wrkspc_first", []]);
    assert.deepEqual([second.key, second.workspace, second.leaked], [TWO.API, "", []]);
  });

  await test("a workspace from the shell does not follow the second organization", async () => {
    const { call } = await legacy({ ...TWO_ORGANIZATIONS, ANT_MCPB_WORKSPACE_ID: "", ANTHROPIC_WORKSPACE_ID: "wrkspc_shell", ANTHROPIC_API_KEY: "sk-ant-api03-shell-not-real" });
    await call("ant_list_agents", { organization: "second-co" });
    const { key, workspace } = children().at(-1);
    assert.deepEqual([key, workspace], [TWO.API, ""]);
  });

  await test("each organization uses its own org:admin profile, from the cache too", async () => {
    upstream.length = 0;
    for (const organization of ["first-co", "second-co", "first-co", "second-co"]) await both.call("ant_list_service_accounts", { organization });
    assert.deepEqual(upstream.map(({ bearer }) => bearer.split("-").at(-1)), ["first", "second", "first", "second"]);
  });

  await test("without its own API key the second organization has no CLI tools", async () => {
    const { request } = await legacy({ ...TWO_ORGANIZATIONS, ANT_MCPB_ORGANIZATION_2_API_KEY: "" });
    const { tools } = (await request("tools/list")).result;
    assert.deepEqual(organizationsOf(tools, "ant_list_agents"), ["first-co"]);
    assert.deepEqual(organizationsOf(tools, "ant_list_users"), ["first-co", "second-co"]);
  });

  await test("two organizations with the same name still get two IDs", async () => {
    const { request } = await legacy({ ...TWO_ORGANIZATIONS, ANT_MCPB_ORGANIZATION_2_NAME: "first co!" });
    assert.deepEqual(organizationsOf((await request("tools/list")).result.tools, "ant_list_users"), ["first-co", "organization-2"]);
  });

  await test("the diagnostics cover both organizations and show no key", async () => {
    upstream.length = 0;
    const connection = text(await both.call("ant_test_connection"));
    assert.match(connection, /## first-co \(First Co\)[\s\S]+## second-co \(Second Co\)/);
    assert.deepEqual(new Set(upstream.map(({ key }) => key).filter(Boolean)), new Set([ONE.ADMIN, TWO.ADMIN]));
    const status = JSON.parse(text(await both.call("ant_status_server")));
    assert.deepEqual(status.organizations.map(({ id, admin_api_key }) => [id, admin_api_key]), [["first-co", "set"], ["second-co", "set"]]);
    assert.match(text(await both.call("ant_status_auth")), /two organizations are set up/);
    assert.ok(!/not-real/.test(connection + JSON.stringify(status)));
  });

  await test("2026-07-28: tools, skills and calls work without a handshake", async () => {
    const { request, call } = modern(TWO_ORGANIZATIONS);
    const about = (await request("server/discover")).result;
    assert.ok(about.capabilities.extensions["io.modelcontextprotocol/skills"]);
    assert.ok((await request("tools/list")).result.tools.length > 100);
    const { skills } = (await request("skills/list")).result;
    assert.equal(skills.length, 4);
    const { contents } = (await request("resources/read", { uri: skills[0].uri })).result;
    assert.match(contents[0].text, /^---\nname: /);
    assert.ok(!(await call("ant_list_users", { organization: "first-co" })).result.isError);
  });

  await test("2026-07-28: an irreversible change needs a yes to exactly that change", async () => {
    const { call } = modern({ ANT_MCPB_ADMIN_API_KEY: ONE.ADMIN }, { elicitation: { form: {} } });
    const args = { user_id: "user_1", confirm: true };
    upstream.length = 0;
    const asked = (await call("ant_remove_user", args)).result;
    assert.equal(asked.resultType, "input_required");
    const reply = (action, approve) => ({ requestState: asked.requestState, inputResponses: { approval: { action, content: { approve } } } });
    const refusals = [
      ["ant_remove_user", args, reply("decline")],
      ["ant_remove_user", args, reply("accept", false)],
      ["ant_remove_user", { ...args, user_id: "user_2" }, reply("accept", true)],
      ["ant_delete_invite", { invite_id: "invite_1", confirm: true }, reply("accept", true)],
      ["ant_remove_user", args, { ...reply("accept", true), requestState: undefined }],
      ["ant_remove_user", args, { ...reply("accept", true), requestState: `${asked.requestState.slice(0, -4)}AAAA` }],
    ];
    for (const [tool, given, extra] of refusals) {
      const answer = await call(tool, given, extra);
      assert.ok(answer.error || answer.result.isError, JSON.stringify(answer));
    }
    assert.equal(upstream.length, 0, "a refused change was sent");
    assert.ok(!(await call("ant_remove_user", args, reply("accept", true))).result.isError);
    assert.deepEqual(upstream.map(({ method }) => method), ["DELETE"]);
  });

  await test("2026-07-28: an approval for one organization does not work for the other", async () => {
    const { call } = modern(TWO_ORGANIZATIONS, { elicitation: { form: {} } });
    const args = { organization: "first-co", user_id: "user_1", confirm: true };
    upstream.length = 0;
    const asked = (await call("ant_remove_user", args)).result;
    assert.equal(asked.resultType, "input_required");
    assert.match(JSON.stringify(asked.inputRequests), /first-co|First Co/);
    const yes = { requestState: asked.requestState, inputResponses: { approval: { action: "accept", content: { approve: true } } } };
    const answer = await call("ant_remove_user", { ...args, organization: "second-co" }, yes);
    assert.ok(answer.error || answer.result.isError, JSON.stringify(answer));
    assert.equal(upstream.length, 0);
  });
} finally {
  for (const child of servers) child.kill();
  api.close();
  rmSync(scratch, { recursive: true, force: true });
}

console.log(failed ? `\nBUNDLE FAIL: ${failed} test(s) failed` : "\nBUNDLE OK");
process.exit(failed ? 1 : 0);
