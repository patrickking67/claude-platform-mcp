import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { Args, requireExistingFile } from "../args.js";
import { registerReadTool, registerWriteTool } from "../register.js";

/**
 * Vault credential secrets never appear in argv.
 *
 * `ant` expands an `@file://<abs path>` reference inside a flag value into the
 * file's contents at request-build time. The process argument list — visible to
 * every other process on the machine via `ps` — therefore contains only the path,
 * and this server never reads the secret into its own memory either.
 */
function secretReference(path: string): string {
  return `@file://${path}`;
}

export function registerVaultTools(server: McpServer): void {
  registerReadTool(
    server,
    "vaults_list",
    "List credential vaults in the workspace. Use this to find a vault ID for sessions_create, deployments_create, or vault_credentials_create. Listing shows vault names and metadata only — stored secret values are never returned by the platform.",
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
    "vaults_get",
    "Fetch one vault's name and metadata. Use this to confirm you have the right vault before adding a credential to it. Secret values are write-only on the platform and are not included in the response.",
    { vault_id: z.string().min(1).describe("Vault ID, e.g. vlt_01ABC...") },
    async (input) => ({
      subcommand: ["beta:vaults", "retrieve"],
      args: new Args().str("--vault-id", input.vault_id).build(),
    }),
  );

  registerWriteTool(
    server,
    "vaults_create",
    "Create an empty credential vault. Use this when an agent needs access to a third-party service and there is no vault to put the credential in yet. Creating the vault is harmless on its own; the credential goes in afterwards with vault_credentials_create.",
    {
      display_name: z.string().min(1).max(255).describe("Human-readable vault name, 1-255 characters."),
      metadata: z
        .record(z.string())
        .optional()
        .describe("Arbitrary key-value tags. Max 16 pairs, keys up to 64 chars, values up to 512."),
    },
    async (input) => ({
      subcommand: ["beta:vaults", "create"],
      args: new Args().str("--display-name", input.display_name).json("--metadata", input.metadata).build(),
    }),
  );

  registerWriteTool(
    server,
    "vault_credentials_create",
    "Store a secret in a vault so agents can use it without ever seeing it in a prompt. The secret value MUST already be in a file on this machine; pass its absolute path as secret_path and the server hands the CLI a file reference, so the secret never appears in a command line, in this conversation, or in any log. Do not paste a secret into any argument of this tool — there is no argument that accepts one. Once stored, the value is write-only: the platform will never return it, so tell the user to keep their own copy.",
    {
      vault_id: z.string().min(1).describe("Vault ID to store the credential in, e.g. vlt_01ABC..."),
      display_name: z.string().min(1).max(255).describe("Human-readable credential name, 1-255 characters."),
      auth_type: z
        .string()
        .min(1)
        .describe("Credential type expected by the platform, e.g. \"api_key\" or \"bearer_token\"."),
      secret_path: z
        .string()
        .min(1)
        .describe(
          "Absolute path to a file whose ENTIRE contents are the secret value. The file is read by the ant CLI, not by this server, and its contents never enter the command line.",
        ),
      secret_field: z
        .string()
        .optional()
        .describe("Name of the auth field the secret fills. Defaults to \"api_key\"."),
      extra_auth: z
        .record(z.string())
        .optional()
        .describe("Additional NON-SECRET auth fields, e.g. client_id or scopes. Never put a secret here."),
      metadata: z.record(z.string()).optional().describe("Arbitrary key-value tags. Max 16 pairs."),
    },
    async (input) => {
      const secretPath = await requireExistingFile(input.secret_path, "secret_path");
      const secretField = input.secret_field ?? "api_key";

      const auth: Record<string, string> = { type: input.auth_type };
      for (const [key, value] of Object.entries(input.extra_auth ?? {})) {
        if (key === "type" || key === secretField) {
          throw new Error(`extra_auth may not override "${key}".`);
        }
        if (value.includes("@file://") || value.includes("@data://")) {
          throw new Error(`extra_auth.${key} contains a file reference. Only secret_path may reference a file.`);
        }
        auth[key] = value;
      }
      auth[secretField] = secretReference(secretPath);

      const args = new Args()
        .str("--vault-id", input.vault_id)
        .str("--display-name", input.display_name)
        .json("--metadata", input.metadata)
        // rawPair, not json(): this is the one value that deliberately carries a
        // file reference, so it must bypass the file-reference guard.
        .rawPair("--auth", JSON.stringify(auth));

      return {
        subcommand: ["beta:vaults:credentials", "create"],
        args: args.build(),
        note: `Secret read from ${secretPath} by the ant CLI. The value is write-only and will not be returned.`,
      };
    },
  );
}
