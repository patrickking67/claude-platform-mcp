/** The runtime the Worker installs: HTTPS requests, one-time links, and approval dialogs without a session. */

import { askStateless } from "../approval.js";
import { AntError, type RunOptions, type RunResult, type Runtime } from "../runtime.js";
import { guidance } from "./guidance.js";
import { downloadFile, runHttp } from "./http.js";
import { LINK_MINUTES, type Ticket } from "./links.js";
import { connectedOrganizations, inOrganization, workerScope } from "./scope.js";
import { VARIANTS } from "./variants.js";

const RECONNECT = "the user disconnects this connector, connects it again, and";

/** Links are stored, so a key that does not work cannot make one. It also tells the user before they type anything. */
function checkKey(workspaceId?: string): Promise<RunResult> {
  return runHttp({ subcommand: ["models", "list"], args: ["--limit", "1"], ...(workspaceId ? { workspaceId } : {}) });
}

async function link(ticket: Ticket, purpose: string): Promise<RunResult> {
  const url = await workerScope().issueLink(ticket);
  return {
    ok: true,
    text: `${purpose}\n\n${url}\n\nThe link works for ${LINK_MINUTES} minutes. Give it to the user as it is; do not open it yourself.`,
    commandLine: "",
  };
}

async function run(options: RunOptions): Promise<RunResult> {
  const { connection } = workerScope();
  const name = options.subcommand.join(" ");
  const workspace = options.workspaceId ? { workspaceId: options.workspaceId } : {};
  if (options.secrets?.length || (name === "beta:files upload" && !options.uploads)) {
    const key = await checkKey(options.workspaceId);
    if (!key.ok) return key;
  }

  if (options.secrets?.length) {
    return link(
      {
        kind: "secrets",
        title: name.endsWith("update") ? "Replace a stored secret" : "Add a secret to a vault",
        subcommand: options.subcommand,
        args: options.args ?? [],
        fields: options.secrets,
        connection,
        ...workspace,
      },
      `Nothing has changed yet. The user finishes this by entering ${options.secrets.map((field) => field.label.toLowerCase()).join(", ")} here:`,
    );
  }
  if (name === "beta:files upload" && !options.uploads) {
    return link({ kind: "upload", connection, ...workspace }, "Nothing is uploaded yet. The user picks the file here, and the page shows its file ID:");
  }
  if (name === "beta:files download") {
    const file = await downloadFile(options);
    if (!("tooBig" in file)) return file;
    return link({ kind: "download", fileId: file.tooBig, connection, ...workspace }, "The user can download the file here:");
  }
  return runHttp(options);
}

export const remoteRuntime: Runtime = {
  kind: "remote",
  run,
  organizations: () => {
    const all = connectedOrganizations(workerScope().connection);
    return (
      all && {
        all,
        withKey: (kind) => all.filter((organization) => (kind === "api" ? organization.apiKey : organization.adminApiKey)).map(({ id, name }) => ({ id, name })),
        enter: inOrganization,
      }
    );
  },
  orgAdminToken: () => {
    throw new AntError("Service account and federation endpoints need an org:admin sign-in, which this hosted server does not have.");
  },
  invalidateOrgAdminToken: () => {},
  text: {
    adminKeyMissing:
      "This tool needs an Admin API key, and this connection has none.\n\n" +
      "To add one: disconnect this connector, connect it again, and fill in the Admin API key on the sign-in page. " +
      "Admin keys are created in the Claude Console under Organization settings and start with sk-ant-admin. " +
      "Individual accounts do not have them. Never paste a key into the conversation.",
    openWriteTier: `${RECONNECT} allows changes on the sign-in page.`,
    openDestructiveTier: `${RECONNECT} allows permanent changes on the sign-in page.`,
    workspaceField:
      "Workspace to run this call in, e.g. wrkspc_01ABC. Defaults to the workspace given when connecting. Needed with an organization-level key.",
    dialogUnavailable: "",
  },
  variants: VARIANTS,
  get guidance() {
    return guidance(Boolean(workerScope().connection.organizations));
  },
  dialog: (request) => askStateless(request, workerScope().connection.stateKey),
  audit(name, kind, outcome) {
    const { user, organization } = workerScope().connection;
    // Who changed what matters when one server holds the keys. JSON leaves out what is undefined.
    console.log(JSON.stringify({ event: "write", tool: name, kind, outcome, user, organization }));
  },
};
