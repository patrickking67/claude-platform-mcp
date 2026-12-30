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

import { registerReadTool, registerWriteTool } from "../register.js";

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

/** Limiter types the Set Workspace Rate Limits endpoint accepts. */
const SETTABLE_LIMITERS = [
  "requests_per_minute",
  "input_tokens_per_minute",
  "output_tokens_per_minute",
  "input_tokens_per_minute_cache_aware",
  "tokens_per_minute",
  "tokens_per_day",
  "tool_uses_per_second",
  "fast_itpmca",
  "fast_otpm",
] as const;

/** Usage and Cost Analytics API (beta). */
export const ANALYTICS_BETA = "analytics-usage-cost-2026-08-24";

const ANALYTICS_GROUP_BY = [
  "actor",
  "actor_type",
  "agent_id",
  "api_key_id",
  "context_window",
  "deployment_id",
  "environment_id",
  "inference_geo",
  "model",
  "product",
  "service_tier",
  "session_id",
  "speed",
  "user_profile_id",
  "workspace_id",
] as const;

const ANALYTICS_PRODUCTS = [
  "claude_code",
  "claude_console",
  "managed_agents_api",
  "message_batches_api",
  "messages_api",
  "chat",
  "cowork",
  "claude_design",
  "claude_in_chrome",
  "claude_tag",
  "office_agent",
  "chat_cowork_unified",
] as const;

const ids = (what: string) => z.array(z.string().min(1)).max(100).optional().describe(`Restrict to these ${what}. Up to 100.`);

/** Shared filters and dimensions for /analytics/usage and /analytics/cost. */
const analyticsShape = {
  starting_at: z
    .string()
    .min(1)
    .describe('Start, inclusive, RFC 3339, e.g. "2026-11-01T00:00:00Z". On or after 2026-01-01 and within the last 365 days.'),
  ending_at: z
    .string()
    .optional()
    .describe("End, exclusive, RFC 3339. At most 31 days after starting_at (24 hours for 1m buckets). Defaults to now (to the hour when time_bucket_width is set)."),
  time_bucket_width: z
    .enum(["1d", "1h", "1m"])
    .optional()
    .describe("Split each row by UTC bucket. Omit for one total per combination over the whole range."),
  group_by: z
    .array(z.enum(ANALYTICS_GROUP_BY))
    .max(5)
    .optional()
    .describe("Up to 5 dimensions. actor attributes usage to the user, service account or key behind it; agent_id, session_id, deployment_id and environment_id attribute Managed Agents usage."),
  models: ids("model IDs"),
  workspace_ids: ids("workspace IDs (wrkspc_...)"),
  api_key_ids: ids("API key IDs (apikey_...)"),
  actor_ids: ids("identities: user_..., svac_... or apikey_..."),
  actor_types: z
    .array(z.enum(["api_actor", "federated_actor", "service_account_actor", "user_actor"]))
    .optional()
    .describe("Restrict to these kinds of identity."),
  agent_ids: ids("Managed Agents agent IDs"),
  session_ids: ids("Managed Agents session IDs (sesn_...)"),
  products: z.array(z.enum(ANALYTICS_PRODUCTS)).optional().describe("Restrict to these product surfaces."),
  service_tiers: z
    .array(z.enum(["batch", "flex", "flex_discount", "priority", "priority_on_demand", "standard"]))
    .optional()
    .describe("Restrict to these service tiers."),
  order: z.enum(["asc", "desc"]).optional().describe("Sort direction. Default desc."),
  limit: z.number().int().min(1).max(1000).optional().describe("Rows per page, 1 to 1000. Default 20."),
  page: z.string().optional().describe("Cursor from a previous response's next_page. A 410 means the data refreshed; restart from page one."),
};

type AnalyticsInput = { [K in keyof typeof analyticsShape]?: unknown } & { starting_at: string };

function analyticsQuery(input: AnalyticsInput, orderBy: unknown): Record<string, string | number | boolean | readonly string[] | undefined> {
  if (input.time_bucket_width && !input.ending_at) {
    // The API requires ending_at with buckets. Default it to now, rounded down
    // to the hour so repeated calls read the same buckets.
    const now = new Date();
    now.setUTCMinutes(0, 0, 0);
    input = { ...input, ending_at: now.toISOString().replace(".000Z", "Z") };
  }
  if (orderBy === "time" && !input.time_bucket_width) {
    throw new Error('order_by "time" needs time_bucket_width.');
  }
  const q: Record<string, string | number | boolean | readonly string[] | undefined> = {};
  for (const [key, value] of Object.entries({ ...input, order_by: orderBy })) {
    if (value === undefined) continue;
    q[key] = value as string | number | boolean | readonly string[];
  }
  return q;
}

/** The `speed` dimension is gated behind a beta flag on both filter and group_by. */
const FAST_MODE_BETA = "fast-mode-2026-02-01";

export function registerAnalyticsTools(server: McpServer): void {
  registerReadTool(
    server,
    "ant_report_usage",
    "Token usage for the whole organization over a date range, bucketed by day, hour, or minute, from the legacy usage report (data within about 5 minutes, empty buckets included). Prefer ant_report_analytics_usage for attribution by user, service account, product or Managed Agents session; use this one for near-real-time checks. Use it to answer \"how many tokens did we burn\", to attribute usage to a model, workspace, API key, or service account via group_by, or to investigate a spike. " +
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
    "Actual spend for the whole organization over a date range, in daily buckets, from the legacy cost report. Prefer ant_report_analytics_cost for cost by model, actor, product, cost type or token type. Use this for \"what did this cost\" questions and for month-to-date billing checks. Amounts are decimal strings in the lowest currency unit (cents), so convert before quoting a dollar figure. Group by description for the per-model and per-token-type breakdown, or by workspace_id to split spend across teams. " +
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
      "Pass workspace_id for one workspace: by default that returns ONLY its overrides, each with org_limit beside it, and anything absent is inherited from the organization (not unlimited). Pass include_inherited: true to get every applicable limit with a source of workspace or organization. " +
      "Each entry's top-level id (rlt_...) is the rate_limit_id that ant_update_workspace_rate_limits takes. Covers the Messages API, batches and web search; Managed Agents limits are not included. Requires an Admin API key.",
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
        .describe("Restrict to one category of limits. token_count, files and skills always return an empty list."),
      include_inherited: z
        .boolean()
        .optional()
        .describe("Workspace scope only. Also return inherited organization values, each marked with source. Default false."),
      page: z.string().optional().describe("Pagination cursor from a previous response's next_page."),
    },
    async (input) => {
      if (input.include_inherited && !input.workspace_id) {
        throw new Error("include_inherited applies only with workspace_id. Organization limits are already complete.");
      }
      if (input.model && input.workspace_id) {
        throw new Error("The model filter is supported only on organization-level limits. Drop workspace_id or drop model.");
      }
      return {
        method: "GET" as const,
        path: input.workspace_id
          ? `/v1/organizations/workspaces/${encodeURIComponent(input.workspace_id)}/rate_limits`
          : "/v1/organizations/rate_limits",
        credential: "ADMIN_KEY" as const,
        query: {
          model: input.model,
          group_type: input.group_type,
          include_inherited: input.include_inherited,
          page: input.page,
        },
      };
    },
  );

  registerWriteTool(
    server,
    "ant_update_workspace_rate_limits",
    "Set or clear one workspace's rate limit overrides for one rate limit group. Use this to cap a noisy workspace or give a production workspace headroom without touching the organization limit. " +
      "Get rate_limit_id from ant_get_rate_limits (the entry's top-level rlt_ id, not the rlg_ id inside group; with workspace_id and include_inherited: true for a group not yet overridden). " +
      "A value of null clears that override so the workspace inherits again; limiter types you do not name keep their values. The lower of workspace and organization values is enforced, and changes take effect within about an hour. Safe to resend. Not available on Claude Platform on AWS. Requires an Admin API key.",
    {
      workspace_id: z.string().regex(/^wrkspc_[A-Za-z0-9]+$/).describe("Workspace ID, e.g. wrkspc_01ABC."),
      rate_limit_id: z.string().regex(/^rlt_[A-Za-z0-9]+$/).describe("Rate limit entry ID from ant_get_rate_limits, e.g. rlt_01ABC."),
      limits: z
        .array(
          z.object({
            type: z
              .enum(SETTABLE_LIMITERS)
              .describe("Limiter. model_group takes any except tool_uses_per_second; web_search takes tool_uses_per_second; batch takes requests_per_minute."),
            value: z.number().int().min(0).nullable().describe("New override, or null to clear it and inherit the organization value."),
          }),
        )
        .min(1)
        .max(SETTABLE_LIMITERS.length)
        .describe("One entry per limiter type to change."),
    },
    async (input) => {
      const types = input.limits.map((l) => l.type);
      if (new Set(types).size !== types.length) throw new Error("Each limiter type may appear once per request.");
      return {
        method: "POST" as const,
        path: `/v1/organizations/workspaces/${encodeURIComponent(input.workspace_id)}/rate_limits/${encodeURIComponent(input.rate_limit_id)}`,
        credential: "ADMIN_KEY" as const,
        body: { limits: input.limits },
      };
    },
  );

  registerReadTool(
    server,
    "ant_list_activity_log",
    "Read the organization's compliance activity feed: per-event audit records with actor, IP, user agent, event type, and timestamp. This is the audit-log tool — use it for \"who did what and when\", security investigations, offboarding checks, and feeding a SIEM. " +
      "Distinct from ant_report_usage and ant_report_costs, which are aggregates: this returns individual events. Needs the Compliance API enabled for the organization BEFORE the Admin API key was created; an older key gets a 403 naming read:compliance_activities, and the fix is a new key, not a retry. The rest of the Compliance API (chats, files, projects, directory) needs a Compliance Access Key from claude.ai, which this bundle does not accept.",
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

  registerReadTool(
    server,
    "ant_report_analytics_usage",
    "Token and request counts from the Usage and Cost Analytics API, ranked or bucketed by the dimensions you choose. Use this for attribution: which user, service account, API key, workspace, product or Managed Agents agent or session used the tokens, and how many requests they made. " +
      "Rows are ranked by order_by (default total_tokens); set time_bucket_width plus order_by \"time\" for a time series, and fill missing buckets with zeros. Data refreshes about every 4 hours (data_refreshed_at says when); for minutes-fresh numbers use ant_report_usage. Null dimensions are left out of each row. Requires an Admin API key.",
    {
      ...analyticsShape,
      order_by: z
        .enum(["total_tokens", "output_tokens", "uncached_input_tokens", "requests", "time"])
        .optional()
        .describe("Ranking metric, or time (needs time_bucket_width). Default total_tokens."),
    },
    async (input) => ({
      method: "GET" as const,
      path: "/v1/organizations/analytics/usage",
      credential: "ADMIN_KEY" as const,
      betas: [ANALYTICS_BETA],
      dropNullGroupKeys: true,
      query: analyticsQuery(input as AnalyticsInput, input.order_by),
    }),
  );

  registerReadTool(
    server,
    "ant_report_analytics_cost",
    "Cost in USD from the Usage and Cost Analytics API, by the same dimensions as ant_report_analytics_usage plus cost_type and token_type. Use this for spend attribution and month-to-date checks. " +
      "amount is after discounts and before credits, list_amount is at list price; both are decimal strings in CENTS with six decimals (\"41280.000000\" is $412.80). Priority Tier commitment usage shows zero token cost. Requires an Admin API key.",
    {
      ...analyticsShape,
      group_by: z
        .array(z.enum([...ANALYTICS_GROUP_BY, "cost_type", "token_type"]))
        .optional()
        .describe("Up to 5 dimensions, plus cost_type and token_type, which split rows further and do not count toward the 5."),
      order_by: z.enum(["amount", "list_amount", "time"]).optional().describe("Ranking metric, or time (needs time_bucket_width). Default amount."),
    },
    async (input) => {
      const dims = (input.group_by ?? []).filter((d) => d !== "cost_type" && d !== "token_type");
      if (dims.length > 5) throw new Error("group_by takes at most 5 dimensions besides cost_type and token_type.");
      return {
        method: "GET" as const,
        path: "/v1/organizations/analytics/cost",
        credential: "ADMIN_KEY" as const,
        betas: [ANALYTICS_BETA],
        dropNullGroupKeys: true,
        query: analyticsQuery(input as AnalyticsInput, input.order_by),
      };
    },
  );
}
