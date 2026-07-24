import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { Args, flagsFromBody, readSpecArrayFile, readSpecFile, type FieldTable } from "../args.js";
import { registerReadTool, registerWriteTool } from "../register.js";

const SESSION_CREATE_FIELDS: FieldTable = {
  agent: "--agent",
  environment_id: "--environment-id",
  initial_events: "--initial-event",
  metadata: "--metadata",
  resources: "--resource",
  title: "--title",
  vault_ids: "--vault-id",
};

const SESSION_ALIASES = {
  agent_id: "agent",
  initial_event: "initial_events",
  resource: "resources",
  vault_id: "vault_ids",
} as const;

export function registerSessionTools(server: McpServer): void {
  registerReadTool(
    server,
    "sessions_list",
    "List agent sessions, newest first. Use this to find a session ID, to check which sessions a deployment produced, or to sweep for sessions in a given status. Filter by agent_id, deployment_id, memory_store_id, or one or more status values before widening the time range.",
    {
      agent_id: z.string().optional().describe("Only sessions created with this agent ID."),
      agent_version: z.number().int().optional().describe("Only this agent version. Requires agent_id."),
      deployment_id: z.string().optional().describe("Only sessions created by this deployment ID."),
      memory_store_id: z.string().optional().describe("Only sessions that mounted this memory store."),
      status: z.array(z.string()).optional().describe("Session statuses to match, e.g. [\"running\", \"failed\"]."),
      order: z.enum(["asc", "desc"]).optional().describe("Sort by created_at. Default desc (newest first)."),
      include_archived: z.boolean().optional().describe("Include archived sessions. Default false."),
      limit: z.number().int().min(1).max(100).optional().describe("Maximum results to return."),
      page: z.string().optional().describe("Pagination cursor from a previous response's next_page."),
      created_at_gte: z.string().optional().describe("RFC 3339 timestamp; sessions created at or after this time."),
      created_at_lte: z.string().optional().describe("RFC 3339 timestamp; sessions created at or before this time."),
    },
    async (input) => ({
      subcommand: ["beta:sessions", "list"],
      args: new Args()
        .str("--agent-id", input.agent_id)
        .num("--agent-version", input.agent_version)
        .str("--deployment-id", input.deployment_id)
        .str("--memory-store-id", input.memory_store_id)
        .list("--status", input.status)
        .str("--order", input.order)
        .bool("--include-archived", input.include_archived)
        .num("--limit", input.limit)
        .str("--page", input.page)
        .str("--created-at-gte", input.created_at_gte)
        .str("--created-at-lte", input.created_at_lte)
        .build(),
    }),
  );

  registerReadTool(
    server,
    "sessions_get",
    "Fetch one session's current state: status, agent and environment binding, mounted resources, title, and metadata. Use this to answer \"what is this session doing right now\" or \"why did it stop\". For the actual conversation and tool calls, use sessions_events instead.",
    { session_id: z.string().min(1).describe("Session ID, e.g. ses_01ABC...") },
    async (input) => ({
      subcommand: ["beta:sessions", "retrieve"],
      args: new Args().str("--session-id", input.session_id).build(),
    }),
  );

  registerReadTool(
    server,
    "sessions_events",
    "List the event stream of one session in chronological order — user messages, agent messages, tool use, tool results, status changes. This is the tool for reading what actually happened inside a session. Event streams get long: filter with `types` (e.g. [\"agent.tool_use\"]) and a modest `limit` before pulling everything.",
    {
      session_id: z.string().min(1).describe("Session ID, e.g. ses_01ABC..."),
      types: z
        .array(z.string())
        .optional()
        .describe("Event types to include, e.g. [\"user.message\", \"agent.tool_use\"]. Omit for all types."),
      order: z.enum(["asc", "desc"]).optional().describe("Sort by processed_at. Default asc (chronological)."),
      limit: z.number().int().min(1).max(1000).optional().describe("Maximum events to return."),
      page: z.string().optional().describe("Pagination cursor from a previous response's next_page."),
      created_at_gte: z.string().optional().describe("RFC 3339 timestamp; events processed at or after this time."),
      created_at_lte: z.string().optional().describe("RFC 3339 timestamp; events processed at or before this time."),
    },
    async (input) => ({
      subcommand: ["beta:sessions:events", "list"],
      args: new Args()
        .str("--session-id", input.session_id)
        .list("--type", input.types)
        .str("--order", input.order)
        .num("--limit", input.limit)
        .str("--page", input.page)
        .str("--created-at-gte", input.created_at_gte)
        .str("--created-at-lte", input.created_at_lte)
        .build(),
    }),
  );

  registerWriteTool(
    server,
    "sessions_create",
    "Start a new agent session. This spends tokens and runs the agent in a container, so treat it as a real action, not a lookup. Give agent_id at minimum; add environment_id, title, and vault_ids as needed. For initial events, resources, or metadata, put the whole body in a YAML/JSON file and pass spec_path — the explicit arguments below are merged over it.",
    {
      agent_id: z.string().optional().describe("Agent ID to run. Pins the agent's latest version."),
      environment_id: z.string().optional().describe("Environment ID defining the container configuration."),
      title: z.string().optional().describe("Human-readable session title."),
      vault_ids: z.array(z.string()).optional().describe("Vault IDs whose credentials the agent may use."),
      spec_path: z
        .string()
        .optional()
        .describe(
          "Absolute path to a YAML/JSON file with the full session body. Allowed keys: agent, environment_id, initial_events, metadata, resources, title, vault_ids.",
        ),
    },
    async (input) => {
      const fromFile = input.spec_path ? await readSpecFile(input.spec_path, "spec_path") : {};
      const args = flagsFromBody(fromFile, SESSION_CREATE_FIELDS, SESSION_ALIASES);
      const overrides = new Args()
        .str("--agent", input.agent_id)
        .str("--environment-id", input.environment_id)
        .str("--title", input.title)
        .list("--vault-id", input.vault_ids)
        .build();

      for (let i = 0; i < overrides.length; i += 2) {
        const flag = overrides[i];
        if (flag && args.includes(flag)) {
          throw new Error(`${flag} is set both in spec_path and as a direct argument. Pick one.`);
        }
      }
      if (args.length === 0 && overrides.length === 0) {
        throw new Error("Provide at least agent_id or a spec_path.");
      }
      return { subcommand: ["beta:sessions", "create"], args: [...args, ...overrides] };
    },
  );

  registerWriteTool(
    server,
    "sessions_send_event",
    "Send one or more events into a running session — typically a user message that steers or answers the agent. The events go in a YAML/JSON file containing an array of event objects, because event shapes vary by type and must not be improvised. This wakes the agent and spends tokens.",
    {
      session_id: z.string().min(1).describe("Session ID to send into, e.g. ses_01ABC..."),
      events_path: z
        .string()
        .min(1)
        .describe("Absolute path to a YAML/JSON file containing an ARRAY of event objects."),
    },
    async (input) => {
      const events = await readSpecArrayFile(input.events_path, "events_path");
      if (events.length === 0) throw new Error("events_path contains an empty array.");
      if (events.length > 50) throw new Error(`events_path contains ${events.length} events; the maximum is 50.`);

      const args = new Args().str("--session-id", input.session_id);
      for (const event of events) args.json("--event", event);
      return { subcommand: ["beta:sessions:events", "send"], args: args.build() };
    },
  );

  registerWriteTool(
    server,
    "sessions_archive",
    "Archive a session. This stops the session and removes it from default listings; its events remain readable by ID. Use it to clean up finished or runaway sessions. Confirm with the user first — an archived session cannot be resumed.",
    { session_id: z.string().min(1).describe("Session ID to archive, e.g. ses_01ABC...") },
    async (input) => ({
      subcommand: ["beta:sessions", "archive"],
      args: new Args().str("--session-id", input.session_id).build(),
    }),
  );
}
