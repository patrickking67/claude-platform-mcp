/**
 * Organization usage and cost reports.
 *
 * These two are the only tools that do NOT shell out to `ant`: as of ant 1.21.0
 * the CLI exposes no usage or cost subcommand, so they call the Admin API over
 * HTTPS directly. They are also the only tools that touch `adminApiKey`, which is
 * never placed in the environment of a child process and never passed to `ant`.
 *
 * When no admin key is configured both tools return a plain explanation rather
 * than an error, so the model can tell the user what to configure.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { ADMIN_API_BASE, ANTHROPIC_VERSION, MAX_OUTPUT_CHARS, config } from "../config.js";
import { redact } from "../redact.js";

const NOT_CONFIGURED =
  "The admin API key is not set, so organization usage and cost reporting is unavailable.\n\n" +
  "To enable it: open this bundle's settings in Claude Desktop and paste an Admin API key " +
  "(created at https://console.anthropic.com under Organization settings; it starts with sk-ant-admin). " +
  "The key is stored in the OS keychain, is used only by usage_report and cost_report, and is never " +
  "passed to the ant CLI or any other tool in this bundle.";

const USAGE_GROUP_BY = [
  "account_id",
  "api_key_id",
  "context_window",
  "inference_geo",
  "model",
  "service_account_id",
  "service_tier",
  "workspace_id",
] as const;

const COST_GROUP_BY = ["description", "workspace_id"] as const;

async function adminGet(path: string, params: URLSearchParams): Promise<string> {
  const url = `${ADMIN_API_BASE}${path}?${params.toString()}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);

  try {
    const response = await fetch(url, {
      method: "GET",
      headers: {
        "x-api-key": config.adminApiKey,
        "anthropic-version": ANTHROPIC_VERSION,
        accept: "application/json",
      },
      signal: controller.signal,
    });

    const body = await response.text();
    const safe = redact(body);
    const trimmed =
      safe.length > MAX_OUTPUT_CHARS
        ? `${safe.slice(0, MAX_OUTPUT_CHARS)}\n\n[output truncated: ${safe.length} characters total. Narrow the date range or reduce group_by.]`
        : safe;

    if (!response.ok) {
      return `Admin API returned HTTP ${response.status} for ${path}.\n\n${trimmed}`;
    }
    return trimmed;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return `Admin API request to ${path} timed out after ${Math.round(config.timeoutMs / 1000)}s.`;
    }
    return `Admin API request to ${path} failed: ${redact((error as Error).message)}`;
  } finally {
    clearTimeout(timer);
  }
}

export function registerAdminTools(server: McpServer): void {
  server.registerTool(
    "usage_report",
    {
      description:
        "Token usage for the whole organization over a date range, bucketed by day, hour, or minute. Use this to answer \"how many tokens did we burn\", to attribute usage to a model, workspace, API key, or account via group_by, or to investigate a spike. Requires an Admin API key to be configured in this bundle's settings; without one it returns instructions instead of data. Reports usage, not money — use cost_report for dollars.",
      inputSchema: {
        starting_at: z
          .string()
          .min(1)
          .describe("RFC 3339 timestamp, e.g. \"2026-07-01T00:00:00Z\". Buckets starting at or after this are returned."),
        ending_at: z.string().optional().describe("RFC 3339 timestamp. Buckets ending before this are returned."),
        bucket_width: z.enum(["1d", "1h", "1m"]).optional().describe("Granularity. Default 1d."),
        group_by: z
          .array(z.enum(USAGE_GROUP_BY))
          .optional()
          .describe("Break the numbers down by any subset of these dimensions."),
        models: z.array(z.string()).optional().describe("Restrict to these model IDs."),
        workspace_ids: z.array(z.string()).optional().describe("Restrict to these workspace IDs."),
        api_key_ids: z.array(z.string()).optional().describe("Restrict to these API key IDs."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(1440)
          .optional()
          .describe("Maximum time buckets. Max 31 for 1d, 168 for 1h, 1440 for 1m."),
        page: z.string().optional().describe("Pagination cursor from a previous response's next_page."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (input) => {
      if (!config.adminApiKey) {
        return { content: [{ type: "text" as const, text: NOT_CONFIGURED }] };
      }

      const params = new URLSearchParams();
      params.set("starting_at", input.starting_at);
      if (input.ending_at) params.set("ending_at", input.ending_at);
      if (input.bucket_width) params.set("bucket_width", input.bucket_width);
      for (const value of input.group_by ?? []) params.append("group_by[]", value);
      for (const value of input.models ?? []) params.append("models[]", value);
      for (const value of input.workspace_ids ?? []) params.append("workspace_ids[]", value);
      for (const value of input.api_key_ids ?? []) params.append("api_key_ids[]", value);
      if (input.limit !== undefined) params.set("limit", String(input.limit));
      if (input.page) params.set("page", input.page);

      const text = await adminGet("/v1/organizations/usage_report/messages", params);
      return { content: [{ type: "text" as const, text }] };
    },
  );

  server.registerTool(
    "cost_report",
    {
      description:
        "Actual spend for the whole organization over a date range, in daily buckets. Use this for \"what did this cost\" questions and for month-to-date billing checks. Amounts come back as decimal strings in the lowest currency unit, so convert before quoting a dollar figure. Group by description to see the per-model, per-token-type breakdown, or by workspace_id to split spend across teams. Requires an Admin API key to be configured in this bundle's settings.",
      inputSchema: {
        starting_at: z
          .string()
          .min(1)
          .describe("RFC 3339 timestamp, e.g. \"2026-07-01T00:00:00Z\". Buckets starting at or after this are returned."),
        ending_at: z.string().optional().describe("RFC 3339 timestamp. Buckets ending before this are returned."),
        group_by: z
          .array(z.enum(COST_GROUP_BY))
          .optional()
          .describe("\"description\" for the per-model/token-type breakdown, \"workspace_id\" to split by workspace."),
        limit: z.number().int().min(1).max(365).optional().describe("Maximum daily buckets to return."),
        page: z.string().optional().describe("Pagination cursor from a previous response's next_page."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (input) => {
      if (!config.adminApiKey) {
        return { content: [{ type: "text" as const, text: NOT_CONFIGURED }] };
      }

      const params = new URLSearchParams();
      params.set("starting_at", input.starting_at);
      if (input.ending_at) params.set("ending_at", input.ending_at);
      params.set("bucket_width", "1d"); // the only width the endpoint supports
      for (const value of input.group_by ?? []) params.append("group_by[]", value);
      if (input.limit !== undefined) params.set("limit", String(input.limit));
      if (input.page) params.set("page", input.page);

      const text = await adminGet("/v1/organizations/cost_report", params);
      return { content: [{ type: "text" as const, text }] };
    },
  );
}
