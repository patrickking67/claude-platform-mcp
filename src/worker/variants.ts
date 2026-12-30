/**
 * Tools that take a different form on the Worker.
 *
 * On a user's machine several tools take a path: to a definition file, a skill
 * folder, a file holding a secret. There is no such disk here. Definitions
 * arrive inline, and anything the model should not carry (a secret, a file from
 * the user's computer) is collected on a one-time page.
 *
 * Only the arguments and the plan change. register.ts applies the same gate,
 * confirm check, dialog and redaction to these as to every other tool.
 */

import { z } from "zod";

import { adminRequest } from "../admin/client.js";
import { Args } from "../args.js";
import { config } from "../config.js";
import { kindOf, writeToolNames, type Plan } from "../register.js";
import type { SecretField, ToolVariant, Upload } from "../runtime.js";
import { createAgentPlan, updateAgentPlan } from "../tools/agents.js";
import { MAX_BATCH_REQUESTS } from "../tools/batches.js";
import { createDeploymentPlan, updateDeploymentPlan } from "../tools/deployments.js";
import { createEnvironmentPlan, updateEnvironmentPlan } from "../tools/environments.js";
import { createMemoryPlan } from "../tools/memory.js";
import { createSessionPlan, sendEventsPlan } from "../tools/sessions.js";
import {
  bearerPlan,
  bearerShape,
  envVarPlan,
  envVarShape,
  mcpOauthPlan,
  mcpOauthShape,
  rotatePlan,
  rotateShape,
} from "../tools/vaults.js";
import { VERSION } from "../version.js";
import { runHttp } from "./http.js";
import { LINK_MINUTES } from "./links.js";
import { connectedOrganizations, inOrganization, workerScope } from "./scope.js";

type Shape = z.ZodRawShape;

/** Pairs a schema with a handler that is checked against it; ToolVariant itself cannot relate the two. */
function variant<S extends Shape>(
  description: string,
  schema: S,
  handler: (input: z.infer<z.ZodObject<S>>) => Promise<Plan>,
): ToolVariant {
  return { description, schema, handler };
}

const spec = (fields: string) => z.record(z.string(), z.unknown()).describe(fields);

const AGENT_FIELDS =
  "The agent definition as a JSON object. Fields: model, name, description, system, mcp_servers, metadata, multiagent, skills, tools.";
const DEPLOYMENT_FIELDS =
  "The deployment definition as a JSON object. Fields: agent, environment_id, initial_events, name, description, metadata, resources, schedule, vault_ids. " +
  "agent is an ID, which follows the latest version at each firing, or {type: \"agent\", id, version} to pin one.";
const ENVIRONMENT_FIELDS =
  "The environment definition as a JSON object. Fields: name, config, description, metadata, scope.";

// ── Files ────────────────────────────────────────────────────────────────────

const MAX_SKILL_FILES = 200;
const MAX_INLINE_BYTES = 3 * 1024 * 1024;

const encoding = z
  .enum(["text", "base64"])
  .optional()
  .describe("How content is written. Default text; use base64 for binary files.");

function toUpload(file: { name: string; content: string; encoding?: "text" | "base64"; type?: string }): Upload {
  if (!/^[^/\\\0]{1,255}$/.test(file.name) || /^\.+$/.test(file.name)) {
    throw new Error(`"${file.name}" is not a plain file name. Leave out any folder.`);
  }
  let content: Uint8Array<ArrayBuffer>;
  if (file.encoding === "base64") {
    try {
      content = Uint8Array.from(atob(file.content), (char) => char.charCodeAt(0));
    } catch {
      throw new Error(`The content of "${file.name}" is not valid base64.`);
    }
  } else {
    content = new TextEncoder().encode(file.content);
  }
  if (content.byteLength > MAX_INLINE_BYTES) throw new Error(`"${file.name}" is over the ${MAX_INLINE_BYTES} byte limit.`);
  return { name: file.name, content, ...(file.type ? { type: file.type } : {}) };
}

const skillFiles = z
  .array(
    z.object({
      name: z.string().min(1).describe('File name without a folder, e.g. "SKILL.md".'),
      content: z.string().describe("The file's full content."),
      encoding,
    }),
  )
  .min(1)
  .max(MAX_SKILL_FILES)
  .describe("Every file of the skill. One must be SKILL.md, and names must be unique.");

function skillUploads(files: z.infer<typeof skillFiles>): Upload[] {
  const names = new Set(files.map((file) => file.name));
  if (names.size !== files.length) throw new Error("Two files have the same name. Rename one of them.");
  if (!names.has("SKILL.md")) throw new Error("There is no SKILL.md among the files. The platform requires one.");
  return files.map(toUpload);
}

// ── Vault secrets ────────────────────────────────────────────────────────────

const SECRET_LABELS: Readonly<Record<string, string>> = {
  access_token_path: "Access token",
  refresh_token_path: "Refresh token",
  client_secret_path: "Client secret",
  token_path: "Bearer token",
  secret_value_path: "Secret value",
};

/**
 * Replace the `*_path` arguments with yes/no flags for the optional ones. The
 * required ones are always asked for on the page, so they need no argument.
 */
function withoutPaths(shape: Shape): Shape {
  const out: Record<string, z.ZodType> = {};
  for (const [key, field] of Object.entries(shape)) {
    if (!(key in SECRET_LABELS)) {
      out[key] = field as z.ZodType;
      continue;
    }
    if (!(field as z.ZodType).safeParse(undefined).success) continue;
    out[key.replace(/_path$/, "")] = z
      .boolean()
      .optional()
      .describe(`True to have the page ask the user for the ${(SECRET_LABELS[key] ?? key).toLowerCase()}. Never put the value here.`);
  }
  return out;
}

/** Run a vault plan builder with a marker in place of each secret, and say which values the page must ask for. */
function secretVariant<S extends Shape>(
  description: string,
  shape: S,
  build: (input: z.infer<z.ZodObject<S>>, secret: (value: string, field: string) => Promise<string>) => Promise<Plan>,
): ToolVariant {
  return {
    description:
      `${description} The secret never passes through this conversation: the tool returns a one-time link, the user types the secret on that page, ` +
      `and the change is made when they submit it. The link works for ${LINK_MINUTES} minutes. Give it to the user as it is, and never ask them to paste a secret here.`,
    schema: withoutPaths(shape),
    handler: async (input: Record<string, unknown>) => {
      const filled: Record<string, unknown> = { ...input };
      for (const key of Object.keys(SECRET_LABELS)) {
        const flag = key.replace(/_path$/, "");
        const field = shape[key];
        if (!field) continue;
        delete filled[flag];
        const required = !(field as z.ZodType).safeParse(undefined).success;
        if (required || input[flag] === true) filled[key] = key;
      }
      const secrets: SecretField[] = [];
      const mark = async (_value: string, field: string): Promise<string> => {
        const marker = `[[secret:${crypto.randomUUID()}]]`;
        secrets.push({ marker, label: SECRET_LABELS[field] ?? field });
        return marker;
      };
      const plan = await build(filled as z.infer<z.ZodObject<S>>, mark).catch((error: unknown) => {
        // The shared builder names the desktop arguments; here they have no _path suffix.
        throw new Error(error instanceof Error ? error.message.replace(/_path\b| path(?= for)/g, "") : "Invalid arguments.");
      });
      if (!("subcommand" in plan)) return plan;
      const { note: _note, ...call } = plan;
      return secrets.length ? { ...call, secrets } : plan;
    },
  };
}

// ── Status ───────────────────────────────────────────────────────────────────

const RECONNECT = "disconnect this connector and connect it again";

function gate() {
  const writes = config.mode === "write";
  return {
    write_tier: writes ? "open" : `shut (${RECONNECT}, and allow changes)`,
    destructive_tier: writes && config.allowDestructive ? "open" : `shut (${RECONNECT}, and allow permanent changes)`,
  };
}

const keysSet = (keys: { apiKey: string; adminApiKey: string; workspaceId: string }) => ({
  credentials: { api_key: keys.apiKey ? "set" : "not set", admin_api_key: keys.adminApiKey ? "set" : "not set" },
  workspace_id: keys.workspaceId || "not set",
});

function configuredKeys() {
  const { connection } = workerScope();
  const all = connectedOrganizations(connection);
  if (!all) return keysSet(config);
  return {
    signed_in_as: connection.user,
    organizations: all.map((organization) => ({ id: organization.id, name: organization.name, ...keysSet(organization) })),
  };
}

async function authReport(): Promise<{ lines: string[]; ok: boolean }> {
  const lines: string[] = [];
  let ok = true;
  if (config.apiKey) {
    const models = await runHttp({ subcommand: ["models", "list"], args: ["--limit", "1"] });
    ok &&= models.ok;
    lines.push(models.ok ? "Claude API key: OK, listed one model." : `Claude API key: FAIL\n${models.text}`);
    lines.push(`Workspace: ${config.workspaceId || "the one the key was created in"}`);
  } else {
    lines.push("Claude API key: not set. Agents, sessions, vaults, files, models and the other workspace tools need one.");
  }
  if (config.adminApiKey) {
    const me = await adminRequest({ method: "GET", path: "/v1/organizations/me", credential: "ADMIN_KEY" });
    ok &&= me.ok;
    lines.push(me.ok ? `Admin API key: OK\n${me.text}` : `Admin API key: FAIL\n${me.text}`);
  } else {
    lines.push("Admin API key: not set. Usage, cost, members, workspaces and API key tools need one.");
  }
  return { lines, ok };
}

/** Where the Worker holds the keys: one section for each organization, checked side by side. */
async function organizationsReport(): Promise<{ text: string } | null> {
  const all = connectedOrganizations(workerScope().connection);
  if (!all) return null;
  const reports = await Promise.all(all.map(({ id }) => inOrganization(id, authReport)));
  const sections = all.map(({ id, name }, index) => `## ${id} (${name})\n${reports[index]?.lines.join("\n")}`);
  const broken = all.filter((_organization, index) => !reports[index]?.ok).map(({ id }) => id);
  sections.push(
    broken.length
      ? `Next step: whoever runs this server replaces the rejected key for ${broken.join(", ")}. It works from the next call, without reconnecting. Never paste a key into the conversation.`
      : "Next step: none. Every key that is set works.",
  );
  return { text: sections.join("\n\n") };
}

const authStatus: ToolVariant["handler"] = async () => {
  const organizations = await organizationsReport();
  if (organizations) return organizations;
  const { lines, ok } = await authReport();
  lines.push(
    ok
      ? "Next step: none. Every key on this connection works."
      : `Next step: to replace a key, ${RECONNECT}. Never paste a key into the conversation.`,
  );
  return { text: lines.join("\n") };
};

export const VARIANTS: Readonly<Record<string, ToolVariant | null>> = {
  ant_status_auth: {
    description:
      "Report which keys this connection uses and whether they work: the Claude API key with its workspace, and the Admin API key with its organization. Run this FIRST when any other tool returns an authentication or permission error, and whenever the user asks \"which account am I hitting\". Key values are never shown.",
    handler: authStatus,
  },
  ant_test_connection: {
    description:
      "Prove the keys work with one cheap authenticated call each: the Claude API key lists one model, and the Admin API key returns the organization it belongs to. Use it after connecting or when tools return authentication errors. Returns a pass or fail per key with the reason.",
    handler: authStatus,
  },
  ant_status_server: {
    description:
      "Report this connection's configuration without calling any API: version, which keys are set (never their values), the workspace, and which kinds of change are allowed. Use it first when a tool fails or before planning writes. It returns JSON with a next_step line. Call ant_test_connection next to prove the keys work.",
    handler: async () => ({
      text: JSON.stringify(
        {
          server: "claude-platform",
          version: VERSION,
          hosting: "Cloudflare Workers",
          ...configuredKeys(),
          gate: gate(),
          not_available_here: [
            "Service accounts and workload identity federation: those endpoints accept only an org:admin sign-in from the ant CLI. The desktop version of this server has them.",
          ],
          next_step: "Call ant_test_connection to prove the keys work.",
        },
        null,
        2,
      ),
    }),
  },
  ant_status_gate: {
    description:
      "Report which changes this connection may make: every write and destructive tool with whether it would run now, and how to change that. Makes no API call. Use it before a write to know whether it will be refused. Write tools stay listed and refuse while they are not allowed.",
    handler: async () => {
      const writes = config.mode === "write";
      const tools = writeToolNames().map((name) => {
        const kind = kindOf(name);
        return { name, kind, runs_now: writes && (kind === "write" || config.allowDestructive) };
      });
      const withheld = tools.filter((tool) => !tool.runs_now).map((tool) => tool.name);
      return {
        text: JSON.stringify(
          {
            ...gate(),
            withheld,
            tools,
            next_step: withheld.length
              ? `To allow the withheld tools, ${RECONNECT} and tick the matching box.`
              : "Every tool can run. Each write still needs confirm: true and the user's approval.",
          },
          null,
          2,
        ),
      };
    },
  },

  ant_create_agent: variant(
    "Create a reusable Managed Agent from a definition given as a JSON object. Agents are persistent and versioned: create one once, then reference it by ID from sessions and deployments. Do not call this on every run. Check ant_list_agents first so you do not create a duplicate, and ant_list_models for a valid model ID.",
    { spec: spec(AGENT_FIELDS) },
    async (input) => createAgentPlan(input.spec),
  ),
  ant_update_agent: variant(
    "Update an agent, which creates a new version. Array fields (tools, skills, mcp_servers) are full replacements, not merges, so fetch the agent with ant_get_agent first and send the complete array. Omitted fields keep their value. Include version (the current one) to avoid overwriting someone else's change. Sessions already running keep the version they started with.",
    {
      agent_id: z.string().min(1).describe("Agent ID to update, e.g. agent_01ABC"),
      spec: spec(`${AGENT_FIELDS} Also version, the current version number.`),
    },
    async (input) => updateAgentPlan(input.agent_id, input.spec),
  ),
  ant_create_environment: variant(
    "Create an environment, the container setup sessions run in, from a definition given as a JSON object. Environments are reusable: check ant_list_environments before creating another.",
    { spec: spec(ENVIRONMENT_FIELDS) },
    async (input) => createEnvironmentPlan(input.spec),
  ),
  ant_update_environment: variant(
    "Update an environment's setup. It applies to sessions created afterwards; running sessions keep what they started with. Fetch it with ant_get_environment first, because config is replaced as a whole.",
    {
      environment_id: z.string().min(1).describe("Environment ID to update, e.g. env_01ABC"),
      spec: spec(ENVIRONMENT_FIELDS),
    },
    async (input) => updateEnvironmentPlan(input.environment_id, input.spec),
  ),
  ant_create_deployment: variant(
    "Create a deployment, which starts sessions of an agent on a schedule or on demand, from a definition given as a JSON object. A deployment with a schedule starts running unattended and spends tokens each time, so read the schedule and timezone back to the user before confirming.",
    { spec: spec(DEPLOYMENT_FIELDS) },
    async (input) => createDeploymentPlan(input.spec),
  ),
  ant_update_deployment: variant(
    "Update a deployment. Array fields (resources, vault_ids, initial_events) are full replacements, so fetch it with ant_get_deployment first. Changes apply from the next firing and a schedule change does not backfill.",
    {
      deployment_id: z.string().min(1).describe("Deployment ID to update, e.g. depl_01ABC"),
      spec: spec(DEPLOYMENT_FIELDS),
    },
    async (input) => updateDeploymentPlan(input.deployment_id, input.spec),
  ),
  ant_create_session: variant(
    "Start a session, one run of an agent in an environment. This spends tokens once the session gets a message. Pass agent_id and environment_id for the simple case; put initial events, resources or metadata in spec. Then send work with ant_send_session_event and read it with ant_list_session_events.",
    {
      agent_id: z.string().optional().describe("Agent to run, e.g. agent_01ABC. Uses its latest version."),
      environment_id: z.string().optional().describe("Environment to run in, e.g. env_01ABC."),
      title: z.string().optional().describe("Human-readable title."),
      vault_ids: z.array(z.string()).optional().describe("Vaults whose credentials the session may use."),
      spec: spec(
        "More of the session body as a JSON object. Fields: agent, environment_id, initial_events, metadata, resources, title, vault_ids. Do not repeat a field given as its own argument.",
      ).optional(),
    },
    async (input) => createSessionPlan(input, input.spec ?? {}, "spec"),
  ),
  ant_send_session_event: variant(
    "Send events to a session, most often a user message that steers or answers the agent. This makes the agent work, which spends tokens. Example: [{\"type\": \"user.message\", \"content\": [{\"type\": \"text\", \"text\": \"...\"}]}]. Read the reply with ant_list_session_events.",
    {
      session_id: z.string().min(1).describe("Session ID, e.g. ses_01ABC"),
      events: z.array(z.record(z.string(), z.unknown())).min(1).max(50).describe("Event objects, in order. 1 to 50."),
    },
    async (input) => sendEventsPlan(input.session_id, input.events, "events"),
  ),
  ant_create_batch: variant(
    "Submit a Message Batch. This spends tokens on every request in it, so state the number of requests and the model back to the user before confirming. Batches run asynchronously: poll with ant_get_batch and collect output with ant_get_batch_results. For thousands of requests use the desktop version of this server or the API, because everything here passes through the conversation.",
    {
      requests: z
        .array(z.object({ custom_id: z.string().min(1).max(64), params: z.record(z.string(), z.unknown()) }))
        .min(1)
        .max(MAX_BATCH_REQUESTS)
        .describe("Batch requests: a unique custom_id, and params holding a Messages API body (model, max_tokens, messages)."),
    },
    async (input) => {
      const args = new Args();
      for (const request of input.requests) args.json("--request", request);
      return {
        subcommand: ["messages:batches", "create"],
        args: args.build(),
        note: `Submitted ${input.requests.length} request(s).`,
      };
    },
  ),
  ant_create_skill: variant(
    "Upload a new skill from files given inline. One of them must be SKILL.md. This publishes to the workspace, where other people's agents can load it, so confirm the content with the user first.",
    { files: skillFiles, display_title: z.string().optional().describe("Human-readable title. Not included in the model's prompt.") },
    async (input) => ({
      subcommand: ["beta:skills", "create"],
      args: new Args().str("--display-name", input.display_title).build(),
      uploads: skillUploads(input.files),
    }),
  ),
  ant_create_skill_version: variant(
    "Publish a new version of an existing skill from files given inline. Send every file, not only the changed ones. Agents that use the skill pick up this version, so it changes live behaviour: confirm the content with the user first.",
    { skill_id: z.string().min(1).describe("Skill ID to publish a new version of, e.g. skill_01ABC"), files: skillFiles },
    async (input) => ({
      subcommand: ["beta:skills:versions", "create"],
      args: new Args().str("--skill-id", input.skill_id).build(),
      uploads: skillUploads(input.files),
    }),
  ),
  ant_upload_file: variant(
    `Upload a file to the Files API so agents and messages can use it by ID. For a file on the user's computer, leave out content: the tool returns a one-time link to an upload page, which works for ${LINK_MINUTES} minutes. For text you wrote yourself, pass name and content.`,
    {
      name: z.string().optional().describe('File name, e.g. "report.csv". Needed with content.'),
      content: z.string().optional().describe("The file's full content, for something short you already have."),
      encoding,
      media_type: z.string().regex(/^[\w.+-]+\/[\w.+-]+$/).optional().describe('MIME type, e.g. "text/csv".'),
    },
    async (input) => {
      const upload = { subcommand: ["beta:files", "upload"] };
      if (input.content === undefined) return upload;
      if (!input.name) throw new Error("Pass name together with content.");
      const type = input.media_type ?? (input.encoding === "base64" ? undefined : "text/plain");
      return { ...upload, uploads: [toUpload({ name: input.name, content: input.content, encoding: input.encoding, type })] };
    },
  ),
  ant_download_file: variant(
    `Get a platform file's content. A short text file comes back in the reply. Anything else comes back as a link the user opens to download it, which works for ${LINK_MINUTES} minutes and lets whoever has it download that one file. Get file IDs from ant_list_files.`,
    { file_id: z.string().min(1).describe("File ID to download, e.g. file_01ABC") },
    async (input) => ({
      subcommand: ["beta:files", "download"],
      args: new Args().str("--file-id", input.file_id).build(),
    }),
  ),
  ant_create_memory: variant(
    "Write a new memory at a path inside a memory store. Agents attached to the store read it on their next session. Maximum 100 kB. The path must not exist yet: use ant_update_memory to change one.",
    {
      memory_store_id: z.string().min(1).describe("Memory store ID, e.g. memstore_01ABC"),
      path: z.string().min(1).describe('Path inside the store, starting with a slash, e.g. "/preferences/formatting.md".'),
      content: z.string().describe("The memory's full text. May be empty."),
    },
    async (input) => createMemoryPlan(input.memory_store_id, input.path, input.content),
  ),

  ant_create_vault_mcp_oauth_credential: secretVariant(
    "Add an OAuth credential for an MCP server to a vault. Set refresh_token to true, with token_endpoint, so Anthropic can renew it.",
    mcpOauthShape,
    mcpOauthPlan,
  ),
  ant_create_vault_bearer_credential: secretVariant(
    "Add a fixed bearer token for an MCP server to a vault. It is never renewed, so use the OAuth tool when the server issues tokens that expire.",
    bearerShape,
    bearerPlan,
  ),
  ant_create_vault_env_var_credential: secretVariant(
    "Add a secret an agent's sandbox sees as an environment variable. The sandbox gets a placeholder, and the real value is put in only on requests to allowed_hosts.",
    envVarShape,
    envVarPlan,
  ),
  ant_rotate_vault_credential: secretVariant(
    "Replace the secret inside an existing vault credential, or change its name or where it is injected. The old secret cannot be recovered. Set the flag for each secret that changes.",
    rotateShape,
    rotatePlan,
  ),
};
