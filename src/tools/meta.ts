import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { Args } from "../args.js";
import { INSTALL_HINT, resolveAntBinary } from "../ant.js";
import { config } from "../config.js";
import { registerReadTool } from "../register.js";

export function registerMetaTools(server: McpServer): void {
  registerReadTool(
    server,
    "auth_status",
    "Report which identity the ant CLI will use for every other tool in this bundle: the active profile, the organization it belongs to, the base URL, and whether the credential has expired. Run this FIRST when any other tool returns an authentication or permission error, and whenever the user asks \"which account am I hitting\". Token fragments in the CLI's output are redacted before they are returned.",
    {},
    async () => {
      const binary = resolveAntBinary();
      if (!binary) {
        return {
          text: `The ant CLI was not found on this machine (searched PATH and the usual install locations). ${INSTALL_HINT}`,
        };
      }

      const sources: string[] = [];
      if (config.apiKey) sources.push("bundle config apiKey -> ANTHROPIC_API_KEY (highest precedence)");
      else sources.push("bundle config apiKey is not set, so ant falls through to your local auth");
      if (config.workspaceId) sources.push(`bundle config workspaceId -> ANTHROPIC_WORKSPACE_ID (${config.workspaceId})`);
      if (config.organizationId) {
        const federating = Boolean(process.env.ANTHROPIC_IDENTITY_TOKEN || process.env.ANTHROPIC_IDENTITY_TOKEN_FILE);
        sources.push(
          federating
            ? `bundle config organizationId -> ANTHROPIC_ORGANIZATION_ID (${config.organizationId})`
            : `bundle config organizationId is set (${config.organizationId}) but NOT applied: it only takes effect with workload identity federation. An API key is already bound to one workspace and organization, so the key itself decides scope.`,
        );
      }
      sources.push(
        config.adminApiKey
          ? "admin key configured (used only by usage_report and cost_report)"
          : "admin key not configured (usage_report and cost_report are unavailable)",
      );

      return {
        subcommand: ["auth", "status"],
        json: false,
        note: [`ant binary: ${binary}`, ...sources.map((line) => `- ${line}`)].join("\n"),
      };
    },
  );

  registerReadTool(
    server,
    "models_list",
    "List the Claude models this account can call, with their IDs and display names. Use this to pick a valid model string for an agent definition, or to check whether a model the user named actually exists before writing it into a spec file.",
    {
      limit: z.number().int().min(1).max(1000).optional().describe("Results per page. Default 20."),
      before_id: z.string().optional().describe("Cursor: return the page immediately before this model ID."),
      after_id: z.string().optional().describe("Cursor: return the page immediately after this model ID."),
    },
    async (input) => ({
      subcommand: ["models", "list"],
      args: new Args()
        .num("--limit", input.limit)
        .str("--before-id", input.before_id)
        .str("--after-id", input.after_id)
        .build(),
    }),
  );
}
