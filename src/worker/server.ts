/** The MCP server for one request. */

import type { McpServer as RegistrationTarget } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpServer } from "@modelcontextprotocol/server";

import { registerAll } from "../register-all.js";
import { VERSION } from "../version.js";
import { approvalCodec } from "./runtime.js";
import { workerScope } from "./scope.js";

const INSTRUCTIONS =
  "Manages Claude Developer Platform resources with the keys the user entered when connecting.\n\n" +
  "There are two keys and they are not interchangeable. Agents, sessions, deployments, environments, vaults, memory, skills, files, batches and models use the Claude API key. " +
  "Usage, cost, members, invites, workspaces, API keys and the activity log use the Admin API key. A tool whose key is missing returns setup instructions rather than data; relay them instead of retrying.\n\n" +
  "Workspace tools run in the workspace given when connecting and accept a per-call workspace_id (wrkspc_...); an organization-level key needs one or the other. " +
  "For usage and cost attribution prefer ant_report_analytics_usage and ant_report_analytics_cost; ant_report_usage and ant_report_costs are the legacy, minutes-fresh reports. " +
  "A 403 that names a missing scope is a property of the key or organization type, so do not retry it.\n\n" +
  "Run ant_status_auth FIRST whenever anything returns an authentication, permission or organization error. ant_status_gate lists the changes this connection may not make.\n\n" +
  "ant_view_usage, ant_view_resources and ant_view_workspaces render an interactive view in hosts that support MCP Apps; use them when the user wants to see or browse, " +
  "and the plain ant_list_*, ant_get_* and ant_report_* tools when you need the data yourself.\n\n" +
  "Playbooks: ant_list_playbooks lists step-by-step guides for a setup check, usage and cost, an access review and Managed Agents; ant_get_playbook returns one. When a request matches one, load it first.\n\n" +
  "Read tools are safe to call freely. Every tool that changes something requires confirm: true, which you set only after the user approved that specific change. Where the client can show a dialog, " +
  "irreversible tools also ask the user directly; if they refuse there, accept it. Prefer archive over delete: archive keeps an audit trail. ant_archive_agent is permanent and cascades to dependent deployments.\n\n" +
  "No tool accepts a secret. Tools that need one, and tools that need a file from the user's computer, return a one-time link for the user to open. Pass the link on unchanged. " +
  "Never ask for a key, token or password in the conversation.";

export function buildServer(): McpServer {
  const codec = approvalCodec(workerScope().connection.stateKey);
  const server = new McpServer(
    { name: "claude-platform", version: VERSION },
    { instructions: INSTRUCTIONS, requestState: { verify: codec.verify } },
  );
  // The shared modules are written against SDK v1, which the stdio server uses.
  // v2 keeps registerTool, registerPrompt and registerResource call-compatible,
  // and the Worker tests list and call through every one of them.
  registerAll(server as unknown as RegistrationTarget);
  return server;
}
