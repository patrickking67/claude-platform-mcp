---
name: ant-setup-check
description: Diagnoses a connection to the hosted Claude Platform MCP server, meaning its Claude API key, its Admin API key and which changes it may make. Use right after connecting, when any ant_* tool returns an authentication, permission or setup error, or when a write tool refuses.
---

# Claude Platform setup check

The connection holds up to two keys, and the API refuses the wrong one:

| Key | Starts with | Tools |
| --- | --- | --- |
| Claude API key | `sk-ant-api03-...` | agents, sessions, deployments, environments, vaults, memory, skills, files, batches, models |
| Admin API key | `sk-ant-admin01-...` | usage, cost, analytics, rate limits, activity log, users, invites, workspaces, API keys, RBAC |

Service accounts and workload identity federation are not available here. Those endpoints accept only an `org:admin` sign-in from the `ant` CLI, which the desktop version of this server uses.

## Steps

1. Call `ant_status_server`. It makes no API call. Note which keys are set and which changes are allowed.
2. Call `ant_test_connection` for one cheap call with each key.
3. If a write tool refused, call `ant_status_gate`. It lists the tools this connection may not run.

## Reading failures

- A tool that returns setup instructions instead of data: its key is missing. Relay the instructions; do not retry.
- 403 naming a missing scope: a property of the key or organization type. Do not retry. The Activity Feed needs the Compliance API enabled before the key was created; RBAC is Claude Enterprise only.
- An organization-level or personal key needs a workspace: the one given when connecting, or `workspace_id` on the call.

## Output

A table of key, status and next step. To change a key or what is allowed, the user disconnects the connector and connects it again. Never ask the user to paste a key into the conversation.
