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

import type { RunOptions } from "./ant.js";
import { runAnt } from "./ant.js";
import type { AdminRequest } from "./admin/client.js";
import { adminRequest } from "./admin/client.js";
import { confirmWithUser } from "./interactive.js";
import { redactError } from "./redact.js";

export type Shape = z.ZodRawShape;

/**
 * What a tool wants done: spawn `ant`, make a direct HTTPS call, or just return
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

async function execute(plan: Plan): Promise<CallToolResult> {
  if ("text" in plan) return textResult(plan.text);

  if ("path" in plan) {
    const { note, ...request } = plan;
    const result = await adminRequest(request);
    return textResult(note && result.ok ? `${note}\n\n${result.text}` : result.text, !result.ok);
  }

  const { note, ...runOptions } = plan;
  const result = await runAnt(runOptions);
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
  const callback = async (input: z.infer<z.ZodObject<S>>): Promise<CallToolResult> => {
    try {
      return await execute(await handler(input));
    } catch (error) {
      return textResult(redactError(error), true);
    }
  };

  server.registerTool(
    name,
    {
      description,
      inputSchema: inputSchemaFor(schema),
      annotations: { readOnlyHint: true, openWorldHint: true },
      // MCP Apps: the nested key is the current form, the flat one is what
      // hosts built before the rename still read.
      ...(options.ui ? { _meta: { ui: { resourceUri: options.ui }, "ui/resourceUri": options.ui } } : {}),
    },
    // The SDK derives the callback's argument type through a conditional type on
    // its generic parameter, which TypeScript cannot resolve while `S` is still
    // generic here. The shapes match; the cast is only to close that gap.
    callback as unknown as ToolCallback<S>,
  );
}

const confirmField = z
  .boolean()
  .describe(
    "Must be true. The tool refuses to run without it. Set it only after the user has explicitly approved this specific change.",
  );

export function registerWriteTool<S extends Shape>(
  server: McpServer,
  name: string,
  description: string,
  schema: S,
  handler: Handler<S>,
): void {
  const withConfirm = { ...schema, confirm: confirmField } as S & { confirm: typeof confirmField };

  const callback = async (
    input: z.infer<z.ZodObject<S>> & { confirm: boolean },
  ): Promise<CallToolResult> => {
    if (input.confirm !== true) {
      return textResult(
        `Refused: ${name} changes state on the Claude Developer Platform and requires confirm=true. ` +
          "Ask the user to approve this specific change, then call again with confirm: true.",
        true,
      );
    }
    try {
      const { confirm: _confirm, ...rest } = input as Record<string, unknown>;
      // Second gate, in front of the person rather than the model. It can only
      // refuse: a client with no dialog support falls through unchanged.
      const dialog = await confirmWithUser(server, name, rest);
      if (dialog.kind === "refused") return textResult(dialog.reason, true);
      return await execute(await handler(rest as z.infer<z.ZodObject<S>>));
    } catch (error) {
      return textResult(redactError(error), true);
    }
  };

  server.registerTool(
    name,
    {
      description,
      inputSchema: inputSchemaFor(withConfirm),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    callback as unknown as ToolCallback<typeof withConfirm>,
  );
}
