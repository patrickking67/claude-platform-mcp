/**
 * Subcommand allowlist.
 *
 * Every `ant` invocation this server makes — including the opt-in raw escape
 * hatch — is checked against this list before a process is spawned. The list was
 * generated from `ant --help` output for ant 1.21.0 and is intentionally static:
 * a subcommand that is not written here cannot be run, no matter what a tool
 * argument says.
 */

/** The verb set the wrapped tools use. Keyed as "<resource> <verb>". */
export const WRAPPED_SUBCOMMANDS = [
  "auth status",
  "models list",
  "models retrieve",
  "messages count-tokens",
  "messages create",
  "beta:agents list",
  "beta:agents retrieve",
  "beta:agents create",
  "beta:agents update",
  "beta:agents archive",
  "beta:agents:versions list",
  "beta:sessions list",
  "beta:sessions retrieve",
  "beta:sessions create",
  "beta:sessions update",
  "beta:sessions archive",
  "beta:sessions:events list",
  "beta:sessions:events send",
  "beta:sessions:resources list",
  "beta:sessions:resources retrieve",
  "beta:sessions:resources add",
  "beta:sessions:resources update",
  "beta:sessions:resources delete",
  "beta:sessions:threads list",
  "beta:sessions:threads retrieve",
  "beta:sessions:threads archive",
  "beta:sessions:threads:events list",
  "beta:deployments list",
  "beta:deployments retrieve",
  "beta:deployments create",
  "beta:deployments update",
  "beta:deployments pause",
  "beta:deployments unpause",
  "beta:deployments run",
  "beta:deployments archive",
  "beta:deployment-runs list",
  "beta:environments list",
  "beta:environments retrieve",
  "beta:environments create",
  "beta:environments update",
  "beta:environments archive",
  "beta:environments:work list",
  "beta:environments:work retrieve",
  "beta:environments:work stats",
  "beta:vaults list",
  "beta:vaults retrieve",
  "beta:vaults create",
  "beta:vaults update",
  "beta:vaults archive",
  "beta:vaults:credentials list",
  "beta:vaults:credentials retrieve",
  "beta:vaults:credentials create",
  "beta:vaults:credentials update",
  "beta:vaults:credentials archive",
  "beta:vaults:credentials mcp-oauth-validate",
  "beta:memory-stores list",
  "beta:memory-stores retrieve",
  "beta:memory-stores create",
  "beta:memory-stores update",
  "beta:memory-stores archive",
  "beta:memory-stores:memories list",
  "beta:memory-stores:memories retrieve",
  "beta:memory-stores:memories create",
  "beta:memory-stores:memories update",
  "beta:memory-stores:memories delete",
  "beta:memory-stores:memory-versions list",
  "beta:memory-stores:memory-versions retrieve",
  "beta:memory-stores:memory-versions redact",
  "beta:skills list",
  "beta:skills retrieve",
  "beta:skills create",
  "beta:skills delete",
  "beta:skills:versions create",
  "beta:skills:versions list",
  "beta:skills:versions retrieve",
  "beta:files list",
  "beta:files download",
  "beta:files upload",
  "beta:files retrieve-metadata",
  "beta:files delete",
  "beta:deployment-runs retrieve",
  "messages:batches create",
  "messages:batches retrieve",
  "messages:batches results",
  "messages:batches list",
  "messages:batches cancel",
] as const;

/**
 * Additional subcommands reachable only through the opt-in `ant_run_command` escape
 * hatch.
 *
 * Deliberately excluded from every list here. These are not oversights, and
 * "add more scopes" does not reach them:
 *
 *   auth login / logout                      — credential surface
 *   auth print-credentials                    — prints a live token. Reachable only
 *                                               through `orgAdminToken()` in ant.ts,
 *                                               which never returns its output; see
 *                                               the comment there for why.
 *   profile *                                — rewrites the user's local auth config
 *   beta:worker                              — long-running self-hosted worker
 *   beta:tunnels reveal-token / rotate-token — credential surface
 *   *:events stream, *:threads:events stream — never terminate, always time out
 *   beta:environments:work poll / heartbeat  — long-poll, always time out
 *
 * Hard deletes stay here rather than becoming wrapped tools: every resource has
 * an `archive` verb that keeps an audit trail, and archive is what the wrapped
 * tools expose. `delete` is unrecoverable and is left behind the escape hatch.
 */
const RAW_ONLY_SUBCOMMANDS = [
  "completions create",
  "messages:batches delete",
  "beta:models list",
  "beta:models retrieve",
  "beta:messages create",
  "beta:messages count-tokens",
  "beta:messages:batches create",
  "beta:messages:batches list",
  "beta:messages:batches retrieve",
  "beta:messages:batches results",
  "beta:messages:batches cancel",
  "beta:messages:batches delete",
  "beta:environments delete",
  "beta:environments:work ack",
  "beta:environments:work update",
  "beta:environments:work stop",
  "beta:sessions delete",
  "beta:vaults delete",
  "beta:vaults:credentials delete",
  "beta:memory-stores delete",
  "beta:skills:versions delete",
  "beta:skills:versions download",
  "beta:user-profiles list",
  "beta:user-profiles retrieve",
  "beta:user-profiles create",
  "beta:user-profiles update",
  "beta:user-profiles create-enrollment-url",
  "beta:dreams list",
  "beta:dreams retrieve",
  "beta:dreams create",
  "beta:dreams cancel",
  "beta:dreams archive",
  "beta:tunnels list",
  "beta:tunnels retrieve",
  "beta:tunnels create",
  "beta:tunnels archive",
  "beta:tunnels:certificates list",
  "beta:tunnels:certificates retrieve",
  "beta:tunnels:certificates create",
  "beta:tunnels:certificates archive",
] as const;

const WRAPPED = new Set<string>(WRAPPED_SUBCOMMANDS);
const RAW = new Set<string>([...WRAPPED_SUBCOMMANDS, ...RAW_ONLY_SUBCOMMANDS]);

/** True when a subcommand may be run by one of this server's own tools. */
export function isWrappedSubcommand(parts: readonly string[]): boolean {
  return WRAPPED.has(parts.join(" "));
}

/** True when a subcommand may be run through the opt-in `ant_run_command` tool. */
export function isRawAllowedSubcommand(parts: readonly string[]): boolean {
  return RAW.has(parts.join(" "));
}

/** Sorted list of everything `ant_run_command` accepts, for the tool description. */
export function rawAllowedSubcommands(): string[] {
  return [...RAW].sort();
}

/**
 * Global flags refused inside `ant_run_command` arguments.
 *
 * These either redirect where credentials are sent (`--base-url`, and since
 * ant 2.x `--aws-base-url` and `--google-cloud-base-url`), switch which
 * credential or provider is used (`--api-key`, `--auth-token`, `--profile`, the
 * federation flags, the `*-stdin` credential readers, and the `--aws-*` /
 * `--google-cloud-*` selectors that move requests to another platform and sign
 * them with ambient cloud credentials), write to arbitrary filesystem paths
 * (`--output`/`-o`), or dump request headers containing live tokens into the
 * transcript (`--debug`).
 *
 * Re-check `ant --help` GLOBAL OPTIONS after every CLI upgrade: a new global
 * flag that changes where a request goes belongs here.
 */
const BLOCKED_RAW_FLAGS = new Set([
  "--api-key",
  "--auth-token",
  "--api-key-stdin",
  "--auth-token-stdin",
  "--webhook-key",
  "--profile",
  "--base-url",
  "--identity-token",
  "--identity-token-file",
  "--federation-rule",
  "--organization-id",
  "--service-account-id",
  "--workspace-id",
  "--aws-region",
  "--aws-workspace-id",
  "--aws-api-key-stdin",
  "--aws-base-url",
  "--google-cloud-project",
  "--google-cloud-location",
  "--google-cloud-workspace-id",
  "--google-cloud-base-url",
  "--output",
  "-o",
  "--debug",
]);

/**
 * The blocked flag `arg` spells, or null.
 *
 * `ant` parses flags the Go way: a long flag is accepted with one dash as well
 * as two (`-base-url`, `-version`), and a value can be attached with `=`. So the
 * dashes are normalised before the lookup; matching only the `--name` spelling
 * would let `-base-url=https://...` through.
 */
export function blockedRawFlag(arg: string): string | null {
  const match = /^-{1,2}([^-=][^=]*)/.exec(arg);
  if (!match?.[1]) return null;
  const name = match[1];
  for (const spelling of [`--${name}`, `-${name}`]) {
    if (BLOCKED_RAW_FLAGS.has(spelling)) return spelling;
  }
  return null;
}

export function blockedRawFlagList(): string[] {
  return [...BLOCKED_RAW_FLAGS].sort();
}
