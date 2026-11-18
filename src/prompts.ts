/**
 * Prompts: reusable workflows a person starts on purpose.
 *
 * A client lists these next to its own commands (Claude Code shows them as
 * `/claude-platform:<name>`). Each one is plain text that tells the model which
 * of this server's tools to call and in what order. A prompt runs nothing by
 * itself and grants nothing: every tool it names still goes through the same
 * registration helpers, the same confirm gate and the same redaction.
 *
 * Arguments are interpolated into that text, so they are held to a narrow
 * character set. They are identifiers and dates, never free prose.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const DAYS = /^[0-9]{1,3}$/;

function user(text: string) {
  return { messages: [{ role: "user" as const, content: { type: "text" as const, text } }] };
}

const READ_ONLY = "This is a read-only review. Do not call any tool that takes a confirm argument.";

export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "setup_check",
    {
      title: "Check Claude Platform setup",
      description:
        "Report which of the three credential paths (ant CLI, Admin API key, org:admin profile) are working and what each missing one would unlock.",
    },
    () =>
      user(
        [
          "Check how this Claude Platform bundle is set up.",
          "1. Call ant_status_auth and read which profile, organization and base URL are active.",
          "2. Call ant_list_models with limit 1 to prove the ant CLI path works end to end.",
          "3. Call ant_get_organization to prove the Admin API key path. If it returns setup instructions, that path is not configured.",
          "4. Call ant_list_service_accounts with limit 1 to prove the org:admin profile path. Same rule.",
          "Finish with a three-row table (path, status, what to do next). Relay setup instructions as given; do not retry a tool that returned them.",
          READ_ONLY,
        ].join("\n"),
      ),
  );

  server.registerPrompt(
    "usage_summary",
    {
      title: "Summarize usage and cost",
      description: "Token usage and cost for the last N days (default 7), grouped by model and by workspace. Needs the Admin API key.",
      argsSchema: {
        days: z.string().regex(DAYS).optional().describe("How many days back to look, 1 to 365. Default 7."),
      },
    },
    ({ days }) => {
      const span = Math.min(365, Math.max(1, Number(days ?? "7") || 7));
      return user(
        [
          `Summarize this organization's API usage and cost for the last ${span} days.`,
          `1. Work out starting_at as midnight UTC ${span} days ago, in RFC 3339.`,
          '2. Call ant_report_usage with that starting_at, bucket_width "1d" and group_by ["model"]. Follow next_page until the range is covered.',
          '3. Call ant_report_costs with the same starting_at and group_by ["workspace_id"].',
          "4. Call ant_list_workspaces so workspace IDs can be shown with their names.",
          "Report total input, output and cache tokens, cost by workspace, the top three models, the cache read share of input, and any day that stands out from the rest.",
          "State the exact UTC range you covered. If a tool returns setup instructions, relay them and stop.",
          READ_ONLY,
        ].join("\n"),
      );
    },
  );

  server.registerPrompt(
    "access_review",
    {
      title: "Review organization access",
      description: "Audit members, pending invites, workspaces and API keys, and list what looks stale or over-privileged. Needs the Admin API key.",
    },
    () =>
      user(
        [
          "Review who and what has access to this Claude organization.",
          "1. ant_list_users: every member and role. Count admins.",
          "2. ant_list_invites: pending invites and their expiry.",
          "3. ant_list_workspaces, then ant_list_workspace_members for each active workspace.",
          "4. ant_list_api_keys: status, workspace and creator of every key.",
          "5. ant_list_activity_log for recent administrative changes, if available.",
          "Then list findings in order of risk: more admins than needed, active keys whose creator is no longer a member, keys in the default workspace, invites about to expire, workspaces with no members.",
          "For each finding name the tool that would fix it, but change nothing. Ask before any change.",
          READ_ONLY,
        ].join("\n"),
      ),
  );

  server.registerPrompt(
    "agent_overview",
    {
      title: "Explain one agent",
      description: "Pull an agent's definition, version history and the deployments that depend on it, and say what archiving it would affect.",
      argsSchema: {
        agent_id: z.string().regex(ID).describe("The agent ID, as shown by ant_list_agents."),
      },
    },
    ({ agent_id }) =>
      user(
        [
          `Give me an overview of agent ${agent_id}.`,
          `1. ant_get_agent for ${agent_id}: model, system prompt summary, tools, MCP servers, skills.`,
          "2. ant_list_agent_versions for the same agent: how many versions and what changed most recently.",
          "3. ant_list_deployments, and pick out the deployments that reference this agent. For each, ant_list_deployment_runs for its latest runs.",
          "Finish with: what the agent does, what depends on it, and whether the latest runs succeeded.",
          "ant_archive_agent is permanent and cascades to dependent deployments, so name everything it would take down.",
          READ_ONLY,
        ].join("\n"),
      ),
  );

  server.registerPrompt(
    "cleanup_candidates",
    {
      title: "Find things to archive",
      description: "List sessions, deployments, environments and vault credentials that look unused. Proposes; archives nothing.",
    },
    () =>
      user(
        [
          "Find Claude Platform resources that look unused. Propose, do not act.",
          "1. ant_list_sessions: sessions that are idle or finished and old.",
          "2. ant_list_deployments: paused deployments, and deployments with no recent run (ant_list_deployment_runs).",
          "3. ant_list_environments with ant_get_environment_work_stats: environments with no work.",
          "4. ant_list_vaults, then ant_list_vault_credentials for each: credentials that no deployment or session references.",
          "Present one table: resource, ID, why it looks unused, the archive tool that would remove it.",
          "Then stop and ask which rows to archive. Archive only the rows I name, one call each.",
        ].join("\n"),
      ),
  );
}
