/**
 * Two organizations in one installed bundle.
 *
 * Filling in any credential of the second organization turns this on. From then
 * on every tool that reaches the API takes a required `organization`, and runs
 * with only that organization's settings in scope. With one organization
 * nothing changes and no tool has the argument.
 *
 * The local `ant` login belongs to the first organization. The second one needs
 * an API key for the CLI tools: falling back to the login would run its calls in
 * the wrong organization.
 */

import { config, installedOrganizations, type Config, type InstalledOrganization } from "./config.js";
import type { OrganizationAccess } from "./runtime.js";
import { requestScope } from "./scope.js";

export interface LocalOrganization extends InstalledOrganization {
  id: string;
}

function identify(all: readonly InstalledOrganization[]): readonly LocalOrganization[] {
  const seen = new Set<string>();
  return all.map((organization, index) => {
    const slug = organization.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
    const id = slug && !seen.has(slug) ? slug : `organization-${index + 1}`;
    seen.add(id);
    return { ...organization, id };
  });
}

/** The settings as installed, taken before any scope is open. */
const installed: Config = { ...config };
const organizations = identify(installedOrganizations);

/** Both organizations, or undefined when only one is set up. */
export function localOrganizations(): readonly LocalOrganization[] | undefined {
  return organizations.length > 1 ? organizations : undefined;
}

const has = {
  api: ({ apiKey }: LocalOrganization, index: number) => index === 0 || apiKey !== "",
  admin: ({ adminApiKey }: LocalOrganization) => adminApiKey !== "",
  profile: ({ orgAdminProfile }: LocalOrganization) => orgAdminProfile !== "",
};

function enter<T>(id: string, work: () => T): T {
  const found = organizations.find((organization) => organization.id === id);
  if (!found) throw new Error(`"${id}" is not one of the organizations in this bundle's settings. Nothing was sent.`);
  const { apiKey, adminApiKey, workspaceId, orgAdminProfile } = found;
  return requestScope.run(
    {
      config: { ...installed, apiKey, adminApiKey, workspaceId, orgAdminProfile },
      secrets: new Set(organizations.flatMap((each) => [each.apiKey, each.adminApiKey]).filter((key) => key.length >= 8)),
      writeTools: [],
    },
    work,
  );
}

export function localOrganizationAccess(): OrganizationAccess | undefined {
  const all = localOrganizations();
  return all && { all, withKey: (kind) => all.filter(has[kind]).map(({ id, name }) => ({ id, name })), enter };
}
