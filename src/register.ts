/**
 * Tool registration helpers.
 *
 * Two shapes only:
 *   registerReadTool  — annotations { readOnlyHint: true }, no confirmation
 *   registerWriteTool — annotations { readOnlyHint: false, destructiveHint: true },
 *                       plus a required `confirm` argument the handler refuses to
 *                       run without, then a user-facing approval dialog where
 *                       the client supports one (see interactive.ts).
 *
 * Every handler funnels its result through `redact()` and returns errors as text
 * with `isError: true` rather than throwing, so a failure explains itself to the
 * model instead of surfacing as a transport fault.
 */

import type { McpServer, ToolCallback } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import type { AdminRequest } from "./admin/client.js";
import { adminRequest } from "./admin/client.js";
import { MAX_OUTPUT_CHARS, config } from "./config.js";
import { confirmWithUser, isIrreversible } from "./interactive.js";
import { redactError } from "./redact.js";
import { requestScope } from "./scope.js";
import { runtime, type KeyKind, type RunOptions } from "./runtime.js";

export type Shape = z.ZodRawShape;

/**
 * What a tool wants done: run an `ant` subcommand, make a direct HTTPS call, or just return
 * text. All three funnel through the same confirmation gate and the same
 * redaction, so an Admin API tool cannot accidentally skip either.
 */
export type Plan =
  | (RunOptions & { note?: string })
  | (AdminRequest & { note?: string })
  | { text: string };

type Handler<S extends Shape> = (input: z.infer<z.ZodObject<S>>) => Promise<Plan>;

function textResult(text: string, isError = false): CallToolResult {
  return { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) };
}


const ACRONYMS: Record<string, string> = { api: "API", mcp: "MCP", oauth: "OAuth", rbac: "RBAC", ui: "UI", id: "ID" };

/**
 * Sentence-case display name from a tool name, with no vendor prefix:
 * ant_list_api_keys -> "List API keys". Acronyms keep their casing. Hosts
 * already group tools under the server's name, so the title does not repeat it.
 */
export function titleFromName(name: string): string {
  // Product names keep their casing, like acronyms.
  const words = name.replace(/^ant_/, "").replace(/(^|_)claude_code(_|$)/, "$1Claude Code$2").split("_");
  return words
    .map((w, i) => ACRONYMS[w] ?? (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(" ");
}

/** Writes whose repeat changes nothing more (STANDARD.md A4). */
const IDEMPOTENT_WRITE = /^ant_(update|rename|archive|pause|unpause|delete|remove|cancel|redact)_/;

/** The only tool that reaches a destination the account does not control: the credential's own MCP server. */
const OPEN_WORLD = new Set(["ant_run_vault_oauth_validation"]);

export type WriteKind = "write" | "destructive";

/** A workspace ID as the API spells it. */
export const WORKSPACE_ID = /^wrkspc_[A-Za-z0-9]{1,64}$/;

/** Tools that drive the CLI but are not scoped to a workspace. */
const UNSCOPED = new Set(["ant_status_auth", "ant_view_costs", "ant_view_usage", "ant_view_workspaces"]);

let workspaceScoped = false;

/**
 * Register a group of CLI tools with an optional per-call `workspace_id`.
 *
 * Organization-level and personal API keys are not bound to a workspace, so
 * the API needs the Anthropic-Workspace-Id header on every call. The bundle's
 * Workspace ID setting is the default; this lets one call reach another
 * workspace without changing settings. The value is validated and travels as
 * ANTHROPIC_WORKSPACE_ID in the child environment, never in argv.
 */
export function withWorkspaceScope(register: () => void): void {
  workspaceScoped = true;
  try {
    register();
  } finally {
    workspaceScoped = false;
  }
}

const workspaceField = () => z.string().regex(WORKSPACE_ID).optional().describe(runtime().text.workspaceField);

/** Tools about the server or the whole connection. They run no call in an organization, or cover all of them. */
const WHOLE_CONNECTION = new Set([
  "ant_status_server",
  "ant_status_gate",
  "ant_status_auth",
  "ant_test_connection",
  "ant_list_playbooks",
  "ant_get_playbook",
]);

/** Call while registering: which group a tool is in is known only then. */
function keyKind(name: string): KeyKind {
  if (/_(service_accounts?|federation_(issuers?|rules?))(_|$)/.test(name)) return "profile";
  return name === "ant_run_command" || (workspaceScoped && !UNSCOPED.has(name)) ? "api" : "admin";
}

/**
 * The `organization` argument, where a connection reaches more than one. It is
 * required then, so that a call can never land in the wrong organization by
 * default. Null means no connected organization has the key this tool needs,
 * and the tool is left out.
 */
function organizationShape(name: string): Shape | null {
  const access = runtime().organizations?.();
  if (!access || WHOLE_CONNECTION.has(name)) return {};
  const [first, ...others] = access.withKey(keyKind(name));
  if (!first) return null;
  const names = [first, ...others].map(({ id, name: label }) => `${id} (${label})`).join(", ");
  const field = z
    .enum([first.id, ...others.map(({ id }) => id)])
    .describe(`Organization to run this in: ${names}. If the conversation does not say which, ask; do not guess.`);
  return { organization: access.all.length > 1 ? field : field.default(first.id) };
}

function scopeShape<S extends Shape>(name: string, schema: S): { shape: S; scoped: boolean } | null {
  const organization = organizationShape(name);
  if (!organization) return null;
  const base = { ...organization, ...schema } as S;
  if (!workspaceScoped || UNSCOPED.has(name) || "workspace_id" in schema) return { shape: base, scoped: false };
  return { shape: { ...base, workspace_id: workspaceField() } as S, scoped: true };
}

/** Run a call on the keys of the organization it names, and take that argument off its input. */
function inOrganization<T>(input: Record<string, unknown>, work: (rest: Record<string, unknown>) => Promise<T>): Promise<T> {
  const access = runtime().organizations?.();
  const { organization, ...rest } = input;
  if (!access || typeof organization !== "string") return work(input);
  return access.enter(organization, () => work(rest));
}

/** Pull workspace_id off the input and attach it to a CLI plan. */
async function planWithScope<S extends Shape>(
  handler: Handler<S>,
  input: Record<string, unknown>,
  scoped: boolean,
): Promise<Plan> {
  if (!scoped) return handler(input as z.infer<z.ZodObject<S>>);
  const { workspace_id: workspaceId, ...rest } = input;
  const plan = await handler(rest as z.infer<z.ZodObject<S>>);
  if (typeof workspaceId === "string" && "subcommand" in plan) return { ...plan, workspaceId };
  return plan;
}

const installedWriteTools: string[] = [];

/** Every write and destructive tool registered, for ant_status_gate. The Worker's list belongs to the request. */
export function writeToolNames(): string[] {
  return requestScope.getStore()?.writeTools ?? installedWriteTools;
}

/** Destructive tier (STANDARD.md G2/A3): everything the platform cannot give back. */
export function kindOf(name: string): WriteKind {
  return isIrreversible(name) ? "destructive" : "write";
}

/**
 * The write gate (STANDARD.md G1/G2/G5). Returns a refusal, or null when the
 * call may proceed. Checked before anything reaches ant or the Admin API.
 */
export function gateRefusal(name: string): string | null {
  const kind = kindOf(name);
  if (config.mode !== "write") {
    return (
      `Refused: ${name} changes state on the Claude Developer Platform and this server is read-only. Nothing was sent.\n` +
      `Next step: ${runtime().text.openWriteTier}`
    );
  }
  if (kind === "destructive" && !config.allowDestructive) {
    return (
      `Refused: ${name} is in the destructive tier (it cannot be undone with these tools) and destructive tools are off. Nothing was sent.\n` +
      `Next step: ${runtime().text.openDestructiveTier}`
    );
  }
  return null;
}

/** One line per write attempt, never the arguments (STANDARD.md G7). */
function auditWrite(name: string, outcome: string): void {
  runtime().audit(name, kindOf(name), outcome);
}

async function execute(plan: Plan): Promise<CallToolResult> {
  if ("text" in plan) return textResult(plan.text);

  if ("path" in plan) {
    const { note, ...request } = plan;
    const result = await adminRequest(request);
    return textResult(note && result.ok ? `${note}\n\n${result.text}` : result.text, !result.ok);
  }

  const { note, ...runOptions } = plan;
  const result = await runtime().run(runOptions);
  const body = note ? `${note}\n\n${result.text}` : result.text;
  return textResult(body, !result.ok);
}

/**
 * The schema a client sees for a tool's input.
 *
 * The SDK converts input schemas in zod 4's input mode, which leaves
 * `additionalProperties` out of a plain object; under zod 3 the same tools
 * published `additionalProperties: false`. The metadata keeps that contract.
 * Parsing does not change: unknown keys are still stripped, not rejected. An
 * empty shape is passed through, as the SDK has always published it without
 * the key.
 */
function inputSchemaFor<S extends Shape>(shape: S): S {
  if (Object.keys(shape).length === 0) return shape;
  // Typed as the shape so registerTool infers the same callback arguments; the
  // SDK accepts a zod object here as well as a raw shape.
  return z.object(shape).meta({ additionalProperties: false }) as unknown as S;
}

/**
 * Apply the runtime's replacement for this tool, if it has one. Null means the
 * tool is left out. Runs before anything is registered, so a replaced tool goes
 * through the same gate, dialog and redaction as the original.
 */
function variantOf<S extends Shape>(
  name: string,
  original: { description: string; schema: S; handler: Handler<S> },
): { description: string; schema: S; handler: Handler<S> } | null {
  const variant = runtime().variants?.[name];
  if (variant === null) return null;
  if (variant === undefined) return original;
  return {
    description: variant.description ?? original.description,
    schema: (variant.schema as S | undefined) ?? original.schema,
    handler: variant.handler ?? original.handler,
  };
}

export interface ReadToolOptions {
  /**
   * URI of a `ui://` resource a supporting host renders this tool's result in.
   * Read tools only, on purpose: a view can call the tool it belongs to, and a
   * view must never be a way to reach something that changes state.
   */
  ui?: string;
}

export function registerReadTool<S extends Shape>(
  server: McpServer,
  name: string,
  description: string,
  schema: S,
  handler: Handler<S>,
  options: ReadToolOptions = {},
): void {
  const variant = variantOf(name, { description, schema, handler });
  if (!variant) return;
  ({ description, schema, handler } = variant);
  const scope = scopeShape(name, schema);
  if (!scope) return;
  const { shape, scoped } = scope;
  const kind = keyKind(name);
  const callback = async (input: z.infer<z.ZodObject<S>>): Promise<CallToolResult> => {
    try {
      const result = await inOrganization(input as Record<string, unknown>, async (rest) =>
        execute(await planWithScope(handler, rest, scoped)),
      );
      const access = options.ui ? runtime().organizations?.() : undefined;
      // The view offers these to switch between. Hosts pass _meta to the view, not to the model.
      return access ? { ...result, _meta: { "claude-platform/organizations": access.withKey(kind) } } : result;
    } catch (error) {
      return textResult(redactError(error), true);
    }
  };

  server.registerTool(
    name,
    {
      title: titleFromName(name),
      description,
      inputSchema: inputSchemaFor(shape),
      annotations: { title: titleFromName(name), readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: {
        // Claude Code persists text results over 50,000 characters to a file
        // unless a tool declares more. Match this server's own output cap.
        "anthropic/maxResultSizeChars": MAX_OUTPUT_CHARS,
        // MCP Apps: the nested key is the current form, the flat one is what
        // hosts built before the rename still read.
        ...(options.ui ? { ui: { resourceUri: options.ui }, "ui/resourceUri": options.ui } : {}),
      },
    },
    // The SDK derives the callback's argument type through a conditional type on
    // its generic parameter, which TypeScript cannot resolve while `S` is still
    // generic here. The shapes match; the cast is only to close that gap.
    callback as unknown as ToolCallback<S>,
  );
}

const confirmField = z
  .literal(true)
  .describe(
    "Must be true. Set it only after the user has explicitly approved this specific change.",
  );

export function registerWriteTool<S extends Shape>(
  server: McpServer,
  name: string,
  description: string,
  schema: S,
  handler: Handler<S>,
): void {
  const variant = variantOf(name, { description, schema, handler });
  if (!variant) return;
  ({ description, schema, handler } = variant);
  const scope = scopeShape(name, schema);
  if (!scope) return;
  const { shape, scoped } = scope;
  writeToolNames().push(name);
  const withConfirm = { ...shape, confirm: confirmField } as S & { confirm: typeof confirmField };

  const callback = async (
    input: z.infer<z.ZodObject<S>> & { confirm: true },
    context: unknown,
  ): Promise<CallToolResult> => {
    // Gate first: nothing is resolved, spawned or sent while it is shut.
    const refusal = gateRefusal(name);
    if (refusal) {
      auditWrite(name, "refused");
      return textResult(refusal, true);
    }
    if (input.confirm !== true) {
      auditWrite(name, "refused");
      return textResult(
        `Refused: ${name} requires confirm: true. Nothing was sent.\n` +
          "Next step: ask the user to approve this specific change, then call again with confirm: true.",
        true,
      );
    }
    try {
      const { confirm: _confirm, ...rest } = input as Record<string, unknown>;
      // Second check, in front of the person rather than the model. It can only
      // refuse: a client with no dialog support falls through unchanged.
      const dialog = await confirmWithUser(server, name, rest, context);
      if (dialog.kind === "pending") {
        auditWrite(name, "asked");
        return dialog.result as CallToolResult;
      }
      if (dialog.kind === "refused") {
        auditWrite(name, "refused");
        return textResult(dialog.reason, true);
      }
      return await inOrganization(rest, async (args) => {
        const result = await execute(await planWithScope(handler, args, scoped));
        auditWrite(name, result.isError ? "failed" : "applied");
        return result;
      });
    } catch (error) {
      auditWrite(name, "failed");
      return textResult(redactError(error), true);
    }
  };

  server.registerTool(
    name,
    {
      title: titleFromName(name),
      description,
      inputSchema: inputSchemaFor(withConfirm),
      annotations: {
        title: titleFromName(name),
        readOnlyHint: false,
        destructiveHint: kindOf(name) === "destructive",
        idempotentHint: IDEMPOTENT_WRITE.test(name),
        openWorldHint: OPEN_WORLD.has(name),
      },
    },
    callback as unknown as ToolCallback<typeof withConfirm>,
  );
}
