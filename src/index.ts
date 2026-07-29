#!/usr/bin/env node
/**
 * claude-platform-mcpb — an MCPB bundle around the local `ant` CLI.
 *
 * The server does not talk to the Claude Developer Platform itself. It builds
 * argv arrays and hands them to the `ant` binary already installed on this
 * machine, which resolves credentials from the user's own local auth state. That
 * is the whole reason this ships as a local bundle rather than a remote server:
 * there is no key to hand over, because the session already exists on disk.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { INSTALL_HINT, resolveAntBinary } from "./ant.js";
import { config } from "./config.js";
import { registerSecret } from "./redact.js";
import { registerAgentTools } from "./tools/agents.js";
import { registerAnalyticsTools } from "./tools/analytics.js";
import { registerBatchTools } from "./tools/batches.js";
import { registerDeploymentTools } from "./tools/deployments.js";
import { registerEnvironmentTools } from "./tools/environments.js";
import { registerFederationTools } from "./tools/federation.js";
import { registerFileTools } from "./tools/files.js";
import { registerIamTools } from "./tools/iam.js";
import { registerMemoryTools } from "./tools/memory.js";
import { registerMetaTools } from "./tools/meta.js";
import { registerRawTool } from "./tools/raw.js";
import { registerSessionTools } from "./tools/sessions.js";
import { registerSkillTools } from "./tools/skills.js";
import { registerVaultTools } from "./tools/vaults.js";

// Scrub configured secrets out of anything a child process echoes back. The
// values themselves are never written to stderr, argv, or a tool result.
registerSecret(config.apiKey);
registerSecret(config.adminApiKey);

const server = new McpServer(
  // Keep in step with package.json and manifest.json.
  { name: "claude-platform", version: "0.4.0" },
  {
    instructions:
      "Manages Claude Developer Platform resources. Most tools drive the `ant` CLI installed on this machine; " +
      "the analytics, identity/access, and federation tools call the API over HTTPS because the CLI wraps no equivalent.\n\n" +
      "Credentials come in three kinds and are not interchangeable. The CLI tools use the user's local ant profile " +
      "unless an API key was set in this bundle's settings. The analytics and identity/access tools need an Admin API key. " +
      "Service-account and federation tools need an org:admin OAuth profile, because those endpoints reject Admin API keys " +
      "outright — for reads as well as writes. A tool whose credential is missing returns setup instructions rather than " +
      "data; relay those instructions instead of retrying.\n\n" +
      "Run auth_status FIRST whenever anything returns an authentication, permission, or organization error — it reports " +
      "which profile and organization are actually active and names the fix.\n\n" +
      "Read tools are safe to call freely. Every tool that changes platform state requires confirm: true, which you should " +
      "set only after the user has approved that specific change. Prefer archive over delete: archive keeps an audit trail, " +
      "and the delete verbs are unrecoverable. agents_archive is permanent and cascades to dependent deployments. " +
      "No tool accepts a secret value as an argument — secret-bearing tools take an absolute file path instead.",
  },
);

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

// One diagnostic line on stderr at startup. stdout belongs to the transport, and
// no configuration value is ever printed — only whether the binary was found.
if (!resolveAntBinary()) {
  process.stderr.write(
    `[claude-platform] ant CLI not found on PATH or in the usual install locations. Tools will return an install hint until it is available. ${INSTALL_HINT}\n`,
  );
}

const transport = new StdioServerTransport();
await server.connect(transport);
