/**
 * Organizations whose keys this Worker holds, so that connecting needs a sign-in and no key.
 *
 * Everything here is deployment configuration, set with `wrangler secret put`:
 *
 *   ORGANIZATIONS           id=Name pairs, e.g. "acme=Acme Inc, labs=Acme Labs". Turns this mode on.
 *   <ID>_ADMIN_API_KEY      that organization's Admin API key
 *   <ID>_API_KEY            its Claude API key, optional
 *   <ID>_WORKSPACE_ID       default workspace for the Claude API key, optional
 *   ALLOWED_USERS           email addresses that may connect, comma-separated
 *
 * Keys are read here for each call and never copied into a grant or a link, so
 * replacing or adding one takes effect at once and nobody has to reconnect.
 */

import { env } from "cloudflare:workers";

export interface Organization {
  id: string;
  name: string;
  apiKey: string;
  adminApiKey: string;
  workspaceId: string;
}

function setting(name: string): string {
  const value = (env as unknown as Record<string, unknown>)[name];
  return typeof value === "string" ? value.trim() : "";
}

function parse(): readonly Organization[] {
  const listed = setting("ORGANIZATIONS");
  if (!listed) return [];
  const seen = new Set<string>();
  return listed.split(",").map((entry) => {
    const [, id, name] = /^\s*([a-z][a-z0-9]{0,31})\s*=\s*(\S.{0,79}?)\s*$/.exec(entry) ?? [];
    // Falling back to the page that asks for keys would hide the mistake and open sign-in to anyone.
    if (!id || !name || seen.has(id)) throw new Error("ORGANIZATIONS is not a list of unique id=Name pairs.");
    seen.add(id);
    const prefix = id.toUpperCase();
    return {
      id,
      name,
      apiKey: setting(`${prefix}_API_KEY`),
      adminApiKey: setting(`${prefix}_ADMIN_API_KEY`),
      workspaceId: setting(`${prefix}_WORKSPACE_ID`),
    };
  });
}

let configured: readonly Organization[] | undefined;

/** Empty when this Worker holds no keys and each person enters their own. Configuration, so the same for every request. */
export function organizations(): readonly Organization[] {
  return (configured ??= parse());
}

/** Checked on every request, not only at sign-in, so removing someone cuts off connections they already have. */
export function mayConnect(email: string): boolean {
  const allowed = setting("ALLOWED_USERS").toLowerCase().split(",").map((entry) => entry.trim());
  return email !== "" && allowed.includes(email.toLowerCase());
}
