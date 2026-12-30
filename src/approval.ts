/**
 * The approval dialog on the 2026-07-28 protocol, where no session holds a
 * question open. Used by both servers; the bundle still asks the older way on
 * older clients (interactive.ts).
 */

import {
  CLIENT_CAPABILITIES_META_KEY,
  createRequestStateCodec,
  inputRequired,
  inputResponse,
  type ServerContext,
} from "@modelcontextprotocol/server";

import { APPROVAL_SCHEMA, refusedByUser, type DialogOutcome, type DialogRequest } from "./interactive.js";

/** What an approval is for. The arguments are hashed because the client can read this. */
interface Approval {
  tool: string;
  args: string;
}

const encoder = new TextEncoder();

async function fingerprint(input: Record<string, unknown>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify(input))));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Signs what the client must send back with the user's answer, under this connection's own key. */
export function approvalCodec(stateKey: string) {
  return createRequestStateCodec<Approval>({ key: encoder.encode(stateKey), ttlSeconds: 5 * 60 });
}

/** Whether this call came in on the protocol that carries everything in each request. */
export function isStateless(context: unknown): boolean {
  return Boolean((context as Partial<ServerContext> | undefined)?.mcpReq?.envelope);
}

/**
 * The first call returns the question. The client shows it and calls again with
 * the answer and a signed note of what was asked. Only an explicit approval of
 * the same tool with the same arguments passes. Clients that do not announce
 * dialogs skip this check; `confirm: true` and the write gate still apply.
 */
export async function askStateless(
  { toolName, message, input, context }: DialogRequest,
  stateKey: string,
): Promise<DialogOutcome> {
  const { mcpReq } = context as ServerContext;
  const args = await fingerprint(input);
  const asked = mcpReq.requestState<Approval>();
  const answer = inputResponse(mcpReq.inputResponses, "approval");

  if (answer.kind !== "missing") {
    if (!asked || asked.tool !== toolName || asked.args !== args) return refusedByUser(toolName, "the answer was for another call");
    if (answer.kind === "elicit" && answer.action === "accept" && answer.content?.approve === true) return { kind: "approved" };
    return refusedByUser(toolName, answer.kind === "elicit" ? answer.action : "no answer");
  }

  // The SDK's type for the envelope lists no keys; the key itself is exported.
  const envelope = mcpReq.envelope as Record<string, { elicitation?: unknown } | undefined> | undefined;
  if (!envelope?.[CLIENT_CAPABILITIES_META_KEY]?.elicitation) return { kind: "skipped" };

  return {
    kind: "pending",
    result: inputRequired({
      inputRequests: {
        approval: inputRequired.elicit({
          message,
          requestedSchema: { ...APPROVAL_SCHEMA, required: [...APPROVAL_SCHEMA.required] },
        }),
      },
      requestState: await approvalCodec(stateKey).mint({ tool: toolName, args }),
    }),
  };
}
