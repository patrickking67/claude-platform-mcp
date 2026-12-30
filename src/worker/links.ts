/**
 * One-time links to a page on this Worker.
 *
 * Some calls need something that must not pass through the model or cannot:
 * a secret for a vault, a file from the user's computer, a file too big to put
 * in a reply. The tool returns a link; the user opens it and finishes there.
 *
 * What the link stands for (the call to make and the key to make it with) is
 * kept in KV for ten minutes, encrypted with a key derived from the link
 * itself. KV holds only a hash of the token, so reading the store is not enough
 * to open an entry.
 */

import type { SecretField } from "../runtime.js";
import type { Connection } from "./scope.js";

export type Ticket =
  | {
      kind: "secrets";
      title: string;
      subcommand: readonly string[];
      args: readonly string[];
      fields: readonly SecretField[];
      workspaceId?: string;
      connection: Connection;
    }
  | { kind: "upload"; workspaceId?: string; connection: Connection }
  | { kind: "download"; fileId: string; workspaceId?: string; connection: Connection };

/** Store a ticket and return the link that opens it. */
export type IssueLink = (ticket: Ticket) => Promise<string>;

export const LINK_MINUTES = 10;
const PREFIX = "link:";
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const encoder = new TextEncoder();

export function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

async function digest(label: string, token: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(`${label}:${token}`)));
}

/** The entry's name and its encryption key, both derived from the token under different labels. */
async function derive(token: string): Promise<{ name: string; key: CryptoKey }> {
  const [name, key] = await Promise.all([digest("name", token), digest("key", token)]);
  return {
    name: `${PREFIX}${base64url(name)}`,
    key: await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt", "decrypt"]),
  };
}

export function linkIssuer(store: KVNamespace, origin: string): IssueLink {
  return async (ticket) => {
    const token = randomToken();
    const { name, key } = await derive(token);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(JSON.stringify(ticket)));
    const entry = new Uint8Array(iv.length + sealed.byteLength);
    entry.set(iv);
    entry.set(new Uint8Array(sealed), iv.length);
    await store.put(name, entry, { expirationTtl: LINK_MINUTES * 60 });
    // After the "#", so the token is never sent as part of a URL or written to a log.
    return `${origin}/link#${token}`;
  };
}

export async function openTicket(store: KVNamespace, token: string): Promise<Ticket | null> {
  if (!TOKEN.test(token)) return null;
  const { name, key } = await derive(token);
  const entry = await store.get(name, "arrayBuffer");
  if (!entry || entry.byteLength < 13) return null;
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: entry.slice(0, 12) }, key, entry.slice(12));
    return JSON.parse(new TextDecoder().decode(plain)) as Ticket;
  } catch {
    return null;
  }
}

export async function closeTicket(store: KVNamespace, token: string): Promise<void> {
  await store.delete((await derive(token)).name);
}
