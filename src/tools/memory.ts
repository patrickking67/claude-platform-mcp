import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { readFile, stat } from "node:fs/promises";
import { z } from "zod";

import { Args, requireExistingFile } from "../args.js";
import { registerReadTool, registerWriteTool, type Plan } from "../register.js";

const MAX_MEMORY_BYTES = 102_400;

export function createMemoryPlan(memoryStoreId: string, path: string, content: string): Plan {
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes > MAX_MEMORY_BYTES) {
    throw new Error(`Content is ${bytes} bytes; the platform limit is ${MAX_MEMORY_BYTES}.`);
  }

  // An empty string is a valid content value, so strAllowEmpty rather than
  // str — but it still rejects "@file://" references the CLI would expand.
  return {
    subcommand: ["beta:memory-stores:memories", "create"],
    args: new Args()
      .str("--memory-store-id", memoryStoreId)
      .str("--path", path)
      .strAllowEmpty("--content", content)
      .build(),
  };
}

export function registerMemoryTools(server: McpServer): void {
  registerReadTool(
    server,
    "ant_list_memory_stores",
    "List memory stores — the persistent, agent-writable filesystems mounted under /mnt/memory in a session. Use this to find a memory store ID before reading its contents or attaching it to a session.",
    {
      include_archived: z.boolean().optional().describe("Include archived stores. Default false."),
      limit: z.number().int().min(1).max(100).optional().describe("Results per page. Default 20, max 100."),
      page: z.string().optional().describe("Pagination cursor from a previous response's next_page."),
      created_at_gte: z.string().optional().describe("RFC 3339 timestamp; stores created at or after this time."),
      created_at_lte: z.string().optional().describe("RFC 3339 timestamp; stores created at or before this time."),
    },
    async (input) => ({
      subcommand: ["beta:memory-stores", "list"],
      args: new Args()
        .bool("--include-archived", input.include_archived)
        .num("--limit", input.limit)
        .str("--page", input.page)
        .str("--created-at-gte", input.created_at_gte)
        .str("--created-at-lte", input.created_at_lte)
        .build(),
    }),
  );

  registerReadTool(
    server,
    "ant_get_memory_store",
    "Fetch one memory store's name, description, mount path, and metadata. The description is injected into the agent's system prompt when the store is attached, so read it here when you need to know what the agent is told the store contains.",
    { memory_store_id: z.string().min(1).describe("Memory store ID, e.g. mstr_01ABC...") },
    async (input) => ({
      subcommand: ["beta:memory-stores", "retrieve"],
      args: new Args().str("--memory-store-id", input.memory_store_id).build(),
    }),
  );

  registerWriteTool(
    server,
    "ant_create_memory_store",
    "Create a memory store. Write the description carefully: it is included verbatim in the system prompt of any agent the store is attached to, so it should tell the agent what belongs in the store, not just label it for humans.",
    {
      name: z
        .string()
        .min(1)
        .max(255)
        .describe("Store name, 1-255 characters. The /mnt/memory/ slug is derived from it."),
      description: z
        .string()
        .max(1024)
        .optional()
        .describe("Up to 1024 characters. Goes into the agent's system prompt — write it for the agent."),
      metadata: z.record(z.string(), z.string()).optional().describe("Arbitrary key-value tags. Max 16 pairs. Not visible to the agent."),
    },
    async (input) => ({
      subcommand: ["beta:memory-stores", "create"],
      args: new Args()
        .str("--name", input.name)
        .str("--description", input.description)
        .json("--metadata", input.metadata)
        .build(),
    }),
  );

  registerWriteTool(
    server,
    "ant_update_memory_store",
    "Change a memory store's name, description, or metadata. Two things to know before confirming. " +
      "(1) Renaming changes the slug in the store's mount path, so sessions created after the update mount it at /mnt/memory/<new-slug>/ — any skill, system prompt, or agent instruction with the old path hard-coded silently stops finding the files. Search for the old path before renaming. " +
      "(2) The description is injected verbatim into the system prompt of every agent the store is attached to, so rewriting it changes agent behaviour on the next session; write it for the agent, not as a human label. Pass an empty string to clear it. " +
      "Metadata is a patch: a key set to null is deleted, unmentioned keys survive. Nothing stored in the memories themselves is touched.",
    {
      memory_store_id: z.string().min(1).describe("Memory store ID, e.g. mstr_01ABC..."),
      name: z
        .string()
        .min(1)
        .max(255)
        .optional()
        .describe("New name, 1-255 characters. CHANGES THE MOUNT PATH SLUG for sessions created afterwards."),
      description: z
        .string()
        .max(1024)
        .optional()
        .describe("New description, up to 1024 characters. Goes into the agent's system prompt. Empty string clears it."),
      metadata: z
        .record(z.string(), z.string())
        .optional()
        .describe("Metadata patch. Upserts the keys given; omitted keys are preserved. Max 16 pairs."),
    },
    async (input) => {
      if (input.name === undefined && input.description === undefined && input.metadata === undefined) {
        throw new Error("Provide at least one of name, description, or metadata.");
      }
      return {
        subcommand: ["beta:memory-stores", "update"],
        args: new Args()
          .str("--memory-store-id", input.memory_store_id)
          .str("--name", input.name)
          // An empty description is the documented way to clear it, so an empty
          // string has to survive as a value rather than reading as "unset".
          .strAllowEmpty("--description", input.description)
          .json("--metadata", input.metadata)
          .build(),
        note:
          input.name === undefined
            ? undefined
            : "Renamed: sessions created after this mount the store at a new /mnt/memory/<slug>/ path.",
      };
    },
  );

  registerReadTool(
    server,
    "ant_list_memories",
    "List memories inside a store. Set depth 1 to browse one level like `ls`; omit depth to walk everything below path_prefix like `find`. Use view \"basic\" (the default) to list paths cheaply, and \"full\" only when you actually need the contents — it caps the page size at 20.",
    {
      memory_store_id: z.string().min(1).describe("Memory store ID, e.g. mstr_01ABC..."),
      path_prefix: z
        .string()
        .optional()
        .describe("Path prefix filter, must end with \"/\", e.g. \"/notes/\". Appears in request URLs — no secrets."),
      depth: z.number().int().min(0).optional().describe("1 for immediate children only; omit or 0 for recursive."),
      view: z.enum(["basic", "full"]).optional().describe("\"basic\" omits content; \"full\" includes it (limit capped at 20)."),
      limit: z.number().int().min(1).max(100).optional().describe("Results per page. Default 20, max 100."),
      page: z.string().optional().describe("Pagination cursor from a previous response's next_page."),
    },
    async (input) => ({
      subcommand: ["beta:memory-stores:memories", "list"],
      args: new Args()
        .str("--memory-store-id", input.memory_store_id)
        .str("--path-prefix", input.path_prefix)
        .num("--depth", input.depth)
        .str("--view", input.view)
        .num("--limit", input.limit)
        .str("--page", input.page)
        .build(),
    }),
  );

  registerReadTool(
    server,
    "ant_get_memory",
    "Read one memory's content by ID. Use this after ant_list_memories has given you the ID. The default view is \"full\", so this returns the actual text the agent wrote.",
    {
      memory_store_id: z.string().min(1).describe("Memory store ID, e.g. mstr_01ABC..."),
      memory_id: z.string().min(1).describe("Memory ID within the store."),
      view: z.enum(["basic", "full"]).optional().describe("\"basic\" returns null content. Defaults to \"full\"."),
    },
    async (input) => ({
      subcommand: ["beta:memory-stores:memories", "retrieve"],
      args: new Args()
        .str("--memory-store-id", input.memory_store_id)
        .str("--memory-id", input.memory_id)
        .str("--view", input.view)
        .build(),
    }),
  );

  registerWriteTool(
    server,
    "ant_create_memory",
    "Write a new memory into a store — the agent will read it on its next session. Pass content inline for short text, or content_path for anything longer than a few lines. Maximum 100 kB. The path must start with \"/\" and contain no \".\" or \"..\" segments.",
    {
      memory_store_id: z.string().min(1).describe("Memory store ID, e.g. mstr_01ABC..."),
      path: z
        .string()
        .min(1)
        .describe("Hierarchical memory path, e.g. \"/projects/acme/notes.md\". Must start with \"/\". Case-sensitive."),
      content: z.string().optional().describe("Inline UTF-8 content. Pass \"\" to create an empty memory."),
      content_path: z
        .string()
        .optional()
        .describe("Absolute path to a local file whose contents become the memory. Use instead of content."),
    },
    async (input) => {
      if ((input.content === undefined) === (input.content_path === undefined)) {
        throw new Error("Provide exactly one of content or content_path.");
      }

      let content = input.content;
      if (input.content_path !== undefined) {
        const full = await requireExistingFile(input.content_path, "content_path");
        const info = await stat(full);
        if (info.size > MAX_MEMORY_BYTES) {
          throw new Error(`content_path is ${info.size} bytes; the platform limit is ${MAX_MEMORY_BYTES}.`);
        }
        content = await readFile(full, "utf8");
      }

      return createMemoryPlan(input.memory_store_id, input.path, content ?? "");
    },
  );

  registerReadTool(
    server,
    "ant_list_memory_versions",
    "List the mutation history of a memory store — one row per create, update, or delete, with the session and API key that made it. This is the audit trail: use it to answer \"what changed in this store, when, and which session did it\".",
    {
      memory_store_id: z.string().min(1).describe("Memory store ID, e.g. mstr_01ABC..."),
      memory_id: z.string().optional().describe("Only versions of this memory."),
      session_id: z.string().optional().describe("Only versions written by this session."),
      api_key_id: z.string().optional().describe("Only versions written with this API key ID."),
      operation: z.string().optional().describe("Mutation kind to filter on, e.g. \"create\" or \"update\"."),
      view: z.enum(["basic", "full"]).optional().describe("\"full\" includes the content of each version."),
      limit: z.number().int().min(1).max(100).optional().describe("Results per page."),
      page: z.string().optional().describe("Pagination cursor from a previous response's next_page."),
      created_at_gte: z.string().optional().describe("RFC 3339 timestamp; versions created at or after this time."),
      created_at_lte: z.string().optional().describe("RFC 3339 timestamp; versions created at or before this time."),
    },
    async (input) => ({
      subcommand: ["beta:memory-stores:memory-versions", "list"],
      args: new Args()
        .str("--memory-store-id", input.memory_store_id)
        .str("--memory-id", input.memory_id)
        .str("--session-id", input.session_id)
        .str("--api-key-id", input.api_key_id)
        .str("--operation", input.operation)
        .str("--view", input.view)
        .num("--limit", input.limit)
        .str("--page", input.page)
        .str("--created-at-gte", input.created_at_gte)
        .str("--created-at-lte", input.created_at_lte)
        .build(),
    }),
  );

  registerWriteTool(
    server,
    "ant_archive_memory_store",
    "Archive a memory store. Agents that mount it lose their persisted memory, so their behaviour changes on the next session — this is the tool for retiring a store, not for clearing one entry. " +
      "Archiving keeps the record for auditing. Check which agents mount this store before calling.",
    { memory_store_id: z.string().min(1).describe("Memory store ID to archive, e.g. mstr_01ABC") },
    async (input) => ({
      subcommand: ["beta:memory-stores", "archive"],
      args: new Args().str("--memory-store-id", input.memory_store_id).build(),
      note: "Agents mounting this store lose their persisted memory from their next session onward.",
    }),
  );

  registerWriteTool(
    server,
    "ant_update_memory",
    "Rewrite a memory's content or rename its path. Renaming moves where the agent finds it, so an agent whose prompt references the old path stops finding it — prefer editing content over renaming. " +
      "Content is capped at 100 kB. Pass expected_content_sha256 to make the write conditional: it fails rather than clobbering if something else changed the memory since you read it, which is what you want when an agent may be writing concurrently.",
    {
      memory_store_id: z.string().min(1).describe("Memory store ID, e.g. mstr_01ABC"),
      memory_id: z.string().min(1).describe("Memory ID to update."),
      content: z
        .string()
        .optional()
        .describe("New UTF-8 content, max 100 kB (102,400 bytes). Omit to leave content unchanged."),
      path: z
        .string()
        .optional()
        .describe("New path (a rename). Must start with / and contain a non-empty segment. Moves where agents look for it."),
      expected_content_sha256: z
        .string()
        .optional()
        .describe("Optimistic-concurrency guard: the sha256 of the content you expect to be replacing. Fails instead of clobbering a concurrent write."),
    },
    async (input) => {
      if (input.content === undefined && input.path === undefined) {
        throw new Error("Provide at least one of content or path.");
      }
      return {
        subcommand: ["beta:memory-stores:memories", "update"],
        args: new Args()
          .str("--memory-store-id", input.memory_store_id)
          .str("--memory-id", input.memory_id)
          .str("--content", input.content)
          .str("--path", input.path)
          .json(
            "--precondition",
            input.expected_content_sha256 ? { content_sha256: input.expected_content_sha256 } : undefined,
          )
          .build(),
        ...(input.path ? { note: "Renaming moves the memory's path. Agents referencing the old path will not find it." } : {}),
      };
    },
  );

  registerWriteTool(
    server,
    "ant_delete_memory",
    "Delete one memory from a store. Hard delete of the current entry — the mutation history remains in ant_list_memory_versions, so this is not a way to erase sensitive content. Use ant_redact_memory_version for that. " +
      "Pass expected_content_sha256 to avoid deleting something that changed after you read it.",
    {
      memory_store_id: z.string().min(1).describe("Memory store ID, e.g. mstr_01ABC"),
      memory_id: z.string().min(1).describe("Memory ID to delete."),
      expected_content_sha256: z
        .string()
        .optional()
        .describe("Guard: only delete if the current content matches this sha256."),
    },
    async (input) => ({
      subcommand: ["beta:memory-stores:memories", "delete"],
      args: new Args()
        .str("--memory-store-id", input.memory_store_id)
        .str("--memory-id", input.memory_id)
        .str("--expected-content-sha256", input.expected_content_sha256)
        .build(),
      note: "The version history still contains this content. Use ant_redact_memory_version to purge it.",
    }),
  );

  registerReadTool(
    server,
    "ant_get_memory_version",
    "Fetch one entry from a memory store's mutation history: what changed, when, and by which session. Use this to reconstruct how an agent's memory reached its current state, or to find the version that introduced bad content before redacting it.",
    {
      memory_store_id: z.string().min(1).describe("Memory store ID, e.g. mstr_01ABC"),
      memory_version_id: z.string().min(1).describe("Memory version ID from ant_list_memory_versions."),
      view: z
        .enum(["basic", "full"])
        .optional()
        .describe('Projection to return. "full" includes the content of the version.'),
    },
    async (input) => ({
      subcommand: ["beta:memory-stores:memory-versions", "retrieve"],
      args: new Args()
        .str("--memory-store-id", input.memory_store_id)
        .str("--memory-version-id", input.memory_version_id)
        .str("--view", input.view)
        .build(),
    }),
  );

  registerWriteTool(
    server,
    "ant_redact_memory_version",
    "Purge the content of one entry in a memory store's audit history, leaving the record that a change happened but removing what it said. " +
      "This is the tool for the case where an agent wrote a secret, PII, or customer data into memory: deleting the memory is not enough, because the version history keeps the content. Redaction is permanent and cannot be undone. " +
      "Find the offending version with ant_list_memory_versions or ant_get_memory_version first, then redact that specific version.",
    {
      memory_store_id: z.string().min(1).describe("Memory store ID, e.g. mstr_01ABC"),
      memory_version_id: z.string().min(1).describe("Memory version ID whose content to purge."),
    },
    async (input) => ({
      subcommand: ["beta:memory-stores:memory-versions", "redact"],
      args: new Args()
        .str("--memory-store-id", input.memory_store_id)
        .str("--memory-version-id", input.memory_version_id)
        .build(),
      note: "Redaction is permanent. The version record remains; its content is gone.",
    }),
  );
}
