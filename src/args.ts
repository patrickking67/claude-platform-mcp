/**
 * Building argv arrays for `ant`, and turning a user-supplied YAML/JSON spec file
 * into flags.
 *
 * Nothing here ever produces a shell string. `Args` accumulates individual argv
 * elements; `flagsFromBody` maps a parsed document onto a fixed, per-command
 * field table so an unexpected key is an error rather than an injected flag.
 */

import { readFile, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

import { parse as parseYaml } from "yaml";

import { AntError, assertNoFileReference } from "./runtime.js";

/** Accumulates argv elements. Every value lands as its own array entry. */
export class Args {
  private readonly parts: string[] = [];

  str(flag: string, value: string | undefined | null): this {
    if (value === undefined || value === null || value === "") return this;
    assertNoFileReference(value, `Value for ${flag}`);
    this.parts.push(flag, value);
    return this;
  }

  /** Like `str`, but an empty string is a meaningful value rather than "unset". */
  strAllowEmpty(flag: string, value: string | undefined | null): this {
    if (value === undefined || value === null) return this;
    assertNoFileReference(value, `Value for ${flag}`);
    this.parts.push(flag, value);
    return this;
  }

  num(flag: string, value: number | undefined | null): this {
    if (value === undefined || value === null) return this;
    if (!Number.isFinite(value)) throw new AntError(`Value for ${flag} is not a finite number.`);
    this.parts.push(flag, String(value));
    return this;
  }

  /** urfave/cli bool flags: `--flag=true` / `--flag=false`, one argv element. */
  bool(flag: string, value: boolean | undefined | null): this {
    if (value === undefined || value === null) return this;
    this.parts.push(`${flag}=${value ? "true" : "false"}`);
    return this;
  }

  /** Repeats the flag once per item. */
  list(flag: string, values: readonly string[] | undefined | null): this {
    if (!values) return this;
    for (const value of values) this.str(flag, value);
    return this;
  }

  /** JSON-encodes an object value. `ant` parses object flags as YAML/JSON. */
  json(flag: string, value: unknown): this {
    if (value === undefined || value === null) return this;
    const encoded = JSON.stringify(value);
    assertNoFileReference(encoded, `Value for ${flag}`);
    this.parts.push(flag, encoded);
    return this;
  }

  /** Appends pre-built argv elements. Used for secret-bearing flags. */
  rawPair(flag: string, value: string): this {
    this.parts.push(flag, value);
    return this;
  }

  build(): string[] {
    return [...this.parts];
  }
}

/** A YAML/JSON document key mapped onto the `ant` flag it feeds. */
export type FieldTable = Readonly<Record<string, string>>;

function appendValue(args: Args, flag: string, value: unknown, key: string, wholeArray: boolean): void {
  if (value === undefined || value === null) return;

  if (Array.isArray(value)) {
    // Single-value flags take the whole JSON array as one argv element; see
    // WHOLE_ARRAY_FLAGS. An empty array reaches the API as `[]`, which those
    // fields document as "clear it" — the correct meaning for a full
    // replacement, and different from omitting the key, which preserves.
    if (wholeArray) {
      args.json(flag, value);
      return;
    }
    for (const item of value) {
      if (typeof item === "string") args.str(flag, item);
      else if (typeof item === "number") args.num(flag, item);
      else if (typeof item === "boolean") args.rawPair(flag, String(item));
      else args.json(flag, item);
    }
    return;
  }
  if (typeof value === "object") {
    args.json(flag, value);
    return;
  }
  if (typeof value === "boolean") {
    args.bool(flag, value);
    return;
  }
  if (typeof value === "number") {
    args.num(flag, value);
    return;
  }
  if (typeof value === "string") {
    args.str(flag, value);
    return;
  }
  throw new AntError(`Unsupported value type for "${key}": ${typeof value}`);
}

/**
 * Flags whose array value must be sent as ONE argv element holding the whole
 * JSON array, rather than repeated once per element.
 *
 * `ant` declares each flag as either repeatable or single-valued, and `--help`
 * shows which: a repeatable flag prints as `--tool any [ --tool any ]`, a
 * single-valued one as `--tool value`. The same field is repeatable on a create
 * subcommand and single-valued on the matching update subcommand, so the
 * encoding cannot be chosen per resource — only per flag, per subcommand.
 *
 * Getting it wrong fails in both directions, verified against ant 1.21.0:
 *
 *   create + whole array  -> the CLI refuses it locally,
 *                            "sequence was used where mapping is expected"
 *   update + repeated     -> the CLI silently keeps only the LAST occurrence and
 *                            sends it as a bare object, e.g. `{"tools":{...}}`
 *                            where the API requires an array. The API answers
 *                            "Failed to parse request body: unexpected token {".
 *
 * The second is the dangerous one: nothing local complains, and the request is
 * both wrong and lossy.
 */
export const WHOLE_ARRAY_FLAGS: Readonly<Record<string, ReadonlySet<string>>> = {
  "beta:agents update": new Set(["--tool", "--skill", "--mcp-server"]),
  // --initial-event stays repeatable on update; --resource and --vault-id do not.
  "beta:deployments update": new Set(["--resource", "--vault-id"]),
};

const NO_WHOLE_ARRAY_FLAGS: ReadonlySet<string> = new Set();

/**
 * Map a plain object onto flags using a fixed field table.
 *
 * Unknown keys are rejected with the allowed set listed, which keeps a malformed
 * or hostile spec file from turning into arbitrary CLI flags.
 */
export function flagsFromBody(
  body: Record<string, unknown>,
  table: FieldTable,
  aliases: Readonly<Record<string, string>> = {},
  wholeArrayFlags: ReadonlySet<string> = NO_WHOLE_ARRAY_FLAGS,
): string[] {
  const args = new Args();
  const seenFlags = new Set<string>();

  for (const [key, value] of Object.entries(body)) {
    const canonical = aliases[key] ?? key;
    const flag = table[canonical];
    if (!flag) {
      throw new AntError(
        `Unknown field "${key}". Allowed fields: ${[...Object.keys(table), ...Object.keys(aliases)].sort().join(", ")}.`,
      );
    }
    if (seenFlags.has(flag)) {
      throw new AntError(`Field "${key}" conflicts with another field that also sets ${flag}.`);
    }
    seenFlags.add(flag);
    appendValue(args, flag, value, key, wholeArrayFlags.has(flag));
  }

  return args.build();
}

const MAX_SPEC_BYTES = 2 * 1024 * 1024;

/**
 * Validate a filesystem path supplied by a tool argument.
 *
 * Absolute paths only: a relative path would resolve against this server's own
 * working directory, which the caller cannot see and did not choose.
 */
export async function requireExistingFile(path: string, label: string): Promise<string> {
  if (!path || !isAbsolute(path)) {
    throw new AntError(`${label} must be an absolute path. Received: ${JSON.stringify(path)}`);
  }
  const full = resolve(path);
  let info;
  try {
    info = await stat(full);
  } catch {
    throw new AntError(`${label} does not exist: ${full}`);
  }
  if (!info.isFile()) throw new AntError(`${label} is not a file: ${full}`);
  return full;
}

export async function requireExistingDirectory(path: string, label: string): Promise<string> {
  if (!path || !isAbsolute(path)) {
    throw new AntError(`${label} must be an absolute path. Received: ${JSON.stringify(path)}`);
  }
  const full = resolve(path);
  let info;
  try {
    info = await stat(full);
  } catch {
    throw new AntError(`${label} does not exist: ${full}`);
  }
  if (!info.isDirectory()) throw new AntError(`${label} is not a directory: ${full}`);
  return full;
}

/** Read and parse a YAML (or JSON — YAML is a superset) spec file into an object. */
export async function readSpecFile(path: string, label: string): Promise<Record<string, unknown>> {
  const full = await requireExistingFile(path, label);
  const info = await stat(full);
  if (info.size > MAX_SPEC_BYTES) {
    throw new AntError(`${label} is ${info.size} bytes; the limit is ${MAX_SPEC_BYTES}.`);
  }

  const text = await readFile(full, "utf8");
  let parsed: unknown;
  try {
    parsed = parseYaml(text);
  } catch (error) {
    throw new AntError(`${label} is not valid YAML or JSON: ${(error as Error).message}`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AntError(`${label} must contain a YAML/JSON mapping at the top level.`);
  }
  return parsed as Record<string, unknown>;
}

/** Read a YAML/JSON file that must contain an array at the top level. */
export async function readSpecArrayFile(path: string, label: string): Promise<unknown[]> {
  const full = await requireExistingFile(path, label);
  const info = await stat(full);
  if (info.size > MAX_SPEC_BYTES) {
    throw new AntError(`${label} is ${info.size} bytes; the limit is ${MAX_SPEC_BYTES}.`);
  }

  const text = await readFile(full, "utf8");
  let parsed: unknown;
  try {
    parsed = parseYaml(text);
  } catch (error) {
    throw new AntError(`${label} is not valid YAML or JSON: ${(error as Error).message}`);
  }
  if (!Array.isArray(parsed)) {
    throw new AntError(`${label} must contain a YAML/JSON array at the top level.`);
  }
  return parsed;
}
