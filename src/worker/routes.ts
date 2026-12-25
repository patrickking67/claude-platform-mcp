/**
 * The HTTPS request behind each `ant` subcommand this server wraps.
 *
 * Workers cannot spawn a process, so the Worker sends what the CLI would have
 * sent. Every row was checked against requests recorded from the real CLI
 * (scripts/ant-requests.json, ant 2.24.0); `npm run unit` replays them.
 *
 * A flag a row does not name is refused, so a tool that gains one cannot have
 * it dropped without anyone noticing.
 */

const AGENTS = "managed-agents-2026-04-01";
const MEMORY = "agent-memory-2026-07-22";

/**
 * How a flag's value becomes JSON.
 *
 * `text` is always a string. `any` is an object when the value is a JSON
 * object, else the string itself: `--agent` takes both. `json` must parse. The
 * `[]` kinds collect a repeated flag; `array` is one element holding the whole
 * array (see WHOLE_ARRAY_FLAGS in args.ts).
 */
export type BodyKind = "text" | "number" | "json" | "any" | "text[]" | "json[]" | "array";

export interface Route {
  method: "GET" | "POST" | "DELETE";
  /** `{flag-name}` is filled from `--flag-name` and percent-encoded. */
  path: string;
  beta?: string;
  /** Flag to query parameter. A name ending in `[]` may repeat. */
  query?: Readonly<Record<string, string>>;
  body?: Readonly<Record<string, readonly [field: string, kind: BodyKind]>>;
  /** Form field that carries the uploaded files, for the multipart endpoints. */
  files?: string;
}

const CREATED = { "--created-at-gte": "created_at[gte]", "--created-at-lte": "created_at[lte]" };
const PAGE = { "--limit": "limit", "--page": "page" };
const ID_CURSORS = { "--limit": "limit", "--before-id": "before_id", "--after-id": "after_id" };
const ARCHIVED = { "--include-archived": "include_archived" };
const LABEL = { "--name": ["name", "text"], "--description": ["description", "text"], "--metadata": ["metadata", "json"] } as const;

const AGENT_BODY = {
  ...LABEL,
  "--model": ["model", "json"],
  "--system": ["system", "text"],
  "--multiagent": ["multiagent", "json"],
} as const;

const DEPLOYMENT_BODY = {
  ...LABEL,
  "--agent": ["agent", "any"],
  "--environment-id": ["environment_id", "text"],
  "--initial-event": ["initial_events", "json[]"],
  "--schedule": ["schedule", "json"],
} as const;

const ENVIRONMENT_BODY = { ...LABEL, "--config": ["config", "json"], "--scope": ["scope", "text"] } as const;

const agents = (route: Omit<Route, "beta">): Route => ({ ...route, beta: AGENTS });
const memory = (route: Omit<Route, "beta">): Route => ({ ...route, beta: MEMORY });

export const ROUTES: Readonly<Record<string, Route>> = {
  "models list": { method: "GET", path: "/v1/models", query: ID_CURSORS },
  "models retrieve": { method: "GET", path: "/v1/models/{model-id}" },
  "messages count-tokens": {
    method: "POST",
    path: "/v1/messages/count_tokens",
    body: { "--model": ["model", "text"], "--message": ["messages", "json[]"], "--system": ["system", "text"] },
  },
  "messages create": {
    method: "POST",
    path: "/v1/messages",
    body: {
      "--model": ["model", "text"],
      "--max-tokens": ["max_tokens", "number"],
      "--message": ["messages", "json[]"],
      "--system": ["system", "text"],
      "--stop-sequence": ["stop_sequences", "text[]"],
    },
  },

  "beta:agents list": agents({ method: "GET", path: "/v1/agents", query: { ...PAGE, ...ARCHIVED, ...CREATED } }),
  "beta:agents retrieve": agents({ method: "GET", path: "/v1/agents/{agent-id}", query: { "--version": "version" } }),
  "beta:agents create": agents({
    method: "POST",
    path: "/v1/agents",
    body: {
      ...AGENT_BODY,
      "--mcp-server": ["mcp_servers", "json[]"],
      "--skill": ["skills", "json[]"],
      "--tool": ["tools", "json[]"],
    },
  }),
  "beta:agents update": agents({
    method: "POST",
    path: "/v1/agents/{agent-id}",
    body: {
      ...AGENT_BODY,
      "--mcp-server": ["mcp_servers", "array"],
      "--skill": ["skills", "array"],
      "--tool": ["tools", "array"],
      "--version": ["version", "number"],
    },
  }),
  "beta:agents archive": agents({ method: "POST", path: "/v1/agents/{agent-id}/archive" }),
  "beta:agents:versions list": agents({ method: "GET", path: "/v1/agents/{agent-id}/versions", query: PAGE }),

  "beta:sessions list": agents({
    method: "GET",
    path: "/v1/sessions",
    query: {
      ...PAGE,
      ...ARCHIVED,
      ...CREATED,
      "--agent-id": "agent_id",
      "--agent-version": "agent_version",
      "--deployment-id": "deployment_id",
      "--memory-store-id": "memory_store_id",
      "--status": "statuses[]",
      "--order": "order",
    },
  }),
  "beta:sessions retrieve": agents({ method: "GET", path: "/v1/sessions/{session-id}" }),
  "beta:sessions create": agents({
    method: "POST",
    path: "/v1/sessions",
    body: {
      "--agent": ["agent", "any"],
      "--environment-id": ["environment_id", "text"],
      "--initial-event": ["initial_events", "json[]"],
      "--metadata": ["metadata", "json"],
      "--resource": ["resources", "json[]"],
      "--title": ["title", "text"],
      "--vault-id": ["vault_ids", "text[]"],
    },
  }),
  "beta:sessions update": agents({
    method: "POST",
    path: "/v1/sessions/{session-id}",
    body: { "--title": ["title", "text"], "--metadata": ["metadata", "json"], "--vault-id": ["vault_ids", "text[]"] },
  }),
  "beta:sessions archive": agents({ method: "POST", path: "/v1/sessions/{session-id}/archive" }),
  "beta:sessions:events list": agents({
    method: "GET",
    path: "/v1/sessions/{session-id}/events",
    query: { ...PAGE, ...CREATED, "--type": "types[]", "--order": "order" },
  }),
  "beta:sessions:events send": agents({
    method: "POST",
    path: "/v1/sessions/{session-id}/events",
    body: { "--event": ["events", "json[]"] },
  }),
  "beta:sessions:resources list": agents({ method: "GET", path: "/v1/sessions/{session-id}/resources", query: PAGE }),
  "beta:sessions:resources add": agents({
    method: "POST",
    path: "/v1/sessions/{session-id}/resources",
    body: { "--type": ["type", "text"], "--file-id": ["file_id", "text"], "--mount-path": ["mount_path", "text"] },
  }),
  "beta:sessions:resources delete": agents({
    method: "DELETE",
    path: "/v1/sessions/{session-id}/resources/{resource-id}",
  }),
  "beta:sessions:threads list": agents({ method: "GET", path: "/v1/sessions/{session-id}/threads", query: PAGE }),
  "beta:sessions:threads:events list": agents({
    method: "GET",
    path: "/v1/sessions/{session-id}/threads/{thread-id}/events",
    query: PAGE,
  }),

  "beta:deployments list": agents({
    method: "GET",
    path: "/v1/deployments",
    query: { ...PAGE, ...ARCHIVED, ...CREATED, "--agent-id": "agent_id", "--status": "status" },
  }),
  "beta:deployments retrieve": agents({ method: "GET", path: "/v1/deployments/{deployment-id}" }),
  "beta:deployments create": agents({
    method: "POST",
    path: "/v1/deployments",
    body: { ...DEPLOYMENT_BODY, "--resource": ["resources", "json[]"], "--vault-id": ["vault_ids", "text[]"] },
  }),
  "beta:deployments update": agents({
    method: "POST",
    path: "/v1/deployments/{deployment-id}",
    body: { ...DEPLOYMENT_BODY, "--resource": ["resources", "array"], "--vault-id": ["vault_ids", "array"] },
  }),
  "beta:deployments pause": agents({ method: "POST", path: "/v1/deployments/{deployment-id}/pause" }),
  "beta:deployments unpause": agents({ method: "POST", path: "/v1/deployments/{deployment-id}/unpause" }),
  "beta:deployments run": agents({ method: "POST", path: "/v1/deployments/{deployment-id}/run" }),
  "beta:deployments archive": agents({ method: "POST", path: "/v1/deployments/{deployment-id}/archive" }),
  "beta:deployment-runs list": agents({
    method: "GET",
    path: "/v1/deployment_runs",
    query: {
      ...PAGE,
      ...CREATED,
      "--deployment-id": "deployment_id",
      "--has-error": "has_error",
      "--trigger-type": "trigger_type",
    },
  }),
  "beta:deployment-runs retrieve": agents({ method: "GET", path: "/v1/deployment_runs/{deployment-run-id}" }),

  "beta:environments list": agents({ method: "GET", path: "/v1/environments", query: { ...PAGE, ...ARCHIVED } }),
  "beta:environments retrieve": agents({ method: "GET", path: "/v1/environments/{environment-id}" }),
  "beta:environments create": agents({ method: "POST", path: "/v1/environments", body: ENVIRONMENT_BODY }),
  "beta:environments update": agents({
    method: "POST",
    path: "/v1/environments/{environment-id}",
    body: ENVIRONMENT_BODY,
  }),
  "beta:environments archive": agents({ method: "POST", path: "/v1/environments/{environment-id}/archive" }),
  "beta:environments:work list": agents({ method: "GET", path: "/v1/environments/{environment-id}/work", query: PAGE }),
  "beta:environments:work stats": agents({ method: "GET", path: "/v1/environments/{environment-id}/work/stats" }),

  "beta:vaults list": agents({ method: "GET", path: "/v1/vaults", query: { ...PAGE, ...ARCHIVED } }),
  "beta:vaults retrieve": agents({ method: "GET", path: "/v1/vaults/{vault-id}" }),
  "beta:vaults create": agents({
    method: "POST",
    path: "/v1/vaults",
    body: { "--display-name": ["display_name", "text"], "--metadata": ["metadata", "json"] },
  }),
  "beta:vaults update": agents({
    method: "POST",
    path: "/v1/vaults/{vault-id}",
    body: { "--display-name": ["display_name", "text"], "--metadata": ["metadata", "json"] },
  }),
  "beta:vaults archive": agents({ method: "POST", path: "/v1/vaults/{vault-id}/archive" }),
  "beta:vaults:credentials list": agents({
    method: "GET",
    path: "/v1/vaults/{vault-id}/credentials",
    query: { ...PAGE, ...ARCHIVED },
  }),
  "beta:vaults:credentials retrieve": agents({
    method: "GET",
    path: "/v1/vaults/{vault-id}/credentials/{credential-id}",
  }),
  "beta:vaults:credentials create": agents({
    method: "POST",
    path: "/v1/vaults/{vault-id}/credentials",
    body: { "--display-name": ["display_name", "text"], "--metadata": ["metadata", "json"], "--auth": ["auth", "json"] },
  }),
  "beta:vaults:credentials update": agents({
    method: "POST",
    path: "/v1/vaults/{vault-id}/credentials/{credential-id}",
    body: { "--display-name": ["display_name", "text"], "--metadata": ["metadata", "json"], "--auth": ["auth", "json"] },
  }),
  "beta:vaults:credentials archive": agents({
    method: "POST",
    path: "/v1/vaults/{vault-id}/credentials/{credential-id}/archive",
  }),
  "beta:vaults:credentials mcp-oauth-validate": agents({
    method: "POST",
    path: "/v1/vaults/{vault-id}/credentials/{credential-id}/mcp_oauth_validate",
  }),

  "beta:memory-stores list": memory({
    method: "GET",
    path: "/v1/memory_stores",
    query: { ...PAGE, ...ARCHIVED, ...CREATED },
  }),
  "beta:memory-stores retrieve": memory({ method: "GET", path: "/v1/memory_stores/{memory-store-id}" }),
  "beta:memory-stores create": memory({ method: "POST", path: "/v1/memory_stores", body: LABEL }),
  "beta:memory-stores update": memory({ method: "POST", path: "/v1/memory_stores/{memory-store-id}", body: LABEL }),
  "beta:memory-stores archive": memory({ method: "POST", path: "/v1/memory_stores/{memory-store-id}/archive" }),
  "beta:memory-stores:memories list": memory({
    method: "GET",
    path: "/v1/memory_stores/{memory-store-id}/memories",
    query: { ...PAGE, "--path-prefix": "path_prefix", "--depth": "depth", "--view": "view" },
  }),
  "beta:memory-stores:memories retrieve": memory({
    method: "GET",
    path: "/v1/memory_stores/{memory-store-id}/memories/{memory-id}",
    query: { "--view": "view" },
  }),
  "beta:memory-stores:memories create": memory({
    method: "POST",
    path: "/v1/memory_stores/{memory-store-id}/memories",
    body: { "--path": ["path", "text"], "--content": ["content", "text"] },
  }),
  "beta:memory-stores:memories update": memory({
    method: "POST",
    path: "/v1/memory_stores/{memory-store-id}/memories/{memory-id}",
    body: { "--path": ["path", "text"], "--content": ["content", "text"], "--precondition": ["precondition", "json"] },
  }),
  "beta:memory-stores:memories delete": memory({
    method: "DELETE",
    path: "/v1/memory_stores/{memory-store-id}/memories/{memory-id}",
    query: { "--expected-content-sha256": "expected_content_sha256" },
  }),
  "beta:memory-stores:memory-versions list": memory({
    method: "GET",
    path: "/v1/memory_stores/{memory-store-id}/memory_versions",
    query: {
      ...PAGE,
      ...CREATED,
      "--memory-id": "memory_id",
      "--session-id": "session_id",
      "--api-key-id": "api_key_id",
      "--operation": "operation",
      "--view": "view",
    },
  }),
  "beta:memory-stores:memory-versions retrieve": memory({
    method: "GET",
    path: "/v1/memory_stores/{memory-store-id}/memory_versions/{memory-version-id}",
    query: { "--view": "view" },
  }),
  "beta:memory-stores:memory-versions redact": memory({
    method: "POST",
    path: "/v1/memory_stores/{memory-store-id}/memory_versions/{memory-version-id}/redact",
  }),

  // Skills, files, models, messages and batches are out of beta: the CLI sends no beta header for them.
  "beta:skills list": { method: "GET", path: "/v1/skills", query: { ...PAGE, "--source": "source" } },
  "beta:skills retrieve": { method: "GET", path: "/v1/skills/{skill-id}" },
  "beta:skills create": {
    method: "POST",
    path: "/v1/skills",
    body: { "--display-name": ["display_name", "text"] },
    files: "files[]",
  },
  "beta:skills delete": { method: "DELETE", path: "/v1/skills/{skill-id}" },
  "beta:skills:versions create": { method: "POST", path: "/v1/skills/{skill-id}/versions", files: "files[]" },
  "beta:skills:versions list": { method: "GET", path: "/v1/skills/{skill-id}/versions", query: PAGE },
  "beta:skills:versions retrieve": { method: "GET", path: "/v1/skills/{skill-id}/versions/{version}" },
  "beta:files list": { method: "GET", path: "/v1/files", query: { ...PAGE, "--scope-id": "scope_id" } },
  "beta:files upload": { method: "POST", path: "/v1/files", files: "file" },
  "beta:files download": { method: "GET", path: "/v1/files/{file-id}/content" },
  "beta:files retrieve-metadata": { method: "GET", path: "/v1/files/{file-id}" },
  "beta:files delete": { method: "DELETE", path: "/v1/files/{file-id}" },
  "messages:batches create": {
    method: "POST",
    path: "/v1/messages/batches",
    body: { "--request": ["requests", "json[]"] },
  },
  "messages:batches list": { method: "GET", path: "/v1/messages/batches", query: ID_CURSORS },
  "messages:batches retrieve": { method: "GET", path: "/v1/messages/batches/{message-batch-id}" },
  "messages:batches results": { method: "GET", path: "/v1/messages/batches/{message-batch-id}/results" },
  "messages:batches cancel": { method: "POST", path: "/v1/messages/batches/{message-batch-id}/cancel" },
};
