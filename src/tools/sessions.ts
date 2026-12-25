import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { Args, flagsFromBody, readSpecArrayFile, readSpecFile, type FieldTable } from "../args.js";
import { registerReadTool, registerWriteTool, type Plan } from "../register.js";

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

export interface SessionArguments {
  agent_id?: string;
  environment_id?: string;
  title?: string;
  vault_ids?: string[];
}

/**
 * Shared with the Worker, which takes the body inline instead of as a file.
 * `source` names the argument the body came from, for the error text.
 */
export function createSessionPlan(input: SessionArguments, body: Record<string, unknown>, source: string): Plan {
  const args = flagsFromBody(body, SESSION_CREATE_FIELDS, SESSION_ALIASES);
  const overrides = new Args()
    .str("--agent", input.agent_id)
    .str("--environment-id", input.environment_id)
    .str("--title", input.title)
    .list("--vault-id", input.vault_ids)
    .build();

  for (let i = 0; i < overrides.length; i += 2) {
    const flag = overrides[i];
    if (flag && args.includes(flag)) {
      throw new Error(`${flag} is set both in ${source} and as a direct argument. Pick one.`);
    }
  }
  if (args.length === 0 && overrides.length === 0) {
    throw new Error(`Provide at least agent_id or a ${source}.`);
  }
  return { subcommand: ["beta:sessions", "create"], args: [...args, ...overrides] };
}

export function sendEventsPlan(sessionId: string, events: readonly unknown[], source: string): Plan {
  if (events.length === 0) throw new Error(`${source} contains an empty array.`);
  if (events.length > 50) throw new Error(`${source} contains ${events.length} events; the maximum is 50.`);

  const args = new Args().str("--session-id", sessionId);
  for (const event of events) args.json("--event", event);
  return { subcommand: ["beta:sessions:events", "send"], args: args.build() };
}

export function registerSessionTools(server: McpServer): void {
  registerReadTool(
    server,
    "ant_list_sessions",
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
    "ant_get_session",
    "Fetch one session's current state: status, agent and environment binding, mounted resources, title, and metadata. Use this to answer \"what is this session doing right now\" or \"why did it stop\". For the actual conversation and tool calls, use ant_list_session_events instead.",
    { session_id: z.string().min(1).describe("Session ID, e.g. ses_01ABC...") },
    async (input) => ({
      subcommand: ["beta:sessions", "retrieve"],
      args: new Args().str("--session-id", input.session_id).build(),
    }),
  );

  registerReadTool(
    server,
    "ant_list_session_events",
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
    "ant_create_session",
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
    async (input) =>
      createSessionPlan(input, input.spec_path ? await readSpecFile(input.spec_path, "spec_path") : {}, "spec_path"),
  );

  registerWriteTool(
    server,
    "ant_send_session_event",
    "Send one or more events into a running session — typically a user message that steers or answers the agent. The events go in a YAML/JSON file containing an array of event objects, because event shapes vary by type and must not be improvised. This wakes the agent and spends tokens.",
    {
      session_id: z.string().min(1).describe("Session ID to send into, e.g. ses_01ABC..."),
      events_path: z
        .string()
        .min(1)
        .describe("Absolute path to a YAML/JSON file containing an ARRAY of event objects."),
    },
    async (input) =>
      sendEventsPlan(input.session_id, await readSpecArrayFile(input.events_path, "events_path"), "events_path"),
  );

  registerWriteTool(
    server,
    "ant_archive_session",
    "Archive a session. This stops the session and removes it from default listings; its events remain readable by ID. Use it to clean up finished or runaway sessions. Confirm with the user first — an archived session cannot be resumed.",
    { session_id: z.string().min(1).describe("Session ID to archive, e.g. ses_01ABC...") },
    async (input) => ({
      subcommand: ["beta:sessions", "archive"],
      args: new Args().str("--session-id", input.session_id).build(),
    }),
  );

  registerWriteTool(
    server,
    "ant_update_session",
    "Retitle a running session, patch its metadata, or attach additional vaults. Works while the session is running. " +
      "Metadata is a patch: keys given are upserted, omitted keys are preserved. Model and system prompt are NOT changeable here — those live on the agent, and changing them means a new agent version and a new session.",
    {
      session_id: z.string().min(1).describe("Session ID, e.g. ses_01ABC"),
      title: z.string().min(1).max(255).optional().describe("New human-readable session title."),
      metadata: z.record(z.string(), z.string()).optional().describe("Metadata patch. Upserts the keys given."),
      vault_ids: z
        .array(z.string())
        .optional()
        .describe("Vault IDs (vlt_*) to attach. Credentials are re-resolved without restarting the session."),
    },
    async (input) => {
      if (input.title === undefined && input.metadata === undefined && !input.vault_ids?.length) {
        throw new Error("Provide at least one of title, metadata, or vault_ids.");
      }
      return {
        subcommand: ["beta:sessions", "update"],
        args: new Args()
          .str("--session-id", input.session_id)
          .str("--title", input.title)
          .json("--metadata", input.metadata)
          .list("--vault-id", input.vault_ids)
          .build(),
      };
    },
  );

  registerReadTool(
    server,
    "ant_list_session_resources",
    "List the files mounted into a session's container, with their mount paths. Use this to check what an agent can actually see on disk when it reports a missing file, and to confirm an upload landed where the prompt expects it.",
    {
      session_id: z.string().min(1).describe("Session ID, e.g. ses_01ABC"),
      limit: z.number().int().min(1).max(1000).optional().describe("Maximum resources per page."),
      page: z.string().optional().describe("Cursor from a previous response's next_page."),
      max_items: z.number().int().optional().describe("Stop after this many items across pages. -1 for unlimited."),
    },
    async (input) => ({
      subcommand: ["beta:sessions:resources", "list"],
      args: new Args()
        .str("--session-id", input.session_id)
        .num("--limit", input.limit)
        .str("--page", input.page)
        .num("--max-items", input.max_items)
        .build(),
    }),
  );

  registerWriteTool(
    server,
    "ant_add_session_resource",
    "Mount an already-uploaded file into a running session's container so the agent can read it. Upload the file first with ant_upload_file, then pass its file_id here. " +
      "Defaults to /mnt/session/uploads/<file_id>; set mount_path when the prompt refers to a specific filename. The mount appears without restarting the session.",
    {
      session_id: z.string().min(1).describe("Session ID, e.g. ses_01ABC"),
      file_id: z.string().min(1).describe("ID of a previously uploaded file, e.g. file_01ABC"),
      mount_path: z
        .string()
        .optional()
        .describe("Absolute mount path inside the container. Defaults to /mnt/session/uploads/<file_id>."),
    },
    async (input) => ({
      subcommand: ["beta:sessions:resources", "add"],
      args: new Args()
        .str("--session-id", input.session_id)
        .str("--type", "file")
        .str("--file-id", input.file_id)
        .str("--mount-path", input.mount_path)
        .build(),
    }),
  );

  registerWriteTool(
    server,
    "ant_remove_session_resource",
    "Unmount a file from a running session's container. The underlying platform file is untouched — use ant_delete_file for that. The agent loses access at its next filesystem read, so expect a tool error if it is mid-task on that file.",
    {
      session_id: z.string().min(1).describe("Session ID, e.g. ses_01ABC"),
      resource_id: z.string().min(1).describe("Session resource ID to unmount."),
    },
    async (input) => ({
      subcommand: ["beta:sessions:resources", "delete"],
      args: new Args().str("--session-id", input.session_id).str("--resource-id", input.resource_id).build(),
      note: "The platform file itself still exists. This only removes the mount.",
    }),
  );

  registerReadTool(
    server,
    "ant_list_session_threads",
    "List the threads inside a multiagent session. Each subagent runs in its own thread, so this is how you find which thread to read when a multiagent run goes wrong. For a single-agent session there is one thread.",
    {
      session_id: z.string().min(1).describe("Session ID, e.g. ses_01ABC"),
      limit: z.number().int().min(1).max(1000).optional().describe("Maximum results per page. Defaults to 1000."),
      page: z.string().optional().describe("Forward-only cursor from a previous response's next_page."),
      max_items: z.number().int().optional().describe("Stop after this many items across pages. -1 for unlimited."),
    },
    async (input) => ({
      subcommand: ["beta:sessions:threads", "list"],
      args: new Args()
        .str("--session-id", input.session_id)
        .num("--limit", input.limit)
        .str("--page", input.page)
        .num("--max-items", input.max_items)
        .build(),
    }),
  );

  registerReadTool(
    server,
    "ant_list_session_thread_events",
    "Read the event stream of ONE thread in a multiagent session. Use this after ant_list_session_threads to see what a specific subagent actually did, instead of reading the whole session's interleaved events. " +
      "This is the paginated list, not the live stream — it returns and terminates rather than following the session.",
    {
      session_id: z.string().min(1).describe("Session ID, e.g. ses_01ABC"),
      thread_id: z.string().min(1).describe("Thread ID from ant_list_session_threads."),
      limit: z.number().int().min(1).max(1000).optional().describe("Maximum events per page."),
      page: z.string().optional().describe("Cursor from a previous response's next_page."),
      max_items: z.number().int().optional().describe("Stop after this many items across pages. -1 for unlimited."),
    },
    async (input) => ({
      subcommand: ["beta:sessions:threads:events", "list"],
      args: new Args()
        .str("--session-id", input.session_id)
        .str("--thread-id", input.thread_id)
        .num("--limit", input.limit)
        .str("--page", input.page)
        .num("--max-items", input.max_items)
        .build(),
    }),
  );
}
