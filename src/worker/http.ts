/**
 * Runs an `ant` subcommand as the HTTPS request the CLI would have sent.
 *
 * Input is the argv the tools already build, so the tools stay the same for
 * both runtimes. The allowlist check stays in front, output goes through
 * `redact()` and the size cap, and a failing call is described by subcommand
 * and flag names only.
 */

import { apiFetch } from "../admin/client.js";
import { isWrappedSubcommand } from "../allowlist.js";
import { ANTHROPIC_VERSION, MAX_OUTPUT_CHARS, adminApiBase, config } from "../config.js";
import { redact, redactError } from "../redact.js";
import {
  AntError,
  EMPTY_LIST,
  capListArgs,
  displayCommandLine,
  truncate,
  type RunOptions,
  type RunResult,
} from "../runtime.js";
import { ROUTES, type BodyKind, type Route } from "./routes.js";

/** Pages fetched for one list call. Each is a subrequest, and a Worker invocation has a fixed number of those. */
const MAX_PAGES = 20;

/** Bytes read from one response before giving up. The text shown is capped lower, at MAX_OUTPUT_CHARS. */
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

export const API_KEY_MISSING =
  "This tool needs a Claude API key, and this connection has none.\n\n" +
  "To add one: disconnect this connector, connect it again, and fill in the Claude API key on the sign-in page. " +
  "Never paste a key into the conversation.";

/** Undo what `Args` does: `--flag=true` is one element, everything else is a flag and its value. */
export function parseArgs(args: readonly string[]): Map<string, string[]> {
  const flags = new Map<string, string[]>();
  const add = (flag: string, value: string): void => {
    const seen = flags.get(flag);
    if (seen) seen.push(value);
    else flags.set(flag, [value]);
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    const joined = /^(--[a-z0-9-]+)=(true|false)$/.exec(arg);
    if (joined?.[1] && joined[2]) {
      add(joined[1], joined[2]);
      continue;
    }
    const value = args[i + 1];
    if (!/^--[a-z0-9-]+$/.test(arg) || value === undefined) throw new AntError("Malformed arguments.");
    add(arg, value);
    i += 1;
  }
  return flags;
}

function parseJson(value: string, flag: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    throw new AntError(`The value for ${flag} is not valid JSON.`);
  }
}

function one(values: readonly string[], flag: string): string {
  if (values.length !== 1) throw new AntError(`${flag} was given ${values.length} times.`);
  return values[0] ?? "";
}

function bodyValue(values: readonly string[], flag: string, kind: BodyKind): unknown {
  switch (kind) {
    case "text":
      return one(values, flag);
    case "number": {
      const parsed = Number(one(values, flag));
      if (!Number.isFinite(parsed)) throw new AntError(`The value for ${flag} is not a number.`);
      return parsed;
    }
    case "json":
      return parseJson(one(values, flag), flag);
    case "any": {
      const value = one(values, flag);
      return value.startsWith("{") ? parseJson(value, flag) : value;
    }
    case "array": {
      const parsed = parseJson(one(values, flag), flag);
      if (!Array.isArray(parsed)) throw new AntError(`The value for ${flag} is not an array.`);
      return parsed;
    }
    case "text[]":
      return [...values];
    case "json[]":
      return values.map((value) => parseJson(value, flag));
  }
}

export interface ApiRequest {
  method: Route["method"];
  path: string;
  query: URLSearchParams;
  beta?: string;
  body?: Record<string, unknown>;
  /** Client-side cap on list items; never sent. */
  maxItems?: number;
  files?: string;
}

/** Map a subcommand and its argv onto one request. Pure, so the recorded CLI requests can be replayed against it. */
export function toRequest(subcommand: readonly string[], args: readonly string[]): ApiRequest {
  const name = subcommand.join(" ");
  const route = ROUTES[name];
  if (!route) throw new AntError(`\`ant ${name}\` has no HTTPS equivalent here.`);

  const flags = parseArgs(args);
  const take = (flag: string): string[] | undefined => {
    const values = flags.get(flag);
    flags.delete(flag);
    return values;
  };

  const path = route.path.replace(/\{([a-z-]+)\}/g, (_match, flag: string) => {
    const value = one(take(`--${flag}`) ?? [], `--${flag}`);
    // encodeURIComponent leaves dots alone, and a URL parser resolves "." and ".." segments.
    if (/^\.*$/.test(value)) throw new AntError(`--${flag} is not a valid ID.`);
    return encodeURIComponent(value);
  });

  const query = new URLSearchParams();
  for (const [flag, param] of Object.entries(route.query ?? {})) {
    const values = take(flag);
    if (!values) continue;
    if (param.endsWith("[]")) for (const value of values) query.append(param, value);
    else query.set(param, one(values, flag));
  }

  let body: Record<string, unknown> | undefined;
  for (const [flag, [field, kind]] of Object.entries(route.body ?? {})) {
    const values = take(flag);
    if (values) (body ??= {})[field] = bodyValue(values, flag, kind);
  }

  const maxItems = take("--max-items");
  if (flags.size > 0) throw new AntError(`Unsupported flags for \`ant ${name}\`: ${[...flags.keys()].join(", ")}.`);

  return {
    method: route.method,
    path,
    query,
    ...(route.beta ? { beta: route.beta } : {}),
    ...(body ? { body } : {}),
    ...(maxItems ? { maxItems: Number(one(maxItems, "--max-items")) } : {}),
    ...(route.files ? { files: route.files } : {}),
  };
}

export function apiHeaders(options: { beta?: string; workspaceId?: string } = {}): Record<string, string> {
  if (!config.apiKey) throw new AntError(API_KEY_MISSING);
  const workspace = options.workspaceId ?? config.workspaceId;
  return {
    "x-api-key": config.apiKey,
    "anthropic-version": ANTHROPIC_VERSION,
    ...(options.beta ? { "anthropic-beta": options.beta } : {}),
    ...(workspace ? { "anthropic-workspace-id": workspace } : {}),
  };
}

function timeoutError(ms: number): AntError {
  return new AntError(`Timed out after ${Math.round(ms / 1000)}s.`);
}

/** Read a body as text, stopping at a byte or line limit instead of buffering whatever arrives. */
async function readText(response: Response, maxLines = Infinity): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  let lines = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    bytes += value.byteLength;
    for (const byte of value) if (byte === 10) lines += 1;
    text += decoder.decode(value, { stream: true });
    if (lines >= maxLines) {
      await reader.cancel();
      return text.split("\n").slice(0, maxLines).join("\n");
    }
    if (bytes > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      return text;
    }
  }
}

/** What to try next, for the failures whose cause is not obvious from the API's own message. */
export function hint(status: number, body: string): string {
  if (/not scoped to a workspace/i.test(body)) {
    return "This API key belongs to the organization, not to one workspace. Pass workspace_id (ant_list_workspaces shows the IDs), or reconnect and fill in the workspace ID.";
  }
  if (/scope requirement workspace:/i.test(body)) {
    return "This API key does not have the scope that endpoint needs. Creating a key inside the workspace is the usual fix; then reconnect with it.";
  }
  if (status === 401) return "The Claude API key was rejected. It may have been revoked and needs replacing. Call ant_test_connection to check every key.";
  if (status === 404) return "Nothing has that ID in this workspace. Check it with the matching list tool, or pass workspace_id.";
  if (status === 429) return "Rate limited. Wait a minute, then try again.";
  return "";
}

interface ListPage {
  data: unknown[];
  next_page?: string | null;
  has_more?: boolean;
  last_id?: string | null;
}

function asList(raw: string): ListPage | null {
  try {
    const parsed = JSON.parse(raw) as { data?: unknown };
    return Array.isArray(parsed?.data) ? (parsed as ListPage) : null;
  } catch {
    return null;
  }
}

export async function runHttp(options: RunOptions): Promise<RunResult> {
  const name = options.subcommand.join(" ");
  const args = capListArgs(options.subcommand, options.args ?? []);
  const commandLine = displayCommandLine([], options.subcommand, args);
  const failed = (text: string): RunResult => ({ ok: false, text: redact(text), commandLine });

  if (options.raw || !isWrappedSubcommand(options.subcommand)) {
    return failed(`Refused: \`ant ${name}\` is not on this server's allowlist.`);
  }

  const timeoutMs = options.timeoutMs ?? config.timeoutMs;
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const request = toRequest(options.subcommand, args);
    const headers = apiHeaders({ beta: request.beta, workspaceId: options.workspaceId });

    const send = async (query: URLSearchParams): Promise<Response> => {
      const search = query.toString();
      let body: BodyInit | undefined;
      const extra: Record<string, string> = {};
      if (request.files) {
        const form = new FormData();
        for (const [field, value] of Object.entries(request.body ?? {})) form.set(field, String(value));
        for (const file of options.uploads ?? []) {
          form.append(request.files, new Blob([file.content], { type: file.type ?? "application/octet-stream" }), file.name);
        }
        body = form;
      } else if (request.body) {
        body = JSON.stringify(request.body);
        extra["content-type"] = "application/json";
      }
      return apiFetch(`${adminApiBase()}${request.path}${search ? `?${search}` : ""}`, {
        method: request.method,
        headers: { ...headers, ...extra },
        ...(body === undefined ? {} : { body }),
        signal,
      });
    };

    const isList = options.subcommand.at(-1) === "list";
    // Batch results are JSONL, one item a line; every other response is a document.
    const maxLines = !isList && request.maxItems && request.maxItems > 0 ? request.maxItems : undefined;
    const response = await send(request.query);
    const raw = await readText(response, maxLines);
    if (!response.ok) {
      const advice = hint(response.status, raw);
      return failed(`HTTP ${response.status} from \`${commandLine}\`.${advice ? ` ${advice}` : ""}\n\n${truncate(raw)}`);
    }

    const first = isList ? asList(raw) : null;
    if (!first) return { ok: true, text: truncate(redact(raw)) || "(no output)", commandLine };

    // One page unless the call asked for more items than the page held.
    const wanted = request.maxItems === undefined ? first.data.length : request.maxItems < 0 ? Infinity : request.maxItems;
    const items = [...first.data];
    let last = first;
    let size = raw.length;
    for (let page = 1; page < MAX_PAGES && items.length < wanted && size < MAX_OUTPUT_CHARS; page += 1) {
      const query = new URLSearchParams(request.query);
      if (last.next_page) query.set("page", last.next_page);
      else if (last.has_more && last.last_id && !query.has("before_id")) query.set("after_id", last.last_id);
      else break;
      const next = await send(query);
      const text = await readText(next);
      const parsed = next.ok ? asList(text) : null;
      if (!parsed) return failed(`HTTP ${next.status} on page ${page + 1} of \`${commandLine}\`.\n\n${truncate(text)}`);
      items.push(...parsed.data);
      size += text.length;
      last = parsed;
    }
    if (items.length === 0) return { ok: true, text: EMPTY_LIST, commandLine };
    // The last page's cursor stays in, so the caller can carry on from there.
    return { ok: true, text: truncate(redact(JSON.stringify({ ...last, data: items.slice(0, wanted) }, null, 2))), commandLine };
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") return failed(timeoutError(timeoutMs).message);
    return failed(redactError(error));
  }
}

/** Text up to this size is returned in the reply; anything larger, or not text, becomes a link. */
const MAX_INLINE_TEXT = MAX_OUTPUT_CHARS;

/** Fetch a file's content for the reply, or say that it needs a link (`tooBig` is the file's ID). */
export async function downloadFile(options: RunOptions): Promise<RunResult | { tooBig: string }> {
  const args = options.args ?? [];
  const commandLine = displayCommandLine([], options.subcommand, args);
  const failed = (text: string): RunResult => ({ ok: false, text: redact(text), commandLine });
  try {
    const fileId = parseArgs(args).get("--file-id")?.[0] ?? "";
    const response = await openFile(fileId, options.workspaceId, AbortSignal.timeout(config.timeoutMs));
    if (!response.ok) {
      const raw = await readText(response);
      return failed(`HTTP ${response.status} from \`${commandLine}\`. ${hint(response.status, raw)}\n\n${truncate(raw)}`);
    }
    const type = response.headers.get("content-type") ?? "";
    const length = Number(response.headers.get("content-length") ?? NaN);
    const isText = /^text\/|[/+](json|xml|yaml|csv|javascript)\b/i.test(type);
    if (!isText || !(length <= MAX_INLINE_TEXT)) {
      await response.body?.cancel();
      return { tooBig: fileId };
    }
    return { ok: true, text: redact(await readText(response)) || "(the file is empty)", commandLine };
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") return failed(timeoutError(config.timeoutMs).message);
    return failed(redactError(error));
  }
}

export function openFile(fileId: string, workspaceId?: string, signal?: AbortSignal): Promise<Response> {
  const request = toRequest(["beta:files", "download"], ["--file-id", fileId]);
  return apiFetch(`${adminApiBase()}${request.path}`, {
    method: "GET",
    headers: apiHeaders({ workspaceId }),
    ...(signal ? { signal } : {}),
  });
}

/** Pass a browser's multipart form straight on to the Files API, without holding the file in memory. */
export function uploadForm(form: Request, workspaceId?: string): Promise<Response> {
  return apiFetch(`${adminApiBase()}/v1/files`, {
    method: "POST",
    headers: { ...apiHeaders({ workspaceId }), "content-type": form.headers.get("content-type") ?? "" },
    body: form.body,
  });
}
