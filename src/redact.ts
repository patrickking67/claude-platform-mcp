/**
 * Output scrubbing.
 *
 * Everything a tool returns lands in the chat transcript and any log export of it.
 * `ant auth status` prints token fragments, error messages quote request headers,
 * and an agent definition can carry a connection string. Every byte returned by
 * this server goes through `redact()` first.
 *
 * This is defence in depth, not a guarantee: it is a denylist over unstructured
 * text. Tools are still designed so secrets never enter argv or output in the
 * first place.
 */

import { requestScope } from "./scope.js";

const PLACEHOLDER = "[REDACTED]";

/** Literal secret values registered at startup, scrubbed verbatim. */
const processSecrets = new Set<string>();

/** The set in force: this request's own inside a request scope, else the process-wide one. */
function literalSecrets(): Set<string> {
  return requestScope.getStore()?.secrets ?? processSecrets;
}

/** Register a known secret so any verbatim echo of it is scrubbed. */
export function registerSecret(value: string): void {
  // Very short values would cause false positives across unrelated text.
  if (value && value.length >= 8) literalSecrets().add(value);
}

type Rule = { pattern: RegExp; replace: string };

const RULES: Rule[] = [
  // PEM private key blocks.
  {
    pattern: /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z]+ )?PRIVATE KEY-----/g,
    replace: `-----BEGIN PRIVATE KEY-----${PLACEHOLDER}-----END PRIVATE KEY-----`,
  },
  // Anthropic keys and OAuth tokens, including the truncated "sk-ant-oat01-XXX..."
  // form that `ant auth status` prints.
  { pattern: /\bsk-ant-[A-Za-z0-9_-]{3,}\.{0,3}/g, replace: `sk-ant-${PLACEHOLDER}` },
  // Generic OpenAI-style and vendor-prefixed keys.
  { pattern: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}/g, replace: `sk-${PLACEHOLDER}` },
  // GitHub tokens.
  { pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/g, replace: PLACEHOLDER },
  // Slack tokens.
  { pattern: /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g, replace: PLACEHOLDER },
  // AWS access key IDs.
  { pattern: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA|APKA)[0-9A-Z]{16}\b/g, replace: PLACEHOLDER },
  // Google API keys.
  { pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g, replace: PLACEHOLDER },
  // JWTs (three base64url segments).
  {
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replace: PLACEHOLDER,
  },
  // Authorization: Bearer / Basic headers.
  { pattern: /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, replace: `$1 ${PLACEHOLDER}` },
  // Credentials in a URL query string. An MCP server URL carrying its bearer
  // token as a query parameter is the shape that leaked into a conversation,
  // and none of the rules below fire on it: the token is not credential-shaped
  // and `?token=` is not a `key: value` pair.
  {
    pattern:
      /([?&](?:access[_-]?token|auth[_-]?token|id[_-]?token|refresh[_-]?token|session[_-]?token|api[_-]?key|apikey|auth|token|key|secret|password|passwd|pwd|credential|sig|signature)=)[^&\s"'<>]{4,}/gi,
    replace: `$1${PLACEHOLDER}`,
  },
  // Credentials embedded in a URL / connection string: scheme://user:pass@host
  {
    pattern: /\b([a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:)[^\s@/]{1,512}@/gi,
    replace: `$1${PLACEHOLDER}@`,
  },
  // ODBC / ADO style connection string segments.
  {
    pattern: /\b(pwd|password|passwd|user\s?id\s?password)\s*=\s*[^;\s"']{1,512}/gi,
    replace: `$1=${PLACEHOLDER}`,
  },
  // key: "value" / key=value for anything that names itself a secret.
  // "authorization" and "authorization_token" are spelled out: the auth[_-]?token
  // alternation matches "auth_token" but stops short of the longer forms, and an
  // mcp_server object names its header field exactly that.
  {
    pattern:
      /\b((?:api[_-]?key|apikey|authorization(?:[_-]?token)?|auth[_-]?token|access[_-]?token|refresh[_-]?token|id[_-]?token|identity[_-]?token|bearer[_-]?token|session[_-]?token|client[_-]?secret|webhook[_-]?(?:key|secret)|private[_-]?key|secret[_-]?key|secret|password|passphrase|credential|token)\b["']?\s*[:=]\s*)(["']?)([^\s"',;)}\]]{4,})\2/gi,
    replace: `$1$2${PLACEHOLDER}$2`,
  },
];

/**
 * Scrub credential-shaped strings out of arbitrary text.
 *
 * Applied to stdout, stderr, error messages, and admin API responses — every exit
 * path from this server.
 */
export function redact(input: string): string {
  if (!input) return input;
  let out = input;

  for (const secret of literalSecrets()) {
    out = out.split(secret).join(PLACEHOLDER);
  }
  for (const rule of RULES) {
    out = out.replace(rule.pattern, rule.replace);
  }
  return out;
}

/** Scrub an unknown thrown value down to a safe, human-readable string. */
export function redactError(error: unknown): string {
  if (error instanceof Error) return redact(error.message);
  if (typeof error === "string") return redact(error);
  try {
    return redact(JSON.stringify(error));
  } catch {
    return "Unknown error";
  }
}

/** Test hook — the literal-secret set is process-global. */
export function clearRegisteredSecrets(): void {
  literalSecrets().clear();
}
