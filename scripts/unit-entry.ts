/**
 * Unit assertions for logic the stdio smoke test cannot reach.
 *
 * `scripts/smoke.mjs` drives the built server over stdio and asserts argv
 * encoding through the fake `ant` in `stub-ant.mjs`. That covers every tool that
 * shells out, and none of the tools that talk HTTPS: those never spawn a process,
 * so the stub sees nothing. Worse, when no credential is configured they return
 * their setup message before a request is ever built, so query encoding is not
 * observable over the wire either.
 *
 * This entry imports the pure functions directly and asserts them in-process.
 * Bundled by `scripts/unit.mjs` so esbuild resolves the `.js` specifiers the same
 * way the real build does.
 */

/**
 * `config` is resolved once at module load, so a single process cannot test both
 * "no credential configured" and "credential configured". The phase is chosen by
 * the runner before this module's imports run; see scripts/unit.mjs.
 */
const PHASE = process.env.ANT_MCPB_UNIT_PHASE ?? "unconfigured";

import { buildQuery, setFetchImpl, adminRequest } from "../src/admin/client.js";

let failures = 0;

function check(label: string, condition: boolean, detail?: string): void {
  if (condition) {
    console.log(`  ok   ${label}`);
    return;
  }
  failures += 1;
  console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ""}`);
}

console.log(`  phase: ${PHASE}`);

// ── Query encoding ───────────────────────────────────────────────────────────
// The Admin API takes repeated `key[]` parameters for arrays. Getting this wrong
// is silent: the API ignores an unrecognised parameter and returns ungrouped
// numbers that look plausible.
if (PHASE === "unconfigured") {
  const q = buildQuery({
    starting_at: "2026-07-01T00:00:00Z",
    group_by: ["model", "workspace_id"],
    models: ["claude-opus-5"],
    limit: 7,
    ending_at: undefined,
  }).toString();

  check("array params repeat with a [] suffix", q.includes("group_by%5B%5D=model") && q.includes("group_by%5B%5D=workspace_id"), q);
  check("scalar params have no [] suffix", q.includes("limit=7") && !q.includes("limit%5B%5D"), q);
  check("undefined params are omitted entirely", !q.includes("ending_at"), q);
  check("single-element arrays still use []", q.includes("models%5B%5D=claude-opus-5"), q);
}

if (PHASE === "unconfigured") {
  const q = buildQuery({ include_archived: false, page: undefined }).toString();
  check("false is sent, not dropped as falsy", q === "include_archived=false", q);
}

// ── Credential gating ────────────────────────────────────────────────────────
// No admin key is configured in this test process, so the ADMIN_KEY path must
// refuse before issuing a request. A regression here would send an unauthenticated
// request to the real API.
if (PHASE === "unconfigured") {
  let called = false;
  const restore = setFetchImpl(async () => {
    called = true;
    return new Response("{}", { status: 200 });
  });

  const result = await adminRequest({
    method: "GET",
    path: "/v1/organizations/users",
    credential: "ADMIN_KEY",
  });

  restore();
  check("missing admin key issues no HTTP request", !called);
  check("missing admin key reports not-ok", result.ok === false);
  check("missing admin key explains the fix", /Admin API key/i.test(result.text), result.text.slice(0, 120));
}

if (PHASE === "unconfigured") {
  let called = false;
  const restore = setFetchImpl(async () => {
    called = true;
    return new Response("{}", { status: 200 });
  });

  // No org:admin profile is configured either, so this must fail closed rather
  // than fall back to the admin key — these endpoints reject admin keys outright.
  const result = await adminRequest({
    method: "GET",
    path: "/v1/organizations/federation_rules",
    credential: "ORG_ADMIN",
  });

  restore();
  check("missing org:admin profile issues no HTTP request", !called);
  check("missing org:admin profile reports not-ok", result.ok === false);
  check("missing org:admin profile names the scope", /org:admin/.test(result.text), result.text.slice(0, 120));
}

// ── Configured phase: a real request is built and a stubbed response handled ──
if (PHASE === "configured") {
  const { config } = await import("../src/config.js");
  check("phase precondition: admin key resolved from env", Boolean(config.adminApiKey));

  // The credential must travel in a header, never in the URL.
  {
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    const restore = setFetchImpl(async (url, init) => {
      seenUrl = url;
      seenHeaders = (init.headers ?? {}) as Record<string, string>;
      return new Response("{}", { status: 200 });
    });
    await adminRequest({
      method: "GET",
      path: "/v1/organizations/usage_report/messages",
      credential: "ADMIN_KEY",
      query: { starting_at: "2026-07-01T00:00:00Z", group_by: ["model"] },
    });
    restore();

    check("the admin key never appears in the URL", !seenUrl.includes(config.adminApiKey), seenUrl);
    check("the admin key travels as the x-api-key header", seenHeaders["x-api-key"] === config.adminApiKey);
    check("array query params reach the wire with []", seenUrl.includes("group_by%5B%5D=model"), seenUrl);
    check("the anthropic-version header is always sent", Boolean(seenHeaders["anthropic-version"]));
  }

  // Everything returned must pass through redact(). A credential-shaped string in
  // a response body is the case that matters: the body is not ours to trust.
  {
    const restore = setFetchImpl(
      async () => new Response(JSON.stringify({ leaked: "sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA" }), { status: 200 }),
    );
    const result = await adminRequest({ method: "GET", path: "/v1/organizations/me", credential: "ADMIN_KEY" });
    restore();
    check(
      "credential-shaped strings in a response body are redacted",
      !result.text.includes("sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA"),
      result.text.slice(0, 160),
    );
  }

  // A 403 on a federation path is the single most confusing failure here, because
  // the key is valid and the endpoint simply does not accept that credential type.
  {
    const restore = setFetchImpl(async () => new Response('{"error":"forbidden"}', { status: 403 }));
    const result = await adminRequest({
      method: "GET",
      path: "/v1/organizations/service_accounts",
      credential: "ADMIN_KEY",
    });
    restore();
    check("403 explains that admin keys are rejected on federation endpoints", /org:admin/.test(result.text), result.text.slice(0, 200));
    check("403 reports not-ok", result.ok === false);
  }

  // A 404 must not be reported as "does not exist" when the real cause may be
  // that the endpoint is absent on this platform.
  {
    const restore = setFetchImpl(async () => new Response("{}", { status: 404 }));
    const result = await adminRequest({ method: "GET", path: "/v1/organizations/invites", credential: "ADMIN_KEY" });
    restore();
    check("404 mentions the Claude Platform on AWS possibility", /Claude Platform on AWS/.test(result.text), result.text.slice(0, 200));
  }
}

// ── Gates phase: every tool, in-process, with the network and the CLI stubbed ──
// The stdio smoke test proves the CLI side of the gates. It cannot see the HTTPS
// tools, so this drives the real server over an in-memory transport with fetch
// replaced: nothing here can reach the platform, and the `ant` binary is the
// argv-echoing stub (which also hands out a fake org:admin token).
if (PHASE === "gates") {
  const { createServer } = await import("../src/server.js");
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");

  const requests: { method: string; url: string; headers: Record<string, string> }[] = [];
  const restore = setFetchImpl(async (url, init) => {
    requests.push({ method: String(init.method ?? "GET"), url, headers: (init.headers ?? {}) as Record<string, string> });
    return new Response("{}", { status: 200 });
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createServer();
  await server.connect(serverTransport);
  const client = new Client({ name: "unit-gates", version: "0.0.0" });
  await client.connect(clientTransport);

  type Tool = Awaited<ReturnType<typeof client.listTools>>["tools"][number];
  const { tools } = await client.listTools();

  const placeholder = (tool: Tool): Record<string, unknown> => {
    const props = (tool.inputSchema.properties ?? {}) as Record<string, { type?: string; enum?: unknown[]; minLength?: number; minimum?: number }>;
    const args: Record<string, unknown> = {};
    for (const key of tool.inputSchema.required ?? []) {
      if (key === "confirm") continue;
      const prop = props[key] ?? {};
      if (Array.isArray(prop.enum)) args[key] = prop.enum[0];
      else if (prop.type === "string") args[key] = (prop.minLength ?? 0) >= 3 ? "unit@example.com" : "x_unit";
      else if (prop.type === "number" || prop.type === "integer") args[key] = prop.minimum ?? 1;
      else if (prop.type === "boolean") args[key] = false;
      else if (prop.type === "array") args[key] = [];
      else args[key] = "x_unit";
    }
    return args;
  };
  const textOf = (result: Awaited<ReturnType<typeof client.callTool>>): string =>
    (result.content as { type: string; text?: string }[])[0]?.text ?? "";

  const writes = tools.filter((tool) => tool.annotations?.readOnlyHint !== true);
  const reads = tools.filter((tool) => tool.annotations?.readOnlyHint === true);
  check("gates precondition: write and read tools are both present", writes.length > 50 && reads.length > 50);

  // Every write tool refuses confirm: false before anything leaves the process.
  let refused = 0;
  for (const tool of writes) {
    const result = await client.callTool({ name: tool.name, arguments: { ...placeholder(tool), confirm: false } });
    if (result.isError === true && textOf(result).includes("requires confirm=true")) refused += 1;
    else check(`${tool.name} refuses confirm: false`, false, textOf(result).slice(0, 200));
  }
  check(`all ${writes.length} write tools refuse confirm: false`, refused === writes.length);
  check("a refused write issues no HTTP request", requests.length === 0, JSON.stringify(requests.slice(0, 3)));

  // Leaving confirm out is a schema error, not a silent default to "go".
  {
    const result = await client.callTool({ name: "users_remove", arguments: { user_id: "x_unit" } });
    check("omitting confirm is refused", result.isError === true);
    check("omitting confirm issues no HTTP request", requests.length === 0);
  }

  // Every read tool reaching the API does so with GET, under both credentials.
  for (const tool of reads) {
    await client.callTool({ name: tool.name, arguments: placeholder(tool) });
  }
  const nonGet = requests.filter((request) => request.method !== "GET");
  check("read-only tools only issue GET requests", nonGet.length === 0, JSON.stringify(nonGet.slice(0, 3)));
  check(`read sweep is not vacuous (${requests.length} GET requests)`, requests.length >= 25);
  check(
    "org:admin reads carry the bearer token in a header",
    requests.some((request) => request.url.includes("/federation_rules") && request.headers.authorization === "Bearer stub-org-admin-token-not-real"),
  );
  check("no token or key ever appears in a URL", !requests.some((request) => /stub-org-admin-token|sk-ant-/.test(request.url)));

  // Positive control: with confirm: true the same gate lets a write through.
  {
    requests.length = 0;
    await client.callTool({ name: "users_remove", arguments: { user_id: "x_unit", confirm: true } });
    check(
      "users_remove with confirm: true sends exactly one DELETE",
      requests.length === 1 && requests[0]?.method === "DELETE" && requests[0].url.endsWith("/v1/organizations/users/x_unit"),
      JSON.stringify(requests),
    );
  }

  restore();
  await client.close();
  await server.close();
}

if (failures > 0) {
  console.error(`\nUNIT FAIL: ${failures} assertion(s) failed`);
  process.exit(1);
}
console.log("\nunit PASS");
