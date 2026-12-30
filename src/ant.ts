/**
 * Running the local `ant` binary.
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
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";

import { isRawAllowedSubcommand, isWrappedSubcommand } from "./allowlist.js";
import { INSTALL_HINT, IS_WINDOWS, resolveAntBinary } from "./binary.js";
import { MAX_CHILD_BYTES, PROFILE_NAME, config } from "./config.js";
import { askStateless, isStateless } from "./approval.js";
import { localOrganizationAccess, localOrganizations } from "./organizations.js";
import { redact, registerSecret } from "./redact.js";
import {
  AntError,
  EMPTY_LIST,
  capListArgs,
  displayCommandLine,
  truncate,
  type RunOptions,
  type RunResult,
  type Runtime,
} from "./runtime.js";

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
  if (/does not meet scope requirement|lacks a scope this endpoint accepts/i.test(output)) {
    hints.push(
      "In this bundle: the active ant profile was logged in without an inference or developer scope (an org:admin-only login does this). " +
        "Log in a separate profile for everyday use, or set an API key in the bundle's settings; keep the org:admin profile for the federation tools.",
    );
  }
  if (/flag provided but not defined|No help topic for/i.test(output)) {
    hints.push(
      "In this bundle: the installed ant CLI does not know this command or flag, so it is probably too old. " +
        (IS_WINDOWS ? "Install the latest release from https://github.com/anthropics/anthropic-cli/releases." : "Update it with `brew upgrade --cask ant`."),
    );
  }
  return hints.join("\n");
}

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

  // Never leak this server's own config into the child, whichever settings exist.
  for (const name of Object.keys(env)) if (name.startsWith("ANT_MCPB_")) delete env[name];

  // The admin key is for the Admin API only. It must never reach `ant`.
  delete env.ANTHROPIC_ADMIN_KEY;

  if (config.apiKey) {
    env.ANTHROPIC_API_KEY = config.apiKey;
    // With two organizations, a workspace named in the shell belongs to one of them at most.
    if (localOrganizations()) delete env.ANTHROPIC_WORKSPACE_ID;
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

/** By profile, because each organization has its own. */
const cachedTokens = new Map<string, { value: string; expiresAt: number }>();

/** Drop the cached token. Called on a 401 so the next call re-mints. */
export function invalidateOrgAdminToken(): void {
  cachedTokens.delete(config.orgAdminProfile);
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

  const cached = cachedTokens.get(profile);
  if (cached && cached.expiresAt > Date.now()) {
    // The redactor's list can belong to this call only, so the token goes on it every time.
    registerSecret(cached.value);
    return cached.value;
  }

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
  cachedTokens.set(profile, { value: token, expiresAt: Date.now() + 60_000 });
  return token;
}

/** Drop stderr lines that only restate this bundle's own configuration. */
export function quietNotes(stderr: string): string {
  return stderr
    .split("\n")
    .filter((line) => !(config.apiKey && /ANTHROPIC_API_KEY is set in your environment and overrides profile/i.test(line)))
    .join("\n")
    .trim();
}

/** Run `ant` with an argv array and no shell. The only spawn site in this server. */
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
        const body = out.trim() || (subcommand.at(-1) === "list" ? EMPTY_LIST : "(no output)");
        const combined = note ? `${body}\n\n[ant stderr] ${note}` : body;
        resolve({ ok: true, text: truncate(combined), commandLine });
      },
    );
  });
}

/** The runtime the stdio server installs: this machine's `ant`, and the bundle's settings page. */
/** Signs approval questions. This process serves one client and keeps nothing across restarts. */
export const APPROVAL_KEY = randomBytes(32).toString("hex");

export const localRuntime: Runtime = {
  kind: "local",
  run: runAnt,
  organizations: localOrganizationAccess,
  dialog: (request) => (isStateless(request.context) ? askStateless(request, APPROVAL_KEY) : null),
  orgAdminToken,
  invalidateOrgAdminToken,
  text: {
    adminKeyMissing:
      "This tool needs an Admin API key, which is not configured.\n\n" +
      "To enable it: open this bundle's settings and paste an Admin API key (created in the Claude Console " +
      "under Organization settings; it starts with sk-ant-admin). The key is stored in the OS keychain, is used " +
      "only by the Admin API tools in this bundle, and is never passed to the ant CLI.\n\n" +
      "Note that the Admin API is unavailable for individual accounts, and most of it is unavailable on " +
      "Claude Platform on AWS.",
    openWriteTier: "set Mode to write in the extension settings (ANT_MCPB_MODE=write), restart the server, then call again.",
    openDestructiveTier:
      "turn on Allow destructive in the extension settings (ANT_MCPB_ALLOW_DESTRUCTIVE=true), restart the server, then call again.",
    workspaceField:
      "Workspace to run this call in, e.g. wrkspc_01ABC. Defaults to the bundle's Workspace ID setting. Needed with an organization-level key.",
    dialogUnavailable:
      "If this client cannot show the dialog, the user can set \"Confirmation dialogs\" to off in this bundle's settings.",
  },
  audit(name, kind, outcome) {
    process.stderr.write(`[claude-platform] write ${name} kind=${kind} outcome=${outcome}\n`);
  },
};
