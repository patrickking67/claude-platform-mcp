import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { Args, flagsFromBody, readSpecFile, type FieldTable } from "../args.js";
import { registerReadTool, registerWriteTool } from "../register.js";

/** YAML/JSON keys accepted by agents_create, mapped to `ant beta:agents create` flags. */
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

export function registerAgentTools(server: McpServer): void {
  registerReadTool(
    server,
    "agents_list",
    "List agent definitions in the workspace. Use this to find an agent ID before calling agents_get, sessions_create, or deployments_create, or to survey what agents exist. Archived agents are hidden unless include_archived is true.",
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
    "agents_get",
    "Fetch one agent's full definition: model, system prompt, tools, skills, MCP servers, and metadata. Use this before agents_update so you can send a complete replacement, or to inspect what an agent is actually configured to do. Pass version to read a historical version instead of the latest.",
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
    "agents_versions_list",
    "List the version history of one agent. Use this to see what changed over time, or to find the version number to pass to agents_get or to agents_update's optimistic-concurrency check.",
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
    "agents_create",
    "Create a new agent from a YAML or JSON definition file on this machine. Use this when the user has written an agent spec and wants it registered on the platform. The file must be a mapping whose keys are drawn from: model, name, description, system, tools, skills, mcp_servers, multiagent, metadata. Any other key is rejected. Read the file back to the user before confirming.",
    {
      spec_path: z
        .string()
        .min(1)
        .describe("Absolute path to a YAML or JSON file containing the agent definition."),
    },
    async (input) => {
      const body = await readSpecFile(input.spec_path, "spec_path");
      return {
        subcommand: ["beta:agents", "create"],
        args: flagsFromBody(body, AGENT_CREATE_FIELDS, AGENT_ALIASES),
      };
    },
  );

  registerWriteTool(
    server,
    "agents_update",
    "Update an existing agent from a YAML or JSON definition file. Fields present in the file REPLACE the stored value outright — tools, skills, and mcp_servers are full replacements, not merges — so call agents_get first and edit the returned definition rather than sending a partial one. Include a `version` key to make the update fail if someone else changed the agent in the meantime.",
    {
      agent_id: z.string().min(1).describe("Agent ID to update, e.g. agnt_01ABC..."),
      spec_path: z
        .string()
        .min(1)
        .describe("Absolute path to a YAML or JSON file containing the fields to write."),
    },
    async (input) => {
      const body = await readSpecFile(input.spec_path, "spec_path");
      if ("agent_id" in body) {
        throw new Error("Put the agent ID in the agent_id argument, not in the spec file.");
      }
      return {
        subcommand: ["beta:agents", "update"],
        args: [
          ...new Args().str("--agent-id", input.agent_id).build(),
          ...flagsFromBody(body, AGENT_UPDATE_FIELDS, AGENT_ALIASES),
        ],
      };
    },
  );

  registerWriteTool(
    server,
    "agents_archive",
    "Archive an agent. THIS IS PERMANENT — an archived agent cannot be restored, and archiving it AUTO-ARCHIVES every deployment that depends on it, silently stopping their schedules. Run deployments_list with the agent_id filter first, show the user exactly which deployments will be taken down, and only confirm after they have agreed to lose all of them. Existing sessions are unaffected; new ones can no longer be created.",
    { agent_id: z.string().min(1).describe("Agent ID to archive permanently, e.g. agnt_01ABC...") },
    async (input) => ({
      subcommand: ["beta:agents", "archive"],
      args: new Args().str("--agent-id", input.agent_id).build(),
      note: "Archive is permanent and cascades to dependent deployments.",
    }),
  );
}
