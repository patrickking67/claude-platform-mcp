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

export const config = {
  /** Optional. When empty, `ant` falls through to the user's existing local auth. */
  apiKey: envString("ANT_MCPB_API_KEY"),
  /** Optional. Used ONLY by usage_report / cost_report. Never passed to `ant`. */
  adminApiKey: envString("ANT_MCPB_ADMIN_API_KEY"),
  /** Optional. Sets ANTHROPIC_WORKSPACE_ID for the child process. */
  workspaceId: envString("ANT_MCPB_WORKSPACE_ID"),
  /** Optional. Sets ANTHROPIC_ORGANIZATION_ID for the child process. */
  organizationId: envString("ANT_MCPB_ORGANIZATION_ID"),
  /** Wall-clock cap on every child process and every admin HTTP request. */
  timeoutMs: envNumber("ANT_MCPB_TIMEOUT_SECONDS", 180, 5, 900) * 1000,
  /** Opt-in escape hatch. Default false. */
  allowRawCommand: envBool("ANT_MCPB_ALLOW_RAW_COMMAND"),
  /** Test/CI override for the CLI location. Not surfaced in user_config. */
  binaryOverride: envString("ANT_MCPB_BINARY"),
} as const;

/** Hard cap on characters returned from any single tool call. */
export const MAX_OUTPUT_CHARS = 120_000;

/** Hard cap on bytes buffered from a child process, before truncation. */
export const MAX_CHILD_BYTES = 8 * 1024 * 1024;

/** Anthropic Admin API base, used only by the admin report tools. */
export const ADMIN_API_BASE = "https://api.anthropic.com";

export const ANTHROPIC_VERSION = "2023-06-01";
