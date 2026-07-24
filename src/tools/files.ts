import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { stat } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { z } from "zod";

import { Args } from "../args.js";
import { registerReadTool, registerWriteTool } from "../register.js";

/**
 * Validate a destination path for a download.
 *
 * Absolute paths only (a relative path would resolve against this server's own
 * working directory, which the caller never sees), the parent directory must
 * already exist, and an existing file is never overwritten unless the caller
 * asked for it explicitly.
 */
async function validateDestination(path: string, overwrite: boolean): Promise<string> {
  if (!path || !isAbsolute(path)) {
    throw new Error(`output_path must be an absolute path. Received: ${JSON.stringify(path)}`);
  }
  const full = resolve(path);

  const parent = dirname(full);
  let parentInfo;
  try {
    parentInfo = await stat(parent);
  } catch {
    throw new Error(`The directory ${parent} does not exist. Create it first, or choose another location.`);
  }
  if (!parentInfo.isDirectory()) throw new Error(`${parent} is not a directory.`);

  try {
    await stat(full);
  } catch {
    return full; // does not exist, safe to write
  }
  if (!overwrite) {
    throw new Error(`${full} already exists. Pass overwrite: true to replace it, or choose another path.`);
  }
  return full;
}

export function registerFileTools(server: McpServer): void {
  registerReadTool(
    server,
    "files_list",
    "List files stored on the platform. Pass scope_id with a session ID to see exactly the files that session produced — that is the usual way to find an agent's output artifacts. Omit scope_id to list workspace-wide.",
    {
      scope_id: z
        .string()
        .optional()
        .describe("Filter to one scope, most often a session ID, to list that session's output files."),
      limit: z.number().int().min(1).max(1000).optional().describe("Results per page. Default 20, max 1000."),
      before_id: z.string().optional().describe("Cursor: return the page immediately before this file ID."),
      after_id: z.string().optional().describe("Cursor: return the page immediately after this file ID."),
    },
    async (input) => ({
      subcommand: ["beta:files", "list"],
      args: new Args()
        .str("--scope-id", input.scope_id)
        .num("--limit", input.limit)
        .str("--before-id", input.before_id)
        .str("--after-id", input.after_id)
        .build(),
    }),
  );

  registerWriteTool(
    server,
    "files_download",
    "Download a platform file to a path on this machine. This writes to the local filesystem, which is why it needs confirmation: the destination must be an absolute path inside a directory that already exists, and an existing file is never replaced unless overwrite is true. Get file IDs from files_list.",
    {
      file_id: z.string().min(1).describe("File ID to download, e.g. file_01ABC..."),
      output_path: z.string().min(1).describe("Absolute destination path. Its parent directory must already exist."),
      overwrite: z.boolean().optional().describe("Allow replacing an existing file at output_path. Default false."),
    },
    async (input) => {
      const destination = await validateDestination(input.output_path, input.overwrite === true);
      return {
        subcommand: ["beta:files", "download"],
        args: new Args().str("--file-id", input.file_id).str("--output", destination).build(),
        json: false,
        note: `Writing to ${destination}.`,
      };
    },
  );
}
