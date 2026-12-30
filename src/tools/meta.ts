import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { Args } from "../args.js";
import { INSTALL_HINT, resolveAntBinary } from "../binary.js";
import { config } from "../config.js";
import { localOrganizations } from "../organizations.js";
import { registerReadTool, registerWriteTool } from "../register.js";

export function registerMetaTools(server: McpServer): void {
  registerReadTool(
    server,
    "ant_status_auth",
    "Report which identity the ant CLI will use for every other tool in this bundle: the active profile, the organization it belongs to, the base URL, and whether the credential has expired. Run this FIRST when any other tool returns an authentication or permission error, and whenever the user asks \"which account am I hitting\". Token fragments in the CLI's output are redacted before they are returned.",
    {},
    async () => {
      const binary = resolveAntBinary();
      if (!binary) {
        return {
          text: `The ant CLI was not found on this machine (searched PATH and the usual install locations). ${INSTALL_HINT}`,
        };
      }

      const sources: string[] = [];
      const [first, second] = localOrganizations() ?? [];
      if (first && second) {
        sources.push(
          `two organizations are set up. This report is about ${first.id} (${first.name}), which the local ant login belongs to. ` +
            `${second.id} (${second.name}) never uses that login: ${second.apiKey ? "its CLI tools use its own API key" : "it has no API key, so the CLI tools do not cover it"}. ant_test_connection checks both`,
        );
      }
      if (config.apiKey) sources.push("bundle config apiKey -> ANTHROPIC_API_KEY (highest precedence; shadows every profile)");
      else sources.push("bundle config apiKey is not set, so ant falls through to your local auth");

      if (config.apiKey && !config.workspaceId) {
        sources.push(
          "bundle config workspaceId is not set. That is fine for a key created inside a workspace. An organization-level key needs it: " +
            "if CLI tools answer \"not scoped to a workspace\", set Workspace ID in this bundle's settings (ant_list_workspaces shows the IDs)",
        );
      }
      if (config.baseUrl) {
        sources.push(
          `bundle config baseUrl -> ANTHROPIC_BASE_URL (${config.baseUrl}) — a non-default origin means Claude Platform on AWS, where most Admin API tools and all federation tools are unavailable`,
        );
      }
      if (config.workspaceId) sources.push(`bundle config workspaceId -> ANTHROPIC_WORKSPACE_ID (${config.workspaceId})`);
      if (config.organizationId) {
        const federating = Boolean(process.env.ANTHROPIC_IDENTITY_TOKEN || process.env.ANTHROPIC_IDENTITY_TOKEN_FILE);
        sources.push(
          federating
            ? `bundle config organizationId -> ANTHROPIC_ORGANIZATION_ID (${config.organizationId})`
            : `bundle config organizationId is set (${config.organizationId}) but NOT applied to ant: it only takes effect with workload identity federation. An API key is already bound to one organization, and an ant profile carries its own organization_id. COMPARE it against the "Organization" row below — if they differ, that mismatch is the cause of "Can't access this organization" errors, and the fix is in the notes at the end of this output.`,
        );
      }
      sources.push(
        config.adminApiKey
          ? "admin key configured (Admin API tools available: usage, cost, Claude Code analytics, rate limits, activity log, users, invites, workspaces, members, API keys, RBAC)"
          : "admin key NOT configured — every Admin API tool (ant_report_usage, ant_report_costs, ant_report_claude_code_analytics, ant_get_rate_limits, ant_list_activity_log, and the user, invite, workspace, workspace member, API key and RBAC tools) will return setup instructions instead of data",
      );
      sources.push(
        config.orgAdminProfile
          ? `org:admin profile configured ("${config.orgAdminProfile}") — federation and service-account tools available`
          : 'org:admin profile NOT configured — the service account and federation tools are unavailable. Those endpoints reject Admin API keys, so they need `ant auth login --profile admin --scope "org:admin"` and that profile name in this bundle\'s settings.',
      );

      const troubleshooting = [
        "",
        "If a tool reported an authentication or organization error, read the (active) rows above, then:",
        "- Token expired -> `ant auth login` (or `ant auth login --profile <name>` for a named profile).",
        '- "Can\'t access this organization" -> the active profile is bound to the wrong organization, or that',
        "  organization is not a Console organization. Check the Organization row above against the one you expect.",
        "  Point an existing profile at the right org:  ant profile set organization_id <uuid> --profile <name>",
        "  then re-run `ant auth login --profile <name>` — setting the ID alone does not rebind an issued token.",
        "  Keep one profile per organization rather than retargeting a working one.",
        "- Claude Enterprise (claude.ai) organizations are not usable with the ant CLI at all; no profile change",
        "  fixes that. A Console organization is required.",
        "- A set ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN silently overrides every profile. Unset it before",
        "  switching profiles.",
      ].join("\n");

      return {
        subcommand: ["auth", "status"],
        json: false,
        note: [`ant binary: ${binary}`, ...sources.map((line) => `- ${line}`), troubleshooting].join("\n"),
      };
    },
  );

  registerReadTool(
    server,
    "ant_list_models",
    "List the Claude models this account can call, with their IDs and display names. Use this to pick a valid model string for an agent definition, or to check whether a model the user named actually exists before writing it into a spec file.",
    {
      limit: z.number().int().min(1).max(1000).optional().describe("Results per page. Default 20."),
      before_id: z.string().optional().describe("Cursor: return the page immediately before this model ID."),
      after_id: z.string().optional().describe("Cursor: return the page immediately after this model ID."),
    },
    async (input) => ({
      subcommand: ["models", "list"],
      args: new Args()
        .num("--limit", input.limit)
        .str("--before-id", input.before_id)
        .str("--after-id", input.after_id)
        .build(),
    }),
  );

  registerReadTool(
    server,
    "ant_get_model",
    "Fetch one model's live capabilities: context window (max_input_tokens), output cap (max_tokens), display name, and capability flags. " +
      "Use this instead of answering a capability question from memory — \"does this model support effort/thinking/vision\", \"how big is its context window\" — because the answer changes as models ship. Accepts an alias or a dated ID.",
    { model_id: z.string().min(1).describe('Model identifier or alias, e.g. "claude-opus-5".') },
    async (input) => ({
      subcommand: ["models", "retrieve"],
      args: new Args().str("--model-id", input.model_id).build(),
    }),
  );

  registerReadTool(
    server,
    "ant_get_token_count",
    "Count how many input tokens a prompt would consume, without running inference or being billed for it. " +
      "This is the closest thing this bundle has to the Console Workbench: the Workbench itself is a web UI with no API surface, so there is nothing to wrap. Use this to size a prompt against a model's context window before committing to it, to compare prompt variants, and to sanity-check a system prompt's cost. " +
      "Never estimate tokens by character count or a third-party tokenizer — the count depends on the model's own tokenizer, which differs across model families.",
    {
      model: z.string().min(1).describe('Model whose tokenizer to count with, e.g. "claude-opus-5".'),
      text: z.string().min(1).describe("The user-message text to count."),
      system: z.string().optional().describe("Optional system prompt to include in the count."),
    },
    async (input) => ({
      subcommand: ["messages", "count-tokens"],
      args: new Args()
        .str("--model", input.model)
        .json("--message", { role: "user", content: input.text })
        .str("--system", input.system)
        .build(),
    }),
  );

  registerWriteTool(
    server,
    "ant_create_message",
    "Send a prompt to a Claude model through the Messages API and return its reply, with token usage. " +
      "This is the bundle's Workbench equivalent: use it to try a prompt or system prompt against a specific model, compare models or prompt variants side by side, or check how a prompt behaves before writing it into an agent definition. " +
      "It runs inference and is billed to the active credential's workspace, which is why it needs confirm: true; use ant_get_token_count first when you only need the size. " +
      "One request, one reply: no streaming, no tools, no images. For anything long-running or tool-using, create a session instead.",
    {
      model: z.string().min(1).describe('Model ID, e.g. "claude-opus-5". Check ant_list_models if unsure.'),
      messages: z
        .array(
          z.object({
            role: z.enum(["user", "assistant"]),
            content: z.string().min(1).describe("Message text."),
          }),
        )
        .min(1)
        .max(100)
        .describe("The conversation so far, oldest first. Usually a single user message."),
      system: z.string().optional().describe("Optional system prompt."),
      max_tokens: z
        .number()
        .int()
        .min(1)
        .max(16000)
        .optional()
        .describe("Cap on output tokens. Default 1024. Kept low on purpose: this is for trying prompts, not bulk generation."),
      stop_sequences: z.array(z.string().min(1)).max(8).optional().describe("Optional strings that end the reply early."),
    },
    async (input) => {
      const args = new Args().str("--model", input.model).num("--max-tokens", input.max_tokens ?? 1024);
      for (const message of input.messages) args.json("--message", message);
      args.str("--system", input.system).list("--stop-sequence", input.stop_sequences);
      return { subcommand: ["messages", "create"], args: args.build() };
    },
  );
}
