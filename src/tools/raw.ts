/**
 * Opt-in escape hatch.
 *
 * Registered only when the user ticked "Allow raw ant commands" at install time.
 * Even then it is not an arbitrary shell: the subcommand is checked against the
 * same static allowlist every other tool uses (widened to the read/write verbs
 * this bundle does not wrap), the arguments go through the same argv array with
 * shell:false, credential- and output-redirecting global flags are refused, and
 * the tool is confirm-gated and annotated destructive because the allowlist
 * includes mutating verbs.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { blockedRawFlag, blockedRawFlagList, isRawAllowedSubcommand, rawAllowedSubcommands } from "../allowlist.js";
import { registerWriteTool } from "../register.js";
import { assertNoFileReference } from "../runtime.js";

export function registerRawTool(server: McpServer): void {
  const allowed = rawAllowedSubcommands();

  registerWriteTool(
    server,
    "ant_run_command",
    "Run an allowlisted `ant` subcommand that this bundle does not wrap with a dedicated tool — for example updating a session, listing session threads, or managing user profiles. Prefer the dedicated tools whenever one exists; they validate their inputs and this one does not. " +
      `The subcommand must be one of: ${allowed.join(", ")}. ` +
      `These flags are refused because they redirect credentials, write arbitrary files, or dump live tokens into the transcript: ${blockedRawFlagList().join(", ")}. ` +
      "Arguments are passed as an array, never through a shell.",
    {
      subcommand: z
        .string()
        .min(1)
        .describe("Resource and verb, exactly as `ant` spells them, e.g. \"beta:sessions update\"."),
      args: z
        .array(z.string())
        .optional()
        .describe(
          "Flags and values as separate array elements, e.g. [\"--session-id\", \"ses_01ABC\", \"--title\", \"new title\"]. Never a single joined string.",
        ),
      json: z.boolean().optional().describe("Request `--format json` output. Default true."),
    },
    async (input) => {
      const parts = input.subcommand.trim().split(/\s+/);
      if (!isRawAllowedSubcommand(parts)) {
        throw new Error(
          `Subcommand "${input.subcommand}" is not on the allowlist. Allowed: ${allowed.join(", ")}.`,
        );
      }

      const args = input.args ?? [];
      for (const arg of args) {
        const blocked = blockedRawFlag(arg);
        if (blocked) {
          throw new Error(
            `Flag ${blocked} is refused in ant_run_command because it redirects credentials, writes arbitrary files, or leaks tokens into output.`,
          );
        }
        assertNoFileReference(arg, `ant_run_command argument ${JSON.stringify(arg)}`);
      }

      return { subcommand: parts, args, raw: true, json: input.json !== false };
    },
  );
}
