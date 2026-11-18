/**
 * Server construction and tool registration, separate from the stdio startup in
 * index.ts so tests can drive the same server in-process over an in-memory
 * transport. Building it has no side effects beyond registering secrets with the
 * redactor; nothing is spawned or fetched until a tool is called.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { config } from "./config.js";
import { registerPrompts } from "./prompts.js";
import { registerSecret } from "./redact.js";
import { registerAgentTools } from "./tools/agents.js";
import { registerAnalyticsTools } from "./tools/analytics.js";
import { registerBatchTools } from "./tools/batches.js";
import { registerDeploymentTools } from "./tools/deployments.js";
import { registerEnvironmentTools } from "./tools/environments.js";
import { registerFederationTools } from "./tools/federation.js";
import { registerInteractiveTools } from "./tools/interactive.js";
import { registerFileTools } from "./tools/files.js";
import { registerIamTools } from "./tools/iam.js";
import { registerMemoryTools } from "./tools/memory.js";
import { registerMetaTools } from "./tools/meta.js";
import { registerRawTool } from "./tools/raw.js";
import { registerSessionTools } from "./tools/sessions.js";
import { registerSkillTools } from "./tools/skills.js";
import { registerStatusTools } from "./tools/status.js";
import { registerVaultTools } from "./tools/vaults.js";
import { VERSION } from "./version.js";
import { registerUi } from "./ui/index.js";

export function createServer(): McpServer {
  // Scrub configured secrets out of anything a child process echoes back. The
  // values themselves are never written to stderr, argv, or a tool result.
  registerSecret(config.apiKey);
  registerSecret(config.adminApiKey);

  const server = new McpServer(
    { name: "claude-platform", version: VERSION },
    {
      instructions:
        "Manages Claude Developer Platform resources. Most tools drive the `ant` CLI installed on this machine; " +
        "the analytics, identity/access, and federation tools call the API over HTTPS because the CLI wraps no equivalent.\n\n" +
        "Credentials come in three kinds and are not interchangeable. The CLI tools use the user's local ant profile " +
        "unless an API key was set in this bundle's settings. The analytics and identity/access tools need an Admin API key. " +
        "Service-account and federation tools need an org:admin OAuth profile, because those endpoints reject Admin API keys " +
        "outright — for reads as well as writes. A tool whose credential is missing returns setup instructions rather than " +
        "data; relay those instructions instead of retrying.\n\n" +
        "Run ant_status_auth FIRST whenever anything returns an authentication, permission, or organization error — it reports " +
        "which profile and organization are actually active and names the fix.\n\n" +
        "ant_view_usage and ant_view_resources render an interactive view in hosts that support MCP Apps; use them when the " +
        "user wants to see or browse, and the plain ant_list_*, ant_get_* and ant_report_* tools when you need the data yourself.\n\n" +
        "Diagnostics: ant_status_server reports configuration with no API call, ant_status_gate reports which tools the write " +
        "gate holds back, and ant_test_connection makes one cheap authenticated call. Start with them when anything fails.\n\n" +
        "Writes are off unless ANT_MCPB_MODE=write; the destructive tier (archive, delete, remove, redact, cancel, rotate, " +
        "ant_update_api_key, ant_run_command) also needs ANT_MCPB_ALLOW_DESTRUCTIVE=true. A gated tool refuses and names the setting.\n\n" +
        "Read tools are safe to call freely. Every tool that changes platform state requires confirm: true, which you should " +
        "set only after the user has approved that specific change. Where the client can show a dialog, irreversible tools " +
        "also ask the user directly; if the user refuses there, accept it and do not call the tool again unprompted. Prefer archive over delete: archive keeps an audit trail, " +
        "and the delete verbs are unrecoverable. ant_archive_agent is permanent and cascades to dependent deployments. " +
        "No tool accepts a secret value as an argument — secret-bearing tools take an absolute file path instead.",
    },
  );

  registerStatusTools(server);
  registerMetaTools(server);
  registerAgentTools(server);
  registerSessionTools(server);
  registerDeploymentTools(server);
  registerEnvironmentTools(server);
  registerVaultTools(server);
  registerMemoryTools(server);
  registerSkillTools(server);
  registerFileTools(server);
  registerBatchTools(server);
  // Direct HTTPS rather than the CLI: no `ant` subcommand covers these.
  registerAnalyticsTools(server);
  registerIamTools(server);
  registerFederationTools(server);

  if (config.allowRawCommand) registerRawTool(server);

  registerInteractiveTools(server);
  registerUi(server);
  registerPrompts(server);

  return server;
}
