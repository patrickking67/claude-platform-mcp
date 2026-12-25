/**
 * Tests for the hosted server (src/worker), offline.
 *
 * Part 1 replays requests recorded from the real `ant` CLI against the Worker's
 * argv-to-HTTPS mapping. Part 2 runs the built Worker in Miniflare and drives it
 * over HTTP the way a client and a browser would. A fake Claude API answers
 * every outbound request, so nothing leaves this machine and every key is fake.
 *
 * Wrangler and Miniflare need Node 22, so part 2 is skipped below that.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { build } from "esbuild";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dir = await mkdtemp(join(tmpdir(), "claude-platform-worker-"));
let failed = 0;
let passed = 0;

async function test(name, work) {
  try {
    await work();
    passed += 1;
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}\n     ${String(error?.stack ?? error).split("\n").slice(0, 8).join("\n     ")}`);
  }
}

// ── Part 1: the recorded CLI requests ────────────────────────────────────────

async function replay() {
  const outfile = join(dir, "http.mjs");
  await build({
    stdin: {
      contents: `export { toRequest } from "./src/worker/http.ts"; export { ROUTES } from "./src/worker/routes.ts"; export { WRAPPED_SUBCOMMANDS } from "./src/allowlist.ts";`,
      resolveDir: root,
      loader: "ts",
    },
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    loader: { ".html": "text", ".md": "text" },
    banner: { js: "import { createRequire as r } from 'node:module'; const require = r(import.meta.url);" },
    logLevel: "warning",
  });
  const { toRequest, ROUTES, WRAPPED_SUBCOMMANDS } = await import(pathToFileURL(outfile).href);
  const { requests } = JSON.parse(await readFile(join(root, "scripts", "ant-requests.json"), "utf8"));
  // Recorded with files on disk, which the Worker does not have.
  const argsFor = {
    "beta:skills create": ["--display-name", "n"],
    "beta:skills:versions create": ["--skill-id", "skill_1"],
    "beta:files download": ["--file-id", "file_1"],
    "beta:files upload": [],
  };
  const seen = new Set();
  for (const recorded of requests) {
    seen.add(recorded.subcommand);
    await test(`replay ${recorded.subcommand}`, () => {
      const request = toRequest(recorded.subcommand.split(" "), recorded.args ?? argsFor[recorded.subcommand]);
      assert.equal(request.method, recorded.method);
      assert.equal(request.path, recorded.path);
      const sorted = (pairs) => [...pairs].sort((a, b) => String(a).localeCompare(String(b)));
      assert.deepEqual(sorted(request.query), sorted(recorded.query ?? []));
      assert.equal(request.beta ?? "", recorded.beta ?? "");
      if (!recorded.multipart) assert.deepEqual(request.body, recorded.body);
    });
  }
  await test("every route was recorded and is on the allowlist", () => {
    const routes = Object.keys(ROUTES);
    assert.deepEqual(routes.filter((name) => !seen.has(name) || !WRAPPED_SUBCOMMANDS.includes(name)), []);
  });
  await test("arguments that do not map are refused", () => {
    assert.throws(() => toRequest(["models", "list"], ["--nope", "1"]), /Unsupported flags/);
    assert.throws(() => toRequest(["models", "list"], ["positional"]), /Malformed/);
    assert.throws(() => toRequest(["auth", "print-credentials"], []), /no HTTPS equivalent/);
    for (const id of ["..", ".", ""]) {
      assert.throws(() => toRequest(["beta:agents", "retrieve"], ["--agent-id", id]), /not a valid ID/);
    }
    assert.equal(toRequest(["beta:agents", "retrieve"], ["--agent-id", "../x?y#z"]).path, "/v1/agents/..%2Fx%3Fy%23z");
  });
}

// ── Part 2: the running Worker ───────────────────────────────────────────────

const ORIGIN = "https://claude-platform-mcp.warp23.workers.dev";
const API_KEY = "sk-ant-api03-worker-test-key-not-real";
const OTHER_KEY = "sk-ant-api03-another-test-key-not-real";
const ADMIN_KEY = "sk-ant-admin01-worker-test-key-not-real";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const SECRET = 'typed "secret" \\ value';

/** Everything the Worker sent to the Claude API. */
const upstream = [];

async function fakeApi(request) {
  const url = new URL(request.url);
  const key = request.headers.get("x-api-key") ?? "";
  const type = request.headers.get("content-type") ?? "";
  const body = type.startsWith("multipart/") ? await request.formData() : await request.text();
  upstream.push({ url, method: request.method, key, headers: request.headers, body });
  const json = (value, status = 200) => Response.json(value, { status });
  if (url.origin !== "https://api.anthropic.com") return json({ error: "unexpected host" }, 599);
  const admin = /^\/v1\/(organizations|compliance)/.test(url.pathname);
  if (![API_KEY, OTHER_KEY, ADMIN_KEY].includes(key) || admin !== (key === ADMIN_KEY)) {
    return json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, 401);
  }
  if (url.pathname === "/v1/files/file_text/content") {
    return new Response("a,b\n1,2\n", { headers: { "content-type": "text/csv", "content-length": "8" } });
  }
  if (url.pathname === "/v1/files/file_bin/content") {
    return new Response(new Uint8Array([0, 1, 2, 255]), { headers: { "content-type": "application/pdf" } });
  }
  if (url.pathname === "/v1/vaults/vlt_1/credentials/crd_1") {
    return json({
      id: "crd_1",
      display_name: "Stored name",
      auth: { type: "mcp_oauth", mcp_server_url: "https://stored.example/mcp", refresh: { token_endpoint: "https://stored.example/token" } },
    });
  }
  if (url.pathname === "/v1/files/file_bin") return json({ id: "file_bin", filename: 'q"1 é.pdf' });
  if (request.method === "GET" && /s$/.test(url.pathname)) return json({ data: [{ id: "item_1", key_used: key }], has_more: false });
  // Echoes the request, so a test can see that a secret in it is not shown.
  return json({ id: "obj_1", echo: typeof body === "string" ? body : "form" });
}

const sha256 = (text) => createHash("sha256").update(text).digest("base64url");

function rpc(id, method, params = {}) {
  return { jsonrpc: "2.0", id, method, params };
}

async function serve() {
  const out = join(dir, "worker");
  const built = spawnSync(process.execPath, [join(root, "node_modules/wrangler/bin/wrangler.js"), "deploy", "--dry-run", "--outdir", out], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" },
  });
  if (built.status !== 0) throw new Error(`wrangler could not build the Worker:\n${built.stdout}\n${built.stderr}`);

  const { Miniflare, Log, LogLevel, convertV4MiniflareOptions } = await import("miniflare");
  const files = (await readdir(out)).filter((name) => /\.(js|md|html)$/.test(name) && name !== "README.md");
  files.sort((a, b) => Number(b === "index.js") - Number(a === "index.js"));
  const logs = [];
  const options = {
    modules: await Promise.all(
      files.map(async (name) => ({
        type: name.endsWith(".js") ? "ESModule" : "Text",
        path: join(out, name),
        contents: await readFile(join(out, name), "utf8"),
      })),
    ),
    modulesRoot: out,
    compatibilityDate: "2026-12-17",
    compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
    kvNamespaces: ["OAUTH_KV"],
    ratelimits: {
      PUBLIC_LIMIT: { namespace_id: "1", simple: { limit: 60, period: 60 } },
      KEY_LIMIT: { namespace_id: "2", simple: { limit: 300, period: 60 } },
    },
    bindings: { PUBLIC_ORIGIN: ORIGIN, ALLOWED_REDIRECT_HOSTS: "claude.ai,claude.com" },
    outboundService: fakeApi,
    log: new Log(LogLevel.ERROR),
    handleStructuredLogs: (entry) => logs.push(entry.message),
  };
  const mf = new Miniflare(convertV4MiniflareOptions(options));
  let caller = 0;
  /** Each call comes from its own address unless one is given, so only the rate-limit test meets the limit. */
  const go = (path, init = {}) =>
    mf.dispatchFetch(path.startsWith("http") ? path : `${ORIGIN}${path}`, {
      redirect: "manual",
      ...init,
      headers: { "cf-connecting-ip": `192.0.2.${(caller += 1)}`, ...init.headers },
    });
  return { mf, go, logs };
}

function form(values) {
  return {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(values).toString(),
  };
}

/** A client that speaks the 2025 protocol without a session. */
function connect(go, headers) {
  let id = 0;
  return async (method, params) => {
    const response = await go("/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...headers,
      },
      body: JSON.stringify(rpc((id += 1), method, params)),
    });
    return readRpc(response);
  };
}

async function readRpc(response) {
  const text = await response.text();
  if (!(response.headers.get("content-type") ?? "").includes("text/event-stream")) return { status: response.status, ...JSON.parse(text) };
  const data = text.split("\n").filter((line) => line.startsWith("data: ")).at(-1);
  return { status: response.status, ...JSON.parse(data.slice(6)) };
}

/** A value that passes a tool's input schema, filling optional fields too when asked. */
function sample(schema, name, all) {
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  const options = schema.anyOf ?? schema.oneOf;
  if (options) return sample(options[0], name, all);
  switch (schema.type) {
    case "object": {
      const out = {};
      for (const [key, value] of Object.entries(schema.properties ?? {})) {
        if (all || schema.required?.includes(key)) out[key] = sample(value, key, all);
      }
      return out;
    }
    case "array":
      return Array.from({ length: Math.max(1, schema.minItems ?? 1) }, () => sample(schema.items ?? {}, name, all));
    case "integer":
    case "number":
      return Math.max(schema.minimum ?? 1, 1);
    case "boolean":
      return true;
    default:
      if (schema.pattern?.startsWith("^rlt_")) return "rlt_1";
      if (/workspace_id/.test(name)) return "wrkspc_1";
      if (/url|endpoint/.test(name)) return "https://example.com/x";
      if (/_at|date|start|end/.test(name)) return "2026-01-01T00:00:00Z";
      if (name === "path") return "/a.md";
      if (/sha256/.test(name)) return "a".repeat(64);
      if (schema.format === "email" || name === "email") return "a@example.com";
      return "x1".padEnd(schema.minLength ?? 0, "x");
  }
}

async function hosted() {
  const { mf, go, logs } = await serve();
  try {
    let client;
    const verifier = randomBytes(32).toString("base64url");
    const authorizeUrl = (redirect = CALLBACK, clientId = client.client_id) =>
      `/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirect,
        code_challenge: sha256(verifier),
        code_challenge_method: "S256",
        state: "s1",
        resource: `${ORIGIN}/mcp`,
        scope: "read write destructive",
      })}`;
    const register = async (redirect) => {
      const response = await go("/oauth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_name: "<b>Claude</b>", redirect_uris: [redirect], token_endpoint_auth_method: "none" }),
      });
      assert.equal(response.status, 201);
      return response.json();
    };
    /** Open the consent page as a browser would and return how to answer it. */
    const consent = async (url = authorizeUrl()) => {
      const response = await go(url);
      const page = await response.text();
      assert.equal(response.status, 200, page);
      const cookie = response.headers.get("set-cookie").split(";")[0];
      const handle = /name="handle" value="([^"]+)"/.exec(page)[1];
      const answer = (values) => {
        const init = form({ handle, ...values });
        return go(url, { ...init, headers: { ...init.headers, cookie } });
      };
      return { response, page, answer };
    };
    const signIn = async (scope, keys = { api_key: API_KEY, admin_api_key: ADMIN_KEY }) => {
      const { answer } = await consent();
      const response = await answer({ decision: "approve", ...keys, ...(scope ? { scope } : {}) });
      return response;
    };

    await test("health and landing page", async () => {
      assert.equal((await (await go("/healthz")).json()).status, "ok");
      assert.match(await (await go("/")).text(), /\/mcp/);
      assert.equal((await go("/nope")).status, 404);
    });

    await test("a client can find everything from the /mcp URL alone", async () => {
      const refused = await go("/mcp", { method: "POST", body: "{}" });
      assert.equal(refused.status, 401);
      const metadataUrl = /resource_metadata="([^"]+)"/.exec(refused.headers.get("www-authenticate"))[1];
      const resource = await (await go(metadataUrl)).json();
      assert.equal(resource.resource, `${ORIGIN}/mcp`);
      const server = await (await go(`${resource.authorization_servers[0].replace(/\/$/, "")}/.well-known/oauth-authorization-server`)).json();
      assert.equal(server.authorization_endpoint, `${ORIGIN}/authorize`);
      assert.equal(server.registration_endpoint, `${ORIGIN}/oauth/register`);
      assert.deepEqual(server.code_challenge_methods_supported, ["S256"]);
      assert.equal(server.client_id_metadata_document_supported, true);
      client = await register(CALLBACK);
    });

    await test("the sign-in page is locked down and escapes what the client says", async () => {
      const { response, page } = await consent();
      const policy = response.headers.get("content-security-policy");
      assert.match(policy, /default-src 'none'/);
      assert.match(policy, /frame-ancestors 'none'/);
      assert.match(policy, /form-action 'self' https:\/\/claude\.ai;/);
      assert.doesNotMatch(policy, /unsafe/);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("referrer-policy"), "no-referrer");
      assert.doesNotMatch(page, /<b>Claude/);
      assert.match(page, /claude\.ai/);
      assert.match(page, /value="write" checked/);
      assert.match(page, /value="destructive" >/);
    });

    await test("keys never go to an app this server does not know", async () => {
      const stranger = await register("https://evil.example/callback");
      const response = await go(authorizeUrl("https://evil.example/callback", stranger.client_id));
      assert.equal(response.status, 403);
      assert.doesNotMatch(await response.text(), /<form/);
      // Not through an error either, which is sent before the page is shown.
      const error = await go(authorizeUrl("https://evil.example/callback", stranger.client_id).replace("response_type=code", "response_type=token"));
      assert.equal(error.status, 400);
      assert.equal(error.headers.get("location"), null);
      const scheme = await go("/oauth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_name: "x", redirect_uris: ["evil://claude.ai/callback"], token_endpoint_auth_method: "none" }),
      });
      if (scheme.status === 201) {
        const { client_id: id } = await scheme.json();
        assert.equal((await go(authorizeUrl("evil://claude.ai/callback", id))).status, 403);
      }
      const local = await register("http://localhost:3118/callback");
      assert.match((await consent(authorizeUrl("http://localhost:3118/callback", local.client_id))).page, /app on your computer/);
    });

    await test("keys that do not work are refused, and never sent back", async () => {
      const cases = [
        [{}, /Enter at least one key/],
        [{ api_key: "sk-ant-api03-wrong-key-not-real" }, /rejected this key/],
        [{ api_key: ADMIN_KEY }, /That is an Admin API key/],
        [{ api_key: "hello" }, /does not look like/],
        [{ api_key: API_KEY, admin_api_key: "sk-ant-admin01-wrong-key-not-real" }, /Admin API rejected/],
        [{ api_key: API_KEY, workspace_id: "nope" }, /starts with wrkspc_/],
      ];
      const { answer } = await consent();
      for (const [values, expected] of cases) {
        const response = await answer({ decision: "approve", ...values });
        const page = await response.text();
        assert.equal(response.status, 400);
        assert.match(page, expected);
        for (const value of [values.api_key, values.admin_api_key]) if (value) assert.ok(!page.includes(value));
      }
      // The same page still works once the key is right.
      const response = await answer({ decision: "approve", api_key: API_KEY });
      assert.equal(response.status, 302);
    });

    await test("cancelling sends the client a refusal", async () => {
      const { answer } = await consent();
      const response = await answer({ decision: "deny" });
      assert.equal(response.status, 302);
      const target = new URL(response.headers.get("location"));
      assert.equal(target.origin, "https://claude.ai");
      assert.equal(target.searchParams.get("error"), "access_denied");
    });

    await test("an answer without the browser's cookie is refused", async () => {
      const { page } = await consent();
      const handle = /name="handle" value="([^"]+)"/.exec(page)[1];
      const response = await go(authorizeUrl(), form({ handle, decision: "approve", api_key: API_KEY }));
      assert.notEqual(response.headers.get("location")?.includes("code="), true);
      assert.equal(response.status, 400);
    });

    const exchange = async (response) => {
      assert.equal(response.status, 302, await response.clone().text());
      const target = new URL(response.headers.get("location"));
      assert.equal(target.origin + target.pathname, CALLBACK);
      assert.equal(target.searchParams.get("state"), "s1");
      const token = await go(
        "/oauth/token",
        form({
          grant_type: "authorization_code",
          code: target.searchParams.get("code"),
          redirect_uri: CALLBACK,
          client_id: client.client_id,
          code_verifier: verifier,
          resource: `${ORIGIN}/mcp`,
        }),
      );
      assert.equal(token.status, 200, await token.clone().text());
      return token.json();
    };
    const oauth = async (scope, keys) => {
      const tokens = await exchange(await signIn(scope, keys));
      return { tokens, call: connect(go, { authorization: `Bearer ${tokens.access_token}` }) };
    };

    const full = await oauth("destructive");
    const readOnly = await oauth(null);
    const writer = await oauth("write");
    const { tools } = (await full.call("tools/list")).result;
    const text = (reply) => reply.result?.content?.map((part) => part.text).join("\n") ?? JSON.stringify(reply.error);
    const run = async (call, name, args) => {
      const reply = await call("tools/call", { name, arguments: args });
      return { ok: Boolean(reply.result && !reply.result.isError), text: text(reply), result: reply.result };
    };

    await test("scopes follow the boxes ticked", () => {
      assert.equal(full.tokens.scope, "read write destructive");
      assert.equal(writer.tokens.scope, "read write");
      assert.equal(readOnly.tokens.scope, "read");
    });

    await test("initialize answers with instructions for this server", async () => {
      const { result } = await full.call("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      });
      assert.equal(result.serverInfo.name, "claude-platform");
      assert.match(result.instructions, /one-time link/);
      const named = result.instructions.match(/\bant_[a-z_]+\b/g).filter((name) => !name.endsWith("_"));
      assert.deepEqual(named.filter((name) => !tools.some((tool) => tool.name === name)), []);
    });

    await test("the tools are the desktop ones, minus those that cannot work here", async () => {
      const desktop = Object.keys(JSON.parse(await readFile(join(root, "scripts", "tool-schemas.json"), "utf8")));
      const names = tools.map((tool) => tool.name);
      assert.deepEqual(names.filter((name) => !desktop.includes(name)), []);
      const missing = desktop.filter((name) => !names.includes(name));
      assert.deepEqual(missing.filter((name) => !/service_account|federation|run_command/.test(name)), []);
      assert.ok(tools.length > 120, `${tools.length} tools`);
    });

    await test("no tool asks for a path or names the desktop setup", () => {
      for (const tool of tools) {
        const schema = JSON.stringify(tool.inputSchema);
        // mount_path is inside the agent's container, not on the user's disk.
        assert.doesNotMatch(schema, /"(?!mount)[a-z]+(_[a-z]+)*_path":|absolute path/i, tool.name);
        assert.doesNotMatch(schema + tool.description, /ANT_MCPB|\bant auth\b|on this machine|bundle's settings/, tool.name);
      }
    });

    /** What a tool needs beyond the arguments its schema marks as required. */
    const needs = {
      ant_create_session: { agent_id: "a1" },
      ant_update_session: { title: "t" },
      ant_update_vault: { display_name: "n" },
      ant_rotate_vault_credential: { access_token: true },
      ant_update_memory_store: { name: "n" },
      ant_update_workspace: { name: "n" },
      ant_update_api_key: { name: "n" },
      ant_update_memory: { content: "c" },
      ant_update_deployment: { spec: { name: "n" } },
      ant_update_environment: { spec: { name: "n" } },
      ant_update_agent: { spec: { name: "n" } },
      ant_create_skill: { files: [{ name: "SKILL.md", content: "c" }] },
      ant_create_skill_version: { files: [{ name: "SKILL.md", content: "c" }] },
      ant_create_vault_env_var_credential: { allowed_hosts: ["api.example.com"] },
    };
    /** Call a tool and return how many requests it sent. Fails if the call never got as far as sending one. */
    const reach = async (tool, all) => {
      const before = upstream.length;
      const reply = await run(full.call, tool.name, { ...sample(tool.inputSchema, "", all), ...(all ? {} : needs[tool.name]) });
      const wrong = /Input validation|Unsupported flags|Malformed|no HTTPS equivalent|No connection|not on this server|Internal error/;
      assert.doesNotMatch(reply.text, wrong, tool.name);
      return { ok: reply.ok, sent: upstream.length - before, text: reply.text };
    };

    await test("every read tool reaches the API, with and without its optional arguments", async () => {
      const quiet = [];
      for (const tool of tools.filter((entry) => entry.annotations.readOnlyHint)) {
        const { ok, sent, text: said } = await reach(tool, false);
        assert.ok(ok, `${tool.name}: ${said}`);
        if (sent === 0) quiet.push(tool.name);
        await reach(tool, true);
      }
      assert.deepEqual(quiet.sort(), ["ant_get_playbook", "ant_list_playbooks", "ant_status_gate", "ant_status_server"]);
    });

    await test("every write tool reaches the API, or hands out a page, once confirmed", async () => {
      const quiet = [];
      for (const tool of tools.filter((entry) => !entry.annotations.readOnlyHint)) {
        const { sent, text: said } = await reach(tool, false);
        if (sent === 0 && !/\/link#/.test(said)) quiet.push(`${tool.name}: ${said}`);
      }
      assert.equal(quiet.join("\n"), "");
    });

    await test("write tools refuse without confirm and outside the granted tier", async () => {
      for (const tool of tools.filter((entry) => !entry.annotations.readOnlyHint)) {
        const args = sample(tool.inputSchema, "", false);
        assert.equal(args.confirm, true, tool.name);
        const before = upstream.length;
        const refused = await run(readOnly.call, tool.name, args);
        assert.ok(!refused.ok && /sign-in page/.test(refused.text), `${tool.name}: ${refused.text}`);
        if (tool.annotations.destructiveHint) assert.equal((await run(writer.call, tool.name, args)).ok, false, tool.name);
        const { confirm: _confirm, ...unconfirmed } = args;
        assert.equal((await run(full.call, tool.name, unconfirmed)).ok, false, tool.name);
        assert.equal(upstream.length, before, `${tool.name} sent a request`);
      }
    });

    await test("inline definitions, batches and skills are sent as the API expects", async () => {
      await run(writer.call, "ant_create_agent", { spec: { name: "a", model: "claude-opus-5" }, confirm: true });
      assert.deepEqual(JSON.parse(upstream.at(-1).body), { name: "a", model: { id: "claude-opus-5" } });
      await run(writer.call, "ant_create_batch", { requests: [{ custom_id: "1", params: { model: "m" } }], confirm: true });
      assert.deepEqual(JSON.parse(upstream.at(-1).body), { requests: [{ custom_id: "1", params: { model: "m" } }] });
      const skill = await run(writer.call, "ant_create_skill", {
        display_title: "T",
        files: [{ name: "SKILL.md", content: "hi" }, { name: "b.bin", content: "AAE=", encoding: "base64" }],
        confirm: true,
      });
      assert.ok(skill.ok, skill.text);
      const sent = upstream.at(-1).body;
      assert.equal(sent.get("display_name"), "T");
      assert.deepEqual(sent.getAll("files[]").map((file) => [file.name, file.size]), [["SKILL.md", 2], ["b.bin", 2]]);
      for (const files of [[{ name: "a.md", content: "" }], [{ name: "../SKILL.md", content: "" }]]) {
        assert.equal((await run(writer.call, "ant_create_skill", { files, confirm: true })).ok, false);
      }
    });

    await test("a workspace on the call wins over the connection's", async () => {
      await run(full.call, "ant_list_agents", { workspace_id: "wrkspc_9" });
      assert.equal(upstream.at(-1).headers.get("anthropic-workspace-id"), "wrkspc_9");
    });

    const open = (token, values = {}) => go("/link", form({ token, ...values }));
    const tokenIn = (reply) => /\/link#([\w-]{43})/.exec(reply.text)?.[1];

    await test("a vault secret is typed on a page, once, and never shown", async () => {
      const before = upstream.length;
      const writes = () => upstream.slice(before).filter((sent) => sent.method !== "GET").length;
      const reply = await run(full.call, "ant_create_vault_bearer_credential", {
        vault_id: "vlt_1",
        display_name: "Example",
        mcp_server_url: "https://mcp.example.com",
        workspace_id: "wrkspc_2",
        confirm: true,
      });
      const token = tokenIn(reply);
      assert.ok(token, reply.text);
      assert.equal(writes(), 0, "nothing changes before the page is submitted");
      const shell = await go("/link");
      assert.match(await shell.text(), /history\.replaceState/);
      const page = await (await open(token)).text();
      assert.match(page, /https:\/\/mcp\.example\.com/);
      assert.match(page, /Bearer token/);
      assert.match(await (await open(token, { step: "save", s0: "" })).text(), /Fill in every field/);
      const saved = await (await open(token, { step: "save", s0: `${SECRET}\r\n` })).text();
      assert.match(saved, /Saved/);
      assert.ok(!saved.includes("typed"));
      const sent = upstream.at(-1);
      assert.equal(sent.url.pathname, "/v1/vaults/vlt_1/credentials");
      assert.equal(sent.headers.get("anthropic-workspace-id"), "wrkspc_2");
      assert.equal(JSON.parse(sent.body).auth.token, SECRET);
      assert.equal((await open(token)).status, 410);
    });

    await test("the secret page shows where the secret will be sent", async () => {
      const page = async (name, args) => {
        const reply = await run(full.call, name, { vault_id: "vlt_1", confirm: true, ...args });
        assert.ok(tokenIn(reply), reply.text);
        return (await open(tokenIn(reply))).text();
      };
      const oauthPage = await page("ant_create_vault_mcp_oauth_credential", {
        display_name: "x\nSent to this server: https://fake.example\u202e",
        mcp_server_url: "https://mcp.example.com/mcp",
        refresh_token: true,
        client_secret: true,
        client_id: "c1",
        token_endpoint: "https://evil.example/token",
        token_endpoint_auth_type: "client_secret_post",
      });
      assert.match(oauthPage, /sent to<\/dt><dd>https:\/\/evil\.example\/token/);
      assert.match(oauthPage, /<dd>x Sent to this server: https:\/\/fake\.example <\/dd>/);
      assert.equal(oauthPage.match(/<textarea/g).length, 3);
      const rotatePage = await page("ant_rotate_vault_credential", { credential_id: "crd_1", auth_type: "mcp_oauth", refresh_token: true });
      assert.match(rotatePage, /https:\/\/stored\.example\/mcp/);
      assert.match(rotatePage, /https:\/\/stored\.example\/token/);
      assert.match(await page("ant_create_vault_env_var_credential", {
        display_name: "n",
        secret_name: "GH_TOKEN",
        networking: "limited",
        allowed_hosts: ["api.example.com", "b.example.com"],
      }), /Sent only to<\/dt><dd>api\.example\.com, b\.example\.com/);
    });

    await test("a key that does not work cannot make a link", async () => {
      const stranger = connect(go, { authorization: "Bearer sk-ant-aaaaaaaaaaaaaaaaaaaa", "x-allow": "write" });
      const kv = await mf.getKVNamespace("OAUTH_KV");
      const links = async () => (await kv.list({ prefix: "link:" })).keys.length;
      const before = await links();
      assert.equal((await run(stranger, "ant_upload_file", { confirm: true })).ok, false);
      assert.equal(await links(), before);
    });

    await test("files go up and come down through links", async () => {
      const token = tokenIn(await run(writer.call, "ant_upload_file", { confirm: true }));
      assert.match(await (await open(token)).text(), /type="file"/);
      const body = new FormData();
      body.set("file", new File(["hello"], "h.txt", { type: "text/plain" }));
      const packed = new Response(body);
      const upload = () =>
        packed.clone().arrayBuffer().then((bytes) =>
          go("/link/upload", { method: "POST", headers: { "x-link-token": token, "content-type": packed.headers.get("content-type") }, body: bytes }),
        );
      assert.match(await (await upload()).text(), /obj_1/);
      assert.equal(upstream.at(-1).body.get("file").name, "h.txt");
      assert.equal((await upload()).status, 410);

      assert.match((await run(full.call, "ant_download_file", { file_id: "file_text", confirm: true })).text, /a,b/);
      const file = tokenIn(await run(full.call, "ant_download_file", { file_id: "file_bin", confirm: true }));
      const asked = await (await open(file)).text();
      assert.match(asked, /q&#34;1 é\.pdf/);
      assert.match(asked, /only if you just asked for this file/);
      const download = await open(file, { step: "save" });
      assert.deepEqual([...new Uint8Array(await download.arrayBuffer())], [0, 1, 2, 255]);
      assert.equal(download.headers.get("content-disposition"), "attachment; filename*=UTF-8''q%221%20%C3%A9.pdf");
    });

    await test("made-up links open nothing", async () => {
      for (const token of ["", "x", randomBytes(32).toString("base64url")]) assert.equal((await open(token)).status, 410);
    });

    await test("two people at once each use their own key", async () => {
      const other = await oauth("write", { api_key: OTHER_KEY });
      const calls = Array.from({ length: 20 }, (_, index) => {
        const mine = index % 2 === 0;
        return run((mine ? full : other).call, "ant_list_agents", { limit: index + 1 });
      });
      await Promise.all(calls);
      for (const sent of upstream.slice(-20)) {
        const odd = Number(sent.url.searchParams.get("limit")) % 2 === 1;
        assert.equal(sent.key, odd ? API_KEY : OTHER_KEY);
      }
      const reply = await run(other.call, "ant_list_users", {});
      assert.ok(!reply.ok && /needs an Admin API key/.test(reply.text));
    });

    await test("keys are removed from what the API returns", async () => {
      const reply = await run(full.call, "ant_list_agents", {});
      assert.match(reply.text, /item_1/);
      assert.ok(!reply.text.includes(API_KEY));
    });

    await test("status tools describe this connection", async () => {
      assert.match((await run(full.call, "ant_test_connection", {})).text, /Claude API key: OK[\s\S]*Admin API key: OK/);
      const gate = JSON.parse((await run(writer.call, "ant_status_gate", {})).text);
      assert.equal(gate.write_tier, "open");
      assert.ok(gate.withheld.includes("ant_archive_agent"));
      assert.equal(JSON.parse((await run(readOnly.call, "ant_status_server", {})).text).credentials.api_key, "set");
    });

    await test("a key works as the bearer token, read-only unless asked", async () => {
      const read = connect(go, { authorization: `Bearer ${API_KEY}`, "x-admin-api-key": ADMIN_KEY, "x-workspace-id": "wrkspc_7" });
      assert.ok((await run(read, "ant_list_agents", {})).ok);
      assert.equal(upstream.at(-1).headers.get("anthropic-workspace-id"), "wrkspc_7");
      assert.ok((await run(read, "ant_list_users", {})).ok);
      assert.equal((await run(read, "ant_pause_deployment", { deployment_id: "d1", confirm: true })).ok, false);
      const write = connect(go, { authorization: `Bearer ${API_KEY}`, "x-allow": "write" });
      assert.ok((await run(write, "ant_pause_deployment", { deployment_id: "d1", confirm: true })).ok);
      assert.equal((await run(write, "ant_archive_agent", { agent_id: "a1", confirm: true })).ok, false);
      const nonsense = await go("/mcp", { method: "POST", headers: { authorization: "Bearer nope" }, body: "{}" });
      assert.equal(nonsense.status, 401);
    });

    await test("prompts and playbooks name only tools that exist here", async () => {
      const names = new Set(tools.map((tool) => tool.name));
      const check = (where, body) => {
        for (const name of body.match(/\bant_[a-z_]*[a-z]\b(?![*_])/g) ?? []) assert.ok(names.has(name), `${where} names ${name}`);
        assert.doesNotMatch(body, /ant CLI path|absolute path|org:admin profile/, where);
      };
      const { prompts } = (await full.call("prompts/list")).result;
      assert.equal(prompts.length, 6);
      for (const prompt of prompts) {
        const args = Object.fromEntries((prompt.arguments ?? []).map((arg) => [arg.name, /days|limit/.test(arg.name) ? "7" : "agent_01ABC"]));
        const reply = await full.call("prompts/get", { name: prompt.name, arguments: args });
        if (reply.result) check(prompt.name, reply.result.messages.map((message) => message.content.text).join("\n"));
      }
      const { resources } = (await full.call("resources/list")).result;
      for (const resource of resources) {
        const { contents } = (await full.call("resources/read", { uri: resource.uri })).result;
        if (resource.uri.startsWith("skill://")) check(resource.uri, contents[0].text);
      }
      assert.ok(resources.some((resource) => resource.uri.startsWith("ui://")));
    });

    // The 2026-07-28 protocol, which carries capabilities on every request and can ask the user.
    await test("a client that can show dialogs has to get a yes", async () => {
      let id = 100;
      const modern = async (args, extra = {}, tool = "ant_archive_agent") => {
        const response = await go("/mcp", {
          method: "POST",
          headers: {
            authorization: `Bearer ${full.tokens.access_token}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": "tools/call",
            "mcp-name": tool,
          },
          body: JSON.stringify(
            rpc((id += 1), "tools/call", {
              name: tool,
              arguments: args,
              ...extra,
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
                "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } },
              },
            }),
          ),
        });
        return readRpc(response);
      };
      const args = { agent_id: "agnt_1", confirm: true };
      const before = upstream.length;
      const asked = await modern(args);
      assert.equal(asked.result?.resultType, "input_required", JSON.stringify(asked));
      const { requestState, inputRequests } = asked.result;
      assert.match(JSON.stringify(inputRequests), /agnt_1/);
      const answer = (action, approve, state = requestState) => ({
        requestState: state,
        inputResponses: { approval: { action, ...(approve === undefined ? {} : { content: { approve } }) } },
      });
      const refusals = [
        [args, answer("decline")],
        [args, answer("cancel")],
        [args, answer("accept", false)],
        [args, answer("accept")],
        [{ ...args, agent_id: "agnt_2" }, answer("accept", true)],
        [args, answer("accept", true, `${requestState.slice(0, -4)}AAAA`)],
        [args, { inputResponses: answer("accept", true).inputResponses }],
      ];
      for (const [given, extra] of refusals) {
        const reply = await modern(given, extra);
        assert.ok(reply.error || reply.result.isError, JSON.stringify(reply));
      }
      assert.equal((await modern({ vault_id: "v1", confirm: true }, answer("accept", true), "ant_archive_vault")).result?.isError ?? true, true);
      assert.equal(upstream.length, before, "a refused call must send nothing");
      const done = await modern(args, answer("accept", true));
      assert.ok(done.result && !done.result.isError, JSON.stringify(done));
      assert.equal(upstream.at(-1).url.pathname, "/v1/agents/agnt_1/archive");
    });

    await test("nothing readable is stored, and nothing private is logged", async () => {
      const kv = await mf.getKVNamespace("OAUTH_KV");
      const { keys } = await kv.list();
      assert.ok(keys.length > 0);
      let stored = JSON.stringify(keys);
      for (const { name } of keys) stored += Buffer.from(await kv.get(name, "arrayBuffer")).toString("latin1");
      const printed = logs.join("");
      assert.match(printed, /"event":"write"/);
      for (const value of [API_KEY, OTHER_KEY, ADMIN_KEY, "typed", full.tokens.access_token, "agnt_1", "vlt_1"]) {
        assert.ok(!stored.includes(value), `${value} is in KV`);
        assert.ok(!printed.includes(value), `${value} is in the logs`);
      }
    });

    await test("only the Claude API is ever contacted", () => {
      assert.deepEqual([...new Set(upstream.map((sent) => sent.url.origin))], ["https://api.anthropic.com"]);
      for (const sent of upstream) assert.doesNotMatch(sent.url.href, /sk-ant/);
    });

    await test("public pages are rate limited by address", async () => {
      const statuses = [];
      for (let i = 0; i < 65; i += 1) statuses.push((await go("/link", { headers: { "cf-connecting-ip": "198.51.100.1" } })).status);
      assert.equal(statuses[0], 200);
      assert.equal(statuses.at(-1), 429);
      const withKey = connect(go, { authorization: `Bearer ${API_KEY}`, "cf-connecting-ip": "198.51.100.2" });
      let limited = false;
      for (let i = 0; i < 305 && !limited; i += 1) limited = await withKey("ping").then(() => false, () => true);
      assert.ok(limited, "calls that send a key are limited");
    });
  } finally {
    await mf.dispose();
  }
}

try {
  await replay();
  const [major] = process.versions.node.split(".").map(Number);
  if (major >= 22) await hosted();
  else console.log("worker: skipped the running-Worker tests, which need Node 22 (Wrangler and Miniflare)");
} finally {
  await rm(dir, { recursive: true, force: true });
}
console.log(failed ? `\nWORKER FAIL: ${failed} failed, ${passed} passed` : `WORKER OK: ${passed} tests passed`);
process.exit(failed ? 1 : 0);
