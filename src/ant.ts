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

import { MAX_CHILD_BYTES, MAX_OUTPUT_CHARS, config } from "./config.js";
import { isRawAllowedSubcommand, isWrappedSubcommand } from "./allowlist.js";
import { redact } from "./redact.js";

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

  for (const arg of argv) {
    if (CMD_METACHARACTERS.test(arg)) {
      throw new AntError(
        `Refusing to run the ant .cmd shim with an argument containing a cmd.exe metacharacter: ${JSON.stringify(arg)}. ` +
          "Install the native ant.exe and put it ahead of the shim on your PATH.",
      );
    }
  }
  return { file: process.env.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c", binary, ...argv] };
}

/** Environment for the child. Secrets are set here and nowhere else. */
function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };

  // Never leak this server's own config into the child.
  delete env.ANT_MCPB_API_KEY;
  delete env.ANT_MCPB_ADMIN_API_KEY;
  delete env.ANT_MCPB_WORKSPACE_ID;
  delete env.ANT_MCPB_TIMEOUT_SECONDS;
  delete env.ANT_MCPB_ALLOW_RAW_COMMAND;
  delete env.ANT_MCPB_BINARY;

  // The admin key is for the Admin API only. It must never reach `ant`.
  delete env.ANTHROPIC_ADMIN_KEY;

  if (config.apiKey) {
    env.ANTHROPIC_API_KEY = config.apiKey;
  } else {
    // Leave whatever the user's shell provides untouched so `ant` can fall
    // through to ANTHROPIC_AUTH_TOKEN, the active OAuth profile, WIF, or the
    // default on-disk profile — the precedence documented in the README.
  }

  if (config.workspaceId) env.ANTHROPIC_WORKSPACE_ID = config.workspaceId;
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

export interface RunOptions {
  /** e.g. ["beta:agents", "list"] — checked against the allowlist. */
  subcommand: readonly string[];
  /** Flags and values, already split into individual argv elements. */
  args?: readonly string[];
  /** Add the global `--format json` flag. Default true. */
  json?: boolean;
  /** Use the wider `ant_run` allowlist instead of the wrapped-tool one. */
  raw?: boolean;
  /** Override the configured timeout, in milliseconds. */
  timeoutMs?: number;
}

export interface RunResult {
  ok: boolean;
  /** Redacted, truncated combined output. */
  text: string;
  /** The command line as it would be typed, with no secrets in it. */
  commandLine: string;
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
export async function runAnt(options: RunOptions): Promise<RunResult> {
  const { subcommand, args = [], json = true, raw = false, timeoutMs } = options;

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
  const commandLine = `ant ${argv.join(" ")}`;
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
        env: childEnv(),
        cwd: homedir(),
      },
      (error, stdout, stderr) => {
        const out = redact(String(stdout ?? ""));
        const err = redact(String(stderr ?? ""));

        if (error) {
          const timedOut = (error as NodeJS.ErrnoException & { killed?: boolean }).killed === true;
          const parts = [
            timedOut
              ? `\`${commandLine}\` timed out after ${Math.round(effectiveTimeout / 1000)}s and was terminated.`
              : `\`${commandLine}\` failed.`,
          ];
          if (err.trim()) parts.push(err.trim());
          if (out.trim()) parts.push(out.trim());
          if (!timedOut && !err.trim() && !out.trim()) parts.push(redact(error.message));
          resolve({ ok: false, text: truncate(parts.join("\n\n")), commandLine });
          return;
        }

        // `ant` writes advisory notes (e.g. "multiple auth sources configured")
        // to stderr on success. Keep them, they explain which identity was used.
        const combined = err.trim() ? `${out.trimEnd()}\n\n[ant stderr] ${err.trim()}` : out;
        resolve({ ok: true, text: truncate(combined.trim() || "(no output)"), commandLine });
      },
    );
  });
}
