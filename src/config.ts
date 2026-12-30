/**
 * Install-time configuration, delivered as environment variables by the MCPB host.
 *
 * Names here must match `server.mcp_config.env` in manifest.json exactly. MCPB does
 * not auto-prefix anything.
 *
 * None of these values are ever logged or included in tool output. `apiKey` and
 * `adminApiKey` are additionally registered with the redactor so that any echo of
 * them by a child process is scrubbed before it reaches the transcript.
 */

import { requestScope } from "./scope.js";

function envString(name: string): string {
  const raw = process.env[name];
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  // MCPB substitutes an unfilled optional config field with an empty string or a
  // literal, unexpanded "${user_config.x}". Both mean "not configured".
  if (trimmed === "" || /^\$\{user_config\..*\}$/.test(trimmed)) return "";
  return trimmed;
}

function envBool(name: string): boolean {
  return envString(name).toLowerCase() === "true";
}

function envNumber(name: string, fallback: number, min: number, max: number): number {
  const raw = envString(name);
  if (raw === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

/** Which write tools also ask the person directly, where the client can show a dialog. */
export type ConfirmDialogs = "destructive" | "all" | "off";

function envConfirmDialogs(name: string): ConfirmDialogs {
  const raw = envString(name).toLowerCase();
  if (raw === "all" || raw === "off") return raw;
  // Unset and unrecognised both mean the default. An unknown value must not
  // read as "off": a typo would silently remove a check.
  return "destructive";
}

/**
 * Validate an install-time API base URL.
 *
 * A base URL decides where credentials are sent, so `--base-url` is refused
 * inside `ant_run_command` (see BLOCKED_RAW_FLAGS) where the value would come from the
 * model. This is the other case: an install-time setting the user typed into the
 * bundle's own configuration UI, which is the same trust level as the API key
 * sitting next to it. It is still validated rather than trusted — an https
 * origin and nothing else, so a credential cannot be smuggled out in userinfo
 * and a path cannot rewrite which endpoint is called.
 *
 * Returns "" when unset, and throws on a value that is set but malformed: a
 * silent fall back to the first-party API would send Claude Platform on AWS
 * credentials to the wrong host.
 */
function envBaseUrl(name: string): string {
  const raw = envString(name);
  if (raw === "") return "";

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} is not a valid URL. Expected an origin such as https://api.anthropic.com.`);
  }
  // https, or plain http to this machine only (a local proxy or test double):
  // credentials sent to a loopback address never leave the host.
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error(`${name} must use https. Refusing to send credentials over ${url.protocol}.`);
  }
  if (url.username || url.password) {
    throw new Error(`${name} must not contain credentials in the URL.`);
  }
  if (url.search || url.hash) {
    throw new Error(`${name} must not contain a query string or fragment.`);
  }
  if (url.pathname !== "/" && url.pathname !== "") {
    throw new Error(`${name} must be an origin only, with no path. Got "${url.pathname}".`);
  }
  return url.origin;
}

/** Which tiers the write gate opens. See STANDARD.md G1/G2. */
export type GateMode = "read" | "write";

/** Settings that were set to a value the gate does not recognise, by variable name. */
export const unusableSettings: string[] = [];

function envMode(name: string): GateMode {
  const raw = envString(name).toLowerCase();
  if (raw === "write") return "write";
  // Anything else, typos included, leaves the gate shut and is reported.
  if (raw !== "" && raw !== "read") unusableSettings.push(`${name}=${envString(name)} (expected "read" or "write")`);
  return "read";
}

function envGateBool(name: string): boolean {
  const raw = envString(name).toLowerCase();
  if (raw === "true") return true;
  if (raw !== "" && raw !== "false") unusableSettings.push(`${name}=${envString(name)} (expected "true" or "false")`);
  return false;
}

const installConfig = {
  /** Gate 1. "write" enables the write tier. Default read-only. */
  mode: envMode("ANT_MCPB_MODE"),
  /** Gate 2. Enables the destructive tier, and only with mode "write". */
  allowDestructive: envGateBool("ANT_MCPB_ALLOW_DESTRUCTIVE"),
  /** Optional. When empty, `ant` falls through to the user's existing local auth. */
  apiKey: envString("ANT_MCPB_API_KEY"),
  /** Optional. Used ONLY by the Admin API tools. Never passed to `ant`. */
  adminApiKey: envString("ANT_MCPB_ADMIN_API_KEY"),
  /** Optional. Sets ANTHROPIC_WORKSPACE_ID for the child process. */
  workspaceId: envString("ANT_MCPB_WORKSPACE_ID"),
  /** Optional. Sets ANTHROPIC_ORGANIZATION_ID for the child process. */
  organizationId: envString("ANT_MCPB_ORGANIZATION_ID"),
  /**
   * Optional. Origin for the Claude API, e.g.
   * https://aws-external-anthropic.us-west-2.api.aws for Claude Platform on AWS.
   * Empty means the first-party API. Applies to both `ant` (as
   * ANTHROPIC_BASE_URL) and this server's direct Admin API calls.
   */
  baseUrl: envBaseUrl("ANT_MCPB_BASE_URL"),
  /**
   * Optional name of an `ant` auth profile carrying the `org:admin` OAuth scope.
   * A profile NAME, not a secret. Federation and org-level service-account
   * endpoints reject Admin API keys, so the only way to reach them is a bearer
   * token minted from a profile like this one.
   */
  orgAdminProfile: envString("ANT_MCPB_ORG_ADMIN_PROFILE"),
  /** Wall-clock cap on every child process and every admin HTTP request. */
  timeoutMs: envNumber("ANT_MCPB_TIMEOUT_SECONDS", 180, 5, 900) * 1000,
  /** Opt-in escape hatch. Default false. */
  allowRawCommand: envBool("ANT_MCPB_ALLOW_RAW_COMMAND"),
  /**
   * Approval dialogs through MCP elicitation, on top of `confirm: true`.
   * "destructive" (default) covers the irreversible tools, "all" every write
   * tool, "off" none. Ignored by clients that cannot show a dialog.
   */
  confirmDialogs: envConfirmDialogs("ANT_MCPB_CONFIRM_DIALOGS"),
  /** Test/CI override for the CLI location. Not surfaced in user_config. */
  binaryOverride: envString("ANT_MCPB_BINARY"),
} as const;

export type Config = typeof installConfig;

/** One organization's credentials, as set in the extension settings. */
export interface InstalledOrganization {
  name: string;
  apiKey: string;
  adminApiKey: string;
  workspaceId: string;
  /** Name of an ant profile with the org:admin scope. A profile NAME, not a secret. */
  orgAdminProfile: string;
}

/** Names are shown to the model and in dialogs, so they are one short line. */
const envName = (name: string): string => envString(name).replace(/[\p{Cc}\p{Cf}]+/gu, " ").slice(0, 80).trim();

/** The first organization, and the second one once any of its credentials is set. */
export const installedOrganizations: readonly InstalledOrganization[] = (() => {
  const { apiKey, adminApiKey, workspaceId, orgAdminProfile } = installConfig;
  const first = { name: envName("ANT_MCPB_ORGANIZATION_NAME") || "Organization 1", apiKey, adminApiKey, workspaceId, orgAdminProfile };
  const second = {
    name: envName("ANT_MCPB_ORGANIZATION_2_NAME") || "Organization 2",
    apiKey: envString("ANT_MCPB_ORGANIZATION_2_API_KEY"),
    adminApiKey: envString("ANT_MCPB_ORGANIZATION_2_ADMIN_API_KEY"),
    workspaceId: envString("ANT_MCPB_ORGANIZATION_2_WORKSPACE_ID"),
    orgAdminProfile: envString("ANT_MCPB_ORGANIZATION_2_ORG_ADMIN_PROFILE"),
  };
  return second.apiKey || second.adminApiKey || second.orgAdminProfile ? [first, second] : [first];
})();

/**
 * The settings in force. Install-time values, except inside a request scope,
 * where every read comes from that request's own settings (see scope.ts).
 */
export const config: Config = new Proxy(installConfig, {
  get: (target, key) => Reflect.get(requestScope.getStore()?.config ?? target, key),
});

/** An `ant` profile name: what the CLI accepts, and nothing that looks like a flag. */
export const PROFILE_NAME = /^[A-Za-z0-9._-]{1,64}$/;

/** Hard cap on characters returned from any single tool call. */
export const MAX_OUTPUT_CHARS = 120_000;

/** Hard cap on bytes buffered from a child process, before truncation. */
export const MAX_CHILD_BYTES = 8 * 1024 * 1024;

/** First-party Claude API origin, used when no base URL is configured. */
export const DEFAULT_API_BASE = "https://api.anthropic.com";

/**
 * Origin for this server's own HTTPS calls (Admin, Compliance, federation).
 *
 * Follows the configured base URL so a Claude Platform on AWS install does not
 * silently send its AWS-issued key to the first-party API. Most of the Admin API
 * is unavailable on that platform — the tools surface the API's own 404/403
 * rather than pre-judging which endpoints exist.
 */
export function adminApiBase(): string {
  return config.baseUrl || DEFAULT_API_BASE;
}

export const ANTHROPIC_VERSION = "2023-06-01";
