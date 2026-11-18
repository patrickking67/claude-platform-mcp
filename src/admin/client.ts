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

import { invalidateOrgAdminToken, orgAdminToken } from "../ant.js";
import { ADMIN_API_BASE, ANTHROPIC_VERSION, MAX_OUTPUT_CHARS, config } from "../config.js";
import { redact, redactError } from "../redact.js";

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

const ADMIN_KEY_MISSING =
  "This tool needs an Admin API key, which is not configured.\n\n" +
  "To enable it: open this bundle's settings and paste an Admin API key (created in the Claude Console " +
  "under Organization settings; it starts with sk-ant-admin). The key is stored in the OS keychain, is used " +
  "only by the Admin API tools in this bundle, and is never passed to the ant CLI.\n\n" +
  "Note that the Admin API is unavailable for individual accounts, and most of it is unavailable on " +
  "Claude Platform on AWS.";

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
}

function truncate(text: string, hint: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n\n[output truncated: ${text.length} characters total. ${hint}]`;
}

async function authHeaders(credential: Credential): Promise<Record<string, string> | { unavailable: string }> {
  if (credential === "ADMIN_KEY") {
    if (!config.adminApiKey) return { unavailable: ADMIN_KEY_MISSING };
    return { "x-api-key": config.adminApiKey };
  }
  // Throws with its own remediation text when no profile is configured or the
  // profile cannot mint a token.
  const token = await orgAdminToken();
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
export async function adminRequest(request: AdminRequest): Promise<{ ok: boolean; text: string }> {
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
  const url = `${ADMIN_API_BASE}${request.path}${search ? `?${search}` : ""}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);

  try {
    const response = await fetchImpl(url, {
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

    const raw = await response.text();
    const body = truncate(redact(raw), "Narrow the date range, reduce group_by, or lower limit.");

    if (!response.ok) {
      // A stale interactive token is the single most likely 401 here. Drop it so
      // the next call re-mints rather than replaying a dead token.
      if (response.status === 401 && request.credential === "ORG_ADMIN") invalidateOrgAdminToken();

      const hint = explain(response.status, request.credential);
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
    return { ok: false, text: `Request to ${request.path} failed: ${redactError(error)}` };
  } finally {
    clearTimeout(timer);
  }
}

function explain(status: number, credential: Credential): string {
  if (status === 401) {
    return credential === "ORG_ADMIN"
      ? " The org:admin token was rejected. Interactive tokens are short-lived; re-run `ant auth login --profile <name> --scope \"org:admin\"`."
      : " The Admin API key was rejected. Confirm it starts with sk-ant-admin and has not been revoked.";
  }
  if (status === 403) {
    return credential === "ORG_ADMIN"
      ? " The token lacks the org:admin scope, or the operation is Console-only. OAuth callers cannot create or modify rules whose oauth_scope is anything other than workspace:developer or workspace:inference."
      : " Admin API keys are not accepted on service-account, federation-issuer, or federation-rule endpoints — those require an org:admin OAuth token. Otherwise the key's role may be insufficient.";
  }
  if (status === 404) {
    return " Either the resource does not exist, or this endpoint is unavailable on your platform — most of the Admin API is not available on Claude Platform on AWS.";
  }
  return "";
}
