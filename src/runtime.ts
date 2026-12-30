/**
 * The seam between the tools and whatever carries out their plans.
 *
 * A CLI tool describes its work as an `ant` subcommand plus flags. On a user's
 * machine ant.ts spawns the binary with them. On Cloudflare Workers there is no
 * process to spawn, so src/worker/http.ts turns the same subcommand and flags
 * into the HTTPS request the CLI would have made. The tools do not know which
 * one is installed.
 *
 * One runtime is installed per process, at startup. It holds no user state:
 * credentials and settings are read through `config` (see scope.ts).
 */

import type { z } from "zod";

import { MAX_OUTPUT_CHARS } from "./config.js";
import type { DialogOutcome, DialogRequest } from "./interactive.js";
import type { Plan, WriteKind } from "./register.js";

export class AntError extends Error {}

/**
 * Reject argument values that would make `ant` inline a local file or stdin.
 *
 * `ant` expands `@file://…`, `@data://…` and `@-` inside any string flag value.
 * That is useful (vault_credentials_create relies on it to keep a secret out of
 * argv) but it is also a read-any-file-and-upload-it primitive, so it is opt-in
 * per call site rather than allowed by default.
 */
const FILE_REFERENCE = /@(?:file:\/\/|data:\/\/|-(?:$|\s))/;

export function assertNoFileReference(value: string, where: string): void {
  if (FILE_REFERENCE.test(value)) {
    throw new AntError(
      `${where} contains an "@file://" / "@data://" / "@-" reference, which would make the ant CLI read a local file into the request. Refused.`,
    );
  }
}

export interface RunOptions {
  /** e.g. ["beta:agents", "list"] — checked against the allowlist. */
  subcommand: readonly string[];
  /** Flags and values, already split into individual argv elements. */
  args?: readonly string[];
  /** Add the global `--format json` flag. Default true. */
  json?: boolean;
  /** Use the wider `ant_run_command` allowlist instead of the wrapped-tool one. */
  raw?: boolean;
  /** Override the configured timeout, in milliseconds. */
  timeoutMs?: number;
  /** Per-call workspace, validated by the caller. Sent as ANTHROPIC_WORKSPACE_ID, never as argv. */
  workspaceId?: string;
  /** File contents sent with the call. Only the Worker sets this; locally the CLI reads files by path. */
  uploads?: readonly Upload[];
  /**
   * Values the user types on a web page instead of handing to the model. Each
   * `marker` stands in for its value inside `args`. Only the Worker sets this;
   * locally a secret is a file path the CLI expands.
   */
  secrets?: readonly SecretField[];
}

export interface SecretField {
  marker: string;
  label: string;
}

export interface Upload {
  name: string;
  content: Uint8Array<ArrayBuffer>;
  type?: string;
}

export interface RunResult {
  ok: boolean;
  /** Redacted, truncated combined output. */
  text: string;
  /** Subcommand and flag NAMES only. Every flag value is elided. */
  commandLine: string;
}

const ELIDED = "<…>";

/**
 * Render a command line for display with every flag VALUE replaced.
 *
 * A failing command used to be echoed verbatim, which put whatever was in argv
 * into the transcript. Most values are harmless, but not all of them: an
 * `--mcp-server` object carries the server's URL, and an MCP URL routinely
 * carries a bearer token in its query string. That is how one reached a
 * conversation.
 *
 * `redact()` still runs over the result, but it is a denylist and cannot be the
 * only defence. This is the structural half: the caller knows which elements are
 * flag names and which are values, so it can drop every value without having to
 * recognise one. Globals and the subcommand are shown in full — both come from
 * this server, and the subcommand is checked against a static allowlist — and
 * flag names alone are what a reader needs to tell which call failed.
 */
export function displayCommandLine(
  globals: readonly string[],
  subcommand: readonly string[],
  args: readonly string[],
): string {
  const shown: string[] = [];
  let expectValue = false;

  for (const arg of args) {
    if (expectValue) {
      shown.push(ELIDED);
      expectValue = false;
      continue;
    }
    if (arg.startsWith("-")) {
      // urfave/cli bool flags arrive pre-joined as `--flag=true`, and a joined
      // value takes no following element. The literal true/false is worth
      // keeping; anything else joined this way is elided like any other value.
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        const value = arg.slice(eq + 1);
        shown.push(value === "true" || value === "false" ? arg : `${arg.slice(0, eq)}=${ELIDED}`);
        continue;
      }
      shown.push(arg);
      expectValue = true;
      continue;
    }
    // A bare positional this server never emits. Elide rather than guess.
    shown.push(ELIDED);
  }

  return ["ant", ...globals, ...subcommand, ...shown].join(" ");
}

export function truncate(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  return (
    text.slice(0, MAX_OUTPUT_CHARS) +
    `\n\n[output truncated: ${text.length} characters total, first ${MAX_OUTPUT_CHARS} shown. ` +
    "Narrow the request with a filter, a smaller --limit, or pagination.]"
  );
}

/**
 * `ant` auto-paginates list commands, so `--limit` alone is only a page size
 * and a list can return more rows than asked for. Cap the total at the same
 * number unless the caller set `--max-items` itself.
 */
export function capListArgs(subcommand: readonly string[], args: readonly string[]): readonly string[] {
  if (subcommand.at(-1) !== "list") return args;
  const at = args.indexOf("--limit");
  if (at === -1 || args.includes("--max-items")) return args;
  const value = args[at + 1];
  return value === undefined ? args : [...args, "--max-items", value];
}

/** The sentence an empty list becomes; the API's own answer is an empty array. */
export const EMPTY_LIST = "No results. The list is empty in this workspace.";

/**
 * A replacement for parts of a tool where the local form makes no sense, such
 * as an argument that is a path on the user's machine. The confirmation gate,
 * the dialog and redaction are applied by register.ts either way; a variant can
 * change what a tool asks for and what it plans, not how it is guarded.
 */
export interface ToolVariant {
  description?: string;
  schema?: z.ZodRawShape;
  // The input matches `schema`, which is checked where the variant is defined.
  handler?: (input: any) => Promise<Plan>;
}

/** Text that names where a setting is changed. The defaults describe the local bundle. */
export interface RuntimeText {
  adminKeyMissing: string;
  openWriteTier: string;
  openDestructiveTier: string;
  workspaceField: string;
  dialogUnavailable: string;
}

/** Which kind of credential a tool runs on. `profile` is an org:admin sign-in, which only the bundle can have. */
export type KeyKind = "api" | "admin" | "profile";

/** Set when one connection reaches several organizations, each with its own keys. */
export interface OrganizationAccess {
  all: readonly { id: string; name: string }[];
  /** Those that have this kind of key. A tool is offered only for these. */
  withKey(kind: KeyKind): readonly { id: string; name: string }[];
  /** Run one call on one organization's keys. */
  enter<T>(id: string, work: () => T): T;
}

export interface Runtime {
  kind: "local" | "remote";
  /** Carry out one allowlisted subcommand. */
  run(options: RunOptions): Promise<RunResult>;
  /** A short-lived org:admin bearer token, or a thrown AntError that says how to get one. */
  orgAdminToken(): Promise<string>;
  invalidateOrgAdminToken(): void;
  text: RuntimeText;
  /** Per-tool replacements. `null` leaves the tool out. */
  variants?: Readonly<Record<string, ToolVariant | null>>;
  /** Shows the approval dialog when the transport cannot use a server-to-client request. */
  /** Null leaves it to the session, for clients on the older protocol. */
  dialog?(request: DialogRequest): Promise<DialogOutcome> | null;
  /** Rewrites a bundled playbook or prompt where the local wording does not apply. */
  guidance?: Readonly<Record<string, string>>;
  /** Undefined when the connection has one set of keys, as the bundle always does. */
  organizations?(): OrganizationAccess | undefined;
  /** One line per write attempt, never the arguments (STANDARD.md G7). */
  audit(name: string, kind: WriteKind, outcome: string): void;
}

let installed: Runtime | undefined;

export function installRuntime(next: Runtime): void {
  installed = next;
}

/** False only when it is known that no tool of this kind is offered. A missing key otherwise explains itself when used. */
export function offersTools(kind: KeyKind): boolean {
  const access = runtime().organizations?.();
  return !access || access.withKey(kind).length > 0;
}

export function runtime(): Runtime {
  if (!installed) throw new Error("No runtime installed. Call installRuntime() before building a server.");
  return installed;
}
