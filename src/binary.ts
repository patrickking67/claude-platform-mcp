/**
 * Where the local `ant` binary is, and what to say when it is missing. Nothing
 * here runs it; ant.ts is the only module that spawns a process.
 */

import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import { config } from "./config.js";

export const IS_WINDOWS = process.platform === "win32";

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
