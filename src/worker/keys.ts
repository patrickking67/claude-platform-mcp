/** Checks a key by using it once, on the sign-in page and in the status tools. */

import { apiFetch } from "../admin/client.js";
import { ANTHROPIC_VERSION, DEFAULT_API_BASE } from "../config.js";
import { WORKSPACE_ID } from "../register.js";

const CHECK_TIMEOUT_MS = 10_000;

/** The shape of a key. Only its prefix is fixed; the rest is the API's business. */
export const API_KEY = /^sk-ant-[A-Za-z0-9_-]{16,256}$/;
export const isAdminKey = (key: string): boolean => key.startsWith("sk-ant-admin");

async function get(path: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  const response = await apiFetch(`${DEFAULT_API_BASE}${path}`, {
    method: "GET",
    headers: { ...headers, "anthropic-version": ANTHROPIC_VERSION },
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  });
  return { status: response.status, body: (await response.text()).slice(0, 10_000) };
}

const UNREACHABLE = "The Claude API did not answer. Try again in a minute.";

/** Null when the key works, else a sentence for the person who typed it. Never contains the key. */
export async function checkApiKey(key: string, workspaceId: string): Promise<string | null> {
  if (isAdminKey(key)) return "That is an Admin API key. Put it in the Admin API key field.";
  if (!API_KEY.test(key)) return "That does not look like a Claude API key. It starts with sk-ant-.";
  if (workspaceId && !WORKSPACE_ID.test(workspaceId)) return "A workspace ID starts with wrkspc_.";
  try {
    const { status, body } = await get("/v1/models?limit=1", {
      "x-api-key": key,
      ...(workspaceId ? { "anthropic-workspace-id": workspaceId } : {}),
    });
    if (status === 200) return null;
    if (/not scoped to a workspace/i.test(body)) return "This key belongs to the organization, so it also needs a workspace ID.";
    if (status === 401) return "The Claude API rejected this key.";
    if (status === 403 || status === 404) return "This key cannot be used with that workspace.";
    return UNREACHABLE;
  } catch {
    return UNREACHABLE;
  }
}

export async function checkAdminKey(key: string): Promise<string | null> {
  if (!API_KEY.test(key)) return "That does not look like an Admin API key. It starts with sk-ant-admin.";
  try {
    const { status } = await get("/v1/organizations/me", { "x-api-key": key });
    if (status === 200) return null;
    if (status === 401 || status === 403) return "The Admin API rejected this key.";
    return UNREACHABLE;
  } catch {
    return UNREACHABLE;
  }
}
