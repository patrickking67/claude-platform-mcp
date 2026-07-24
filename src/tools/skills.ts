import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { readdir, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { z } from "zod";

import { Args, requireExistingDirectory } from "../args.js";
import { registerReadTool, registerWriteTool } from "../register.js";

const MAX_SKILL_FILES = 200;
const MAX_SKILL_TOTAL_BYTES = 20 * 1024 * 1024;
const SKIP_DIRECTORIES = new Set([".git", "node_modules", "__pycache__", ".venv", ".DS_Store"]);

/**
 * Collect a skill directory's files for upload.
 *
 * The directory must contain SKILL.md at its root. Symlinks are not followed:
 * `readdir` reports the link itself and `lstat`-equivalent handling below skips
 * anything that is not a regular file or directory, so a symlink pointing outside
 * the skill directory cannot pull an unrelated file into the upload.
 */
async function collectSkillFiles(root: string): Promise<{ files: string[]; totalBytes: number }> {
  const files: string[] = [];
  let totalBytes = 0;

  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".") && entry.name !== ".gitkeep") continue;
      if (SKIP_DIRECTORIES.has(entry.name)) continue;

      const full = join(dir, entry.name);
      const rel = relative(root, full);
      if (rel.startsWith("..") || rel.split(sep).includes("..")) continue;

      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!entry.isFile()) continue; // skips symlinks, sockets, devices

      const info = await stat(full);
      totalBytes += info.size;
      files.push(full);

      if (files.length > MAX_SKILL_FILES) {
        throw new Error(`Skill directory contains more than ${MAX_SKILL_FILES} files.`);
      }
      if (totalBytes > MAX_SKILL_TOTAL_BYTES) {
        throw new Error(`Skill directory exceeds ${MAX_SKILL_TOTAL_BYTES} bytes.`);
      }
    }
  }

  await walk(root);
  return { files, totalBytes };
}

async function skillFileArgs(directory: string): Promise<{ args: string[]; note: string }> {
  const root = await requireExistingDirectory(directory, "skill_directory");

  const { files, totalBytes } = await collectSkillFiles(root);
  const hasSkillMd = files.some((file) => resolve(file) === resolve(join(root, "SKILL.md")));
  if (!hasSkillMd) {
    throw new Error(`${root} does not contain a SKILL.md at its root. The platform requires one.`);
  }

  // The CLI uploads each file under its basename, so two files with the same
  // name in different subdirectories would collide server-side.
  const byBasename = new Map<string, string>();
  for (const file of files) {
    const base = file.slice(file.lastIndexOf(sep) + 1);
    const existing = byBasename.get(base);
    if (existing) {
      throw new Error(
        `The ant CLI uploads skill files by basename, and "${base}" appears twice (${existing} and ${file}). Rename one of them.`,
      );
    }
    byBasename.set(base, file);
  }

  const args = new Args();
  for (const file of files) args.str("--file", file);

  return {
    args: args.build(),
    note: `Uploading ${files.length} file(s), ${totalBytes} bytes, from ${root}.`,
  };
}

export function registerSkillTools(server: McpServer): void {
  registerReadTool(
    server,
    "skills_list",
    "List skills available to agents in this workspace. Filter source to \"custom\" for skills your org uploaded or \"anthropic\" for the built-in ones. Use this to find a skill ID to attach to an agent definition or to update.",
    {
      source: z.enum(["custom", "anthropic"]).optional().describe("Restrict to org-created or Anthropic-created skills."),
      limit: z.number().int().min(1).max(100).optional().describe("Results per page. Default 20, max 100."),
      page: z.string().optional().describe("Pagination cursor from a previous response's next_page."),
    },
    async (input) => ({
      subcommand: ["beta:skills", "list"],
      args: new Args().str("--source", input.source).num("--limit", input.limit).str("--page", input.page).build(),
    }),
  );

  registerReadTool(
    server,
    "skills_get",
    "Fetch one skill's metadata and its current version. Use this to confirm which version an agent will load, or to get the skill ID's latest version before publishing a new one with skills_versions_create.",
    { skill_id: z.string().min(1).describe("Skill ID, e.g. skill_01ABC...") },
    async (input) => ({
      subcommand: ["beta:skills", "retrieve"],
      args: new Args().str("--skill-id", input.skill_id).build(),
    }),
  );

  registerWriteTool(
    server,
    "skills_create",
    "Upload a new skill from a local directory. The directory must contain SKILL.md at its root; every regular file beneath it is uploaded (dotfiles, .git, and node_modules are skipped). This publishes content to the workspace where other people's agents can load it, so confirm the directory with the user first. Note: the CLI uploads files by basename, so two files with the same name in different subdirectories are rejected.",
    {
      skill_directory: z.string().min(1).describe("Absolute path to the skill directory containing SKILL.md."),
      display_title: z.string().optional().describe("Human-readable title. Not included in the model's prompt."),
    },
    async (input) => {
      const { args, note } = await skillFileArgs(input.skill_directory);
      return {
        subcommand: ["beta:skills", "create"],
        args: [...new Args().str("--display-title", input.display_title).build(), ...args],
        note,
      };
    },
  );

  registerWriteTool(
    server,
    "skills_versions_create",
    "Publish a new version of an existing skill from a local directory. Agents pinned to the skill will pick up this version, so this changes live agent behaviour — confirm the directory contents with the user first. Same directory rules as skills_create: SKILL.md at the root, unique basenames.",
    {
      skill_id: z.string().min(1).describe("Skill ID to publish a new version of, e.g. skill_01ABC..."),
      skill_directory: z.string().min(1).describe("Absolute path to the skill directory containing SKILL.md."),
    },
    async (input) => {
      const { args, note } = await skillFileArgs(input.skill_directory);
      return {
        subcommand: ["beta:skills:versions", "create"],
        args: [...new Args().str("--skill-id", input.skill_id).build(), ...args],
        note,
      };
    },
  );
}
