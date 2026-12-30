---
name: ant-setup-check
description: Diagnoses the Claude Platform MCP server's three credential paths (ant CLI profile, Admin API key, org:admin profile) and the write gate. Use when the server is first installed, when any ant_* tool returns an authentication, permission, organization or setup error, or when a write tool refuses.
---

# Claude Platform setup check

The server reaches the platform three ways, and the API refuses the wrong credential:

| Path | Credential | Tools |
| --- | --- | --- |
| ant CLI | local `ant auth login` profile, or the bundle's API key | agents, sessions, deployments, environments, vaults, memory, skills, files, batches, models |
| Admin API | Admin API key (`sk-ant-admin01-...`) | usage, cost, analytics, rate limits, activity log, users, invites, workspaces, API keys, RBAC |
| org:admin OAuth | an ant profile with the `org:admin` scope | service accounts, federation issuers, federation rules |

Admin API keys are rejected on the service account and federation endpoints, for reads too. There is no fallback.

The settings can hold two organizations. Tools then take a required `organization`, and the local ant login belongs to the first one; the second needs its own API key for the CLI tools.

## Steps

1. Call `ant_status_server`. It reads configuration only and makes no API call. Note the mode, the destructive switch, and which credentials are set.
2. Call `ant_status_auth`. It reports the active ant profile, organization and base URL. A set `ANTHROPIC_API_KEY` overrides every profile.
3. Call `ant_test_connection` for one cheap authenticated call per configured path, in every organization.
4. If a write tool refused, call `ant_status_gate`. It lists which tools the gate holds back and names the setting.

## Reading failures

- A tool that returns setup instructions instead of data: its credential is not configured. Relay the instructions; do not retry.
- 403 naming a missing scope: a property of the key or organization type. Do not retry. The Activity Feed needs the Compliance API enabled before the key was created; RBAC is Claude Enterprise only.
- "Can't access this organization": the profile is bound to another organization. Run `ant auth login --profile <name>` again after fixing it.
- An organization-level or personal key (`sk-ant-usr...`) needs a Workspace ID, either the bundle setting or `workspace_id` on the call.

## Output

A table of path, status and next step. Never ask the user to paste a key into the conversation; keys go in the bundle's settings.
