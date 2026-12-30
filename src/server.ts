/**
 * Server construction and tool registration, separate from the stdio startup in
 * index.ts so tests can drive the same server in-process over an in-memory
 * transport. Building it has no side effects beyond registering secrets with the
 * redactor; nothing is spawned or fetched until a tool is called.
 */

import type { McpServer as RegistrationTarget } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpServer } from "@modelcontextprotocol/server";

import { APPROVAL_KEY, localRuntime } from "./ant.js";
import { approvalCodec } from "./approval.js";
import { installedOrganizations } from "./config.js";
import { localOrganizations } from "./organizations.js";
import { registerAll } from "./register-all.js";
import { registerSecret } from "./redact.js";
import { installRuntime } from "./runtime.js";
import { skills } from "./skills-extension.js";
import { VERSION } from "./version.js";

/** Clients cut instructions off at about 2,048 characters, so the rules that matter most come first. */
function instructions(): string {
  const all = localOrganizations();
  return [
    all
      ? `Manages the Claude Developer Platform for two separate organizations: ${all.map(({ id, name }) => `${id} (${name})`).join(" and ")}. ` +
        "Tools take an organization. Take it from what the user said, ask when it is not clear, and never carry names, IDs or data from one into work for the other. To compare them, call the tool once for each."
      : "Manages the Claude Developer Platform from this machine.",
    "Read tools are safe to call freely. A tool that changes something needs confirm: true, set only after the user approved that specific change. If the user refuses in a dialog, accept it. " +
      "Prefer archive over delete. ant_archive_agent is permanent and cascades to its deployments.",
    "Three credentials, not interchangeable: agents, sessions, vaults, files and models use the local ant login or an API key; usage, cost, members, workspaces and API keys use the Admin API key; " +
      "service accounts and federation use an org:admin ant profile. A tool whose credential is missing returns setup instructions: relay them, do not retry.",
    "On an authentication or permission error call ant_status_auth, ant_status_server for what is configured, then ant_test_connection. A 403 that names a missing scope belongs to the key or organization type, so do not retry it. ant_status_gate lists the changes that are switched off.",
    "Workspace tools accept a per-call workspace_id (wrkspc_...); an organization-level key needs one. No tool accepts a secret: those that need one take an absolute file path.",
    "When the user wants to see or browse, use ant_view_usage, ant_view_costs, ant_view_workspaces or ant_view_resources; when you need the data, use the ant_list_*, ant_get_* and ant_report_* tools. " +
      "For usage and cost prefer ant_report_analytics_usage and ant_report_analytics_cost.",
    "ant_list_playbooks lists step-by-step guides; when a request matches one, load it first with ant_get_playbook.",
  ].join("\n\n");
}

export function createServer(): McpServer {
  installRuntime(localRuntime);
  // Scrub configured secrets out of anything a child process echoes back. The
  // values themselves are never written to stderr, argv, or a tool result.
  for (const { apiKey, adminApiKey } of installedOrganizations) {
    registerSecret(apiKey);
    registerSecret(adminApiKey);
  }

  const server = new McpServer(
    { name: "claude-platform", version: VERSION },
    { instructions: instructions(), requestState: { verify: approvalCodec(APPROVAL_KEY).verify }, extensions: [skills] },
  );
  // The tool modules are typed against SDK v1. v2 keeps registerTool, registerPrompt
  // and registerResource call-compatible, and the tests list and call every tool.
  registerAll(server as unknown as RegistrationTarget);

  return server;
}
