import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { Args, flagsFromBody, readSpecFile, type FieldTable } from "../args.js";
import { registerReadTool, registerWriteTool } from "../register.js";

const ENVIRONMENT_CREATE_FIELDS: FieldTable = {
  name: "--name",
  config: "--config",
  description: "--description",
  metadata: "--metadata",
  scope: "--scope",
};

export function registerEnvironmentTools(server: McpServer): void {
  registerReadTool(
    server,
    "environments_list",
    "List environments — the container configurations sessions run inside. Use this to find an environment ID for sessions_create or deployments_create, or to see what runtimes are available in the workspace.",
    {
      include_archived: z.boolean().optional().describe("Include archived environments. Default false."),
      limit: z.number().int().min(1).max(100).optional().describe("Maximum environments to return."),
      page: z.string().optional().describe("Pagination cursor from a previous response's next_page."),
    },
    async (input) => ({
      subcommand: ["beta:environments", "list"],
      args: new Args()
        .bool("--include-archived", input.include_archived)
        .num("--limit", input.limit)
        .str("--page", input.page)
        .build(),
    }),
  );

  registerReadTool(
    server,
    "environments_get",
    "Fetch one environment's full configuration — image, resources, network policy, and visibility scope. Use this to check what a session will actually get before you launch one, or to copy an existing environment's config into a new spec file.",
    { environment_id: z.string().min(1).describe("Environment ID, e.g. env_01ABC...") },
    async (input) => ({
      subcommand: ["beta:environments", "retrieve"],
      args: new Args().str("--environment-id", input.environment_id).build(),
    }),
  );

  registerWriteTool(
    server,
    "environments_create",
    "Create an environment from a YAML or JSON file. Allowed keys: name, config, description, metadata, scope. Scope \"organization\" makes the environment visible to every account in the org — call that out to the user before confirming, since it is wider than it looks.",
    {
      spec_path: z
        .string()
        .min(1)
        .describe("Absolute path to a YAML or JSON file containing the environment definition."),
    },
    async (input) => {
      const body = await readSpecFile(input.spec_path, "spec_path");
      return {
        subcommand: ["beta:environments", "create"],
        args: flagsFromBody(body, ENVIRONMENT_CREATE_FIELDS),
      };
    },
  );
}
