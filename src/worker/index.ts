/**
 * The hosted server: an OAuth authorization server and an MCP endpoint in one
 * Worker. A client that knows only the /mcp URL discovers the rest, sends the
 * user here to enter their keys once, and gets a token that opens nothing but
 * this connection.
 *
 * There are two ways to run it. On its own the Worker has no Claude key: every
 * call runs on the keys of the person who connected, and those are readable only
 * with that person's token. With ORGANIZATIONS set it holds the keys itself:
 * people sign in through Cloudflare Access and enter nothing (organizations.ts).
 */

import {
  AuthorizationError,
  CimdFetchError,
  OAuthProvider,
  type OAuthHelpers,
  type AuthRequest,
  type OAuthResourceContext,
} from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { env as globalEnv } from "cloudflare:workers";

import { installRuntime } from "../runtime.js";
import { VERSION } from "../version.js";
import { signedInUser } from "./access.js";
import { openFile, runHttp, uploadForm } from "./http.js";
import { checkAdminKey, checkApiKey } from "./keys.js";
import { closeTicket, linkIssuer, openTicket, randomToken, type Ticket } from "./links.js";
import { mayConnect, organizations } from "./organizations.js";
import {
  consentPage,
  downloadPage,
  html,
  linkPage,
  message,
  organizationsPage,
  page,
  secretsPage,
  uploadPage,
  type ConsentDetails,
  type Fact,
} from "./pages.js";
import { remoteRuntime } from "./runtime.js";
import { runInScope, type Connection } from "./scope.js";
import { buildServer } from "./server.js";

installRuntime(remoteRuntime);

type WorkerEnv = Env & { OAUTH_PROVIDER: OAuthHelpers };

const SCOPES = ["read", "write", "destructive"];
const RESOURCE = `${globalEnv.PUBLIC_ORIGIN}/mcp`;

const IDLE_SECONDS = 30 * 24 * 60 * 60;

/** Largest form post accepted here. Uploads are streamed and do not count. */
const MAX_FORM_BYTES = 256 * 1024;

function log(event: string, fields: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ event, ...fields }));
}

const tooMany = (): Response =>
  new Response("Too many requests. Wait a minute.", { status: 429, headers: { "retry-after": "60" } });

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

const mcp = createMcpHandler(() => buildServer(), {
  onerror: (error) => log("mcp_error", { error: errorName(error) }),
});

// ── The MCP endpoint ─────────────────────────────────────────────────────────

/** Null when the person may use this server now. Checked on every request, so taking someone off the list ends their access. */
function refuseConnection(connection: Connection): Response | null {
  const held = organizations().length > 0;
  // A connection made in one mode does not carry over to the other.
  if (held ? connection.user && mayConnect(connection.user) : !connection.user) return null;
  log("connection_refused", { user: connection.user });
  return Response.json({ error: "access_denied", error_description: "This connection is no longer allowed here." }, { status: 403 });
}

async function serveMcp(request: Request, env: WorkerEnv, connection: Connection, scopes: readonly string[]): Promise<Response> {
  const refused = refuseConnection(connection);
  if (refused) return refused;
  const { success } = await env.CALL_LIMIT.limit({ key: connection.stateKey });
  if (!success) return tooMany();
  const allowed: Connection = {
    ...connection,
    allowWrites: connection.allowWrites && scopes.includes("write"),
    allowDestructive: connection.allowDestructive && scopes.includes("destructive"),
  };
  return runInScope(allowed, linkIssuer(env.OAUTH_KV, env.PUBLIC_ORIGIN), () => mcp.fetch(request));
}

interface Props {
  connection: Connection;
}

const apiHandler = {
  fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    // The provider only gets here with a token it issued for this server, and the props stored with it.
    const { connection } = ctx.props as Props;
    const { auth } = ctx as Partial<OAuthResourceContext<Props>>;
    return serveMcp(request, env, connection, auth?.scope ?? []);
  },
};

// ── Sign-in ──────────────────────────────────────────────────────────────────

/** Only these hosts over HTTPS, and apps on the user's own computer, may be sent an authorization or an error. */
function mayReceive(address: string, env: WorkerEnv): boolean {
  if (!URL.canParse(address)) return false;
  const { protocol, hostname } = new URL(address);
  if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(hostname)) return protocol === "http:" || protocol === "https:";
  return protocol === "https:" && env.ALLOWED_REDIRECT_HOSTS.split(",").some((allowed) => allowed.trim() === hostname);
}

async function authorize(request: Request, env: WorkerEnv): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const asked = await oauth.parseAuthRequest(request);
  const details = await oauth.describeConsent(asked);
  if (!mayReceive(asked.redirectUri, env)) {
    log("redirect_refused", { host: details.redirectHost });
    return message(
      "This app is not allowed here",
      `This server does not send access to ${details.redirectHost}. Whoever runs it can add that host to ALLOWED_REDIRECT_HOSTS.`,
      403,
    );
  }
  const formTarget = new URL(asked.redirectUri).origin;
  if (organizations().length > 0) return authorizeUser(request, oauth, { asked, details, formTarget });

  if (request.method === "GET") {
    const consent = await oauth.beginConsent(asked);
    return consentPage({ details, handle: consent.handle, formTarget, headers: consent.headers });
  }

  const form = await readForm(request);
  if (!form) return message("The form could not be read", "Go back and try again.", 400);
  const text = (name: string): string => String(form.get(name) ?? "").trim();
  const handle = text("handle");
  if (text("decision") !== "approve") {
    const denied = await oauth.denyConsent(request, handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }

  const apiKey = text("api_key");
  const adminApiKey = text("admin_api_key");
  const workspaceId = text("workspace_id");
  const ticked = form.getAll("scope").map(String);
  const [apiKeyError, adminKeyError] = await Promise.all([
    apiKey ? checkApiKey(apiKey, workspaceId) : adminApiKey ? null : "Enter at least one key.",
    adminApiKey ? checkAdminKey(adminApiKey) : null,
  ]);
  if (apiKeyError || adminKeyError) {
    log("sign_in_refused", { api_key: Boolean(apiKeyError), admin_api_key: Boolean(adminKeyError) });
    return consentPage({
      details,
      handle,
      formTarget,
      errors: { ...(apiKeyError ? { apiKey: apiKeyError } : {}), ...(adminKeyError ? { adminApiKey: adminKeyError } : {}) },
      previous: { workspaceId, write: ticked.includes("write"), destructive: ticked.includes("destructive") },
    });
  }

  const scope = grantedScopes(ticked);
  return finish(oauth, request, handle, scope, {
    apiKey,
    adminApiKey,
    workspaceId,
    allowWrites: scope.includes("write"),
    allowDestructive: scope.includes("destructive"),
    stateKey: randomToken(),
  });
}

/** The scopes to grant. A permanent change is still a change: ticking the second box alone means both. */
function grantedScopes(ticked: readonly string[]): string[] {
  const destructive = ticked.includes("destructive");
  const write = destructive || ticked.includes("write");
  return SCOPES.filter((name) => name === "read" || (name === "write" ? write : destructive));
}

/** Sign-in where this Worker holds the keys: Access says who it is, and they choose what to connect. */
async function authorizeUser(
  request: Request,
  oauth: OAuthHelpers,
  { asked, details, formTarget }: { asked: AuthRequest; details: ConsentDetails; formTarget: string },
): Promise<Response> {
  const user = await signedInUser(request);
  if (!user || !mayConnect(user)) {
    log("sign_in_refused", { user });
    return message(
      "You cannot connect here",
      user
        ? `${user} is not on this server's list of users. Whoever runs it can add you.`
        : "Your sign-in could not be verified. Start connecting again from your app.",
      403,
    );
  }
  const show = (handle: string, headers?: Headers, error?: string): Response =>
    organizationsPage({ details, handle, formTarget, user, organizations: organizations(), headers, error });
  if (request.method === "GET") {
    const consent = await oauth.beginConsent(asked);
    return show(consent.handle, consent.headers);
  }

  const form = await readForm(request);
  if (!form) return message("The form could not be read", "Go back and try again.", 400);
  const handle = String(form.get("handle") ?? "");
  if (form.get("decision") !== "approve") {
    const denied = await oauth.denyConsent(request, handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }
  const picked = form.getAll("organization").map(String);
  const connected = organizations().map(({ id }) => id).filter((id) => picked.includes(id));
  if (connected.length === 0) return show(handle, undefined, "Choose at least one organization.");

  const scope = grantedScopes(form.getAll("scope").map(String));
  return finish(oauth, request, handle, scope, {
    // Which organizations, never their keys: those are read when a call needs them.
    apiKey: "",
    adminApiKey: "",
    workspaceId: "",
    allowWrites: scope.includes("write"),
    allowDestructive: scope.includes("destructive"),
    stateKey: randomToken(),
    user,
    organizations: connected,
  });
}

/** Record the approval and send the browser back to the app. */
async function finish(oauth: OAuthHelpers, request: Request, handle: string, scope: string[], connection: Connection): Promise<Response> {
  const approved = await oauth.approveConsent(request, handle, { scope });
  const { redirectTo } = await oauth.completeAuthorization({
    request: approved.request,
    // One ID per connection, not per key or person: signing in ends the earlier grants of the same user and
    // app, so colleagues who share a key, or one person's laptop and phone, would disconnect each other.
    userId: crypto.randomUUID(),
    metadata: {},
    scope: approved.request.scope,
    props: { connection } satisfies Props,
  });
  log("connected", {
    scope,
    user: connection.user,
    organizations: connection.organizations,
    ...(connection.user ? {} : { api_key: Boolean(connection.apiKey), admin_api_key: Boolean(connection.adminApiKey) }),
  });
  approved.headers.set("location", redirectTo);
  return new Response(null, { status: 302, headers: approved.headers });
}

async function readForm(request: Request): Promise<FormData | null> {
  const length = Number(request.headers.get("content-length") ?? NaN);
  return length <= MAX_FORM_BYTES ? request.formData().catch(() => null) : null;
}

// ── One-time links ───────────────────────────────────────────────────────────

const EXPIRED = "This link has expired or was already used. Ask for a new one in your conversation.";

/** The organization a link acts in, by name. The model picked it, and the person on the page is the one who can tell it is wrong. */
const organizationName = ({ connection }: Ticket): string | undefined =>
  organizations().find(({ id }) => id === connection.organization)?.name;

/** Who and where, for the log line of a change that a link finishes. */
const attribution = ({ connection: { user, organization } }: Ticket) => ({ user, organization });

const inTicketScope = <T>(ticket: Ticket, work: () => T): T =>
  runInScope(ticket.connection, () => Promise.reject(new Error("Links cannot create links.")), work);

interface CredentialAuth {
  mcp_server_url?: unknown;
  secret_name?: unknown;
  networking?: { type?: unknown; allowed_hosts?: unknown };
  refresh?: { token_endpoint?: unknown; client_id?: unknown };
}

/**
 * Where the secret will be kept and, above all, where it will be sent. The model
 * chose these values, and the person typing the secret is the only one who can
 * tell a wrong address from the right one.
 */
async function describeTarget(ticket: Extract<Ticket, { kind: "secrets" }>): Promise<Fact[] | null> {
  const value = (flag: string): string | undefined => {
    const at = ticket.args.indexOf(flag);
    return at === -1 ? undefined : ticket.args[at + 1];
  };
  const sent = JSON.parse(value("--auth") ?? "{}") as CredentialAuth;
  let stored: { display_name?: unknown; auth?: CredentialAuth } = {};
  const vaultId = value("--vault-id");
  const credentialId = value("--credential-id");
  if (vaultId && credentialId) {
    // A change names only an ID, so look up what that credential is for.
    const found = await inTicketScope(ticket, () =>
      runHttp({
        subcommand: ["beta:vaults:credentials", "retrieve"],
        args: ["--vault-id", vaultId, "--credential-id", credentialId],
        ...(ticket.workspaceId ? { workspaceId: ticket.workspaceId } : {}),
      }),
    );
    if (!found.ok) return null;
    stored = JSON.parse(found.text) as typeof stored;
  }
  const auth = { ...stored.auth, ...sent };
  const networking = sent.networking ?? stored.auth?.networking;
  const refresh = { ...stored.auth?.refresh, ...sent.refresh };
  const hosts = Array.isArray(networking?.allowed_hosts) ? networking.allowed_hosts.join(", ") : undefined;
  const facts: (readonly [string, unknown])[] = [
    ["Organization", organizationName(ticket)],
    ["Sent to this server", auth.mcp_server_url],
    ["Refresh token and client secret are sent to", refresh.token_endpoint],
    ["Sent only to", networking?.type === "unrestricted" ? "any address the agent contacts" : hosts],
    ["Variable name", auth.secret_name],
    ["Client ID", refresh.client_id],
    ["Name", value("--display-name") ?? stored.display_name],
    ["Vault", vaultId],
    ["Credential", credentialId],
  ];
  return facts.flatMap(([label, shown]) =>
    // Control characters have no place in any of these and could hide what follows them.
    typeof shown === "string" && shown ? [[label, shown.replace(/[\p{Cc}\p{Cf}]+/gu, " ").slice(0, 500)] as const] : [],
  );
}

/** The file's name as the platform has it, for the page and the download. */
async function fileName(ticket: Extract<Ticket, { kind: "download" }>): Promise<string> {
  const details = await inTicketScope(ticket, () =>
    runHttp({
      subcommand: ["beta:files", "retrieve-metadata"],
      args: ["--file-id", ticket.fileId],
      ...(ticket.workspaceId ? { workspaceId: ticket.workspaceId } : {}),
    }),
  );
  const name = /"filename":\s*("(?:[^"\\]|\\.)*")/.exec(details.text)?.[1];
  return (name ? (JSON.parse(name) as string) : ticket.fileId).replace(/[\p{Cc}\p{Cf}]+/gu, " ");
}

async function followLink(request: Request, env: WorkerEnv): Promise<Response> {
  if (request.method !== "POST") return linkPage();
  const form = await readForm(request);
  const token = String(form?.get("token") ?? "");
  const ticket = form && (await openTicket(env.OAUTH_KV, token));
  if (!ticket || refuseConnection(ticket.connection)) return message("This link no longer works", EXPIRED, 410);

  if (ticket.kind === "upload") return uploadPage(token, organizationName(ticket));
  if (ticket.kind === "download") {
    const name = await fileName(ticket);
    if (form.get("step") !== "save") return downloadPage(token, name, organizationName(ticket));
    const file = await inTicketScope(ticket, () => openFile(ticket.fileId, ticket.workspaceId));
    if (!file.ok) {
      await file.body?.cancel();
      return message("The file could not be downloaded", `The Claude API answered with status ${file.status}.`, 502);
    }
    return new Response(file.body, {
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
      },
    });
  }

  const target = await describeTarget(ticket);
  if (!target) return message("This credential could not be looked up", "Nothing was changed. Ask for a new link in your conversation.", 502);
  const show = (error?: string): Response =>
    secretsPage({ token, title: ticket.title, target, fields: ticket.fields, ...(error ? { error } : {}) });
  if (form.get("step") !== "save") return show();

  const values = ticket.fields.map((_field, index) => String(form.get(`s${index}`) ?? "").replace(/\r\n/g, "\n").replace(/\n+$/, ""));
  if (values.some((value) => value === "")) return show("Fill in every field.");
  // Each marker sits inside a JSON string, so its value goes in JSON-escaped.
  const args = ticket.args.map((arg) =>
    ticket.fields.reduce((out, field, index) => out.split(field.marker).join(JSON.stringify(values[index]).slice(1, -1)), arg),
  );
  const result = await inTicketScope(ticket, () =>
    runHttp({ subcommand: ticket.subcommand, args, ...(ticket.workspaceId ? { workspaceId: ticket.workspaceId } : {}) }),
  );
  log("secret_saved", { ok: result.ok, ...attribution(ticket) });
  if (!result.ok) {
    // The API may quote what it was sent.
    const shown = values.reduce((out, value) => out.split(value).join("[REDACTED]"), result.text);
    return show(shown.slice(0, 2000));
  }
  await closeTicket(env.OAUTH_KV, token);
  const id = /"id":\s*"([\w-]+)"/.exec(result.text)?.[1];
  return page({
    title: "Saved",
    body: html`<h1>Saved</h1><p>The secret is in your vault. You can close this page and go back to your conversation.</p>${
      id && html`<p class="soft">Credential ID: <code>${id}</code></p>`
    }`,
  });
}

async function followUpload(request: Request, env: WorkerEnv): Promise<Response> {
  const plain = (text: string, status: number): Response =>
    new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  if (request.method !== "POST") return plain("Not found.", 404);
  const token = request.headers.get("x-link-token") ?? "";
  const ticket = await openTicket(env.OAUTH_KV, token);
  if (ticket?.kind !== "upload" || refuseConnection(ticket.connection)) return plain(EXPIRED, 410);
  if (!request.headers.get("content-type")?.startsWith("multipart/form-data;")) return plain("Choose a file first.", 400);
  const response = await inTicketScope(ticket, () => uploadForm(request, ticket.workspaceId));
  const body = await response.text();
  log("file_uploaded", { ok: response.ok, ...attribution(ticket) });
  if (!response.ok) return plain(`The Claude API refused the file (status ${response.status}).`, 502);
  await closeTicket(env.OAUTH_KV, token);
  const id = /"id":\s*"([\w-]+)"/.exec(body)?.[1] ?? "unknown";
  return plain(`Uploaded. The file ID is ${id}\nCopy it into your conversation.`, 200);
}

// ── Routing ──────────────────────────────────────────────────────────────────

const defaultHandler = {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const { pathname } = new URL(request.url);
    const known = request.method === "GET" || request.method === "POST";
    if (known && pathname === "/authorize") {
      try {
        return await authorize(request, env);
      } catch (error) {
        // Anyone can register an app, so an error goes back only to an address that could have had access.
        if (error instanceof AuthorizationError && error.redirectTo && mayReceive(error.redirectTo, env)) {
          return Response.redirect(error.redirectTo, 302);
        }
        if (error instanceof AuthorizationError) return message("This sign-in cannot continue", error.description, 400);
        if (error instanceof CimdFetchError) return message("This sign-in cannot continue", "The app could not be verified.", 400);
        throw error;
      }
    }
    if (known && pathname === "/link") return followLink(request, env);
    if (pathname === "/link/upload") return followUpload(request, env);
    if (request.method === "GET" && pathname === "/healthz") {
      return Response.json({ status: "ok", version: VERSION }, { headers: { "cache-control": "no-store" } });
    }
    if (request.method === "GET" && pathname === "/") {
      return page({
        title: "Claude Platform MCP server",
        body: html`<h1>Claude Platform MCP server</h1><p>Add this address as a connector in Claude:</p><p><code>${RESOURCE}</code></p>`,
      });
    }
    return new Response("Not found.", { status: 404 });
  },
};

const provider = new OAuthProvider<WorkerEnv>({
  apiRoute: "/mcp",
  apiHandler,
  defaultHandler,
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/oauth/token",
  clientRegistrationEndpoint: "/oauth/register",
  scopesSupported: SCOPES,
  // Named in the 401 so that clients ask for all of them. Not enforced: the person decides on the sign-in page,
  // and a connection with fewer is served with those tools closed.
  requiredScopes: SCOPES,
  resourceMetadata: { resource: RESOURCE, resource_name: "Claude Platform" },
  clientIdMetadataDocumentEnabled: true,
  // A connection lasts while it is used and ends, with its stored keys, after 30 idle days.
  refreshTokenTTL: IDLE_SECONDS,
  refreshTokenIdleTTL: IDLE_SECONDS,
  onError: ({ code, status }) => log("oauth_error", { code, status }),
});

/** Pages and endpoints anyone can reach without a token. */
const LIMITED = /^\/(authorize|link|link\/upload|oauth\/register)$/;

export default {
  async fetch(request, env, ctx) {
    // By address, because nobody is signed in on these yet. Tool calls are limited per connection in serveMcp.
    if (LIMITED.test(new URL(request.url).pathname)) {
      const { success } = await env.PUBLIC_LIMIT.limit({ key: request.headers.get("cf-connecting-ip") ?? "unknown" });
      if (!success) return tooMany();
    }
    try {
      return await provider.fetch(request, env as WorkerEnv, ctx);
    } catch (error) {
      // The message may quote the request, so only the error's type is logged.
      log("unhandled_error", { error: errorName(error) });
      return new Response("Something went wrong here. Try again.", { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;
