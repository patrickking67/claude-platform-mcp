/**
 * HTTPS client for the endpoints the `ant` CLI does not wrap.
 *
 * As of ant 1.21.0 the CLI has no subcommand for the Admin API, the Compliance
 * API, or the federation resources, so these tools are the only ones in this
 * server that do not shell out. They talk to the API directly and must therefore
 * carry the credential handling that `ant.ts` normally owns.
 *
 * Two credentials, and they are not interchangeable:
 *
 *   ADMIN_KEY — `x-api-key: sk-ant-admin…`. Covers organization members, invites,
 *               workspaces, workspace members, API keys, usage, cost, rate limits,
 *               and the compliance activity feed.
 *   ORG_ADMIN — `authorization: Bearer …`, minted from a local `ant` profile.
 *               Required for service accounts, federation issuers, and federation
 *               rules: those endpoints reject Admin API keys for reads as well as
 *               writes, so there is no fallback to try.
 *
 * Neither credential is ever placed in a URL, in a log line, or in a tool result.
 */

import { ANTHROPIC_VERSION, MAX_OUTPUT_CHARS, adminApiBase, config } from "../config.js";
import { redact, redactError } from "../redact.js";
import { runtime } from "../runtime.js";

export type Credential = "ADMIN_KEY" | "ORG_ADMIN";

/**
 * Indirection for tests.
 *
 * The seam is here, at the fetch call, rather than at the base URL. Redirecting
 * where requests go is exactly the capability `--base-url` is blocked for inside
 * `ant_run_command`; reopening it so a test can point at a local server would undo that.
 * Swapping the function instead leaves the credential path untouched.
 */
type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

let fetchImpl: FetchLike = (url, init) => fetch(url, init);

/** Test hook. Returns a restore function. */
export function setFetchImpl(next: FetchLike): () => void {
  const previous = fetchImpl;
  fetchImpl = next;
  return () => {
    fetchImpl = previous;
  };
}

/** Every request to the API goes through here, so one seam covers them all. */
export const apiFetch: FetchLike = (url, init) => fetchImpl(url, init);

/** Query values. Arrays repeat the key with a `[]` suffix, matching the API. */
export type Query = Record<string, string | number | boolean | readonly string[] | undefined>;

export function buildQuery(query: Query): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) params.append(`${key}[]`, item);
      continue;
    }
    params.set(key, String(value));
  }
  return params;
}

export interface AdminRequest {
  method: "GET" | "POST" | "DELETE";
  /** Path beginning with a slash, e.g. "/v1/organizations/users". */
  path: string;
  query?: Query;
  body?: unknown;
  credential: Credential;
  /** Extra beta flags for the `anthropic-beta` header. */
  betas?: readonly string[];
  /**
   * Analytics rows carry every dimension in `group`, null unless grouped. Drop
   * the null keys so a row shows only what was asked for.
   */
  dropNullGroupKeys?: boolean;
}

/** Remove null-valued keys from each row's `group` object. Leaves anything unparseable untouched. */
export function dropNullGroups(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { data?: unknown };
    if (!Array.isArray(parsed.data)) return raw;
    for (const row of parsed.data) {
      if (row && typeof row === "object" && "group" in row) {
        const group = (row as { group: unknown }).group;
        if (group && typeof group === "object") {
          for (const [k, v] of Object.entries(group)) if (v === null) delete (group as Record<string, unknown>)[k];
        }
      }
    }
    return JSON.stringify(parsed);
  } catch {
    return raw;
  }
}

function truncate(text: string, hint: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n\n[output truncated: ${text.length} characters total. ${hint}]`;
}

async function authHeaders(credential: Credential): Promise<Record<string, string> | { unavailable: string }> {
  if (credential === "ADMIN_KEY") {
    if (!config.adminApiKey) return { unavailable: runtime().text.adminKeyMissing };
    return { "x-api-key": config.adminApiKey };
  }
  // Throws with its own remediation text when no profile is configured or the
  // profile cannot mint a token.
  const token = await runtime().orgAdminToken();
  return { authorization: `Bearer ${token}` };
}

/**
 * Perform one request and return already-redacted text.
 *
 * Errors come back as prose rather than thrown, so a misconfiguration explains
 * itself to the model instead of surfacing as a transport fault. The request URL
 * is safe to echo — it carries no credential, and no tool here puts user data in
 * a query string beyond IDs the caller already supplied.
 */
/** Why a request never got an answer. `fetch` itself only says "fetch failed"; the codes are on its cause. */
function connectionFailure(error: unknown): string {
  const cause = (error as { cause?: { code?: unknown; errors?: { code?: unknown }[] } } | null)?.cause;
  const codes = [cause?.code, ...(Array.isArray(cause?.errors) ? cause.errors.map((each) => each?.code) : [])];
  const known = [...new Set(codes.filter((code): code is string => typeof code === "string" && /^[A-Z0-9_]+$/.test(code)))];
  return `${redactError(error)}${known.length ? ` (${known.join(", ")})` : ""}`;
}

/** Fetch and read the body. A read is tried twice, because a dropped connection is common and repeating it is harmless. */
async function send(url: string, init: RequestInit): Promise<{ response: Response; raw: string }> {
  const attempt = async () => {
    const response = await apiFetch(url, init);
    return { response, raw: await response.text() };
  };
  try {
    return await attempt();
  } catch (error) {
    // A change is never repeated: it may have been applied before the connection dropped.
    if (init.method !== "GET" || init.signal?.aborted) throw error;
    return attempt();
  }
}

export async function adminRequest(request: AdminRequest): Promise<{ ok: boolean; text: string }> {
  // IDs are percent-encoded into the path, but encoding leaves dots alone and a URL parser
  // resolves "." and ".." segments, which would send the call to a different endpoint.
  if (request.path.split("/").some((segment) => /^\.+$/.test(segment))) {
    return { ok: false, text: "Refused: an ID made only of dots is not valid. Nothing was sent." };
  }

  let headers: Record<string, string>;
  try {
    const resolved = await authHeaders(request.credential);
    if ("unavailable" in resolved) return { ok: false, text: resolved.unavailable };
    headers = resolved;
  } catch (error) {
    return { ok: false, text: redactError(error) };
  }

  const params = buildQuery(request.query ?? {});
  const search = params.toString();
  const url = `${adminApiBase()}${request.path}${search ? `?${search}` : ""}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);

  try {
    const { response, raw: received } = await send(url, {
      method: request.method,
      headers: {
        ...headers,
        "anthropic-version": ANTHROPIC_VERSION,
        accept: "application/json",
        ...(request.betas?.length ? { "anthropic-beta": request.betas.join(",") } : {}),
        ...(request.body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
      signal: controller.signal,
    });

    let raw = received;
    if (response.ok && request.dropNullGroupKeys) raw = dropNullGroups(raw);
    const body = truncate(redact(raw), "Narrow the date range, reduce group_by, or lower limit.");

    if (!response.ok) {
      // A stale interactive token is the single most likely 401 here. Drop it so
      // the next call re-mints rather than replaying a dead token.
      if (response.status === 401 && request.credential === "ORG_ADMIN") runtime().invalidateOrgAdminToken();

      const hint = explain(response.status, request.credential, raw);
      return { ok: false, text: `HTTP ${response.status} from ${request.method} ${request.path}.${hint}\n\n${body}` };
    }
    return { ok: true, text: body || "(empty response)" };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return {
        ok: false,
        text: `Request to ${request.path} timed out after ${Math.round(config.timeoutMs / 1000)}s.`,
      };
    }
    const next =
      request.method === "GET"
        ? "It was tried twice. Check the network connection, VPN or proxy on the machine running this server, then call again."
        : "The change was not repeated, because it may have been applied. Read the current state before trying again.";
    return { ok: false, text: `Request to ${request.path} got no answer: ${connectionFailure(error)}.\n\nNext step: ${next}` };
  } finally {
    clearTimeout(timer);
  }
}

function explain(status: number, credential: Credential, body = ""): string {
  const scopes = /Missing required scopes[^"]*Needed one of: \[([^\]]*)\]/.exec(body);
  if (status === 403 && scopes) {
    const needed = (scopes[1] ?? "").replace(/'/g, "");
    if (/compliance_activities/.test(needed)) {
      return (
        " This key cannot read the Activity Feed. Enable the Compliance API for the organization, then create a NEW Admin API key: " +
        "keys created before it was enabled do not gain access. Retrying with this key will not help."
      );
    }
    if (/rbac|members/.test(needed)) {
      return (
        ` This endpoint needs ${needed}. Groups and custom roles are Claude Enterprise features, so a Claude Console Admin API key ` +
        "is expected to get this 403. Nothing is wrong with the key; skip this tool for a Console organization."
      );
    }
    return ` The credential lacks the scope this endpoint needs (${needed}).`;
  }
  if (status === 401) {
    return credential === "ORG_ADMIN"
      ? " The org:admin token was rejected. Interactive tokens are short-lived; re-run `ant auth login --profile <name> --scope \"org:admin\"`."
      : " The Admin API key was rejected. Confirm it starts with sk-ant-admin and has not been revoked or expired.";
  }
  if (status === 403) {
    return credential === "ORG_ADMIN"
      ? " The token lacks the org:admin scope, or the operation is Console-only. OAuth callers cannot create or modify rules whose oauth_scope is anything other than workspace:developer or workspace:inference."
      : " The Admin API key is not allowed to do this. Service-account and federation endpoints accept only an org:admin OAuth token; anything else usually means the endpoint is not available to this organization type.";
  }
  if (status === 404) {
    return config.baseUrl
      ? " Either the resource does not exist, or this endpoint is unavailable on Claude Platform on AWS, where most of the Admin API is absent."
      : " The resource does not exist, or the ID belongs to another organization. Check the ID with the matching list tool.";
  }
  if (status === 410) {
    return " The pagination cursor expired because the data refreshed. Call again without page to restart from the first page.";
  }
  if (status === 429) {
    return " Rate limited. Wait a minute and retry, or narrow the request.";
  }
  return "";
}
