/**
 * Every tool, resource and prompt, in one order, for both the stdio server and
 * the Cloudflare Worker. The runtime must be installed first: it decides which
 * tools have a different form (see ToolVariant in runtime.ts).
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { config } from "./config.js";
import { registerPrompts } from "./prompts.js";
import { withWorkspaceScope } from "./register.js";
import { registerSkills } from "./skills.js";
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
import { registerUi } from "./ui/index.js";
import { runtime } from "./runtime.js";

export function registerAll(server: McpServer): void {
  registerStatusTools(server);
  // CLI tools take an optional per-call workspace_id.
  withWorkspaceScope(() => {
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
  });
  // Direct HTTPS rather than the CLI: no `ant` subcommand covers these.
  registerAnalyticsTools(server);
  registerIamTools(server);
  // These accept only an org:admin OAuth token, which is minted from a local `ant` profile.
  if (runtime().kind === "local") registerFederationTools(server);

  if (config.allowRawCommand) registerRawTool(server);

  withWorkspaceScope(() => registerInteractiveTools(server));
  registerUi(server);
  registerPrompts(server);
  registerSkills(server);
}
