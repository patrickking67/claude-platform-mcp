/**
 * The playbooks as skills, through the MCP Skills extension (SEP-2640), so that
 * Claude lists them by name. Which ones apply depends on the connection, so the
 * catalog is worked out for each request; the digests are computed once per text.
 */

import { SkillsExtension, skillEntry, type Skill, type SkillSource } from "@modelcontextprotocol/server/ext/skills";

import { SKILL_MIME, URI_PREFIX, playbooks, type BundledSkill } from "../skills.js";

const entries = new Map<string, Promise<Skill>>();

function entry({ name, markdown }: BundledSkill): Promise<Skill> {
  let found = entries.get(markdown);
  if (!found) {
    found = skillEntry(name, { "SKILL.md": markdown }, { baseUri: URI_PREFIX });
    entries.set(markdown, found);
  }
  return found;
}

const find = (uri: string): BundledSkill | undefined => playbooks().find((skill) => skill.uri === uri);

const source: SkillSource = {
  list: async () => ({ skills: await Promise.all(playbooks().map(entry)) }),
  get: async (uri) => {
    const skill = find(uri);
    return skill && entry(skill);
  },
  read: async (uri) => {
    const skill = find(uri);
    return skill && { text: skill.markdown, mimeType: SKILL_MIME };
  },
  listResources: async () =>
    playbooks().map(({ name, uri, description }) => ({ name, uri, title: name, description, mimeType: SKILL_MIME })),
};

export const skills = new SkillsExtension({
  source,
  baseUri: URI_PREFIX,
  // Private, because the list differs between connections.
  cacheHint: { ttlMs: 5 * 60 * 1000, cacheScope: "private" },
});
