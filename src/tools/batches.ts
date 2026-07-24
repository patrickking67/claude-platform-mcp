import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { readFile, stat } from "node:fs/promises";
import { z } from "zod";

import { Args, requireExistingFile } from "../args.js";
import { registerReadTool, registerWriteTool } from "../register.js";

const MAX_BATCH_BYTES = 32 * 1024 * 1024;
const MAX_BATCH_REQUESTS = 10_000;

export function registerBatchTools(server: McpServer): void {
  registerWriteTool(
    server,
    "batches_create",
    "Submit a Message Batch from a local JSONL file — one JSON object per line, each with a custom_id and a params object. This spends tokens on every request in the file, so state the line count and the model back to the user before confirming. Batches run asynchronously; poll with batches_get and collect output with batches_results.",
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
    "batches_get",
    "Check a Message Batch's processing status and per-request counts. Poll this until processing_status is \"ended\", then call batches_results. Safe to call repeatedly — it is idempotent and costs nothing.",
    { batch_id: z.string().min(1).describe("Message Batch ID, e.g. msgbatch_01ABC...") },
    async (input) => ({
      subcommand: ["messages:batches", "retrieve"],
      args: new Args().str("--message-batch-id", input.batch_id).build(),
    }),
  );

  registerReadTool(
    server,
    "batches_results",
    "Stream a finished Message Batch's results as JSONL. Only works once batches_get reports the batch has ended. Results can be very large — set max_items to pull a sample first; output beyond the server's size cap is truncated with a note.",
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
}
