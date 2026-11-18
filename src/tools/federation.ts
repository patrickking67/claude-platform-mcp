/**
 * Workload Identity Federation: service accounts, federation issuers, and
 * federation rules.
 *
 * These endpoints reject Admin API keys outright, for reads as well as writes, so
 * every tool here uses the ORG_ADMIN credential — a bearer token minted from a
 * local `ant` profile carrying the `org:admin` scope. See `orgAdminToken()` in
 * ant.ts for why that path exists and how it is bounded.
 *
 * WHAT THE API DOES NOT EXPOSE
 *
 * The Console's Workload identity page also shows *auth events* (the audit trail
 * of token exchanges) and *workloads* (the connected-workload view). Neither has
 * a documented API endpoint: the generated Admin API reference lists exactly three
 * federation resources — service_accounts, federation_issuers, federation_rules —
 * and nothing else under that prefix. No tool is provided for them rather than
 * guessing at a path that would 404, or worse, silently hit something else.
 *   - For auth-event style auditing, `ant_list_activity_log` (the compliance activity feed)
 *     is the nearest real surface.
 *   - For the workload inventory, list the federation rules: one rule is one
 *     connected workload.
 * Re-check the reference index after a platform update before adding either.
 */

import { readFile } from "node:fs/promises";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { requireExistingFile } from "../args.js";
import { registerReadTool, registerWriteTool } from "../register.js";

/** Federation resource names are far stricter than a display name. */
const RESOURCE_NAME = /^[a-z0-9-]{1,255}$/;

function assertResourceName(value: string, field: string): void {
  if (!RESOURCE_NAME.test(value)) {
    throw new Error(
      `${field} must be 1-255 characters of lowercase letters, digits, and hyphens only (matching ^[a-z0-9-]+$).`,
    );
  }
}

/**
 * OAuth callers may only create or modify rules at these two scopes. Anything
 * broader — notably org:admin — is Console-only by design, so that automation
 * cannot bootstrap itself to organization admin.
 */
const OAUTH_WRITABLE_SCOPES = ["workspace:developer", "workspace:inference"] as const;

const PAGINATION = {
  include_archived: z.boolean().optional().describe("Include archived records. Default false."),
  limit: z.number().int().min(1).max(100).optional().describe("Results per page, 1-100. Default 20."),
  page: z.string().optional().describe("Cursor taken from the previous response's next_page."),
};

export function registerFederationTools(server: McpServer): void {
  // ── Service accounts ────────────────────────────────────────────────────────

  registerReadTool(
    server,
    "ant_list_service_accounts",
    "List service accounts: the non-human identities that federated tokens act as. Use this to inventory machine identities, to find the svac_ ID a federation rule needs, or to spot accounts left behind after a workload was retired. " +
      "Needs an org:admin OAuth profile configured in this bundle's settings — Admin API keys are rejected on this ORGANIZATION-level endpoint. " +
      "Note the API also exposes a workspace-scoped view at /v1/organizations/workspaces/{id}/service_accounts, which an Admin API key may be able to read; this bundle does not wrap it. If you have only an admin key and this returns 403, that workspace-scoped path is the fallback worth trying by hand.",
    PAGINATION,
    async (input) => ({
      method: "GET" as const,
      path: "/v1/organizations/service_accounts",
      credential: "ORG_ADMIN" as const,
      query: { include_archived: input.include_archived, limit: input.limit, page: input.page },
    }),
  );

  registerReadTool(
    server,
    "ant_get_service_account",
    "Fetch one service account's name, organization role, and status. Requires an org:admin OAuth profile.",
    { service_account_id: z.string().min(1).describe("Service account ID, e.g. svac_01ABC") },
    async (input) => ({
      method: "GET" as const,
      path: `/v1/organizations/service_accounts/${encodeURIComponent(input.service_account_id)}`,
      credential: "ORG_ADMIN" as const,
    }),
  );

  registerWriteTool(
    server,
    "ant_create_service_account",
    "Create a service account for a workload to authenticate as. Use organization_role \"developer\" unless there is a specific reason not to — an admin service account can manage every other identity in the organization, and a federation rule targeting one is how a compromised CI job becomes an organization takeover. " +
      "The account must be a member of a workspace before federated tokens can act in it; it gets the default workspace implicitly, and other workspaces through ant_add_service_account_workspace. Requires an org:admin OAuth profile.",
    {
      name: z.string().min(1).max(255).describe("Lowercase name: letters, digits, and hyphens only. Unique per organization."),
      organization_role: z
        .enum(["developer", "admin"])
        .describe('Almost always "developer". "admin" grants organization-wide management and should be rare and deliberate.'),
    },
    async (input) => {
      assertResourceName(input.name, "name");
      return {
        method: "POST" as const,
        path: "/v1/organizations/service_accounts",
        credential: "ORG_ADMIN" as const,
        body: { name: input.name, organization_role: input.organization_role },
        ...(input.organization_role === "admin"
          ? { note: "Created with the ADMIN organization role. This identity can manage the whole organization." }
          : {}),
      };
    },
  );

  registerWriteTool(
    server,
    "ant_archive_service_account",
    "Archive a service account. Soft delete, idempotent, and keeps the record for auditing. " +
      "This returns 400 while any live federation rule still targets the account — archive the rule first. Any workload still exchanging tokens for this identity stops being able to authenticate. Requires an org:admin OAuth profile.",
    { service_account_id: z.string().min(1).describe("Service account ID, e.g. svac_01ABC") },
    async (input) => ({
      method: "POST" as const,
      path: `/v1/organizations/service_accounts/${encodeURIComponent(input.service_account_id)}/archive`,
      credential: "ORG_ADMIN" as const,
    }),
  );

  registerReadTool(
    server,
    "ant_list_service_account_workspaces",
    "List the workspaces a service account is an explicit member of. Membership in the organization's default workspace is implicit and does not appear here. Requires an org:admin OAuth profile.",
    { service_account_id: z.string().min(1).describe("Service account ID, e.g. svac_01ABC") },
    async (input) => ({
      method: "GET" as const,
      path: `/v1/organizations/service_accounts/${encodeURIComponent(input.service_account_id)}/workspaces`,
      credential: "ORG_ADMIN" as const,
    }),
  );

  registerWriteTool(
    server,
    "ant_add_service_account_workspace",
    "Give a service account membership in a workspace, so federated tokens for it can act there. Without this, a token mints successfully but the workload cannot reach that workspace's resources. Requires an org:admin OAuth profile.",
    {
      service_account_id: z.string().min(1).describe("Service account ID, e.g. svac_01ABC"),
      workspace_id: z.string().min(1).describe("Workspace ID, e.g. wrkspc_01ABC"),
    },
    async (input) => ({
      method: "POST" as const,
      path: `/v1/organizations/service_accounts/${encodeURIComponent(input.service_account_id)}/workspaces`,
      credential: "ORG_ADMIN" as const,
      body: { workspace_id: input.workspace_id },
    }),
  );

  registerWriteTool(
    server,
    "ant_remove_service_account_workspace",
    "Remove a service account's membership in a workspace. Any workload authenticating as this identity loses access to that workspace immediately, so confirm which pipeline depends on it first. Requires an org:admin OAuth profile.",
    {
      service_account_id: z.string().min(1).describe("Service account ID, e.g. svac_01ABC"),
      workspace_id: z.string().min(1).describe("Workspace ID, e.g. wrkspc_01ABC"),
    },
    async (input) => ({
      method: "DELETE" as const,
      path: `/v1/organizations/service_accounts/${encodeURIComponent(input.service_account_id)}/workspaces/${encodeURIComponent(input.workspace_id)}`,
      credential: "ORG_ADMIN" as const,
    }),
  );

  // ── Federation issuers ──────────────────────────────────────────────────────

  registerReadTool(
    server,
    "ant_list_federation_issuers",
    "List registered OIDC identity providers (fdis_) whose tokens may assert workload identity for this organization. Use this to see which providers are trusted before adding another, and to find the issuer ID a rule needs. Requires an org:admin OAuth profile.",
    PAGINATION,
    async (input) => ({
      method: "GET" as const,
      path: "/v1/organizations/federation_issuers",
      credential: "ORG_ADMIN" as const,
      query: { include_archived: input.include_archived, limit: input.limit, page: input.page },
    }),
  );

  registerReadTool(
    server,
    "ant_get_federation_issuer",
    "Fetch one federation issuer's URL and JWKS configuration. Requires an org:admin OAuth profile.",
    { issuer_id: z.string().min(1).describe("Issuer ID, e.g. fdis_01ABC") },
    async (input) => ({
      method: "GET" as const,
      path: `/v1/organizations/federation_issuers/${encodeURIComponent(input.issuer_id)}`,
      credential: "ORG_ADMIN" as const,
    }),
  );

  registerWriteTool(
    server,
    "ant_create_federation_issuer",
    "Register an OIDC provider so its tokens can be used for workload identity. Registering an issuer grants no access by itself — a federation rule decides which of its tokens map to which service account — but it is the root of trust for every rule built on it, so the issuer URL must be one you control or trust completely. " +
      "Use jwks_type \"discovery\" for any provider serving /.well-known/openid-configuration (GitHub Actions, Google, Okta, Entra ID). Requires an org:admin OAuth profile.",
    {
      name: z.string().min(1).max(255).describe('Lowercase name, e.g. "github-actions". Letters, digits, hyphens only.'),
      issuer_url: z.string().min(1).describe('Provider issuer URL, e.g. https://token.actions.githubusercontent.com'),
      jwks_type: z
        .enum(["discovery", "explicit_url", "inline"])
        .describe(
          '"discovery" when the provider serves /.well-known/openid-configuration (usual case); "explicit_url" to point at a JWKS endpoint; "inline" to upload the key set for providers unreachable from the public internet.',
        ),
      jwks_url: z.string().optional().describe('JWKS endpoint URL. Required when jwks_type is "explicit_url".'),
      jwks_keys_path: z
        .string()
        .optional()
        .describe(
          'Absolute path to a JSON file containing the key set as {"keys": [...]}. Required when jwks_type is "inline".',
        ),
    },
    async (input) => {
      assertResourceName(input.name, "name");

      let jwks: Record<string, unknown>;
      if (input.jwks_type === "discovery") {
        jwks = { type: "discovery" };
      } else if (input.jwks_type === "explicit_url") {
        if (!input.jwks_url) throw new Error('jwks_url is required when jwks_type is "explicit_url".');
        jwks = { type: "explicit_url", url: input.jwks_url };
      } else {
        if (!input.jwks_keys_path) throw new Error('jwks_keys_path is required when jwks_type is "inline".');
        const path = await requireExistingFile(input.jwks_keys_path, "jwks_keys_path");
        let parsed: unknown;
        try {
          parsed = JSON.parse(await readFile(path, "utf8"));
        } catch {
          throw new Error(`${path} is not valid JSON.`);
        }
        const keys = (parsed as { keys?: unknown })?.keys ?? parsed;
        if (!Array.isArray(keys)) {
          throw new Error(`${path} must contain a JWKS object with a "keys" array, or a bare array of keys.`);
        }
        jwks = { type: "inline", keys };
      }

      return {
        method: "POST" as const,
        path: "/v1/organizations/federation_issuers",
        credential: "ORG_ADMIN" as const,
        body: { name: input.name, issuer_url: input.issuer_url, jwks },
      };
    },
  );

  registerWriteTool(
    server,
    "ant_archive_federation_issuer",
    "Archive a federation issuer. Every rule built on it stops being usable, so any workload authenticating through this provider loses access. " +
      "Returns 400 while a live federation rule still references it — archive the rules first. Requires an org:admin OAuth profile.",
    { issuer_id: z.string().min(1).describe("Issuer ID, e.g. fdis_01ABC") },
    async (input) => ({
      method: "POST" as const,
      path: `/v1/organizations/federation_issuers/${encodeURIComponent(input.issuer_id)}/archive`,
      credential: "ORG_ADMIN" as const,
    }),
  );

  // ── Federation rules ────────────────────────────────────────────────────────

  registerReadTool(
    server,
    "ant_list_federation_rules",
    "List federation rules (fdrl_): the bindings from issuer tokens to service accounts. This is also the closest thing to a workload inventory — one rule is one connected workload, since the Console's Workloads view has no API endpoint. " +
      "Use it to audit which repositories, branches, and pipelines can mint tokens, and at what scope. Requires an org:admin OAuth profile.",
    {
      issuer_id: z.string().optional().describe("Return only rules bound to this issuer."),
      ...PAGINATION,
    },
    async (input) => ({
      method: "GET" as const,
      path: "/v1/organizations/federation_rules",
      credential: "ORG_ADMIN" as const,
      query: {
        issuer_id: input.issuer_id,
        include_archived: input.include_archived,
        limit: input.limit,
        page: input.page,
      },
    }),
  );

  registerReadTool(
    server,
    "ant_get_federation_rule",
    "Fetch one federation rule: its match conditions, target service account, scope, and token lifetime. Read this before changing a rule — the match conditions are the whole security boundary. Requires an org:admin OAuth profile.",
    { rule_id: z.string().min(1).describe("Rule ID, e.g. fdrl_01ABC") },
    async (input) => ({
      method: "GET" as const,
      path: `/v1/organizations/federation_rules/${encodeURIComponent(input.rule_id)}`,
      credential: "ORG_ADMIN" as const,
    }),
  );

  registerWriteTool(
    server,
    "ant_create_federation_rule",
    "Create a federation rule: allow tokens from one issuer that match specific conditions to act as a service account. This is the tool that actually grants a workload access, so it is the one to be careful with. " +
      "subject_prefix is an EXACT match unless it ends in an asterisk. A trailing wildcard is the classic mistake: \"repo:my-org/my-repo:*\" also matches pull_request runs, including runs from forks, so anyone able to open a PR could mint a token. Pin it to a protected branch instead, e.g. \"repo:my-org/my-repo:ref:refs/heads/main\". " +
      "This tool can only create rules at workspace:developer or workspace:inference scope; broader scopes such as org:admin are Console-only, deliberately, so automation cannot grant itself organization admin. Requires an org:admin OAuth profile.",
    {
      name: z.string().min(1).max(255).describe('Lowercase name, e.g. "gha-deploy". Letters, digits, hyphens only.'),
      issuer_id: z.string().min(1).describe("Issuer whose tokens this rule accepts, e.g. fdis_01ABC"),
      service_account_id: z.string().min(1).describe("Service account the token will act as, e.g. svac_01ABC"),
      subject_prefix: z
        .string()
        .min(1)
        .describe(
          'Required match on the token subject. Exact unless it ends in "*". Pin to one identity, e.g. "repo:my-org/my-repo:ref:refs/heads/main".',
        ),
      claims: z
        .record(z.string(), z.string())
        .optional()
        .describe('Additional required claim values, e.g. {"repository_owner": "my-org"}. Narrows the match further.'),
      oauth_scope: z
        .enum(OAUTH_WRITABLE_SCOPES)
        .describe("Scope minted tokens carry. workspace:inference for calling models; workspace:developer for managing resources."),
      workspace_id: z
        .string()
        .optional()
        .describe("Workspace the rule is enabled in at creation. Either this or applies_to_all_workspaces is required."),
      applies_to_all_workspaces: z
        .boolean()
        .optional()
        .describe("Enable in every workspace. Prefer a single workspace_id unless the workload genuinely needs all of them."),
      token_lifetime_seconds: z
        .number()
        .int()
        .min(60)
        .max(43200)
        .optional()
        .describe("How long minted tokens live. Keep it short — 600 is a good default for CI."),
    },
    async (input) => {
      assertResourceName(input.name, "name");
      if (!input.workspace_id && input.applies_to_all_workspaces !== true) {
        throw new Error("Provide either workspace_id or applies_to_all_workspaces: true.");
      }
      if (input.workspace_id && input.applies_to_all_workspaces === true) {
        throw new Error("Provide only one of workspace_id or applies_to_all_workspaces.");
      }

      const wildcard = input.subject_prefix.endsWith("*");
      return {
        method: "POST" as const,
        path: "/v1/organizations/federation_rules",
        credential: "ORG_ADMIN" as const,
        body: {
          name: input.name,
          issuer_id: input.issuer_id,
          match: {
            subject_prefix: input.subject_prefix,
            ...(input.claims ? { claims: input.claims } : {}),
          },
          target: { type: "service_account", service_account_id: input.service_account_id },
          oauth_scope: input.oauth_scope,
          ...(input.workspace_id ? { workspace_id: input.workspace_id } : {}),
          ...(input.applies_to_all_workspaces === true ? { applies_to_all_workspaces: true } : {}),
          ...(input.token_lifetime_seconds !== undefined
            ? { token_lifetime_seconds: input.token_lifetime_seconds }
            : {}),
        },
        ...(wildcard
          ? {
              note:
                "This rule's subject_prefix ends in a wildcard, so it matches every subject under that prefix. " +
                "On GitHub Actions that includes pull_request runs from forks. Confirm that is intended.",
            }
          : {}),
      };
    },
  );

  registerWriteTool(
    server,
    "ant_archive_federation_rule",
    "Archive a federation rule, revoking a workload's ability to mint tokens. This is the tool to reach for when a pipeline is compromised or a repository is retired — it takes effect for new token exchanges immediately, though already-minted tokens live out their remaining lifetime. " +
      "Soft delete, idempotent, and keeps the audit record. Archive rules before archiving the issuer or service account they reference. Requires an org:admin OAuth profile.",
    { rule_id: z.string().min(1).describe("Rule ID, e.g. fdrl_01ABC") },
    async (input) => ({
      method: "POST" as const,
      path: `/v1/organizations/federation_rules/${encodeURIComponent(input.rule_id)}/archive`,
      credential: "ORG_ADMIN" as const,
      note: "Already-minted tokens remain valid until they expire. Check the rule's token_lifetime_seconds for the worst case.",
    }),
  );

  registerReadTool(
    server,
    "ant_list_federation_rule_workspaces",
    "List the workspaces a federation rule can mint tokens in. Returns the full set without pagination. Requires an org:admin OAuth profile.",
    { rule_id: z.string().min(1).describe("Rule ID, e.g. fdrl_01ABC") },
    async (input) => ({
      method: "GET" as const,
      path: `/v1/organizations/federation_rules/${encodeURIComponent(input.rule_id)}/workspaces`,
      credential: "ORG_ADMIN" as const,
    }),
  );

  registerWriteTool(
    server,
    "ant_add_federation_rule_workspace",
    "Let a federation rule mint tokens in an additional workspace. This widens what the workload can reach, so confirm the workspace is one it should have. Requires an org:admin OAuth profile.",
    {
      rule_id: z.string().min(1).describe("Rule ID, e.g. fdrl_01ABC"),
      workspace_id: z.string().min(1).describe("Workspace ID to add, e.g. wrkspc_01ABC"),
    },
    async (input) => ({
      method: "POST" as const,
      path: `/v1/organizations/federation_rules/${encodeURIComponent(input.rule_id)}/workspaces`,
      credential: "ORG_ADMIN" as const,
      body: { workspace_id: input.workspace_id },
    }),
  );

  registerWriteTool(
    server,
    "ant_remove_federation_rule_workspace",
    "Stop a federation rule from minting tokens in one workspace. Narrowing access is the safe direction, but the workload loses that workspace immediately. Requires an org:admin OAuth profile.",
    {
      rule_id: z.string().min(1).describe("Rule ID, e.g. fdrl_01ABC"),
      workspace_id: z.string().min(1).describe("Workspace ID to remove, e.g. wrkspc_01ABC"),
    },
    async (input) => ({
      method: "DELETE" as const,
      path: `/v1/organizations/federation_rules/${encodeURIComponent(input.rule_id)}/workspaces/${encodeURIComponent(input.workspace_id)}`,
      credential: "ORG_ADMIN" as const,
    }),
  );
}
