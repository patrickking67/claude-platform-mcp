/**
 * Credential vaults and the three credential kinds the platform actually accepts.
 *
 * There is no generic "api_key" credential type. The API takes exactly three
 * shapes, and they divide by how the secret gets used at runtime:
 *
 *   mcp_oauth            keyed by mcp_server_url — OAuth 2.0 MCP server, token
 *                        refreshed by Anthropic when a refresh block is supplied
 *   static_bearer        keyed by mcp_server_url — fixed bearer token, no refresh
 *   environment_variable keyed by secret_name — placed in the sandbox as an opaque
 *                        placeholder and substituted at egress
 *
 * One tool per kind rather than one tool with a discriminator: the required fields
 * barely overlap, and a single schema would make every field optional and push
 * validation out to a 400 from the API.
 *
 * SECRETS NEVER ENTER ARGV. Every secret-bearing field takes an absolute file
 * path, and what reaches the command line is an `@file://` reference the CLI
 * expands itself. This server never reads a secret into its own memory. It is also
 * why `Args.rawPair` exists — `--auth` is the one value allowed to carry a file
 * reference, so it must bypass the guard that refuses them everywhere else.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { Args, requireExistingFile } from "../args.js";
import { registerReadTool, registerWriteTool } from "../register.js";
import type { RunOptions } from "../runtime.js";

/**
 * `ant` expands `@file://<abs path>` inside a flag value at request-build time.
 * The process argument list — readable by every other process on this machine via
 * `ps` — therefore contains only the path.
 */
function secretReference(path: string): string {
  return `@file://${path}`;
}

/** Resolve a secret file path and return the reference the CLI will expand. */
async function secretFrom(path: string, field: string): Promise<string> {
  return secretReference(await requireExistingFile(path, field));
}

/**
 * Turns a secret argument into the value placed in the auth object. Locally that
 * is a file reference the CLI expands. The Worker puts in a marker instead, and
 * swaps it for what the user types into its form.
 */
export type SecretResolver = (value: string, field: string) => Promise<string>;

/** A non-secret auth field. Refuses anything that looks like a file reference. */
function plain(value: string, field: string): string {
  if (value.includes("@file://") || value.includes("@data://")) {
    throw new Error(`${field} contains a file reference. Only the *_path fields may reference a file.`);
  }
  return value;
}

const vaultId = z.string().min(1).describe("Vault ID, e.g. vlt_01ABC");
const credentialId = z.string().min(1).describe("Credential ID, e.g. vcrd_01ABC");

const metadata = z
  .record(z.string(), z.string())
  .optional()
  .describe("Arbitrary key-value tags. Max 16 pairs, keys up to 64 chars, values up to 512.");

/** Shared tail of every credential-create tool. */
function credentialPlan(
  vault: string,
  displayName: string,
  auth: Record<string, unknown>,
  tags?: Record<string, string>,
): RunOptions & { note?: string } {
  return {
    subcommand: ["beta:vaults:credentials", "create"] as const,
    args: new Args()
      .str("--vault-id", vault)
      .str("--display-name", displayName)
      .json("--metadata", tags)
      // rawPair, not json(): this is the one value that deliberately carries file
      // references, so it must bypass the file-reference guard.
      .rawPair("--auth", JSON.stringify(auth))
      .build(),
    note:
      "Secret values were read from disk by the ant CLI and never entered a command line or this conversation. " +
      "They are write-only: the platform will not return them, so keep your own copy.",
  };
}

export const mcpOauthShape = {
  vault_id: vaultId,
  display_name: z.string().min(1).max(255).describe("Human-readable name, e.g. \"Alice's Microsoft 365\"."),
  mcp_server_url: z
    .string()
    .min(1)
    .describe(
      "MCP server URL this credential authenticates, e.g. https://mcp.slack.com/mcp. The credential's unique key.",
    ),
  access_token_path: z
    .string()
    .min(1)
    .describe("Absolute path to a file whose ENTIRE contents are the OAuth access token."),
  expires_at: z.string().optional().describe('RFC 3339 expiry of the access token, e.g. "2026-12-31T23:59:59Z".'),
  refresh_token_path: z
    .string()
    .optional()
    .describe("Absolute path to a file containing the refresh token. Required for Anthropic to refresh on your behalf."),
  token_endpoint: z
    .string()
    .optional()
    .describe("OAuth token endpoint used for refresh. Required with refresh_token_path."),
  client_id: z.string().optional().describe("OAuth client ID. Not a secret."),
  scope: z.string().optional().describe('Space-separated scopes, e.g. "channels:read chat:write".'),
  token_endpoint_auth_type: z
    .enum(["none", "client_secret_basic", "client_secret_post"])
    .optional()
    .describe('How to authenticate the refresh call. "none" for a public client.'),
  client_secret_path: z
    .string()
    .optional()
    .describe('Absolute path to a file containing the client secret. Required unless token_endpoint_auth_type is "none".'),
  metadata,
};

export async function mcpOauthPlan(
  input: z.infer<z.ZodObject<typeof mcpOauthShape>>,
  secret: SecretResolver,
): Promise<RunOptions & { note?: string }> {
  const auth: Record<string, unknown> = {
    type: "mcp_oauth",
    mcp_server_url: plain(input.mcp_server_url, "mcp_server_url"),
    access_token: await secret(input.access_token_path, "access_token_path"),
  };
  if (input.expires_at) auth.expires_at = plain(input.expires_at, "expires_at");

  if (input.refresh_token_path) {
    if (!input.token_endpoint) {
      throw new Error("token_endpoint is required when refresh_token_path is given.");
    }
    const refresh: Record<string, unknown> = {
      token_endpoint: plain(input.token_endpoint, "token_endpoint"),
      refresh_token: await secret(input.refresh_token_path, "refresh_token_path"),
    };
    if (input.client_id) refresh.client_id = plain(input.client_id, "client_id");
    if (input.scope) refresh.scope = plain(input.scope, "scope");

    const authType = input.token_endpoint_auth_type;
    if (authType === "none") {
      if (input.client_secret_path) {
        throw new Error('client_secret_path must be omitted when token_endpoint_auth_type is "none".');
      }
      refresh.token_endpoint_auth = { type: "none" };
    } else if (authType) {
      if (!input.client_secret_path) {
        throw new Error(`client_secret_path is required when token_endpoint_auth_type is "${authType}".`);
      }
      refresh.token_endpoint_auth = {
        type: authType,
        client_secret: await secret(input.client_secret_path, "client_secret_path"),
      };
    } else if (input.client_secret_path) {
      throw new Error("token_endpoint_auth_type is required when client_secret_path is given.");
    }
    auth.refresh = refresh;
  } else if (input.token_endpoint || input.client_secret_path || input.token_endpoint_auth_type) {
    throw new Error("Refresh fields were given without refresh_token_path. Provide the refresh token or drop them.");
  }

  return credentialPlan(input.vault_id, input.display_name, auth, input.metadata);
}

export const bearerShape = {
  vault_id: vaultId,
  display_name: z.string().min(1).max(255).describe('Human-readable name, e.g. "Lucid API key".'),
  mcp_server_url: z
    .string()
    .min(1)
    .describe("MCP server URL this token authenticates, e.g. https://mcp.linear.app/mcp. The credential's unique key."),
  token_path: z.string().min(1).describe("Absolute path to a file whose ENTIRE contents are the bearer token."),
  metadata,
};

export async function bearerPlan(
  input: z.infer<z.ZodObject<typeof bearerShape>>,
  secret: SecretResolver,
): Promise<RunOptions & { note?: string }> {
  const auth = {
    type: "static_bearer",
    mcp_server_url: plain(input.mcp_server_url, "mcp_server_url"),
    token: await secret(input.token_path, "token_path"),
  };
  return credentialPlan(input.vault_id, input.display_name, auth, input.metadata);
}

export const envVarShape = {
  vault_id: vaultId,
  display_name: z.string().min(1).max(255).describe('Human-readable name, e.g. "Notion API key for sandbox".'),
  secret_name: z
    .string()
    .min(1)
    .describe('Environment variable name the sandbox sees, e.g. "NOTION_API_KEY". The credential\'s unique key.'),
  secret_value_path: z
    .string()
    .min(1)
    .describe("Absolute path to a file whose ENTIRE contents are the secret value."),
  networking: z
    .enum(["limited", "unrestricted"])
    .describe(
      '"limited" with allowed_hosts is strongly preferred. "unrestricted" only when the destinations cannot be enumerated in advance.',
    ),
  allowed_hosts: z
    .array(z.string())
    .optional()
    .describe('Hosts the secret may be substituted for, e.g. ["api.notion.com"]. Required when networking is "limited".'),
  inject_header: z
    .boolean()
    .optional()
    .describe("Substitute into request headers. Defaults to true when neither location is specified."),
  inject_body: z
    .boolean()
    .optional()
    .describe("Substitute into request bodies. Leave off unless the service needs it, e.g. a form-encoded token request."),
  metadata,
};

export async function envVarPlan(
  input: z.infer<z.ZodObject<typeof envVarShape>>,
  secret: SecretResolver,
): Promise<RunOptions & { note?: string }> {
  if (input.networking === "limited" && !input.allowed_hosts?.length) {
    throw new Error('allowed_hosts is required when networking is "limited".');
  }
  if (input.networking === "unrestricted" && input.allowed_hosts?.length) {
    throw new Error('allowed_hosts must be omitted when networking is "unrestricted".');
  }
  if (input.inject_header === false && input.inject_body !== true) {
    throw new Error("A credential must have at least one injection location enabled.");
  }

  const auth: Record<string, unknown> = {
    type: "environment_variable",
    secret_name: plain(input.secret_name, "secret_name"),
    secret_value: await secret(input.secret_value_path, "secret_value_path"),
    networking:
      input.networking === "limited"
        ? { type: "limited", allowed_hosts: (input.allowed_hosts ?? []).map((h) => plain(h, "allowed_hosts")) }
        : { type: "unrestricted" },
  };

  // On create, any field omitted inside injection_location defaults to false,
  // so the object is only sent when a location was actually chosen. Omitting
  // it entirely is what enables both.
  if (input.inject_header !== undefined || input.inject_body !== undefined) {
    auth.injection_location = {
      header: input.inject_header ?? true,
      body: input.inject_body ?? false,
    };
  }

  return credentialPlan(input.vault_id, input.display_name, auth, input.metadata);
}

export const rotateShape = {
  vault_id: vaultId,
  credential_id: credentialId,
  auth_type: z
    .enum(["mcp_oauth", "static_bearer", "environment_variable"])
    .describe("The credential's existing auth type. Must match, or the API rejects the update."),
  display_name: z.string().min(1).max(255).optional().describe("New human-readable name."),
  access_token_path: z.string().optional().describe("mcp_oauth: absolute path to a file with the new access token."),
  expires_at: z.string().optional().describe("mcp_oauth: RFC 3339 expiry of the new access token."),
  refresh_token_path: z
    .string()
    .optional()
    .describe("mcp_oauth: absolute path to a file with the new refresh token."),
  token_path: z.string().optional().describe("static_bearer: absolute path to a file with the new token."),
  secret_value_path: z
    .string()
    .optional()
    .describe("environment_variable: absolute path to a file with the new secret."),
  inject_header: z.boolean().optional().describe("environment_variable: enable or disable header substitution. Merges."),
  inject_body: z.boolean().optional().describe("environment_variable: enable or disable body substitution. Merges."),
};

export async function rotatePlan(
  input: z.infer<z.ZodObject<typeof rotateShape>>,
  secret: SecretResolver,
): Promise<RunOptions & { note?: string }> {
  const auth: Record<string, unknown> = { type: input.auth_type };

  if (input.auth_type === "mcp_oauth") {
    if (input.access_token_path) auth.access_token = await secret(input.access_token_path, "access_token_path");
    if (input.expires_at) auth.expires_at = plain(input.expires_at, "expires_at");
    if (input.refresh_token_path) {
      auth.refresh = { refresh_token: await secret(input.refresh_token_path, "refresh_token_path") };
    }
  } else if (input.auth_type === "static_bearer") {
    if (input.token_path) auth.token = await secret(input.token_path, "token_path");
  } else {
    if (input.secret_value_path) {
      auth.secret_value = await secret(input.secret_value_path, "secret_value_path");
    }
    // Merge semantics: send only the fields the caller named. An explicit null
    // for either field is a 400, so undefined must stay absent.
    const location: Record<string, boolean> = {};
    if (input.inject_header !== undefined) location.header = input.inject_header;
    if (input.inject_body !== undefined) location.body = input.inject_body;
    if (Object.keys(location).length > 0) auth.injection_location = location;
  }

  const changed = Object.keys(auth).length > 1;
  if (!changed && input.display_name === undefined) {
    throw new Error(
      `Nothing to update. Provide a new secret path for ${input.auth_type}, an injection location, or display_name.`,
    );
  }

  const args = new Args()
    .str("--vault-id", input.vault_id)
    .str("--credential-id", input.credential_id)
    .str("--display-name", input.display_name);
  if (changed) args.rawPair("--auth", JSON.stringify(auth));

  return {
    subcommand: ["beta:vaults:credentials", "update"],
    args: args.build(),
    note: "Running sessions re-resolve credentials periodically, so the new value propagates without a restart.",
  };
}

export function registerVaultTools(server: McpServer): void {
  // ── Vaults ──────────────────────────────────────────────────────────────────

  registerReadTool(
    server,
    "ant_list_vaults",
    "List credential vaults in the workspace. A vault is the bundle of credentials for one end user, so this is how you find the vault ID that ant_create_session or ant_create_deployment should reference. Metadata only — stored secret values are never returned by the platform.",
    {
      include_archived: z.boolean().optional().describe("Include archived vaults. Default false."),
      limit: z.number().int().min(1).max(100).optional().describe("Results per page. Default 20, max 100."),
      page: z.string().optional().describe("Pagination cursor from a previous response's next_page."),
    },
    async (input) => ({
      subcommand: ["beta:vaults", "list"],
      args: new Args()
        .bool("--include-archived", input.include_archived)
        .num("--limit", input.limit)
        .str("--page", input.page)
        .build(),
    }),
  );

  registerReadTool(
    server,
    "ant_get_vault",
    "Fetch one vault's name and metadata. Use this to confirm the right vault before adding a credential. Secret values are write-only on the platform and are not in the response.",
    { vault_id: vaultId },
    async (input) => ({
      subcommand: ["beta:vaults", "retrieve"],
      args: new Args().str("--vault-id", input.vault_id).build(),
    }),
  );

  registerWriteTool(
    server,
    "ant_create_vault",
    "Create an empty credential vault. Use this when an agent needs to act on behalf of a user against a third-party service and there is nowhere to put the credential yet. Harmless on its own — the credential goes in afterwards. " +
      "Vaults are workspace-scoped: anyone with an API key for the same workspace can reference them when creating a session, so one vault per end user is the intended granularity.",
    {
      display_name: z.string().min(1).max(255).describe("Human-readable vault name, 1-255 characters."),
      metadata,
    },
    async (input) => ({
      subcommand: ["beta:vaults", "create"],
      args: new Args().str("--display-name", input.display_name).json("--metadata", input.metadata).build(),
    }),
  );

  registerWriteTool(
    server,
    "ant_update_vault",
    "Rename a vault or patch its metadata. Label only: the credentials inside are untouched and everything references the vault by ID, so nothing breaks. Metadata is a patch — keys given are upserted, omitted keys are preserved. To change a stored secret use ant_rotate_vault_credential.",
    {
      vault_id: vaultId,
      display_name: z.string().min(1).max(255).optional().describe("New vault name, 1-255 characters."),
      metadata,
    },
    async (input) => {
      if (input.display_name === undefined && input.metadata === undefined) {
        throw new Error("Provide at least one of display_name or metadata.");
      }
      return {
        subcommand: ["beta:vaults", "update"],
        args: new Args()
          .str("--vault-id", input.vault_id)
          .str("--display-name", input.display_name)
          .json("--metadata", input.metadata)
          .build(),
      };
    },
  );

  registerWriteTool(
    server,
    "ant_archive_vault",
    "Archive a vault. This CASCADES to every credential inside it and purges the secret payloads; the records are kept for auditing. Future sessions referencing this vault fail, though sessions already running continue. " +
      "This is the revocation tool — reach for it when a user offboards or a vault is compromised. Not reversible: the secrets are gone, so re-enabling means re-collecting them.",
    { vault_id: vaultId },
    async (input) => ({
      subcommand: ["beta:vaults", "archive"],
      args: new Args().str("--vault-id", input.vault_id).build(),
    }),
  );

  // ── Credentials: read ───────────────────────────────────────────────────────

  registerReadTool(
    server,
    "ant_list_vault_credentials",
    "List a vault's credentials: display names, auth types, keys (mcp_server_url or secret_name), and IDs. Use this to audit what a vault holds, to avoid creating a duplicate (the key must be unique per vault, and a repeat returns 409), or to find the credential ID an agent's mcp_toolset should reference. " +
      "Secret VALUES are write-only on the platform and are never returned by this or any other tool — only the metadata around them. Maximum 20 credentials per vault.",
    {
      vault_id: vaultId,
      include_archived: z.boolean().optional().describe("Include archived credentials. Default false."),
      limit: z.number().int().min(1).max(100).optional().describe("Results per page. Default 20, max 100."),
      page: z.string().optional().describe("Pagination cursor from a previous response's next_page."),
    },
    async (input) => ({
      subcommand: ["beta:vaults:credentials", "list"],
      args: new Args()
        .str("--vault-id", input.vault_id)
        .bool("--include-archived", input.include_archived)
        .num("--limit", input.limit)
        .str("--page", input.page)
        .build(),
    }),
  );

  registerReadTool(
    server,
    "ant_get_vault_credential",
    "Fetch one credential's metadata: auth type, key, display name, and for environment_variable credentials the resolved injection_location and networking rules. Secret values are not included. Use this to check where a secret is allowed to be substituted when a request is arriving at a third party with a literal placeholder in it.",
    { vault_id: vaultId, credential_id: credentialId },
    async (input) => ({
      subcommand: ["beta:vaults:credentials", "retrieve"],
      args: new Args().str("--vault-id", input.vault_id).str("--credential-id", input.credential_id).build(),
    }),
  );

  // Confirm-gated even though it reads like a diagnostic: the endpoint is a POST
  // that live-probes the third-party MCP server and, on a 401, attempts a
  // refresh-token exchange, which can replace the stored access token.
  registerWriteTool(
    server,
    "ant_run_vault_oauth_validation",
    'Diagnose why an mcp_oauth credential is failing. Returns status "valid" (works, no action), "invalid" (the grant is gone or the OAuth server rejected the refresh with a 4xx — the end user must re-authorize), or "unknown" (transient 5xx, 429, or network error — wait and retry). ' +
      "Use this when a session reports an MCP authentication error or after a vault_credential.refresh_failed webhook, before assuming the token is simply expired. The response includes the failed MCP handshake step and the refresh outcome. Only meaningful for mcp_oauth credentials. " +
      "It needs confirm because it is not a pure read: it calls the credential's MCP server and, on a 401, runs a refresh-token exchange that can rotate the stored token.",
    { vault_id: vaultId, credential_id: credentialId },
    async (input) => ({
      subcommand: ["beta:vaults:credentials", "mcp-oauth-validate"],
      args: new Args().str("--vault-id", input.vault_id).str("--credential-id", input.credential_id).build(),
    }),
  );

  // ── Credentials: create, one tool per auth type ──────────────────────────────

  registerWriteTool(
    server,
    "ant_create_vault_mcp_oauth_credential",
    "Store an OAuth 2.0 credential for an MCP server, so an agent connecting to that server is authenticated automatically. This is the right tool for Microsoft 365, Google, Slack, Lucid, and any other OAuth-backed MCP server, built-in or custom. " +
      "Supply the refresh block and Anthropic refreshes the access token for you when it expires; omit it and the credential simply dies at expiry. " +
      "Every secret (access token, refresh token, client secret) MUST already be in a file on this machine — pass absolute paths. No argument accepts a secret value, deliberately: paths are what keep the secret out of the command line and out of this conversation. " +
      "mcp_server_url must be unique among active credentials in the vault (a duplicate returns 409) and is immutable afterwards; to change it, archive this credential and create a new one.",
    mcpOauthShape,
    (input) => mcpOauthPlan(input, secretFrom),
  );

  registerWriteTool(
    server,
    "ant_create_vault_bearer_credential",
    "Store a fixed bearer token for an MCP server: an API key, personal access token, or similar, with no refresh flow. Use this for MCP servers that accept a static token rather than OAuth — Linear, Lucid, and most custom or self-hosted MCP servers. " +
      "The token MUST already be in a file on this machine; pass its absolute path. No argument accepts a token value. " +
      "mcp_server_url must be unique among active credentials in the vault and is immutable afterwards. Scope the token to only what the agent needs — the agent can do anything the token allows.",
    bearerShape,
    (input) => bearerPlan(input, secretFrom),
  );

  registerWriteTool(
    server,
    "ant_create_vault_env_var_credential",
    "Store a secret the agent's sandbox sees as an environment variable, for any service that authenticates that way — CLIs, SDKs, or plain HTTP calls. The sandbox only ever holds an opaque placeholder; the real value is substituted at egress, so the agent never sees it. " +
      "Two limits decide whether this will work at all. It only works for clients that send the secret VERBATIM in an outbound request: anything that validates the key's format at startup, or signs a request with it (AWS SigV4), gets the placeholder and fails. And substitution is outbound only — if the client exchanges this secret for a session token, that token arrives in the sandbox unredacted, so do the exchange yourself and store the result instead. " +
      "Prefer allowed_hosts over unrestricted networking, and header-only injection over body: request bodies are often assembled from content the agent is working with, which is the wider exposure surface. Note that allowed_hosts controls which requests USE the secret, not which requests are allowed — the environment must permit the host too. " +
      "The secret MUST already be in a file; pass its absolute path. secret_name must be unique among active credentials in the vault and is immutable. Not supported with self-hosted sandboxes.",
    envVarShape,
    (input) => envVarPlan(input, secretFrom),
  );

  // ── Credentials: rotate and revoke ──────────────────────────────────────────

  registerWriteTool(
    server,
    "ant_rotate_vault_credential",
    "Rotate a credential's secret in place, or change an environment_variable credential's injection locations. Running sessions pick the new value up without a restart, because credentials are re-resolved periodically. " +
      "Only secrets, display name, and injection_location can change. The structural fields — mcp_server_url, secret_name, token_endpoint, client_id — are locked after creation; to change one, archive the credential and create a replacement. " +
      "Pass auth_type so the right field is written. Secrets come from absolute file paths, as with create. Unlike create, injection_location merges per field here: setting only inject_body leaves header as it was.",
    rotateShape,
    (input) => rotatePlan(input, secretFrom),
  );

  registerWriteTool(
    server,
    "ant_archive_vault_credential",
    "Archive one credential, purging its secret payload. The key (mcp_server_url or secret_name) stays visible for auditing and is freed for a replacement credential. " +
      "Use this to revoke a single integration without touching the rest of the vault, and as the first step when a structural field needs to change. Running sessions lose the credential at their next re-resolution.",
    { vault_id: vaultId, credential_id: credentialId },
    async (input) => ({
      subcommand: ["beta:vaults:credentials", "archive"],
      args: new Args().str("--vault-id", input.vault_id).str("--credential-id", input.credential_id).build(),
    }),
  );
}
