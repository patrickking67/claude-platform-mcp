import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { readFile, stat } from "node:fs/promises";
import { z } from "zod";

import { Args, requireExistingFile } from "../args.js";
import { registerReadTool, registerWriteTool } from "../register.js";

const MAX_BATCH_BYTES = 32 * 1024 * 1024;
export const MAX_BATCH_REQUESTS = 10_000;

export function registerBatchTools(server: McpServer): void {
  registerWriteTool(
    server,
    "ant_create_batch",
    "Submit a Message Batch from a local JSONL file — one JSON object per line, each with a custom_id and a params object. This spends tokens on every request in the file, so state the line count and the model back to the user before confirming. Batches run asynchronously; poll with ant_get_batch and collect output with ant_get_batch_results.",
    {
      jsonl_path: z
        .string()
        .min(1)
        .describe("Absolute path to a .jsonl file, one batch request object per line."),
    },
    async (input) => {
      const full = await requireExistingFile(input.jsonl_path, "jsonl_path");
      const info = await stat(full);
      if (info.size > MAX_BATCH_BYTES) {
        throw new Error(`jsonl_path is ${info.size} bytes; the limit is ${MAX_BATCH_BYTES}.`);
      }

      const lines = (await readFile(full, "utf8")).split(/\r?\n/).filter((line) => line.trim() !== "");
      if (lines.length === 0) throw new Error("jsonl_path contains no request lines.");
      if (lines.length > MAX_BATCH_REQUESTS) {
        throw new Error(`jsonl_path contains ${lines.length} requests; the limit is ${MAX_BATCH_REQUESTS}.`);
      }

      const args = new Args();
      lines.forEach((line, index) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch (error) {
          throw new Error(`Line ${index + 1} of jsonl_path is not valid JSON: ${(error as Error).message}`);
        }
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error(`Line ${index + 1} of jsonl_path is not a JSON object.`);
        }
        args.json("--request", parsed);
      });

      return {
        subcommand: ["messages:batches", "create"],
        args: args.build(),
        note: `Submitting ${lines.length} request(s) from ${full}.`,
      };
    },
  );

  registerReadTool(
    server,
    "ant_get_batch",
    "Check a Message Batch's processing status and per-request counts. Poll this until processing_status is \"ended\", then call ant_get_batch_results. Safe to call repeatedly — it is idempotent and costs nothing.",
    { batch_id: z.string().min(1).describe("Message Batch ID, e.g. msgbatch_01ABC...") },
    async (input) => ({
      subcommand: ["messages:batches", "retrieve"],
      args: new Args().str("--message-batch-id", input.batch_id).build(),
    }),
  );

  registerReadTool(
    server,
    "ant_get_batch_results",
    "Stream a finished Message Batch's results as JSONL. Only works once ant_get_batch reports the batch has ended. Results can be very large — set max_items to pull a sample first; output beyond the server's size cap is truncated with a note.",
    {
      batch_id: z.string().min(1).describe("Message Batch ID, e.g. msgbatch_01ABC..."),
      max_items: z
        .number()
        .int()
        .min(1)
        .max(10_000)
        .optional()
        .describe("Maximum result lines to return. Start small; the full set is often megabytes."),
    },
    async (input) => ({
      subcommand: ["messages:batches", "results"],
      args: new Args().str("--message-batch-id", input.batch_id).num("--max-items", input.max_items).build(),
      json: false,
    }),
  );

  registerReadTool(
    server,
    "ant_list_batches",
    "List Message Batches with their processing status and request counts. Use this to find a batch whose ID you have lost, to check what is still in flight before submitting more work, and to spot batches stuck short of \"ended\". Batches run at 50% of standard token cost.",
    {
      limit: z.number().int().min(1).max(1000).optional().describe("Results per page. Default 20."),
      before_id: z.string().optional().describe("Cursor: return the page immediately before this batch ID."),
      after_id: z.string().optional().describe("Cursor: return the page immediately after this batch ID."),
      max_items: z
        .number()
        .int()
        .optional()
        .describe("Stop after this many items across pages. Use -1 for unlimited; the CLI auto-paginates."),
    },
    async (input) => ({
      subcommand: ["messages:batches", "list"],
      args: new Args()
        .num("--limit", input.limit)
        .str("--before-id", input.before_id)
        .str("--after-id", input.after_id)
        .num("--max-items", input.max_items)
        .build(),
    }),
  );

  registerWriteTool(
    server,
    "ant_cancel_batch",
    "Cancel a Message Batch that is still processing. Cancellation is not instant — the batch moves to \"canceling\" and requests already in flight may still complete, so you are billed for whatever finished. " +
      "Results for completed requests remain retrievable with ant_get_batch_results. Use this to stop a batch submitted with a bad prompt before it burns the rest of its tokens.",
    { batch_id: z.string().min(1).describe("Message Batch ID to cancel, e.g. msgbatch_01ABC") },
    async (input) => ({
      subcommand: ["messages:batches", "cancel"],
      args: new Args().str("--message-batch-id", input.batch_id).build(),
      note: "Requests already in flight may still complete and are still billed. Poll ant_get_batch to watch it settle.",
    }),
  );
}
