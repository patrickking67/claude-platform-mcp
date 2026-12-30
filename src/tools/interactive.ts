import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { Args } from "../args.js";
import { registerReadTool } from "../register.js";
import { VIEW_URI } from "../ui/index.js";
import { ANALYTICS_BETA } from "./analytics.js";

/** Resource kinds the explorer can list, with the CLI resource each maps to. */
const EXPLORER = {
  agents: "beta:agents",
  sessions: "beta:sessions",
  deployments: "beta:deployments",
  environments: "beta:environments",
  vaults: "beta:vaults",
  memory_stores: "beta:memory-stores",
  skills: "beta:skills",
  files: "beta:files",
} as const;

/** Kinds whose list subcommand takes --include-archived. */
const ARCHIVABLE = new Set(["agents", "sessions", "deployments", "environments", "vaults", "memory_stores"]);

const EXPLORER_KINDS = Object.keys(EXPLORER) as [keyof typeof EXPLORER, ...(keyof typeof EXPLORER)[]];

/**
 * Tools that render a view where the host supports MCP Apps. All are plain
 * reads: the same data the *_list and *_report tools return, shown as
 * something a person can click through. In a host without MCP Apps they return
 * that data as text.
 */
export function registerInteractiveTools(server: McpServer): void {
  registerReadTool(
    server,
    "ant_view_usage",
    "Show organization token usage for the last N full days (UTC, today not included) as an interactive chart: daily stacked bars, totals, cache read share, and a breakdown table, with buttons to change the range and grouping. " +
      "Use this when the user wants to SEE usage or explore it themselves (\"show me our usage\", \"open the usage dashboard\"). For a specific number, a custom date range, hourly buckets or filters, use ant_report_usage instead; for dollars, ant_report_costs. " +
      "In a host that cannot render the view this returns the same daily usage data as text. Requires an Admin API key.",
    {
      days: z.number().int().min(1).max(31).optional().describe("How many full days back, ending yesterday. Default 7, max 31."),
      group_by: z
        .enum(["model", "workspace_id", "api_key_id", "service_tier"])
        .optional()
        .describe("Dimension to break usage down by. Default model."),
    },
    async (input) => {
      const days = input.days ?? 7;
      // This report has a daily bucket only once the day is over, so N days are the N before today.
      const start = new Date();
      start.setUTCHours(0, 0, 0, 0);
      start.setUTCDate(start.getUTCDate() - days);
      return {
        method: "GET" as const,
        path: "/v1/organizations/usage_report/messages",
        credential: "ADMIN_KEY" as const,
        query: {
          starting_at: start.toISOString(),
          bucket_width: "1d",
          group_by: [input.group_by ?? "model"],
          limit: days,
        },
      };
    },
    { ui: VIEW_URI },
  );

  registerReadTool(
    server,
    "ant_view_costs",
    "Show what the organization spent over the last N days as an interactive chart: daily stacked bars in dollars, totals against list price, and a breakdown table, with buttons to change the range and grouping. " +
      "Use this when the user wants to SEE spend or explore it themselves (\"show me our costs\", \"open the spend dashboard\"). For an exact figure, a custom range or filters, use ant_report_analytics_cost instead; for tokens, ant_view_usage. " +
      "Data can be up to a day behind, and Priority Tier commitments are not in it. In a host that cannot render the view this returns the daily rows as text, with amounts in cents. Requires an Admin API key.",
    {
      days: z.number().int().min(1).max(31).optional().describe("How many days back, ending now. Default 7, max 31."),
      group_by: z
        .enum(["model", "workspace_id", "actor", "api_key_id", "product", "cost_type"])
        .optional()
        .describe("Dimension to break cost down by. Default model."),
    },
    async (input) => {
      // The API rounds both ends down to a bucket, so today is included only when the range ends at the next midnight.
      const end = new Date();
      end.setUTCHours(24, 0, 0, 0);
      const start = new Date(end);
      start.setUTCDate(start.getUTCDate() - (input.days ?? 7));
      return {
        method: "GET" as const,
        path: "/v1/organizations/analytics/cost",
        credential: "ADMIN_KEY" as const,
        betas: [ANALYTICS_BETA],
        dropNullGroupKeys: true,
        query: {
          starting_at: start.toISOString(),
          ending_at: end.toISOString(),
          time_bucket_width: "1d",
          group_by: [input.group_by ?? "model"],
          order_by: "time",
          order: "asc",
          limit: 1000,
        },
      };
    },
    { ui: VIEW_URI },
  );

  registerReadTool(
    server,
    "ant_view_resources",
    "Open an interactive browser over one kind of Claude Platform resource: agents, sessions, deployments, environments, vaults, memory stores, skills or files. The user can filter the table, switch resource kind, and click a row to load its full detail. " +
      "Use this when the user wants to browse or look around (\"show me my agents\", \"what's deployed?\"). When you need the data yourself to answer a question, call the matching ant_list_* or ant_get_* tool instead; they take filters and pagination this does not. " +
      "The view has an archived toggle and a workspace picker, so it doubles as a cleanup survey. Read-only: it cannot change or archive anything. In a host that cannot render the view this returns the first page of the list as text.",
    {
      resource: z.enum(EXPLORER_KINDS).describe("Which kind of resource to browse."),
      include_archived: z
        .boolean()
        .optional()
        .describe("Also list archived rows (agents, sessions, deployments, environments, vaults, memory stores). Default false."),
      limit: z.number().int().min(1).max(100).optional().describe("Rows to load. Default 50."),
    },
    async (input) => ({
      subcommand: [EXPLORER[input.resource], "list"],
      args: new Args()
        .num("--limit", input.limit ?? 50)
        .bool("--include-archived", ARCHIVABLE.has(input.resource) ? input.include_archived : undefined)
        .build(),
    }),
    { ui: VIEW_URI },
  );

  registerReadTool(
    server,
    "ant_view_workspaces",
    "Show every workspace as an interactive table: Console color, name, tags, data residency and status, with a tag-coverage check that flags workspaces missing a tag key the others use. Click a row for the full record and its rate limit overrides. " +
      "Use this when the user wants to review, tidy or standardize workspaces and tags (\"show my workspaces\", \"are our tags consistent?\"). Changes go through ant_update_workspace afterwards, with approval. Read-only. Requires an Admin API key.",
    {
      include_archived: z.boolean().optional().describe("Include archived workspaces. Default false."),
    },
    async (input) => ({
      method: "GET" as const,
      path: "/v1/organizations/workspaces",
      credential: "ADMIN_KEY" as const,
      query: { include_archived: input.include_archived, include_default: true, limit: 1000 },
    }),
    { ui: VIEW_URI },
  );
}
