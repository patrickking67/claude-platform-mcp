/**
 * Organization analytics: usage, cost, Claude Code productivity, rate limits, and
 * the compliance activity feed.
 *
 * None of these shell out to `ant` — the CLI has no subcommand for any of them.
 * All five take an Admin API key.
 *
 * On the deliberate absence of a "caching" tool: there is no cache report
 * endpoint. Cache behaviour is reported as token fields inside the messages usage
 * report (cached input, cache creation), so `ant_report_usage` with the right
 * `group_by` is the whole answer. A separate tool would have to call the same
 * endpoint and would only obscure that. (Not to be confused with the
 * `cache-diagnosis` beta, which is a per-request Messages API feature and not
 * organization analytics.)
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { registerReadTool } from "../register.js";

const USAGE_GROUP_BY = [
  "account_id",
  "api_key_id",
  "context_window",
  "inference_geo",
  "model",
  "service_account_id",
  "service_tier",
  "speed",
  "workspace_id",
] as const;

const COST_GROUP_BY = ["description", "workspace_id"] as const;

const RATE_LIMIT_GROUP_TYPES = ["model_group", "batch", "token_count", "files", "skills", "web_search"] as const;

/** The `speed` dimension is gated behind a beta flag on both filter and group_by. */
const FAST_MODE_BETA = "fast-mode-2026-02-01";

export function registerAnalyticsTools(server: McpServer): void {
  registerReadTool(
    server,
    "ant_report_usage",
    "Token usage for the whole organization over a date range, bucketed by day, hour, or minute. Use this to answer \"how many tokens did we burn\", to attribute usage to a model, workspace, API key, or service account via group_by, or to investigate a spike. " +
      "This is also the cache-efficiency tool: the response breaks tokens into uncached input, cached input, cache creation, and output, so a low cache-read share here is what tells you prompt caching is not working. There is no separate caching endpoint. " +
      "Reports tokens, not money — use ant_report_costs for dollars. Requires an Admin API key.",
    {
      starting_at: z
        .string()
        .min(1)
        .describe('RFC 3339 timestamp, e.g. "2026-07-01T00:00:00Z". Buckets starting at or after this are returned.'),
      ending_at: z.string().optional().describe("RFC 3339 timestamp. Buckets ending before this are returned."),
      bucket_width: z.enum(["1d", "1h", "1m"]).optional().describe("Granularity. Default 1d."),
      group_by: z
        .array(z.enum(USAGE_GROUP_BY))
        .optional()
        .describe(
          'Break the numbers down by any subset of these dimensions. "speed" requires fast mode and is sent with its beta flag automatically.',
        ),
      models: z.array(z.string()).optional().describe("Restrict to these model IDs."),
      workspace_ids: z.array(z.string()).optional().describe("Restrict to these workspace IDs."),
      api_key_ids: z.array(z.string()).optional().describe("Restrict to these API key IDs."),
      service_tiers: z
        .array(z.string())
        .optional()
        .describe('Restrict to these service tiers, e.g. "batch" or "priority". Priority Tier cost is not in ant_report_costs, so track it here.'),
      context_window: z
        .array(z.string())
        .optional()
        .describe('Restrict to these context-window buckets, e.g. "0-200k".'),
      inference_geos: z
        .array(z.enum(["global", "us", "not_available"]))
        .optional()
        .describe('Restrict by data-residency geography. Models released before Feb 2026 report "not_available".'),
      speeds: z.array(z.enum(["standard", "fast"])).optional().describe("Restrict to standard or fast mode usage."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(1440)
        .optional()
        .describe("Maximum time buckets. Max 31 for 1d, 168 for 1h, 1440 for 1m."),
      page: z.string().optional().describe("Pagination cursor from a previous response's next_page."),
    },
    async (input) => {
      const usesSpeed = Boolean(input.speeds?.length) || Boolean(input.group_by?.includes("speed"));
      return {
        method: "GET" as const,
        path: "/v1/organizations/usage_report/messages",
        credential: "ADMIN_KEY" as const,
        ...(usesSpeed ? { betas: [FAST_MODE_BETA] } : {}),
        query: {
          starting_at: input.starting_at,
          ending_at: input.ending_at,
          bucket_width: input.bucket_width,
          group_by: input.group_by,
          models: input.models,
          workspace_ids: input.workspace_ids,
          api_key_ids: input.api_key_ids,
          service_tiers: input.service_tiers,
          context_window: input.context_window,
          inference_geos: input.inference_geos,
          speeds: input.speeds,
          limit: input.limit,
          page: input.page,
        },
      };
    },
  );

  registerReadTool(
    server,
    "ant_report_costs",
    "Actual spend for the whole organization over a date range, in daily buckets. Use this for \"what did this cost\" questions and for month-to-date billing checks. Amounts are decimal strings in the lowest currency unit (cents), so convert before quoting a dollar figure. Group by description for the per-model and per-token-type breakdown, or by workspace_id to split spend across teams. " +
      "Two gaps worth knowing: Priority Tier spend is billed differently and is NOT included here (track it through ant_report_usage filtered by service_tier), and code execution appears only here, under a \"Code Execution Usage\" description. Requires an Admin API key.",
    {
      starting_at: z.string().min(1).describe('RFC 3339 timestamp, e.g. "2026-07-01T00:00:00Z".'),
      ending_at: z.string().optional().describe("RFC 3339 timestamp. Buckets ending before this are returned."),
      group_by: z
        .array(z.enum(COST_GROUP_BY))
        .optional()
        .describe('"description" for the per-model/token-type breakdown, "workspace_id" to split by workspace.'),
      limit: z.number().int().min(1).max(365).optional().describe("Maximum daily buckets to return."),
      page: z.string().optional().describe("Pagination cursor from a previous response's next_page."),
    },
    async (input) => ({
      method: "GET" as const,
      path: "/v1/organizations/cost_report",
      credential: "ADMIN_KEY" as const,
      query: {
        starting_at: input.starting_at,
        ending_at: input.ending_at,
        bucket_width: "1d", // the only width this endpoint supports
        group_by: input.group_by,
        limit: input.limit,
        page: input.page,
      },
    }),
  );

  registerReadTool(
    server,
    "ant_report_claude_code_analytics",
    "Per-user Claude Code metrics for ONE day: sessions, lines added and removed, commits, pull requests, per-tool accept/reject counts, and estimated cost per model. Use this for adoption and productivity questions (\"who is actually using Claude Code\", \"what is our edit acceptance rate\", \"what does Claude Code cost per developer\") — it is the only endpoint that attributes cost per user without fanning out over API keys. " +
      "One day per call: starting_at is a date, not a range, so loop over dates for a trend. Data lags activity by up to an hour. Only tracks usage on the Claude API — not Bedrock, Vertex, Foundry, or Claude Platform on AWS. Requires an Admin API key.",
    {
      starting_at: z.string().min(1).describe('UTC date in YYYY-MM-DD format, e.g. "2026-07-27". A single day.'),
      limit: z.number().int().min(1).max(1000).optional().describe("Records per page. Default 20, max 1000."),
      page: z.string().optional().describe("Opaque cursor from a previous response's next_page."),
    },
    async (input) => ({
      method: "GET" as const,
      path: "/v1/organizations/usage_report/claude_code",
      credential: "ADMIN_KEY" as const,
      query: { starting_at: input.starting_at, limit: input.limit, page: input.page },
    }),
  );

  registerReadTool(
    server,
    "ant_get_rate_limits",
    "Read the rate limits configured for the organization, or the overrides on one workspace. Use this before blaming a 429 on your own code, to keep a gateway's limits in sync instead of hardcoding them, or to check what a workspace actually allows. " +
      "Pass workspace_id for a single workspace: that response contains ONLY overrides, and each entry carries org_limit alongside it. Anything absent is inherited from the organization, not unlimited — so a sparse response is normal, and the default workspace has no entry at all. Read-only; limits are set in the Console. Requires an Admin API key.",
    {
      workspace_id: z
        .string()
        .optional()
        .describe("Workspace to read overrides for, e.g. wrkspc_01ABC. Omit for organization-level limits."),
      model: z
        .string()
        .optional()
        .describe(
          "Return only the group containing this model ID or alias. Organization scope only — not accepted with workspace_id. 404s if no group matches.",
        ),
      group_type: z
        .enum(RATE_LIMIT_GROUP_TYPES)
        .optional()
        .describe("Restrict to one category of limits."),
      page: z.string().optional().describe("Pagination cursor from a previous response's next_page."),
    },
    async (input) => {
      if (input.model && input.workspace_id) {
        throw new Error("The model filter is supported only on organization-level limits. Drop workspace_id or drop model.");
      }
      return {
        method: "GET" as const,
        path: input.workspace_id
          ? `/v1/organizations/workspaces/${encodeURIComponent(input.workspace_id)}/rate_limits`
          : "/v1/organizations/rate_limits",
        credential: "ADMIN_KEY" as const,
        query: { model: input.model, group_type: input.group_type, page: input.page },
      };
    },
  );

  registerReadTool(
    server,
    "ant_list_activity_log",
    "Read the organization's compliance activity feed: per-event audit records with actor, IP, user agent, event type, and timestamp. This is the audit-log tool — use it for \"who did what and when\", security investigations, offboarding checks, and feeding a SIEM. " +
      "Distinct from ant_report_usage and ant_report_costs, which are aggregates: this returns individual events. An Admin API key reaches the activity feed only; the rest of the Compliance API (chats, files, projects, directory) needs a Compliance Access Key created in claude.ai, which this bundle does not accept. Requires Claude Enterprise.",
    {
      limit: z.number().int().min(1).max(1000).optional().describe("Records per page."),
      before_id: z.string().optional().describe("Return events before this activity ID (page backwards)."),
      after_id: z.string().optional().describe("Return events after this activity ID (page forwards)."),
    },
    async (input) => ({
      method: "GET" as const,
      path: "/v1/compliance/activities",
      credential: "ADMIN_KEY" as const,
      query: { limit: input.limit, before_id: input.before_id, after_id: input.after_id },
    }),
  );
}
