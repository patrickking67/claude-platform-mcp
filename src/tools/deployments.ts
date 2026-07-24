import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { Args, flagsFromBody, readSpecFile, type FieldTable } from "../args.js";
import { registerReadTool, registerWriteTool } from "../register.js";

const DEPLOYMENT_CREATE_FIELDS: FieldTable = {
  agent: "--agent",
  environment_id: "--environment-id",
  initial_events: "--initial-event",
  name: "--name",
  description: "--description",
  metadata: "--metadata",
  resources: "--resource",
  schedule: "--schedule",
  vault_ids: "--vault-id",
};

const DEPLOYMENT_ALIASES = {
  agent_id: "agent",
  initial_event: "initial_events",
  resource: "resources",
  vault_id: "vault_ids",
} as const;

export function registerDeploymentTools(server: McpServer): void {
  registerReadTool(
    server,
    "deployments_list",
    "List deployments — the scheduled, recurring runs of an agent. Use this to find a deployment ID, to see what is scheduled in the workspace, or to check which deployments depend on an agent before archiving it (filter by agent_id).",
    {
      agent_id: z.string().optional().describe("Only deployments of this agent ID."),
      status: z.string().optional().describe("Lifecycle status filter, e.g. \"active\" or \"paused\"."),
      include_archived: z.boolean().optional().describe("Include archived deployments. Default false."),
      limit: z.number().int().min(1).max(100).optional().describe("Results per page. Default 20, max 100."),
      page: z.string().optional().describe("Pagination cursor from a previous response's next_page."),
      created_at_gte: z.string().optional().describe("RFC 3339 timestamp; created at or after this time."),
      created_at_lte: z.string().optional().describe("RFC 3339 timestamp; created at or before this time."),
    },
    async (input) => ({
      subcommand: ["beta:deployments", "list"],
      args: new Args()
        .str("--agent-id", input.agent_id)
        .str("--status", input.status)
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
    "deployments_get",
    "Fetch one deployment: its cron schedule and timezone, the agent and environment it runs, the initial events it sends, its mounted resources, and whether it is currently paused. Use this before pausing, unpausing, or triggering a run.",
    { deployment_id: z.string().min(1).describe("Deployment ID, e.g. depl_01ABC...") },
    async (input) => ({
      subcommand: ["beta:deployments", "retrieve"],
      args: new Args().str("--deployment-id", input.deployment_id).build(),
    }),
  );

  registerReadTool(
    server,
    "deployment_runs_list",
    "List individual executions of deployments. This is the tool for \"did last night's run work\" — set has_error to true to see only failed runs, or false to see only runs that produced a session. Omit has_error for both. Each successful run links to a session ID you can read with sessions_events.",
    {
      deployment_id: z.string().optional().describe("Only runs of this deployment. Omit for all deployments."),
      has_error: z
        .boolean()
        .optional()
        .describe("true = only runs that errored. false = only runs that produced a session. Omit for all."),
      trigger_type: z.string().optional().describe("What triggered the run, e.g. \"schedule\" or \"manual\"."),
      limit: z.number().int().min(1).max(1000).optional().describe("Results per page. Default 20, max 1000."),
      page: z.string().optional().describe("Pagination cursor from a previous response's next_page."),
      created_at_gte: z.string().optional().describe("RFC 3339 timestamp; runs created at or after this time."),
      created_at_lte: z.string().optional().describe("RFC 3339 timestamp; runs created at or before this time."),
    },
    async (input) => ({
      subcommand: ["beta:deployment-runs", "list"],
      args: new Args()
        .str("--deployment-id", input.deployment_id)
        .bool("--has-error", input.has_error)
        .str("--trigger-type", input.trigger_type)
        .num("--limit", input.limit)
        .str("--page", input.page)
        .str("--created-at-gte", input.created_at_gte)
        .str("--created-at-lte", input.created_at_lte)
        .build(),
    }),
  );

  registerWriteTool(
    server,
    "deployments_create",
    "Create a scheduled deployment from a YAML or JSON file. This puts an agent on a recurring cron schedule that will spend tokens on its own from then on, so read the schedule back to the user in plain language before confirming. Allowed keys: agent, environment_id, initial_events, name, description, metadata, resources, schedule, vault_ids.",
    {
      spec_path: z
        .string()
        .min(1)
        .describe("Absolute path to a YAML or JSON file containing the deployment definition."),
    },
    async (input) => {
      const body = await readSpecFile(input.spec_path, "spec_path");
      return {
        subcommand: ["beta:deployments", "create"],
        args: flagsFromBody(body, DEPLOYMENT_CREATE_FIELDS, DEPLOYMENT_ALIASES),
      };
    },
  );

  registerWriteTool(
    server,
    "deployments_pause",
    "Pause a deployment so its schedule stops firing. Use this to stop a misbehaving or expensive recurring agent without deleting it. Already-running sessions keep going; deployments_run still works while paused.",
    { deployment_id: z.string().min(1).describe("Deployment ID to pause, e.g. depl_01ABC...") },
    async (input) => ({
      subcommand: ["beta:deployments", "pause"],
      args: new Args().str("--deployment-id", input.deployment_id).build(),
    }),
  );

  registerWriteTool(
    server,
    "deployments_unpause",
    "Resume a paused deployment so its cron schedule fires again. Confirm the schedule with deployments_get first so the user knows what cadence they are turning back on.",
    { deployment_id: z.string().min(1).describe("Deployment ID to unpause, e.g. depl_01ABC...") },
    async (input) => ({
      subcommand: ["beta:deployments", "unpause"],
      args: new Args().str("--deployment-id", input.deployment_id).build(),
    }),
  );

  registerWriteTool(
    server,
    "deployments_run",
    "Trigger a deployment immediately, outside its schedule. Use this to test a deployment or to catch up a missed run. NOTE: this works even while the deployment is paused, so pausing is not protection against a manual trigger. It creates a real session and spends tokens.",
    { deployment_id: z.string().min(1).describe("Deployment ID to run now, e.g. depl_01ABC...") },
    async (input) => ({
      subcommand: ["beta:deployments", "run"],
      args: new Args().str("--deployment-id", input.deployment_id).build(),
      note: "A manual run executes even when the deployment is paused.",
    }),
  );
}
