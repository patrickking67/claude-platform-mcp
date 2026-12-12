---
name: ant-managed-agents
description: Inspects and changes Claude Managed Agents resources (agents, environments, deployments, sessions, vaults and memory stores) safely through the ant CLI. Use when the user asks what agents or deployments exist, why a session or deployment run failed, or to create, update, pause or retire one.
---

# Managed Agents operations

## Read first

- Inventory: `ant_list_agents`, `ant_list_environments`, `ant_list_deployments`, `ant_list_vaults`, `ant_list_memory_stores`. Or `ant_view_resources` for a browsable explorer.
- One agent: `ant_get_agent`, then `ant_list_agent_versions` for its history.
- A failing deployment: `ant_list_deployment_runs`, then `ant_get_deployment_run` on the newest failure.
- A session: `ant_get_session`, `ant_list_session_events`, and `ant_list_session_threads` for sub-agent threads.
- Every CLI tool takes `workspace_id` to look in another workspace.

## Changing things

Writes refuse until the operator sets the mode to write; archive, delete, rotate and cancel also need the destructive switch. Every write takes `confirm: true`, set only after the user approved that exact change.

1. Read the current state and show the user what will change.
2. Prefer reversible steps: `ant_pause_deployment` before `ant_archive_deployment`, `ant_update_agent` before a new agent.
3. Make the change, then read it back with the matching get tool.

## Hazards

- `ant_archive_agent` is permanent and cascades to the deployments that use the agent. List those first and say so.
- Archive keeps an audit trail; delete verbs do not. Prefer archive where both exist.
- Vault secrets never go in a tool argument. The vault credential tools take an absolute path to a file that holds the secret, and the CLI reads it.
- Credential `type` is one of `mcp_oauth`, `static_bearer`, `environment_variable`. There is no generic API key type.
