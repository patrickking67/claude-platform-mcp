/** The MCP server for one request. */

import type { McpServer as RegistrationTarget } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpServer } from "@modelcontextprotocol/server";

import { approvalCodec } from "../approval.js";
import { registerAll } from "../register-all.js";
import { skills } from "../skills-extension.js";
import { VERSION } from "../version.js";
import type { Organization } from "./organizations.js";
import { connectedOrganizations, workerScope, type Connection } from "./scope.js";

/** Clients cut instructions off at about 2,048 characters, so the rules that matter most come first and nothing here is padding. */
function instructions(connection: Connection): string {
  const all = connectedOrganizations(connection);
  const workspaceTools = !all || all.some(({ apiKey }) => apiKey);
  const views = ["ant_view_usage", "ant_view_costs", "ant_view_workspaces", ...(workspaceTools ? ["ant_view_resources"] : [])];
  return [
    all
      ? `Manages the Claude Developer Platform for these separate organizations:\n${all.map(describe).join("\n")}\n` +
        "Tools take an organization. Take it from what the user said, ask when it is not clear, and never carry names, IDs or data from one into work for another. To compare them, call the tool once for each."
      : "Manages the Claude Developer Platform with the keys the user entered when connecting. The Claude API key is for agents, sessions, vaults, files, models and other workspace resources; " +
        "the Admin API key is for usage, cost, members, workspaces and API keys. A tool whose key is missing returns setup instructions: relay them, do not retry.",
    "Read tools are safe to call freely. A tool that changes something needs confirm: true, set only after the user approved that specific change. If the user refuses in a dialog, accept it." +
      (workspaceTools ? " Prefer archive over delete. ant_archive_agent is permanent and cascades to its deployments." : ""),
    workspaceTools
      ? "Workspace tools accept a per-call workspace_id (wrkspc_...); an organization-level key needs one. Tools that need a secret or a file from the user's computer return a one-time link: pass it on unchanged."
      : "Agents, sessions, vaults, files and models are not offered, because no connected organization has a Claude API key.",
    "Never ask for a key, token or password in the conversation.",
    `When the user wants to see or browse, use ${views.join(", ")}; when you need the data, use the ant_list_*, ant_get_* and ant_report_* tools. ` +
      "For usage and cost prefer ant_report_analytics_usage and ant_report_analytics_cost; ant_report_usage is fresher but cannot attribute.",
    "On an authentication or permission error call ant_test_connection. A 403 that names a missing scope belongs to the key or organization type, so do not retry it. ant_status_gate lists the changes not allowed here.",
    "ant_list_playbooks lists step-by-step guides; when a request matches one, load it first with ant_get_playbook.",
  ].join("\n\n");
}

function describe({ id, name, adminApiKey, apiKey }: Organization): string {
  const keys = [adminApiKey && "Admin API key", apiKey && "Claude API key"].filter(Boolean).join(" and ") || "no key yet";
  return `- ${id}: ${name} (${keys})`;
}

export function buildServer(): McpServer {
  const { connection } = workerScope();
  const codec = approvalCodec(connection.stateKey);
  const server = new McpServer(
    { name: "claude-platform", version: VERSION },
    { instructions: instructions(connection), requestState: { verify: codec.verify }, extensions: [skills] },
  );
  // The shared modules are written against SDK v1, which the stdio server uses.
  // v2 keeps registerTool, registerPrompt and registerResource call-compatible,
  // and the Worker tests list and call through every one of them.
  registerAll(server as unknown as RegistrationTarget);
  return server;
}
