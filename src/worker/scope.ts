/** What one MCP request on the Worker knows: whose keys to use, and how to hand the user a link. */

import type { Config } from "../config.js";
import { requestScope, type RequestScope } from "../scope.js";
import type { IssueLink } from "./links.js";
import { organizations, type Organization } from "./organizations.js";

/** One user's connection. Stored encrypted in the OAuth grant. */
export interface Connection {
  /** Keys the person entered. Empty when the Worker holds the keys. */
  apiKey: string;
  adminApiKey: string;
  workspaceId: string;
  allowWrites: boolean;
  allowDestructive: boolean;
  /** Signs approval dialogs. Random per connection. */
  stateKey: string;
  /** Set when the Worker holds the keys: who signed in, and the IDs of the organizations they connected. */
  user?: string;
  organizations?: readonly string[];
  /** The organization the current call runs in. */
  organization?: string;
}

export interface WorkerScope extends RequestScope {
  connection: Connection;
  issueLink: IssueLink;
}

/** Time allowed for one tool call. Clients give up on a tool call at about a minute. */
const TIMEOUT_MS = 55_000;

/** The organizations this connection covers that are still configured. Undefined when the person entered their own keys. */
export function connectedOrganizations(connection: Connection): readonly Organization[] | undefined {
  const { organizations: ids } = connection;
  return ids && organizations().filter((organization) => ids.includes(organization.id));
}

export function connectionConfig(connection: Connection): Config {
  // Outside a call there is no organization, and so no key: nothing can reach the API without naming one.
  const { apiKey, adminApiKey, workspaceId } =
    connectedOrganizations(connection)?.find((organization) => organization.id === connection.organization) ?? connection;
  return {
    mode: connection.allowWrites ? "write" : "read",
    allowDestructive: connection.allowWrites && connection.allowDestructive,
    apiKey,
    adminApiKey,
    workspaceId,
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
  const keys = [connection, ...(connectedOrganizations(connection) ?? [])].flatMap((from) => [from.apiKey, from.adminApiKey]);
  const scope: WorkerScope = {
    config: connectionConfig(connection),
    secrets: new Set(keys.filter((key) => key.length >= 8)),
    writeTools: [],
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

/** Run `work` with one organization's keys. Refuses an organization this connection does not cover. */
export function inOrganization<T>(id: string, work: () => T): T {
  const { connection, issueLink } = workerScope();
  if (!connectedOrganizations(connection)?.some((organization) => organization.id === id)) {
    throw new Error(`This connection does not cover the organization "${id}". Nothing was sent.`);
  }
  return runInScope({ ...connection, organization: id }, issueLink, work);
}
