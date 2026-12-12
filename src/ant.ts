/**
 * Locating and running the local `ant` binary.
 *
 * Invariants enforced here, not by the caller:
 *   - argv is always an array; `shell` is always false; no string is ever handed
 *     to a shell for parsing.
 *   - The subcommand is checked against a static allowlist before spawning.
 *   - Every child process has a wall-clock timeout and a buffer cap.
 *   - Configured secrets reach the child through the environment only, never argv.
 *   - stdout and stderr are redacted before they leave this module.
 */

import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import { MAX_CHILD_BYTES, MAX_OUTPUT_CHARS, PROFILE_NAME, config } from "./config.js";
import { isRawAllowedSubcommand, isWrappedSubcommand } from "./allowlist.js";
import { redact, registerSecret } from "./redact.js";

const IS_WINDOWS = process.platform === "win32";

/** Names to try on PATH, most preferred first. */
const BINARY_NAMES = IS_WINDOWS ? ["ant.exe", "ant.com", "ant.cmd", "ant.bat"] : ["ant"];

/** Install locations checked when PATH does not contain the CLI. */
function fallbackDirectories(): string[] {
  const home = homedir();
  if (IS_WINDOWS) {
    const localAppData = process.env.LOCALAPPDATA ?? join(home, "AppData", "Local");
    const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
    return [
      join(localAppData, "Programs", "ant"),
      join(localAppData, "ant", "bin"),
      join(localAppData, "Microsoft", "WinGet", "Links"),
      join(programFiles, "ant"),
      join(programFiles, "ant", "bin"),
      join(home, "scoop", "shims"),
      join(home, "bin"),
      join(home, ".local", "bin"),
    ];
  }
  return [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/home/linuxbrew/.linuxbrew/bin",
    join(home, ".linuxbrew", "bin"),
    join(home, ".local", "bin"),
    join(home, "bin"),
    join(home, ".anthropic", "bin"),
  ];
}

/**
 * The CLI words its advice for someone at a shell ("unset ANTHROPIC_API_KEY").
 * Inside this bundle the same condition is fixed in the bundle's settings, so
 * say that. Matches on the API's own fixed phrases; nothing from the output is
 * echoed back.
 */
export function bundleHint(output: string): string {
  const hints: string[] = [];
  if (/not scoped to a workspace/i.test(output)) {
    hints.push(
      config.workspaceId
        ? "In this bundle: a Workspace ID is set but the API still asked for one. Check that it is a wrkspc_ ID from ant_list_workspaces and belongs to this organization."
        : "In this bundle: the API key in this bundle's settings is an organization-level key, so every CLI tool needs a workspace. " +
            "Set \"Workspace ID\" in the bundle's settings (ant_list_workspaces shows the IDs), pass workspace_id on this call, or replace the key with one created inside a workspace.",
    );
  }
  if (config.apiKey && /ANTHROPIC_API_KEY is set in your environment/i.test(output)) {
    hints.push(
      "In this bundle: that key is the \"Anthropic API key\" setting, not a shell variable. Clear the setting to use the local ant profile instead.",
    );
  }
  if (/does not meet scope requirement/i.test(output)) {
    hints.push(
      "In this bundle: the active ant profile was logged in without an inference or developer scope (an org:admin-only login does this). " +
        "Log in a separate profile for everyday use, or set an API key in the bundle's settings; keep the org:admin profile for the federation tools.",
    );
  }
  return hints.join("\n");
}

export const INSTALL_HINT = IS_WINDOWS
  ? "Install it from https://github.com/anthropics/anthropic-cli/releases (download ant_<version>_windows_amd64.zip and put ant.exe on your PATH), then run `ant auth login`."
  : "Install it with `brew install --cask ant`, then run `ant auth login`.";

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, IS_WINDOWS ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

let resolved: string | null | undefined;

/** Absolute path to the `ant` binary, or null when it is not installed. */
export function resolveAntBinary(): string | null {
  if (resolved !== undefined) return resolved;

  if (config.binaryOverride) {
    resolved = isExecutableFile(config.binaryOverride) ? config.binaryOverride : null;
    return resolved;
  }

  const pathDirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const dir of [...pathDirs, ...fallbackDirectories()]) {
    for (const name of BINARY_NAMES) {
      const candidate = join(dir, name);
      if (isExecutableFile(candidate)) {
        resolved = candidate;
        return resolved;
      }
    }
  }

  resolved = null;
  return resolved;
}

/** Test hook — clears the memoised binary path. */
export function resetBinaryCache(): void {
  resolved = undefined;
}

export class AntError extends Error {}

/**
 * `.cmd`/`.bat` shims cannot be exec'd directly on Windows; they must go through
 * cmd.exe, which re-parses its arguments. `ant` ships as a native `.exe`, so this
 * path is a fallback. When it is taken, every argument is checked for cmd.exe
 * metacharacters and the call is refused rather than quoted.
 */
const CMD_METACHARACTERS = /[&|<>^"%\r\n]/;

function spawnTarget(binary: string, argv: string[]): { file: string; args: string[] } {
  const isShim = IS_WINDOWS && /\.(cmd|bat)$/i.test(binary);
  if (!isShim) return { file: binary, args: argv };

  for (const [index, arg] of argv.entries()) {
    if (CMD_METACHARACTERS.test(arg)) {
      // The offending argument is not quoted back: it may be a flag value, and
      // flag values are exactly what must not reach the transcript.
      throw new AntError(
        `Refusing to run the ant .cmd shim: argument ${index + 1} contains a cmd.exe metacharacter. ` +
          "Install the native ant.exe and put it ahead of the shim on your PATH.",
      );
    }
  }
  return { file: process.env.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c", binary, ...argv] };
}

/** Environment for the child. Secrets are set here and nowhere else. */
function childEnv(workspaceOverride?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };

  // Never leak this server's own config into the child.
  delete env.ANT_MCPB_API_KEY;
  delete env.ANT_MCPB_ADMIN_API_KEY;
  delete env.ANT_MCPB_WORKSPACE_ID;
  delete env.ANT_MCPB_ORGANIZATION_ID;
  delete env.ANT_MCPB_BASE_URL;
  delete env.ANT_MCPB_ORG_ADMIN_PROFILE;
  delete env.ANT_MCPB_TIMEOUT_SECONDS;
  delete env.ANT_MCPB_ALLOW_RAW_COMMAND;
  delete env.ANT_MCPB_BINARY;
  delete env.ANT_MCPB_MODE;
  delete env.ANT_MCPB_ALLOW_DESTRUCTIVE;
  delete env.ANT_MCPB_CONFIRM_DIALOGS;

  // The admin key is for the Admin API only. It must never reach `ant`.
  delete env.ANTHROPIC_ADMIN_KEY;

  if (config.apiKey) {
    env.ANTHROPIC_API_KEY = config.apiKey;
  } else {
    // Leave whatever the user's shell provides untouched so `ant` can fall
    // through to ANTHROPIC_AUTH_TOKEN, the active OAuth profile, WIF, or the
    // default on-disk profile — the precedence documented in the README.
  }

  // Claude Platform on AWS serves the same /v1 paths from a regional origin and
  // requires the workspace header. Passed through the environment rather than as
  // a `--base-url` argv flag so the value stays out of every rendered command
  // line, and so the flag itself remains refusable inside `ant_run_command`.
  if (config.baseUrl) env.ANTHROPIC_BASE_URL = config.baseUrl;

  const workspace = workspaceOverride || config.workspaceId;
  if (workspace) env.ANTHROPIC_WORKSPACE_ID = workspace;
  // ANTHROPIC_ORGANIZATION_ID belongs to the CLI's Workload Identity Federation chain, which sits
  // ABOVE the on-disk profile in credential precedence. Exporting it on its own makes `ant` believe
  // federation is intended and every call then fails asking for an identity token. Only pass it when
  // an identity token is actually present, which is the only situation where it means anything.
  const federating = Boolean(process.env.ANTHROPIC_IDENTITY_TOKEN || process.env.ANTHROPIC_IDENTITY_TOKEN_FILE);
  if (config.organizationId && federating) env.ANTHROPIC_ORGANIZATION_ID = config.organizationId;

  // Deterministic, machine-readable errors and no interactive prompts.
  env.NO_COLOR = "1";
  env.CLICOLOR = "0";

  return env;
}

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

/**
 * Mint a short-lived `org:admin` OAuth bearer token from a local `ant` profile.
 *
 * Why this exists: the service-account, federation-issuer, and federation-rule
 * endpoints reject Admin API keys outright, for reads as well as writes. An
 * `org:admin` OAuth token is the only accepted credential, and the documented way
 * to obtain one is exactly this command.
 *
 * This is a deliberate, narrow exception to the rule that `auth
 * print-credentials` is off-limits, and it is bounded on every side:
 *
 *   - The profile NAME comes from install-time config, never from a tool
 *     argument, and is validated against a strict character class so it cannot
 *     become a flag. (`--profile` stays in BLOCKED_RAW_FLAGS — that guard is for
 *     model-supplied `ant_run_command` arguments, which is a different trust level from a
 *     value the user typed into the bundle's settings.)
 *   - The token is returned to the caller in memory only. It goes straight into
 *     an `authorization` header, is registered with the redactor so any echo of
 *     it is scrubbed, and is never placed in argv, in a rendered command line, or
 *     in a tool result.
 *   - On failure the CLI's stderr is deliberately NOT surfaced: this command
 *     prints credentials, so its output is the one thing that must not be
 *     forwarded. The caller gets a fixed remediation string instead.
 *
 * `--access-token` is required. The flagless form prints a JSON object rather
 * than a bare token.
 */
const PRINT_CREDENTIALS: readonly string[] = ["auth", "print-credentials"];

let cachedToken: { value: string; expiresAt: number } | null = null;

/** Drop the cached token. Called on a 401 so the next call re-mints. */
export function invalidateOrgAdminToken(): void {
  cachedToken = null;
}

export async function orgAdminToken(): Promise<string> {
  const profile = config.orgAdminProfile;
  if (!profile) {
    throw new AntError(
      "No org:admin profile is configured, so federation and service-account tools are unavailable.\n\n" +
        "To enable them, run this once in a terminal:\n" +
        '  ant auth login --profile admin --scope "org:admin"\n\n' +
        'then set "Org admin profile name" to `admin` in this bundle\'s settings. ' +
        "Admin API keys are not accepted on these endpoints, which is why a separate profile is required.",
    );
  }
  if (!PROFILE_NAME.test(profile)) {
    throw new AntError(
      "The configured org:admin profile name is not a valid profile name " +
        "(letters, digits, dot, underscore, hyphen; up to 64 characters).",
    );
  }

  if (cachedToken && cachedToken.expiresAt > Date.now()) return cachedToken.value;

  const binary = resolveAntBinary();
  if (!binary) {
    throw new AntError(`The ant CLI was not found on this machine. ${INSTALL_HINT}`);
  }

  const argv = [...PRINT_CREDENTIALS, "--profile", profile, "--access-token"];
  const { file, args: spawnArgs } = spawnTarget(binary, argv);

  const token = await new Promise<string>((resolvePromise, reject) => {
    execFile(
      file,
      spawnArgs,
      {
        shell: false,
        windowsHide: true,
        timeout: Math.min(config.timeoutMs, 60_000),
        killSignal: "SIGTERM",
        maxBuffer: 256 * 1024,
        encoding: "utf8",
        env: childEnv(),
        cwd: homedir(),
      },
      (error, stdout) => {
        if (error) {
          // Neither stderr nor error.message is included. This command's whole
          // purpose is printing a credential, so nothing it emits is safe to
          // forward into a transcript.
          reject(
            new AntError(
              `Could not obtain an org:admin token from ant profile "${profile}".\n\n` +
                "Re-authorize it in a terminal:\n" +
                `  ant auth login --profile ${profile} --scope "org:admin"\n\n` +
                "Interactive tokens are short-lived, so this is expected periodically. " +
                "Only members with the admin, owner, or primary owner role can obtain this scope.",
            ),
          );
          return;
        }
        const value = String(stdout ?? "").trim();
        if (!value || /\s/.test(value)) {
          reject(
            new AntError(
              `ant profile "${profile}" did not return a bearer token. ` +
                `Confirm it was created with --scope "org:admin".`,
            ),
          );
          return;
        }
        resolvePromise(value);
      },
    );
  });

  // Any later echo of this token by any child process is scrubbed from output.
  registerSecret(token);
  // Well inside the CLI's own refresh window; a 401 invalidates it sooner.
  cachedToken = { value: token, expiresAt: Date.now() + 60_000 };
  return token;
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
function displayCommandLine(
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

function truncate(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  return (
    text.slice(0, MAX_OUTPUT_CHARS) +
    `\n\n[output truncated: ${text.length} characters total, first ${MAX_OUTPUT_CHARS} shown. ` +
    "Narrow the request with a filter, a smaller --limit, or pagination.]"
  );
}

/** Run `ant` with an argv array and no shell. The only spawn site in this server. */
/** Drop stderr lines that only restate this bundle's own configuration. */
export function quietNotes(stderr: string): string {
  return stderr
    .split("\n")
    .filter((line) => !(config.apiKey && /ANTHROPIC_API_KEY is set in your environment and overrides profile/i.test(line)))
    .join("\n")
    .trim();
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

export async function runAnt(options: RunOptions): Promise<RunResult> {
  const { subcommand, json = true, raw = false, timeoutMs, workspaceId } = options;
  const args = raw ? (options.args ?? []) : capListArgs(subcommand, options.args ?? []);

  const allowed = raw ? isRawAllowedSubcommand(subcommand) : isWrappedSubcommand(subcommand);
  if (!allowed) {
    throw new AntError(`Subcommand not allowed: ${subcommand.join(" ")}`);
  }

  const binary = resolveAntBinary();
  if (!binary) {
    throw new AntError(
      `The ant CLI was not found on this machine (searched PATH and the usual install locations). ${INSTALL_HINT}`,
    );
  }

  const globals = json ? ["--format", "json"] : [];
  const argv = [...globals, ...subcommand, ...args];
  const commandLine = displayCommandLine(globals, subcommand, args);
  const { file, args: spawnArgs } = spawnTarget(binary, argv);

  const effectiveTimeout = Math.min(timeoutMs ?? config.timeoutMs, 900_000);

  return await new Promise<RunResult>((resolve) => {
    execFile(
      file,
      spawnArgs,
      {
        shell: false,
        windowsHide: true,
        timeout: effectiveTimeout,
        killSignal: "SIGTERM",
        maxBuffer: MAX_CHILD_BYTES,
        encoding: "utf8",
        env: childEnv(workspaceId),
        cwd: homedir(),
      },
      (error, stdout, stderr) => {
        const out = redact(String(stdout ?? ""));
        const err = redact(String(stderr ?? ""));

        if (error) {
          const failure = error as NodeJS.ErrnoException & {
            killed?: boolean;
            signal?: NodeJS.Signals | null;
          };
          const timedOut = failure.killed === true;
          const parts = [
            timedOut
              ? `\`${commandLine}\` timed out after ${Math.round(effectiveTimeout / 1000)}s and was terminated.`
              : `\`${commandLine}\` failed.`,
          ];
          if (err.trim()) parts.push(err.trim());
          if (out.trim()) parts.push(out.trim());
          const hint = bundleHint(`${err}\n${out}`);
          if (hint) parts.push(hint);
          if (!timedOut && !err.trim() && !out.trim()) {
            // Deliberately NOT error.message: execFile builds it by concatenating
            // the whole command it spawned, flag values included. The exit code
            // and signal carry the same diagnostic weight with nothing in them.
            const code = failure.code ?? "unknown";
            parts.push(
              failure.signal
                ? `The ant CLI was killed by signal ${failure.signal} and produced no output.`
                : `The ant CLI exited with ${code} and produced no output.`,
            );
          }
          resolve({ ok: false, text: redact(truncate(parts.join("\n\n"))), commandLine });
          return;
        }

        // `ant` writes advisory notes (e.g. "multiple auth sources configured")
        // to stderr on success. Keep them, they explain which identity was used,
        // except the "ANTHROPIC_API_KEY overrides profile" note when the key is
        // this bundle's own setting: that is the configured behaviour, not news.
        const note = quietNotes(err);
        const body = out.trim() || (subcommand.at(-1) === "list" ? "No results. The list is empty in this workspace." : "(no output)");
        const combined = note ? `${body}\n\n[ant stderr] ${note}` : body;
        resolve({ ok: true, text: truncate(combined), commandLine });
      },
    );
  });
}
