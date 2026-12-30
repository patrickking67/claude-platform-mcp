---
name: ant-setup-check
description: Diagnoses a connection to the hosted Claude Platform MCP server, meaning which organizations it reaches, whether each one's keys work and which changes it may make. Use right after connecting, when any ant_* tool returns an authentication, permission or setup error, or when a write tool refuses.
---

# Claude Platform setup check

The server holds the keys, so there is no key to enter. Each organization can have up to two, and the API refuses the wrong one:

| Key | Tools |
| --- | --- |
| Admin API key | usage, cost, analytics, rate limits, activity log, users, invites, workspaces, API keys, RBAC |
| Claude API key | agents, sessions, deployments, environments, vaults, memory, skills, files, batches, models |

A tool is listed only when an organization has the key it needs, and its `organization` argument names the ones that do.

## Steps

1. Call `ant_status_server`. It makes no API call. Note which organizations are connected and which keys each one has.
2. Call `ant_test_connection` for one cheap call with every key.
3. If a write tool refused, call `ant_status_gate`. It lists the tools this connection may not run.

## Reading failures

- A key that is missing or rejected: whoever runs the server replaces it. It works from the next call, without reconnecting. Do not retry before then.
- 403 naming a missing scope: a property of the key or organization type. Do not retry. The Activity Feed needs the Compliance API enabled before the key was created; RBAC is Claude Enterprise only.
- To change which organizations are connected or what is allowed, the user disconnects the connector and connects it again.

## Output

A table of organization, key, status and next step. Never ask the user to paste a key into the conversation.
