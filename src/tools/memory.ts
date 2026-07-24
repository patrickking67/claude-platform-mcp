import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { readFile, stat } from "node:fs/promises";
import { z } from "zod";

import { Args, requireExistingFile } from "../args.js";
import { registerReadTool, registerWriteTool } from "../register.js";

const MAX_MEMORY_BYTES = 102_400;

export function registerMemoryTools(server: McpServer): void {
  registerReadTool(
    server,
    "memory_stores_list",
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
    "memory_stores_get",
    "Fetch one memory store's name, description, mount path, and metadata. The description is injected into the agent's system prompt when the store is attached, so read it here when you need to know what the agent is told the store contains.",
    { memory_store_id: z.string().min(1).describe("Memory store ID, e.g. mstr_01ABC...") },
    async (input) => ({
      subcommand: ["beta:memory-stores", "retrieve"],
      args: new Args().str("--memory-store-id", input.memory_store_id).build(),
    }),
  );

  registerWriteTool(
    server,
    "memory_stores_create",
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
      metadata: z.record(z.string()).optional().describe("Arbitrary key-value tags. Max 16 pairs. Not visible to the agent."),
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

  registerReadTool(
    server,
    "memories_list",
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
    "memories_get",
    "Read one memory's content by ID. Use this after memories_list has given you the ID. The default view is \"full\", so this returns the actual text the agent wrote.",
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
    "memories_create",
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

      const bytes = Buffer.byteLength(content ?? "", "utf8");
      if (bytes > MAX_MEMORY_BYTES) {
        throw new Error(`Content is ${bytes} bytes; the platform limit is ${MAX_MEMORY_BYTES}.`);
      }

      // An empty string is a valid content value, so strAllowEmpty rather than
      // str — but it still rejects "@file://" references the CLI would expand.
      return {
        subcommand: ["beta:memory-stores:memories", "create"],
        args: new Args()
          .str("--memory-store-id", input.memory_store_id)
          .str("--path", input.path)
          .strAllowEmpty("--content", content ?? "")
          .build(),
      };
    },
  );

  registerReadTool(
    server,
    "memory_versions_list",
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
}
