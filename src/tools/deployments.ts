import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { Args, WHOLE_ARRAY_FLAGS, flagsFromBody, readSpecFile, type FieldTable } from "../args.js";
import { registerReadTool, registerWriteTool, type Plan } from "../register.js";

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

/** Same field set on update; the encoding of the array fields is what differs. */
const DEPLOYMENT_UPDATE_FIELDS: FieldTable = DEPLOYMENT_CREATE_FIELDS;

const DEPLOYMENT_ALIASES = {
  agent_id: "agent",
  initial_event: "initial_events",
  resource: "resources",
  vault_id: "vault_ids",
} as const;

/** Shared with the Worker, which takes the definition inline instead of as a file. */
export function createDeploymentPlan(body: Record<string, unknown>): Plan {
  return {
    subcommand: ["beta:deployments", "create"],
    args: flagsFromBody(body, DEPLOYMENT_CREATE_FIELDS, DEPLOYMENT_ALIASES),
  };
}

export function updateDeploymentPlan(deploymentId: string, body: Record<string, unknown>): Plan {
  if ("deployment_id" in body) {
    throw new Error("Put the deployment ID in the deployment_id argument, not in the spec file.");
  }
  const pinned =
    typeof body.agent === "string" || typeof body.agent_id === "string"
      ? "\n\nWARNING: agent is a bare ID, so this deployment will re-pin to the latest agent version at every firing. Pass {id, version} to pin it."
      : "";
  return {
    subcommand: ["beta:deployments", "update"],
    args: [
      ...new Args().str("--deployment-id", deploymentId).build(),
      ...flagsFromBody(body, DEPLOYMENT_UPDATE_FIELDS, DEPLOYMENT_ALIASES, WHOLE_ARRAY_FLAGS["beta:deployments update"]),
    ],
    note: `Changes take effect on the next firing; a schedule change does not backfill.${pinned}`,
  };
}

export function registerDeploymentTools(server: McpServer): void {
  registerReadTool(
    server,
    "ant_list_deployments",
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
    "ant_get_deployment",
    "Fetch one deployment: its cron schedule and timezone, the agent and environment it runs, the initial events it sends, its mounted resources, and whether it is currently paused. Use this before pausing, unpausing, or triggering a run.",
    { deployment_id: z.string().min(1).describe("Deployment ID, e.g. depl_01ABC...") },
    async (input) => ({
      subcommand: ["beta:deployments", "retrieve"],
      args: new Args().str("--deployment-id", input.deployment_id).build(),
    }),
  );

  registerReadTool(
    server,
    "ant_list_deployment_runs",
    "List individual executions of deployments. This is the tool for \"did last night's run work\" — set has_error to true to see only failed runs, or false to see only runs that produced a session. Omit has_error for both. Each successful run links to a session ID you can read with ant_list_session_events.",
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
    "ant_create_deployment",
    "Create a scheduled deployment from a YAML or JSON file. This puts an agent on a recurring cron schedule that will spend tokens on its own from then on, so read the schedule back to the user in plain language before confirming. Allowed keys: agent, environment_id, initial_events, name, description, metadata, resources, schedule, vault_ids.",
    {
      spec_path: z
        .string()
        .min(1)
        .describe("Absolute path to a YAML or JSON file containing the deployment definition."),
    },
    async (input) => createDeploymentPlan(await readSpecFile(input.spec_path, "spec_path")),
  );

  registerWriteTool(
    server,
    "ant_update_deployment",
    "Change an existing deployment from a YAML or JSON file: re-pin its agent, move its schedule, or replace its initial events. Omitted keys are preserved. Three things to get right before confirming. " +
      "(1) `agent` accepts a bare ID string, which re-pins to whatever the LATEST agent version is at every single firing — so an unrelated agent edit goes live on the next sweep with no gate. Pass {id, version} to pin it. " +
      "(2) `initial_events` and `resources` and `vault_ids` are full replacements, not additions: send the complete list, and note initial_events requires at least 1 and allows at most 50. " +
      "(3) `metadata` is the one patch field — a key set to null is deleted, unmentioned keys survive. " +
      "Read ant_get_deployment first and edit what it returns. Allowed keys: agent, environment_id, initial_events, name, description, metadata, resources, schedule, vault_ids.",
    {
      deployment_id: z.string().min(1).describe("Deployment ID to update, e.g. depl_01ABC..."),
      spec_path: z
        .string()
        .min(1)
        .describe("Absolute path to a YAML or JSON file containing the fields to write."),
    },
    async (input) => updateDeploymentPlan(input.deployment_id, await readSpecFile(input.spec_path, "spec_path")),
  );

  registerWriteTool(
    server,
    "ant_pause_deployment",
    "Pause a deployment so its schedule stops firing. Use this to stop a misbehaving or expensive recurring agent without deleting it. Already-running sessions keep going; ant_run_deployment still works while paused.",
    { deployment_id: z.string().min(1).describe("Deployment ID to pause, e.g. depl_01ABC...") },
    async (input) => ({
      subcommand: ["beta:deployments", "pause"],
      args: new Args().str("--deployment-id", input.deployment_id).build(),
    }),
  );

  registerWriteTool(
    server,
    "ant_unpause_deployment",
    "Resume a paused deployment so its cron schedule fires again. Confirm the schedule with ant_get_deployment first so the user knows what cadence they are turning back on.",
    { deployment_id: z.string().min(1).describe("Deployment ID to unpause, e.g. depl_01ABC...") },
    async (input) => ({
      subcommand: ["beta:deployments", "unpause"],
      args: new Args().str("--deployment-id", input.deployment_id).build(),
    }),
  );

  registerWriteTool(
    server,
    "ant_run_deployment",
    "Trigger a deployment immediately, outside its schedule. Use this to test a deployment or to catch up a missed run. NOTE: this works even while the deployment is paused, so pausing is not protection against a manual trigger. It creates a real session and spends tokens.",
    { deployment_id: z.string().min(1).describe("Deployment ID to run now, e.g. depl_01ABC...") },
    async (input) => ({
      subcommand: ["beta:deployments", "run"],
      args: new Args().str("--deployment-id", input.deployment_id).build(),
      note: "A manual run executes even when the deployment is paused.",
    }),
  );

  registerWriteTool(
    server,
    "ant_archive_deployment",
    "Archive a deployment. THIS IS PERMANENT — an archived deployment cannot be restored or unpaused, and its schedule never fires again. If the goal is to stop a deployment temporarily, use ant_pause_deployment instead: it stops the schedule just as completely and is reversible. Only archive as a deliberate retirement, never as cleanup. Sessions the deployment already started are unaffected.",
    { deployment_id: z.string().min(1).describe("Deployment ID to archive permanently, e.g. depl_01ABC...") },
    async (input) => ({
      subcommand: ["beta:deployments", "archive"],
      args: new Args().str("--deployment-id", input.deployment_id).build(),
      note: "Archive is permanent. ant_pause_deployment is the reversible way to stop a schedule.",
    }),
  );

  registerReadTool(
    server,
    "ant_get_deployment_run",
    "Fetch one deployment run: its status, timing, the session it started, and any error. Use this after ant_list_deployment_runs narrows down a failure — it gives you the session ID, which is what ant_list_session_events needs to see what actually went wrong inside the run.",
    { deployment_run_id: z.string().min(1).describe("Deployment run ID, e.g. deplrun_01ABC") },
    async (input) => ({
      subcommand: ["beta:deployment-runs", "retrieve"],
      args: new Args().str("--deployment-run-id", input.deployment_run_id).build(),
    }),
  );
}
