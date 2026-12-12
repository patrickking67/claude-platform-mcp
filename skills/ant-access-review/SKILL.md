---
name: ant-access-review
description: Reviews who and what can reach a Claude Platform organization (members and roles, pending invites, workspaces and their members, API keys, RBAC groups, service accounts and federation rules) and drafts the changes, without making them. Use for quarterly access reviews, offboarding checks and security questions such as which keys are unused.
---

# Access review

This is a read-only review. Draft each change as the exact tool call with its arguments, and make none of them unless the user approves that specific change afterwards.

## Steps

1. People: `ant_list_users`, then `ant_list_invites`. Flag invites older than 14 days and admins who should not be.
2. Workspaces: `ant_list_workspaces` with `include_default true`, then `ant_list_workspace_members` for each. Flag workspaces with no members and members outside the expected team.
3. Keys: `ant_list_api_keys`. Flag active keys whose creator has left and keys with no expiry. For use per key, call `ant_report_analytics_usage` with `group_by ["api_key_id"]` over the last 31 days; an active key with no row there is unused.
4. Teams (Claude Enterprise only): `ant_list_rbac_groups`, `ant_list_rbac_group_members`, `ant_list_rbac_roles`. A 403 here means the organization has no RBAC; say so and move on.
5. Workloads (needs the org:admin profile): `ant_list_service_accounts`, `ant_list_federation_rules`. If they return setup instructions, note that the section was skipped.
6. History: `ant_list_activity_log` for sign-ins and changes when a finding needs a date.

## Output

One table per area, riskiest first, each finding with the drafted fix. For example `ant_update_api_key` with `status "inactive"` for an unused key: that tool is in the destructive tier, so it also needs write mode and the destructive switch, and the user must approve it.

API keys cannot be created through the API; new keys are made in the Console.
