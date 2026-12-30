/** The bundled playbooks, reworded where the desktop version's steps do not apply here. */

import accessReview from "../../skills/ant-access-review/SKILL.md";
import managedAgents from "../../skills/ant-managed-agents/SKILL.md";
import setupCheckOrganizations from "./playbooks/ant-setup-check-organizations.md";
import setupCheck from "./playbooks/ant-setup-check.md";

/** Throws when the text to replace is gone, so an edit to the shared playbook cannot leave this out of step. */
function reword(markdown: string, changes: readonly (readonly [from: string, to: string])[]): string {
  let out = markdown;
  for (const [from, to] of changes) {
    if (!out.includes(from)) throw new Error(`Playbook text not found: ${from}`);
    out = out.replace(from, () => to);
  }
  return out;
}

const GUIDANCE: Readonly<Record<string, string>> = {
  "ant-setup-check": setupCheck,
  "ant-access-review": reword(accessReview, [
    [", RBAC groups, service accounts and federation rules)", " and RBAC groups)"],
    [
      "5. Workloads (needs the org:admin profile): `ant_list_service_accounts`, `ant_list_federation_rules`. If they return setup instructions, note that the section was skipped.",
      "5. Workloads: service accounts and federation rules cannot be read from this hosted server. Note that the section was skipped.",
    ],
    ["so it also needs write mode and the destructive switch,", "so the connection must also allow permanent changes,"],
  ]),
  "ant-managed-agents": reword(managedAgents, [
    [" safely through the ant CLI", " safely"],
    ["- Every CLI tool takes", "- Every tool here takes"],
    [
      "Writes refuse until the operator sets the mode to write; archive, delete, rotate and cancel also need the destructive switch.",
      "Writes refuse unless the user allowed changes when connecting; archive, delete, rotate and cancel need permanent changes allowed too.",
    ],
    [
      "The vault credential tools take an absolute path to a file that holds the secret, and the CLI reads it.",
      "The vault credential tools return a one-time link, and the user types the secret on that page.",
    ],
  ]),
};

const GUIDANCE_ORGANIZATIONS: Readonly<Record<string, string>> = { ...GUIDANCE, "ant-setup-check": setupCheckOrganizations };

/** `held` is true when this Worker holds the keys and people only sign in. */
export function guidance(held: boolean): Readonly<Record<string, string>> {
  return held ? GUIDANCE_ORGANIZATIONS : GUIDANCE;
}
