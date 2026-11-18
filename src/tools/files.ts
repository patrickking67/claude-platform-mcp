import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { stat } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { z } from "zod";

import { Args, requireExistingFile } from "../args.js";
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
    "ant_list_files",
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
    "ant_download_file",
    "Download a platform file to a path on this machine. This writes to the local filesystem, which is why it needs confirmation: the destination must be an absolute path inside a directory that already exists, and an existing file is never replaced unless overwrite is true. Get file IDs from ant_list_files.",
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

  registerReadTool(
    server,
    "ant_get_file_metadata",
    "Fetch one platform file's metadata: filename, MIME type, size, and creation time. Use this to confirm a file_id is what you think it is before mounting it into a session or referencing it in a message — the content-block type has to match the file's MIME type, and this is where you check.",
    { file_id: z.string().min(1).describe("File ID, e.g. file_01ABC") },
    async (input) => ({
      subcommand: ["beta:files", "retrieve-metadata"],
      args: new Args().str("--file-id", input.file_id).build(),
    }),
  );

  registerWriteTool(
    server,
    "ant_upload_file",
    "Upload a local file to the Files API so agents and messages can reference it by ID instead of re-sending the bytes. Use this for documents an agent needs to read, or inputs you will mount into a session with sessions_resources_add. " +
      "The path must be absolute. The CLI uploads the file by path — the contents are never inlined into a command line.",
    {
      path: z.string().min(1).describe("Absolute path to the file to upload."),
    },
    async (input) => {
      const path = await requireExistingFile(input.path, "path");
      return {
        subcommand: ["beta:files", "upload"],
        // A plain path, not an @file:// reference: --file takes the path itself
        // and the CLI reads and encodes it.
        args: new Args().str("--file", path).build(),
        note: `Uploading ${path}. Keep the returned id — it is how messages and session resources reference this file.`,
      };
    },
  );

  registerWriteTool(
    server,
    "ant_delete_file",
    "Delete a platform file. This is a HARD delete with no archive tier and no undo: anything still referencing the file_id — a session resource, a stored message, a skill — breaks. Check ant_get_file_metadata first and confirm the specific file with the user.",
    { file_id: z.string().min(1).describe("File ID to delete permanently, e.g. file_01ABC") },
    async (input) => ({
      subcommand: ["beta:files", "delete"],
      args: new Args().str("--file-id", input.file_id).build(),
      note: "Deleted permanently. There is no archived copy to restore.",
    }),
  );
}
