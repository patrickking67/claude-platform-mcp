/**
 * Agent Skills that ship with this server.
 *
 * Each skill is a SKILL.md under skills/<name>/ in the repository, in the Agent
 * Skills shape (YAML front matter with name and description, then Markdown).
 * esbuild inlines them, so the .mcpb carries them inside server/index.js and the
 * Codex plugin carries the same files in its skills/ folder.
 *
 * Clients that read resources load them from skill://claude-platform/<name>/SKILL.md;
 * clients that only call tools use ant_list_playbooks and ant_get_playbook.
 * (ant_list_skills and ant_get_skill are taken: they manage the Platform's own
 * Skills API.) A skill may only name tools this server registers; npm run unit checks.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { registerReadTool } from "./register.js";
import { offersTools, runtime } from "./runtime.js";
import accessReview from "../skills/ant-access-review/SKILL.md";
import managedAgents from "../skills/ant-managed-agents/SKILL.md";
import setupCheck from "../skills/ant-setup-check/SKILL.md";
import usageCost from "../skills/ant-usage-cost/SKILL.md";

export interface BundledSkill {
  name: string;
  description: string;
  uri: string;
  markdown: string;
}

export const SKILL_MIME = "text/markdown";
export const URI_PREFIX = "skill://claude-platform/";

/** Read name and description from the front matter. Both are single-line scalars here. */
function parse(markdown: string): BundledSkill {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(markdown)?.[1] ?? "";
  const field = (key: string) => new RegExp(`^${key}:\\s*(.+)$`, "m").exec(front)?.[1]?.trim() ?? "";
  const name = field("name");
  return { name, description: field("description"), uri: `${URI_PREFIX}${name}/SKILL.md`, markdown };
}

export const SKILLS: readonly BundledSkill[] = [setupCheck, usageCost, accessReview, managedAgents].map(parse);

/** The playbooks for the installed runtime, which may word one differently. */
export function playbooks(): readonly BundledSkill[] {
  const { guidance } = runtime();
  // This one is about tools that need a Claude API key throughout.
  const skills = offersTools("api") ? SKILLS : SKILLS.filter((skill) => skill.name !== "ant-managed-agents");
  if (!guidance) return skills;
  return skills.map((skill) => {
    const markdown = guidance[skill.name];
    return markdown === undefined ? skill : parse(markdown);
  });
}

export function registerSkills(server: McpServer): void {
  const skills = playbooks();
  // The hosted server serves them through the MCP Skills extension instead (worker/skills.ts), which owns skill:// there.
  for (const skill of runtime().kind === "local" ? skills : []) {
    server.registerResource(
      skill.name,
      skill.uri,
      { title: skill.name, description: skill.description, mimeType: SKILL_MIME },
      async () => ({ contents: [{ uri: skill.uri, mimeType: SKILL_MIME, text: skill.markdown }] }),
    );
  }

  registerReadTool(
    server,
    "ant_list_playbooks",
    "List the step-by-step playbooks (Agent Skills) that ship with this server: a setup check, usage and cost reports, an access review and others. " +
      "Use it when a request matches one of those jobs, then load the playbook with ant_get_playbook and follow it. Makes no API call. " +
      "Not the Platform's own Skills API; for that use ant_list_skills.",
    {},
    async () => ({
      text: JSON.stringify(
        skills.map(({ name, description, uri }) => ({ name, description, uri })),
        null,
        2,
      ),
    }),
  );

  registerReadTool(
    server,
    "ant_get_playbook",
    "Return one bundled playbook as Markdown (its SKILL.md), to follow step by step. Names come from ant_list_playbooks. Makes no API call. " +
      "Not the Platform's own Skills API; for that use ant_get_skill.",
    { name: z.enum(skills.map((s) => s.name) as [string, ...string[]]).describe("Playbook name from ant_list_playbooks.") },
    async (input) => ({ text: skills.find((s) => s.name === input.name)?.markdown ?? "" }),
  );
}
