import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { Args, WHOLE_ARRAY_FLAGS, flagsFromBody, readSpecFile, type FieldTable } from "../args.js";
import { registerReadTool, registerWriteTool } from "../register.js";
import type { RunOptions } from "../runtime.js";

/** YAML/JSON keys accepted by ant_create_agent, mapped to `ant beta:agents create` flags. */
const AGENT_CREATE_FIELDS: FieldTable = {
  model: "--model",
  name: "--name",
  description: "--description",
  system: "--system",
  mcp_servers: "--mcp-server",
  metadata: "--metadata",
  multiagent: "--multiagent",
  skills: "--skill",
  tools: "--tool",
};

/** `update` adds optimistic-concurrency `version`; everything else is a full replacement. */
const AGENT_UPDATE_FIELDS: FieldTable = { ...AGENT_CREATE_FIELDS, version: "--version" };

const AGENT_ALIASES = { mcp_server: "mcp_servers", tool: "tools", skill: "skills" } as const;

/**
 * Accept `model: claude-fable-5` as well as the object form.
 *
 * The platform documents `model` as "the model string, or a model_config object",
 * but the CLI types the flag as a mapping and refuses a bare string outright:
 * `invalid value "claude-fable-5" for flag -model: string was used where mapping
 * is expected`. A spec file written the obvious way would fail before a request
 * was ever built, so the plain string is wrapped the way the platform expects.
 */
function normalizeModel(body: Record<string, unknown>): Record<string, unknown> {
  if (typeof body.model !== "string") return body;
  return { ...body, model: { id: body.model } };
}

/** Shared with the Worker, which takes the definition inline instead of as a file. */
export function createAgentPlan(body: Record<string, unknown>): RunOptions {
  return {
    subcommand: ["beta:agents", "create"],
    // No whole-array set: on create every array flag is repeatable, and the
    // CLI rejects a whole-array value outright.
    args: flagsFromBody(normalizeModel(body), AGENT_CREATE_FIELDS, AGENT_ALIASES),
  };
}

export function updateAgentPlan(agentId: string, body: Record<string, unknown>): RunOptions {
  if ("agent_id" in body) {
    throw new Error("Put the agent ID in the agent_id argument, not in the spec file.");
  }
  return {
    subcommand: ["beta:agents", "update"],
    args: [
      ...new Args().str("--agent-id", agentId).build(),
      ...flagsFromBody(normalizeModel(body), AGENT_UPDATE_FIELDS, AGENT_ALIASES, WHOLE_ARRAY_FLAGS["beta:agents update"]),
    ],
  };
}

export function registerAgentTools(server: McpServer): void {
  registerReadTool(
    server,
    "ant_list_agents",
    "List agent definitions in the workspace. Use this to find an agent ID before calling ant_get_agent, ant_create_session, or ant_create_deployment, or to survey what agents exist. Archived agents are hidden unless include_archived is true.",
    {
      limit: z.number().int().min(1).max(100).optional().describe("Results per page. Default 20, max 100."),
      page: z.string().optional().describe("Pagination cursor from a previous response's next_page."),
      include_archived: z.boolean().optional().describe("Include archived agents. Default false."),
      created_at_gte: z.string().optional().describe("RFC 3339 timestamp; return agents created at or after this time."),
      created_at_lte: z.string().optional().describe("RFC 3339 timestamp; return agents created at or before this time."),
    },
    async (input) => ({
      subcommand: ["beta:agents", "list"],
      args: new Args()
        .num("--limit", input.limit)
        .str("--page", input.page)
        .bool("--include-archived", input.include_archived)
        .str("--created-at-gte", input.created_at_gte)
        .str("--created-at-lte", input.created_at_lte)
        .build(),
    }),
  );

  registerReadTool(
    server,
    "ant_get_agent",
    "Fetch one agent's full definition: model, system prompt, tools, skills, MCP servers, and metadata. Use this before ant_update_agent so you can send a complete replacement, or to inspect what an agent is actually configured to do. Pass version to read a historical version instead of the latest.",
    {
      agent_id: z.string().min(1).describe("Agent ID, e.g. agnt_01ABC..."),
      version: z.number().int().min(1).optional().describe("Agent version number. Omit for the most recent."),
    },
    async (input) => ({
      subcommand: ["beta:agents", "retrieve"],
      args: new Args().str("--agent-id", input.agent_id).num("--version", input.version).build(),
    }),
  );

  registerReadTool(
    server,
    "ant_list_agent_versions",
    "List the version history of one agent. Use this to see what changed over time, or to find the version number to pass to ant_get_agent or to ant_update_agent's optimistic-concurrency check.",
    {
      agent_id: z.string().min(1).describe("Agent ID, e.g. agnt_01ABC..."),
      limit: z.number().int().min(1).max(100).optional().describe("Results per page. Default 20, max 100."),
      page: z.string().optional().describe("Pagination cursor from a previous response's next_page."),
    },
    async (input) => ({
      subcommand: ["beta:agents:versions", "list"],
      args: new Args().str("--agent-id", input.agent_id).num("--limit", input.limit).str("--page", input.page).build(),
    }),
  );

  registerWriteTool(
    server,
    "ant_create_agent",
    "Create a new agent from a YAML or JSON definition file on this machine. Use this when the user has written an agent spec and wants it registered on the platform. The file must be a mapping whose keys are drawn from: model, name, description, system, tools, skills, mcp_servers, multiagent, metadata. Any other key is rejected. Read the file back to the user before confirming.",
    {
      spec_path: z
        .string()
        .min(1)
        .describe("Absolute path to a YAML or JSON file containing the agent definition."),
    },
    async (input) => createAgentPlan(await readSpecFile(input.spec_path, "spec_path")),
  );

  registerWriteTool(
    server,
    "ant_update_agent",
    "Update an existing agent from a YAML or JSON definition file. Omitted keys are preserved, but a key that IS present replaces the stored value outright: tools, skills, and mcp_servers are full replacements rather than merges, so call ant_get_agent first and edit the returned definition instead of sending a partial one. `metadata` is the exception — it is a patch, where a key set to null is deleted and unmentioned keys survive. Include a `version` key to make the update fail if someone else changed the agent in the meantime.",
    {
      agent_id: z.string().min(1).describe("Agent ID to update, e.g. agnt_01ABC..."),
      spec_path: z
        .string()
        .min(1)
        .describe("Absolute path to a YAML or JSON file containing the fields to write."),
    },
    async (input) => updateAgentPlan(input.agent_id, await readSpecFile(input.spec_path, "spec_path")),
  );

  registerWriteTool(
    server,
    "ant_rename_agent",
    "Change an agent's name and nothing else. Use this instead of ant_update_agent when renaming is the whole intent: it sends only --name, so there is no spec file to get wrong and no way to blank out tools or skills by omitting them. The name is what appears in ant_list_agents and in a coordinator's roster; it is not an ID, so nothing that references the agent by ID breaks. Deployments keep running against the same agent.",
    {
      agent_id: z.string().min(1).describe("Agent ID to rename, e.g. agnt_01ABC..."),
      name: z.string().min(1).max(255).describe("New human-readable name. Must be non-empty."),
      version: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("Current version from ant_get_agent. When supplied, the rename fails if someone else changed the agent first."),
    },
    async (input) => ({
      subcommand: ["beta:agents", "update"],
      args: new Args()
        .str("--agent-id", input.agent_id)
        .str("--name", input.name)
        .num("--version", input.version)
        .build(),
    }),
  );

  registerWriteTool(
    server,
    "ant_archive_agent",
    "Archive an agent. THIS IS PERMANENT — an archived agent cannot be restored, and archiving it AUTO-ARCHIVES every deployment that depends on it, silently stopping their schedules. Run ant_list_deployments with the agent_id filter first, show the user exactly which deployments will be taken down, and only confirm after they have agreed to lose all of them. Existing sessions are unaffected; new ones can no longer be created.",
    { agent_id: z.string().min(1).describe("Agent ID to archive permanently, e.g. agnt_01ABC...") },
    async (input) => ({
      subcommand: ["beta:agents", "archive"],
      args: new Args().str("--agent-id", input.agent_id).build(),
      note: "Archive is permanent and cascades to dependent deployments.",
    }),
  );
}
