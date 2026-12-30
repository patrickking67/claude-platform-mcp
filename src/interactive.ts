/**
 * A second, human-facing confirmation for write tools.
 *
 * `confirm: true` is set by the model, so it only proves the model decided to
 * go ahead. Where the client supports MCP elicitation, the server can also put
 * a dialog in front of the person and wait for their answer. That answer never
 * passes through the model.
 *
 * This only ever adds a check. `confirm: true` is still required first, and a
 * client without elicitation behaves exactly as before. Once a dialog has been
 * requested, every outcome other than an explicit approval refuses the call:
 * decline, cancel, an unticked box, a timeout, or a client error.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { config } from "./config.js";
import { redact } from "./redact.js";
import { runtime } from "./runtime.js";

/** How long a dialog may stay open before the call is refused. */
const DIALOG_TIMEOUT_MS = 5 * 60 * 1000;

/** Cap on the argument preview shown in the dialog. */
const PREVIEW_CHARS = 1500;

/**
 * Tools whose effect cannot be undone from this bundle: the verb is terminal
 * (archive, delete, remove, redact, cancel, rotate), or the tool can do any of
 * those (`ant_run_command`), or it can switch a credential off (`ant_update_api_key`).
 */
const IRREVERSIBLE_VERB = /^ant_(archive|delete|remove|redact|cancel|rotate)_/;
const IRREVERSIBLE_NAMES = new Set(["ant_run_command", "ant_update_api_key"]);

export function isIrreversible(toolName: string): boolean {
  return IRREVERSIBLE_VERB.test(toolName) || IRREVERSIBLE_NAMES.has(toolName);
}

/** Whether this tool gets a dialog under the configured mode. */
export function wantsDialog(toolName: string): boolean {
  if (config.confirmDialogs === "off") return false;
  if (config.confirmDialogs === "all") return true;
  return isIrreversible(toolName);
}

/**
 * The arguments as the person will see them. Redacted and capped like any other
 * output. No tool takes a secret value as an argument (secret-bearing tools take
 * a file path), so this shows identifiers and paths, not credentials.
 */
function preview(input: Record<string, unknown>): string {
  let text: string;
  try {
    text = JSON.stringify(input, null, 2) ?? "{}";
  } catch {
    text = "(arguments could not be rendered)";
  }
  text = redact(text);
  return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}\n... (truncated)` : text;
}

export type DialogOutcome =
  | { kind: "skipped" }
  | { kind: "approved" }
  | { kind: "refused"; reason: string }
  /** The dialog travels as this call's result; the client calls again with the answer. */
  | { kind: "pending"; result: unknown };

/** What a runtime needs to show the dialog its own way. */
export interface DialogRequest {
  toolName: string;
  message: string;
  input: Record<string, unknown>;
  /** The SDK's handler context, passed through untouched. */
  context: unknown;
}

/** The one question every dialog asks. */
export const APPROVAL_SCHEMA = {
  type: "object",
  properties: {
    approve: {
      type: "boolean",
      title: "Approve this change",
      description: "Leave unticked to refuse.",
      default: false,
    },
  },
  required: ["approve"],
} as const;

export function refusedByUser(toolName: string, action: string): DialogOutcome {
  return {
    kind: "refused",
    reason:
      `Refused: the user did not approve ${toolName} in the confirmation dialog (${action}). ` +
      "Nothing was changed. Do not call it again unless the user asks for it again.",
  };
}

export async function confirmWithUser(
  server: McpServer,
  toolName: string,
  input: Record<string, unknown>,
  context?: unknown,
): Promise<DialogOutcome> {
  if (!wantsDialog(toolName)) return { kind: "skipped" };

  const irreversible = isIrreversible(toolName);
  const message =
    `Claude Platform: approve ${toolName}?\n\n` +
    (irreversible ? "This cannot be undone with these tools.\n\n" : "") +
    `Arguments:\n${preview(input)}`;

  const { dialog, text } = runtime();
  const own = dialog?.({ toolName, message, input, context });
  if (own) return own;

  // No capability declared means no dialog exists to show; the confirm argument
  // remains the gate, as it was before this module existed.
  if (!server.server.getClientCapabilities()?.elicitation) return { kind: "skipped" };

  try {
    const result = await server.server.elicitInput(
      {
        mode: "form",
        message,
        requestedSchema: { ...APPROVAL_SCHEMA, required: [...APPROVAL_SCHEMA.required] },
      },
      { timeout: DIALOG_TIMEOUT_MS },
    );
    if (result.action === "accept" && result.content?.approve === true) return { kind: "approved" };
    return refusedByUser(toolName, result.action);
  } catch {
    // The client's error text is not relayed: it is not ours to vouch for.
    return {
      kind: "refused",
      reason:
        `Refused: ${toolName} needs the user's approval in a confirmation dialog, and the dialog failed or timed out. ` +
        `Nothing was changed. ${text.dialogUnavailable}`,
    };
  }
}
