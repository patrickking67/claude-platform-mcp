/**
 * Identity and access: organization info, members, invites, workspaces, workspace
 * members, API keys, and RBAC groups and roles.
 *
 * All Admin API, all over HTTPS — the `ant` CLI wraps none of it. All take an
 * Admin API key.
 *
 * Two limits imposed by the API rather than by this server, surfaced in the tool
 * descriptions so the model does not promise something impossible:
 *   - API keys cannot be CREATED through the API, only listed and updated.
 *   - Members with the admin role cannot be removed through the API.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { registerReadTool, registerWriteTool } from "../register.js";

const ORG_ROLES = ["user", "claude_code_user", "developer", "billing", "admin"] as const;

const WORKSPACE_ROLES = [
  "workspace_user",
  "workspace_developer",
  "workspace_admin",
  "workspace_billing",
] as const;

const id = (label: string, example: string) => z.string().min(1).describe(`${label}, e.g. ${example}`);

/** Workspace tags: string pairs, and no key may begin with "anthropic" (API rule). */
const WORKSPACE_TAGS = z
  .record(
    z
      .string()
      .min(1)
      .max(64)
      .refine((k) => !/^anthropic/i.test(k), { message: 'Tag keys may not begin with "anthropic".' }),
    z.string().max(256),
  )
  .describe('Tags as string pairs, e.g. {"environment": "production", "owner": "platform"}. Keys may not begin with "anthropic".');

const HEX_COLOR = z
  .string()
  .regex(/^#[0-9A-Fa-f]{6}$/)
  .describe('Console display color as #RRGGBB, e.g. "#2A78D6".');

const INFERENCE_GEOS = z
  .union([z.literal("unrestricted"), z.array(z.enum(["global", "us"])).min(1)])
  .describe('"unrestricted", or a list of allowed geos such as ["us"].');

/** Drop undefined keys so an omitted field is never sent as null. */
function compact(body: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
}

export function registerIamTools(server: McpServer): void {
  // ── Organization ────────────────────────────────────────────────────────────

  registerReadTool(
    server,
    "ant_get_organization",
    "Show which organization the configured Admin API key belongs to: its UUID and name. Use this first when you need to confirm you are pointed at the right organization before making any administrative change, and to resolve the organization UUID that federation and usage tools ask for. Requires an Admin API key.",
    {},
    async () => ({ method: "GET" as const, path: "/v1/organizations/me", credential: "ADMIN_KEY" as const }),
  );

  // ── Members ─────────────────────────────────────────────────────────────────

  registerReadTool(
    server,
    "ant_list_users",
    "List organization members with their roles and email addresses. Use this for access reviews, to find the user_id a workspace-membership change needs, or to check who holds the admin role. Requires an Admin API key.",
    {
      email: z.string().optional().describe("Return only the member with this exact email address."),
      limit: z.number().int().min(1).max(1000).optional().describe("Results per page. Default 20."),
      before_id: z.string().optional().describe("Cursor: return results before this user ID."),
      after_id: z.string().optional().describe("Cursor: return results after this user ID."),
    },
    async (input) => ({
      method: "GET" as const,
      path: "/v1/organizations/users",
      credential: "ADMIN_KEY" as const,
      query: { email: input.email, limit: input.limit, before_id: input.before_id, after_id: input.after_id },
    }),
  );

  registerReadTool(
    server,
    "ant_get_user",
    "Fetch one organization member's role, email, and join date. Use this to confirm a member's current role before changing it. Requires an Admin API key.",
    { user_id: id("Member's user ID", "user_01ABC") },
    async (input) => ({
      method: "GET" as const,
      path: `/v1/organizations/users/${encodeURIComponent(input.user_id)}`,
      credential: "ADMIN_KEY" as const,
    }),
  );

  registerWriteTool(
    server,
    "ant_update_user_role",
    "Change an organization member's role. Roles are cumulative in capability: user (Workbench) < claude_code_user (adds Claude Code) < developer (adds API key management) / billing (adds billing) < admin (adds user management). " +
      "Granting admin lets that person manage every other member, so treat it as a privilege escalation and confirm the specific person and role with the user first. Requires an Admin API key.",
    {
      user_id: id("Member's user ID", "user_01ABC"),
      role: z.enum(ORG_ROLES).describe("New organization role."),
    },
    async (input) => ({
      method: "POST" as const,
      path: `/v1/organizations/users/${encodeURIComponent(input.user_id)}`,
      credential: "ADMIN_KEY" as const,
      body: { role: input.role },
    }),
  );

  registerWriteTool(
    server,
    "ant_remove_user",
    "Remove a member from the organization. This revokes their access to every workspace at once and is not reversible — re-adding them means a fresh invite. " +
      "Their API keys are NOT revoked: keys belong to the organization, not the person, so audit them separately with ant_list_api_keys after offboarding. Members holding the admin role cannot be removed through the API; use the Console. Requires an Admin API key.",
    { user_id: id("Member's user ID", "user_01ABC") },
    async (input) => ({
      method: "DELETE" as const,
      path: `/v1/organizations/users/${encodeURIComponent(input.user_id)}`,
      credential: "ADMIN_KEY" as const,
      note: "Reminder: this member's API keys still exist and still work. Review them with ant_list_api_keys.",
    }),
  );

  // ── Invites ─────────────────────────────────────────────────────────────────

  registerReadTool(
    server,
    "ant_list_invites",
    "List organization invites with their roles, status, and expiry. It returns accepted and expired invites too, so read status: only pending ones are still open. Use this to see who has been invited but has not joined, and to clean up stale invites. Invites expire after 21 days and that window cannot be changed. Requires an Admin API key.",
    {
      limit: z.number().int().min(1).max(1000).optional().describe("Results per page. Default 20."),
      before_id: z.string().optional().describe("Cursor: return results before this invite ID."),
      after_id: z.string().optional().describe("Cursor: return results after this invite ID."),
    },
    async (input) => ({
      method: "GET" as const,
      path: "/v1/organizations/invites",
      credential: "ADMIN_KEY" as const,
      query: { limit: input.limit, before_id: input.before_id, after_id: input.after_id },
    }),
  );

  registerWriteTool(
    server,
    "ant_create_invite",
    "Invite someone to the organization at a given role. This sends them email, so treat it as an outward-facing action: confirm the exact address and role with the user before calling. The invite expires after 21 days. Requires an Admin API key.",
    {
      email: z.string().min(3).describe("Email address to invite."),
      role: z.enum(ORG_ROLES).describe("Role the invitee receives on joining."),
    },
    async (input) => ({
      method: "POST" as const,
      path: "/v1/organizations/invites",
      credential: "ADMIN_KEY" as const,
      body: { email: input.email, role: input.role },
    }),
  );

  registerWriteTool(
    server,
    "ant_delete_invite",
    "Revoke a pending invite. Safe and routine: if the person has not accepted yet this simply withdraws it, and it has no effect on anyone already in the organization. Requires an Admin API key.",
    { invite_id: id("Invite ID", "invite_01ABC") },
    async (input) => ({
      method: "DELETE" as const,
      path: `/v1/organizations/invites/${encodeURIComponent(input.invite_id)}`,
      credential: "ADMIN_KEY" as const,
    }),
  );

  // ── Workspaces ──────────────────────────────────────────────────────────────

  registerReadTool(
    server,
    "ant_list_workspaces",
    "List the organization's workspaces with ID, name, tags, display color, data residency and archive status. Use this to resolve the workspace ID that usage, cost, rate-limit, membership and CLI tools need, and to audit tagging. " +
      "The default workspace is left out unless include_default is true. Workspaces are the one part of the Admin API available on Claude Platform on AWS. Requires an Admin API key.",
    {
      include_archived: z.boolean().optional().describe("Include archived workspaces. Default false."),
      include_default: z.boolean().optional().describe("Include the default workspace. Default false."),
      limit: z.number().int().min(1).max(1000).optional().describe("Results per page. Default 20."),
      before_id: z.string().optional().describe("Cursor: return results before this workspace ID."),
      after_id: z.string().optional().describe("Cursor: return results after this workspace ID."),
    },
    async (input) => ({
      method: "GET" as const,
      path: "/v1/organizations/workspaces",
      credential: "ADMIN_KEY" as const,
      query: {
        include_archived: input.include_archived,
        include_default: input.include_default,
        limit: input.limit,
        before_id: input.before_id,
        after_id: input.after_id,
      },
    }),
  );

  registerReadTool(
    server,
    "ant_get_workspace",
    "Fetch one workspace: name, tags, display color, data residency, encryption key and user profile bindings, and archive status. Requires an Admin API key.",
    { workspace_id: id("Workspace ID", "wrkspc_01ABC") },
    async (input) => ({
      method: "GET" as const,
      path: `/v1/organizations/workspaces/${encodeURIComponent(input.workspace_id)}`,
      credential: "ADMIN_KEY" as const,
    }),
  );

  registerWriteTool(
    server,
    "ant_create_workspace",
    "Create a workspace, optionally with tags, a Console display color and data residency. Workspaces are the unit that API keys, rate limits, vaults and agent resources are scoped to, so this is how you separate teams or environments. " +
      "workspace_geo is immutable after creation, so set data_residency here rather than later. On Claude Platform on AWS a new workspace is bound to the AWS region of the endpoint that created it. Requires an Admin API key.",
    {
      name: z.string().min(1).max(255).describe("Workspace name."),
      tags: WORKSPACE_TAGS.optional(),
      display_color: HEX_COLOR.optional(),
      data_residency: z
        .object({
          workspace_geo: z.enum(["us"]).optional().describe("Where workspace data is stored. Immutable. Default us."),
          allowed_inference_geos: INFERENCE_GEOS.optional(),
          default_inference_geo: z.enum(["global", "us"]).optional().describe("Geo used when a request names none."),
        })
        .optional()
        .describe("Data residency. Omit for us storage, unrestricted inference, global default."),
    },
    async (input) => ({
      method: "POST" as const,
      path: "/v1/organizations/workspaces",
      credential: "ADMIN_KEY" as const,
      body: compact({
        name: input.name,
        tags: input.tags,
        display_color: input.display_color,
        data_residency: input.data_residency,
      }),
    }),
  );

  registerWriteTool(
    server,
    "ant_update_workspace",
    "Rename a workspace, replace its tags, change its Console color, or change where it may run inference. Only the fields you pass change. " +
      "tags REPLACES the whole map, so read the current tags with ant_get_workspace and send the full set; pass {} to clear them. The workspace ID never changes, so nothing that references it breaks. Requires an Admin API key.",
    {
      workspace_id: id("Workspace ID", "wrkspc_01ABC"),
      name: z.string().min(1).max(255).optional().describe("New workspace name."),
      tags: WORKSPACE_TAGS.optional(),
      display_color: HEX_COLOR.optional(),
      data_residency: z
        .object({
          allowed_inference_geos: INFERENCE_GEOS.optional(),
          default_inference_geo: z.enum(["global", "us"]).optional().describe("Geo used when a request names none."),
        })
        .optional()
        .describe("Inference geo settings. workspace_geo cannot change after creation."),
    },
    async (input) => {
      const body = compact({
        name: input.name,
        tags: input.tags,
        display_color: input.display_color,
        data_residency: input.data_residency,
      });
      if (Object.keys(body).length === 0) {
        throw new Error("Nothing to update. Pass at least one of name, tags, display_color or data_residency.");
      }
      return {
        method: "POST" as const,
        path: `/v1/organizations/workspaces/${encodeURIComponent(input.workspace_id)}`,
        credential: "ADMIN_KEY" as const,
        body,
      };
    },
  );

  registerWriteTool(
    server,
    "ant_archive_workspace",
    "Archive a workspace. API keys scoped to it stop working, which will break any running integration that uses them — check ant_list_api_keys for that workspace before calling. Archiving is a soft delete and keeps the record for auditing. Requires an Admin API key.",
    { workspace_id: id("Workspace ID", "wrkspc_01ABC") },
    async (input) => ({
      method: "POST" as const,
      path: `/v1/organizations/workspaces/${encodeURIComponent(input.workspace_id)}/archive`,
      credential: "ADMIN_KEY" as const,
    }),
  );

  // ── Workspace members ───────────────────────────────────────────────────────

  registerReadTool(
    server,
    "ant_list_workspace_members",
    "List the members of one workspace and their workspace roles. Use this for per-workspace access reviews. Not available on Claude Platform on AWS, where AWS IAM policies on workspace ARNs control access instead. Requires an Admin API key.",
    {
      workspace_id: id("Workspace ID", "wrkspc_01ABC"),
      limit: z.number().int().min(1).max(1000).optional().describe("Results per page. Default 20."),
      before_id: z.string().optional().describe("Cursor: return results before this user ID."),
      after_id: z.string().optional().describe("Cursor: return results after this user ID."),
    },
    async (input) => ({
      method: "GET" as const,
      path: `/v1/organizations/workspaces/${encodeURIComponent(input.workspace_id)}/members`,
      credential: "ADMIN_KEY" as const,
      query: { limit: input.limit, before_id: input.before_id, after_id: input.after_id },
    }),
  );

  registerWriteTool(
    server,
    "ant_add_workspace_member",
    "Add an existing organization member to a workspace at a given workspace role. The person must already be in the organization — invite them first with ant_create_invite if not. Requires an Admin API key.",
    {
      workspace_id: id("Workspace ID", "wrkspc_01ABC"),
      user_id: id("Member's user ID", "user_01ABC"),
      workspace_role: z.enum(WORKSPACE_ROLES).describe("Role within this workspace."),
    },
    async (input) => ({
      method: "POST" as const,
      path: `/v1/organizations/workspaces/${encodeURIComponent(input.workspace_id)}/members`,
      credential: "ADMIN_KEY" as const,
      body: { user_id: input.user_id, workspace_role: input.workspace_role },
    }),
  );

  registerWriteTool(
    server,
    "ant_update_workspace_member",
    "Change a member's role within one workspace. Does not affect their organization-level role. Requires an Admin API key.",
    {
      workspace_id: id("Workspace ID", "wrkspc_01ABC"),
      user_id: id("Member's user ID", "user_01ABC"),
      workspace_role: z.enum(WORKSPACE_ROLES).describe("New role within this workspace."),
    },
    async (input) => ({
      method: "POST" as const,
      path: `/v1/organizations/workspaces/${encodeURIComponent(input.workspace_id)}/members/${encodeURIComponent(input.user_id)}`,
      credential: "ADMIN_KEY" as const,
      body: { workspace_role: input.workspace_role },
    }),
  );

  registerWriteTool(
    server,
    "ant_remove_workspace_member",
    "Remove a member from one workspace. They stay in the organization and keep access to other workspaces. Use ant_remove_user to take them out of the organization entirely. Requires an Admin API key.",
    {
      workspace_id: id("Workspace ID", "wrkspc_01ABC"),
      user_id: id("Member's user ID", "user_01ABC"),
    },
    async (input) => ({
      method: "DELETE" as const,
      path: `/v1/organizations/workspaces/${encodeURIComponent(input.workspace_id)}/members/${encodeURIComponent(input.user_id)}`,
      credential: "ADMIN_KEY" as const,
    }),
  );

  // ── API keys ────────────────────────────────────────────────────────────────

  registerReadTool(
    server,
    "ant_list_api_keys",
    "List the organization's API keys with status, workspace, creator, and expiry. Use this for key rotation audits, to find keys still active after someone was offboarded, and to resolve the api_key_id that ant_report_usage can filter on. " +
      "Each key reports expires_at, which is null for keys that never expire — those are the ones worth flagging. Secret key values are never returned by the API. Requires an Admin API key.",
    {
      status: z.enum(["active", "inactive", "archived"]).optional().describe("Filter by key status."),
      workspace_id: z.string().optional().describe("Filter to keys scoped to this workspace."),
      created_by_user_id: z.string().optional().describe("Filter to keys created by this user."),
      limit: z.number().int().min(1).max(1000).optional().describe("Results per page. Default 20."),
      before_id: z.string().optional().describe("Cursor: return results before this API key ID."),
      after_id: z.string().optional().describe("Cursor: return results after this API key ID."),
    },
    async (input) => ({
      method: "GET" as const,
      path: "/v1/organizations/api_keys",
      credential: "ADMIN_KEY" as const,
      query: {
        status: input.status,
        workspace_id: input.workspace_id,
        created_by_user_id: input.created_by_user_id,
        limit: input.limit,
        before_id: input.before_id,
        after_id: input.after_id,
      },
    }),
  );

  registerReadTool(
    server,
    "ant_get_api_key",
    "Fetch one API key's metadata: name, status, workspace, creator, and expiry. The secret value is never returned. Requires an Admin API key.",
    { api_key_id: id("API key ID", "apikey_01ABC") },
    async (input) => ({
      method: "GET" as const,
      path: `/v1/organizations/api_keys/${encodeURIComponent(input.api_key_id)}`,
      credential: "ADMIN_KEY" as const,
    }),
  );

  registerWriteTool(
    server,
    "ant_update_api_key",
    "Rename an API key or change its status. Setting status to inactive is the way to kill a leaked or orphaned key, and it takes effect immediately — anything using that key starts failing, so confirm which integration owns it first. " +
      "New keys cannot be created through the API for security reasons; that is Console-only. Requires an Admin API key.",
    {
      api_key_id: id("API key ID", "apikey_01ABC"),
      name: z.string().min(1).max(255).optional().describe("New name for the key."),
      status: z.enum(["active", "inactive", "archived"]).optional().describe("New status. inactive disables the key immediately."),
    },
    async (input) => {
      if (input.name === undefined && input.status === undefined) {
        throw new Error("Provide at least one of name or status.");
      }
      return {
        method: "POST" as const,
        path: `/v1/organizations/api_keys/${encodeURIComponent(input.api_key_id)}`,
        credential: "ADMIN_KEY" as const,
        body: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
        },
      };
    },
  );

  // ── RBAC groups and roles ───────────────────────────────────────────────────

  registerReadTool(
    server,
    "ant_list_rbac_groups",
    "List RBAC groups: named collections of members that a role can be granted to, so access is managed per group instead of per person. Use this to see how access is structured before changing an individual's role. Claude Enterprise only (groups and custom roles): a Claude Console Admin API key gets a 403 naming the missing scope, which is expected, not a fault. Needs an Enterprise key with read:rbac_groups.",
    {
      limit: z.number().int().min(1).max(1000).optional().describe("Results per page."),
      before_id: z.string().optional().describe("Cursor: return results before this group ID."),
      after_id: z.string().optional().describe("Cursor: return results after this group ID."),
    },
    async (input) => ({
      method: "GET" as const,
      path: "/v1/organizations/rbac_groups",
      credential: "ADMIN_KEY" as const,
      query: { limit: input.limit, before_id: input.before_id, after_id: input.after_id },
    }),
  );

  registerReadTool(
    server,
    "ant_list_rbac_group_members",
    "List the members of one RBAC group. Use this to answer \"who is in this group\" during an access review. Claude Enterprise only (groups and custom roles): a Claude Console Admin API key gets a 403 naming the missing scope, which is expected, not a fault. Needs an Enterprise key with read:rbac_groups.",
    {
      group_id: id("RBAC group ID", "rbacg_01ABC"),
      limit: z.number().int().min(1).max(1000).optional().describe("Results per page."),
    },
    async (input) => ({
      method: "GET" as const,
      path: `/v1/organizations/rbac_groups/${encodeURIComponent(input.group_id)}/members`,
      credential: "ADMIN_KEY" as const,
      query: { limit: input.limit },
    }),
  );

  registerReadTool(
    server,
    "ant_list_rbac_roles",
    "List the roles defined for the organization. Pair with ant_get_rbac_role_permissions to see exactly what a role grants before assigning it. Read-only. Claude Enterprise only (groups and custom roles): a Claude Console Admin API key gets a 403 naming the missing scope, which is expected, not a fault. Needs an Enterprise key with read:members.",
    { limit: z.number().int().min(1).max(1000).optional().describe("Results per page.") },
    async (input) => ({
      method: "GET" as const,
      path: "/v1/organizations/rbac_roles",
      credential: "ADMIN_KEY" as const,
      query: { limit: input.limit },
    }),
  );

  registerReadTool(
    server,
    "ant_get_rbac_role_permissions",
    "List the permissions a role grants. Use this to justify or challenge a role assignment with specifics rather than assuming what a role name implies. Read-only. Claude Enterprise only (groups and custom roles): a Claude Console Admin API key gets a 403 naming the missing scope, which is expected, not a fault. Needs an Enterprise key with read:members.",
    { role_id: id("RBAC role ID", "rbacr_01ABC") },
    async (input) => ({
      method: "GET" as const,
      path: `/v1/organizations/rbac_roles/${encodeURIComponent(input.role_id)}/permissions`,
      credential: "ADMIN_KEY" as const,
    }),
  );
}
