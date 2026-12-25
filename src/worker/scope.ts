/** What one MCP request on the Worker knows: whose keys to use, and how to hand the user a link. */

import type { Config } from "../config.js";
import { requestScope, type RequestScope } from "../scope.js";
import type { IssueLink } from "./links.js";

/** One user's connection. Stored encrypted in the OAuth grant, or read from the headers of a request. */
export interface Connection {
  apiKey: string;
  adminApiKey: string;
  workspaceId: string;
  allowWrites: boolean;
  allowDestructive: boolean;
  /** Signs approval dialogs. Random per connection, or derived from the key when there is no grant. */
  stateKey: string;
}

export interface WorkerScope extends RequestScope {
  connection: Connection;
  issueLink: IssueLink;
}

/** Time allowed for one tool call. Clients give up on a tool call at about a minute. */
const TIMEOUT_MS = 55_000;

export function connectionConfig(connection: Connection): Config {
  return {
    mode: connection.allowWrites ? "write" : "read",
    allowDestructive: connection.allowWrites && connection.allowDestructive,
    apiKey: connection.apiKey,
    adminApiKey: connection.adminApiKey,
    workspaceId: connection.workspaceId,
    organizationId: "",
    // Never a setting here: it decides where the user's keys are sent.
    baseUrl: "",
    orgAdminProfile: "",
    timeoutMs: TIMEOUT_MS,
    allowRawCommand: false,
    confirmDialogs: "destructive",
    binaryOverride: "",
  };
}

export function runInScope<T>(connection: Connection, issueLink: IssueLink, work: () => T): T {
  const scope: WorkerScope = {
    config: connectionConfig(connection),
    secrets: new Set([connection.apiKey, connection.adminApiKey].filter((key) => key.length >= 8)),
    connection,
    issueLink,
  };
  return requestScope.run(scope, work);
}

/** The current request's scope. Throws outside one, so nothing can run without a user attached. */
export function workerScope(): WorkerScope {
  const scope = requestScope.getStore();
  if (!scope || !("connection" in scope)) throw new Error("No connection is attached to this request.");
  return scope as WorkerScope;
}
