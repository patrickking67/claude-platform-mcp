import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { Args, flagsFromBody, readSpecFile, type FieldTable } from "../args.js";
import { registerReadTool, registerWriteTool, type Plan } from "../register.js";

const ENVIRONMENT_CREATE_FIELDS: FieldTable = {
  name: "--name",
  config: "--config",
  description: "--description",
  metadata: "--metadata",
  scope: "--scope",
};

/** Same field set on update. No array-typed fields, so no encoding difference. */
const ENVIRONMENT_UPDATE_FIELDS: FieldTable = ENVIRONMENT_CREATE_FIELDS;

/** Shared with the Worker, which takes the definition inline instead of as a file. */
export function createEnvironmentPlan(body: Record<string, unknown>): Plan {
  return { subcommand: ["beta:environments", "create"], args: flagsFromBody(body, ENVIRONMENT_CREATE_FIELDS) };
}

export function updateEnvironmentPlan(environmentId: string, body: Record<string, unknown>): Plan {
  if ("environment_id" in body) {
    throw new Error("Put the environment ID in the environment_id argument, not in the spec file.");
  }
  return {
    subcommand: ["beta:environments", "update"],
    args: [
      ...new Args().str("--environment-id", environmentId).build(),
      ...flagsFromBody(body, ENVIRONMENT_UPDATE_FIELDS),
    ],
    note: "Applies to sessions created after this change; running sessions keep their existing configuration.",
  };
}

export function registerEnvironmentTools(server: McpServer): void {
  registerReadTool(
    server,
    "ant_list_environments",
    "List environments — the container configurations sessions run inside. Use this to find an environment ID for ant_create_session or ant_create_deployment, or to see what runtimes are available in the workspace.",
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
    "ant_get_environment",
    "Fetch one environment's full configuration — image, resources, network policy, and visibility scope. Use this to check what a session will actually get before you launch one, or to copy an existing environment's config into a new spec file.",
    { environment_id: z.string().min(1).describe("Environment ID, e.g. env_01ABC...") },
    async (input) => ({
      subcommand: ["beta:environments", "retrieve"],
      args: new Args().str("--environment-id", input.environment_id).build(),
    }),
  );

  registerWriteTool(
    server,
    "ant_create_environment",
    "Create an environment from a YAML or JSON file. Allowed keys: name, config, description, metadata, scope. Scope \"organization\" makes the environment visible to every account in the org — call that out to the user before confirming, since it is wider than it looks.",
    {
      spec_path: z
        .string()
        .min(1)
        .describe("Absolute path to a YAML or JSON file containing the environment definition."),
    },
    async (input) => createEnvironmentPlan(await readSpecFile(input.spec_path, "spec_path")),
  );

  registerWriteTool(
    server,
    "ant_update_environment",
    "Change an existing environment from a YAML or JSON file. Omitted keys are preserved; `config` is a full replacement, so send the whole config object rather than the one field you want to change — call ant_get_environment first and edit what it returns. This is how network policy moves: an environment's allowed_hosts is what stops an agent reaching an arbitrary host, so read any change to it back to the user in plain language before confirming. Existing sessions keep the configuration they started with; the change applies to sessions created afterwards. Allowed keys: name, config, description, metadata, scope.",
    {
      environment_id: z.string().min(1).describe("Environment ID to update, e.g. env_01ABC..."),
      spec_path: z
        .string()
        .min(1)
        .describe("Absolute path to a YAML or JSON file containing the fields to write."),
    },
    async (input) => updateEnvironmentPlan(input.environment_id, await readSpecFile(input.spec_path, "spec_path")),
  );

  registerWriteTool(
    server,
    "ant_archive_environment",
    "Archive an environment. Sessions created against it afterwards fail, so anything that starts sessions from this environment — including scheduled deployments — breaks. Sessions already running continue. " +
      "Check ant_list_deployments for deployments pointing at this environment before calling, and confirm with the user.",
    { environment_id: z.string().min(1).describe("Environment ID to archive, e.g. env_01ABC") },
    async (input) => ({
      subcommand: ["beta:environments", "archive"],
      args: new Args().str("--environment-id", input.environment_id).build(),
      note: "New sessions against this environment will fail. Running sessions are unaffected.",
    }),
  );

  registerReadTool(
    server,
    "ant_list_environment_work",
    "List queued work items for a self-hosted environment. Use this to see what a self-hosted worker has been handed and to diagnose a session that is stuck waiting on tool execution. " +
      "Read-only observation: this does NOT claim or acknowledge work, so it is safe to call against a live environment without stealing items from the real worker. Only meaningful for self-hosted sandboxes. Note this particular endpoint is unavailable on Claude Platform on AWS.",
    {
      environment_id: z.string().min(1).describe("Environment ID, e.g. env_01ABC"),
      limit: z.number().int().min(1).max(1000).optional().describe("Maximum work items per page."),
      page: z.string().optional().describe("Cursor from a previous response's next_page."),
      max_items: z.number().int().optional().describe("Stop after this many items across pages. -1 for unlimited."),
    },
    async (input) => ({
      subcommand: ["beta:environments:work", "list"],
      args: new Args()
        .str("--environment-id", input.environment_id)
        .num("--limit", input.limit)
        .str("--page", input.page)
        .num("--max-items", input.max_items)
        .build(),
    }),
  );

  registerReadTool(
    server,
    "ant_get_environment_work_stats",
    "Summarize the work queue for a self-hosted environment: how much is pending, in flight, and completed. Use this as the first check when self-hosted sessions feel slow — a growing pending count means the worker is not keeping up or has died. Only meaningful for self-hosted sandboxes.",
    { environment_id: z.string().min(1).describe("Environment ID, e.g. env_01ABC") },
    async (input) => ({
      subcommand: ["beta:environments:work", "stats"],
      args: new Args().str("--environment-id", input.environment_id).build(),
    }),
  );
}
