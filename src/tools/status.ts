/**
 * Standard diagnostics (STANDARD.md D1/D2): ant_status_server and ant_status_gate
 * make no API call and work with nothing configured; ant_test_connection makes
 * one cheap authenticated call per credential path.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { adminRequest } from "../admin/client.js";
import { INSTALL_HINT, resolveAntBinary } from "../binary.js";
import { config, unusableSettings } from "../config.js";
import { kindOf, registerReadTool, writeToolNames } from "../register.js";
import { runtime } from "../runtime.js";
import { VERSION } from "../version.js";

function gateState(): { mode: string; allow_destructive: boolean; write_tier: string; destructive_tier: string } {
  const writes = config.mode === "write";
  return {
    mode: config.mode,
    allow_destructive: config.allowDestructive,
    write_tier: writes ? "open" : "shut (set ANT_MCPB_MODE=write)",
    destructive_tier:
      writes && config.allowDestructive
        ? "open"
        : writes
          ? "shut (set ANT_MCPB_ALLOW_DESTRUCTIVE=true)"
          : "shut (set ANT_MCPB_MODE=write and ANT_MCPB_ALLOW_DESTRUCTIVE=true)",
  };
}

export function registerStatusTools(server: McpServer): void {
  registerReadTool(
    server,
    "ant_status_server",
    "Report this server's configuration without calling any API: version, base URL, which credentials are set (never their values), the ant CLI location, scoping defaults, unusable settings and the write gate. " +
      "Use it first when a tool fails or before planning writes. It returns JSON with a next_step line. Call ant_test_connection next to prove the credentials work.",
    {},
    async () => {
      const binary = resolveAntBinary();
      const missing: string[] = [];
      if (!binary) missing.push("ant CLI (not found on PATH or the usual install locations)");
      if (!config.apiKey) missing.push("ANT_MCPB_API_KEY (optional: without it the ant CLI uses the local profile)");
      if (!config.adminApiKey) missing.push("ANT_MCPB_ADMIN_API_KEY (Admin API tools: usage, cost, users, invites, workspaces, API keys, RBAC)");
      if (!config.orgAdminProfile) missing.push("ANT_MCPB_ORG_ADMIN_PROFILE (service account and federation tools)");
      const warnings: string[] = [];
      if (config.apiKey && !config.workspaceId) {
        warnings.push(
          "An API key is set but no Workspace ID. A key created inside a workspace works as is; an organization-level or personal key (sk-ant-usr...) " +
            "fails every CLI tool with \"not scoped to a workspace\". Set Workspace ID, or pass workspace_id per call.",
        );
      }
      if (config.apiKey) {
        warnings.push("The API key setting overrides the local ant profile for every CLI tool, so ant_status_auth's active profile is not what those tools use.");
      }
      if (config.adminApiKey && !config.adminApiKey.startsWith("sk-ant-admin")) {
        warnings.push("The Admin API key does not start with sk-ant-admin. A Claude Console Admin key does; a Claude Enterprise scoped key (sk-ant-api01) works only for the scopes it was created with.");
      }
      const report = {
        server: "claude-platform",
        version: VERSION,
        base_url: config.baseUrl || "https://api.anthropic.com (default)",
        credentials: {
          api_key: config.apiKey ? "set" : "not set (ant uses the local profile)",
          admin_api_key: config.adminApiKey ? "set" : "not set",
          org_admin_profile: config.orgAdminProfile ? `set (${config.orgAdminProfile})` : "not set",
        },
        ant_cli: binary ?? "not found",
        scoping: {
          workspace_id: config.workspaceId || "not set",
          // An ID, not a secret, but it identifies the tenant; say whether it is set.
          organization_id: config.organizationId ? "set (used only with workload identity federation)" : "not set",
        },
        timeout_seconds: config.timeoutMs / 1000,
        raw_command_tool: config.allowRawCommand ? "registered" : "off",
        confirm_dialogs: config.confirmDialogs,
        gate: gateState(),
        missing,
        warnings,
        unusable_settings: unusableSettings,
        next_step: !binary
          ? `Install the ant CLI. ${INSTALL_HINT}`
          : unusableSettings.length
            ? "Fix the unusable settings in the extension settings, then restart."
            : warnings.length && config.apiKey && !config.workspaceId
              ? "Set Workspace ID (or pass workspace_id per call), then call ant_test_connection."
              : "Call ant_test_connection to prove the credentials work.",
      };
      return { text: JSON.stringify(report, null, 2) };
    },
  );

  registerReadTool(
    server,
    "ant_status_gate",
    "Report the write gate: mode, whether destructive tools are allowed, every write and destructive tool with whether it would run now, and the settings that change it. Makes no API call. " +
      "Use it before a write to know whether it will be refused. Write tools stay listed in every mode and refuse while gated.",
    {},
    async () => {
      const writes = config.mode === "write";
      const tools = writeToolNames().map((name) => {
        const kind = kindOf(name);
        const open = writes && (kind === "write" || config.allowDestructive);
        return { name, kind, runs_now: open };
      });
      const report = {
        ...gateState(),
        write_tools: "listed",
        settings: {
          ANT_MCPB_MODE: 'read (default) or write. "write" opens the write tier.',
          ANT_MCPB_ALLOW_DESTRUCTIVE: "false (default) or true. Opens the destructive tier, only with ANT_MCPB_MODE=write.",
        },
        withheld: tools.filter((t) => !t.runs_now).map((t) => t.name),
        tools,
        next_step: writes
          ? config.allowDestructive
            ? "Every tool can run. Each write still needs confirm: true and the user's approval."
            : "Write tools can run with confirm: true. Destructive tools need ANT_MCPB_ALLOW_DESTRUCTIVE=true."
          : "Read-only. Set Mode to write in the extension settings to enable writes.",
      };
      return { text: JSON.stringify(report, null, 2) };
    },
  );

  registerReadTool(
    server,
    "ant_test_connection",
    "Prove the credentials work with one cheap authenticated call per path: the ant CLI lists one model, and, when an Admin API key is set, the Admin API returns the organization it belongs to. " +
      "Use it after configuring the extension or when tools return authentication errors. Returns a pass or fail per path with the reason. Call ant_status_auth next for the active ant profile.",
    {},
    async () => {
      const lines: string[] = [`Base URL: ${config.baseUrl || "https://api.anthropic.com (default)"}`];
      let failed = false;
      if (!resolveAntBinary()) {
        failed = true;
        lines.push(`ant CLI: FAIL — not found. ${INSTALL_HINT}`);
      } else {
        try {
          const result = await runtime().run({ subcommand: ["models", "list"], args: ["--limit", "1"] });
          if (!result.ok) failed = true;
          lines.push(result.ok ? "ant CLI: OK — listed one model." : `ant CLI: FAIL\n${result.text}`);
        } catch (error) {
          failed = true;
          lines.push(`ant CLI: FAIL — ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (config.adminApiKey) {
        const me = await adminRequest({ method: "GET", path: "/v1/organizations/me", credential: "ADMIN_KEY" });
        if (!me.ok) failed = true;
        lines.push(me.ok ? `Admin API: OK\n${me.text}` : `Admin API: FAIL\n${me.text}`);
      } else {
        lines.push("Admin API: skipped (no Admin API key set).");
      }
      lines.push(
        failed
          ? "Next step: call ant_status_auth to see which profile ant is using, and ant_status_server for what is missing."
          : "Next step: none — both paths answer.",
      );
      return { text: lines.join("\n") };
    },
  );
}
