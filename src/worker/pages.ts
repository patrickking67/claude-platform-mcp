/** The few HTML pages this Worker serves. Everything dynamic goes through `html`, which escapes it. */

import { randomToken } from "./links.js";

class Safe {
  constructor(readonly text: string) {}
}

function escape(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

type Value = string | Safe | readonly Safe[] | false | undefined;

/** Template tag: values are escaped unless they came from `html` themselves. */
export function html(strings: TemplateStringsArray, ...values: Value[]): Safe {
  let out = strings[0] ?? "";
  values.forEach((value, index) => {
    if (value instanceof Safe) out += value.text;
    else if (Array.isArray(value)) out += value.map((part: Safe) => part.text).join("");
    else if (typeof value === "string") out += escape(value);
    out += strings[index + 1] ?? "";
  });
  return new Safe(out);
}

const STYLE = `
:root{color-scheme:light dark;--bg:#faf9f5;--card:#fff;--ink:#1f1e1d;--soft:#5e5d59;--line:#d9d7cc;--accent:#b8532f;--on:#fff;--bad:#a32020}
@media(prefers-color-scheme:dark){:root{--bg:#1c1b1a;--card:#262624;--ink:#f0eee6;--soft:#b0aea5;--line:#45443f;--accent:#e08a69;--on:#1c1b1a;--bad:#f0938f}}
*{box-sizing:border-box}
body{margin:0;padding:24px 16px;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,sans-serif}
main{max-width:480px;margin:4vh auto;padding:28px;background:var(--card);border:1px solid var(--line);border-radius:12px}
h1{margin:0 0 12px;font-size:22px;line-height:1.3;text-wrap:balance}
p{margin:0 0 14px}
.soft{color:var(--soft);font-size:14px}
label{display:block;margin:18px 0 6px;font-weight:600}
label span{font-weight:400;color:var(--soft)}
input[type=text],input[type=password],textarea{width:100%;padding:10px 12px;font:15px ui-monospace,monospace;color:inherit;background:var(--bg);border:1px solid var(--line);border-radius:8px}
textarea{min-height:64px;resize:vertical;-webkit-text-security:disc}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
fieldset{margin:22px 0 0;padding:0;border:0}
legend{padding:0;font-weight:600}
.tick{display:flex;gap:10px;align-items:flex-start;margin:10px 0 0;font-weight:400}
.tick span{color:inherit}
.tick input{margin:5px 0 0;flex:none}
.note{margin:0 0 14px;padding:10px 12px;border:1px solid var(--line);border-radius:8px}
.error{color:var(--bad);border-color:currentColor}
.row{display:flex;gap:10px;margin-top:24px;flex-wrap:wrap}
button{padding:10px 18px;font:600 15px system-ui,sans-serif;border-radius:8px;border:1px solid var(--line);background:none;color:inherit;cursor:pointer}
button.main{background:var(--accent);border-color:var(--accent);color:var(--on)}
button:disabled{opacity:.6;cursor:default}
dt{color:var(--soft);font-size:14px}
dd{margin:0 0 8px;overflow-wrap:anywhere}
dd:last-child{margin:0}
code,pre{font:14px ui-monospace,monospace;overflow-wrap:anywhere;white-space:pre-wrap}
`;

export interface PageOptions {
  title: string;
  body: Safe;
  status?: number;
  /** Inline script. Runs under a nonce; must not contain anything dynamic. */
  script?: string;
  /** Origins a form on this page may end up at, besides this Worker. Browsers apply this to redirects too. */
  formTargets?: readonly string[];
  headers?: Headers;
}

export function page(options: PageOptions): Response {
  const nonce = randomToken();
  const headers = new Headers(options.headers);
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("cache-control", "no-store");
  headers.set("referrer-policy", "no-referrer");
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-frame-options", "DENY");
  headers.set("strict-transport-security", "max-age=31536000");
  headers.set(
    "content-security-policy",
    [
      "default-src 'none'",
      `style-src 'nonce-${nonce}'`,
      options.script ? `script-src 'nonce-${nonce}'` : "",
      options.script ? "connect-src 'self'" : "",
      `form-action ${["'self'", ...(options.formTargets ?? [])].join(" ")}`,
      "frame-ancestors 'none'",
      "base-uri 'none'",
    ]
      .filter(Boolean)
      .join("; "),
  );
  const document = html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${options.title}</title>
<style nonce="${nonce}">${new Safe(STYLE)}</style>
</head>
<body>
<main>${options.body}</main>
${options.script ? html`<script nonce="${nonce}">${new Safe(options.script)}</script>` : undefined}
</body>
</html>`;
  return new Response(document.text, { status: options.status ?? 200, headers });
}

export function message(title: string, text: string, status = 200): Response {
  return page({ title, status, body: html`<h1>${title}</h1><p>${text}</p>` });
}

export interface ConsentDetails {
  clientName: string;
  clientDomain?: string;
  redirectHost: string;
  redirectIsLoopback: boolean;
}

/** Who is asking and where the access goes. The same on both consent pages. */
function clientFacts(details: ConsentDetails): Safe {
  return html`<p class="soft">Access goes to <strong>${details.redirectHost}</strong>. ${
    details.clientDomain
      ? html`This app is published by <strong>${details.clientDomain}</strong>.`
      : "The app gave its own name, which nobody has checked."
  }</p>
${
  details.redirectIsLoopback &&
  html`<p class="note"><strong>This connects an app on your computer.</strong> Continue only if you just started connecting from it.</p>`
}`;
}

function tierBoxes(previous: { write: boolean; destructive: boolean }): Safe {
  return html`<fieldset>
<legend>What it may do</legend>
<label class="tick"><input type="checkbox" checked disabled> <span>Read everything the keys can see</span></label>
<label class="tick"><input type="checkbox" name="scope" value="write" ${previous.write && new Safe("checked")}> <span>Create and change things, and run agents and prompts, which costs money</span></label>
<label class="tick"><input type="checkbox" name="scope" value="destructive" ${previous.destructive && new Safe("checked")}> <span>Make permanent changes: archive, delete, remove people, turn off API keys</span></label>
</fieldset>`;
}

const CONSENT_BUTTONS = html`<div class="row"><button class="main" name="decision" value="approve">Connect</button><button name="decision" value="deny" formnovalidate>Cancel</button></div>`;

/** Consent where this Worker holds the keys. Nothing to type: choose the organizations and what is allowed. */
export function organizationsPage(options: {
  details: ConsentDetails;
  handle: string;
  formTarget: string;
  user: string;
  organizations: readonly { id: string; name: string; apiKey: string; adminApiKey: string }[];
  error?: string;
  headers?: Headers;
}): Response {
  const { details } = options;
  return page({
    title: "Connect the Claude Platform",
    status: options.error ? 400 : 200,
    headers: options.headers,
    formTargets: [options.formTarget],
    body: html`<h1>Connect ${details.clientName} to the Claude Platform</h1>
<p>You are signed in as <strong>${options.user}</strong>. There is no key to enter.</p>
${clientFacts(details)}
${options.error && html`<p class="note error" role="alert">${options.error}</p>`}
<form method="post">
<input type="hidden" name="handle" value="${options.handle}">
<fieldset>
<legend>Organizations</legend>
${options.organizations.map(
  ({ id, name, apiKey, adminApiKey }) => html`<label class="tick"><input type="checkbox" name="organization" value="${id}" checked> <span>${name}${
    !apiKey && !adminApiKey && html` <span class="soft">(no key yet; it starts working when one is added)</span>`
  }</span></label>`,
)}
</fieldset>
${tierBoxes({ write: true, destructive: false })}
${CONSENT_BUTTONS}
</form>`,
  });
}

export interface ConsentErrors {
  apiKey?: string;
  adminApiKey?: string;
}

export function consentPage(options: {
  details: ConsentDetails;
  handle: string;
  formTarget: string;
  errors?: ConsentErrors;
  /** What was ticked and typed before, except the keys, which are never sent back. */
  previous?: { workspaceId: string; write: boolean; destructive: boolean };
  headers?: Headers;
}): Response {
  const { details, errors = {} } = options;
  const previous = options.previous ?? { workspaceId: "", write: true, destructive: false };
  const failed = Boolean(errors.apiKey || errors.adminApiKey);
  return page({
    title: "Connect the Claude Platform",
    status: failed ? 400 : 200,
    headers: options.headers,
    formTargets: [options.formTarget],
    body: html`<h1>Connect ${details.clientName} to the Claude Platform</h1>
<p>${details.clientName} will be able to use the Claude Platform with the keys you enter here.</p>
${clientFacts(details)}
${failed && html`<p class="note error" role="alert">Nothing was connected. Fix the problem below, then enter your keys again.</p>`}
<form method="post">
<input type="hidden" name="handle" value="${options.handle}">
<label for="api_key">Claude API key</label>
<input id="api_key" name="api_key" type="password" autocomplete="off" spellcheck="false" placeholder="sk-ant-api03-...">
${errors.apiKey && html`<p class="soft error">${errors.apiKey}</p>`}
<p class="soft">For agents, sessions, vaults, files, skills and models.</p>
<label for="admin_api_key">Admin API key</label>
<input id="admin_api_key" name="admin_api_key" type="password" autocomplete="off" spellcheck="false" placeholder="sk-ant-admin01-...">
${errors.adminApiKey && html`<p class="soft error">${errors.adminApiKey}</p>`}
<p class="soft">For usage, cost, members, workspaces and API keys. Enter at least one of the two keys.</p>
<label for="workspace_id">Workspace ID <span>(only for an organization-level key)</span></label>
<input id="workspace_id" name="workspace_id" type="text" autocomplete="off" spellcheck="false" placeholder="wrkspc_..." value="${previous.workspaceId}">
${tierBoxes(previous)}
${CONSENT_BUTTONS}
</form>
<p class="soft row">Your keys are stored encrypted, in a form only this connection can open, and are sent only to api.anthropic.com.</p>`,
  });
}

/** A link opens the vault or workspace of whoever asked for it, which need not be the person holding it. */
const OWN_REQUEST = html`<p class="note"><strong>Continue only if you just asked for this in your own conversation.</strong> If someone sent you this link, close the page: what you enter would go to their account.</p>`;

const OWN_REQUEST_DOWNLOAD = html`<p class="note"><strong>Continue only if you just asked for this file in your own conversation.</strong> If someone sent you this link, the file is theirs and may not be safe to open.</p>`;

/** Served for every link. The script moves the token out of the address and into a form post. */
export function linkPage(): Response {
  return page({
    title: "Claude Platform",
    body: html`<h1>Opening your link</h1>
<p id="state">One moment.</p>
<noscript><p>This page needs JavaScript.</p></noscript>
<form id="open" method="post" action="/link"><input type="hidden" name="token"></form>`,
    script: `
const token = location.hash.slice(1);
const form = document.getElementById("open");
if (token) { history.replaceState(null, "", "/link"); form.elements.token.value = token; form.submit(); }
else document.getElementById("state").textContent = "This link is incomplete. Ask for a new one in your conversation.";`,
  });
}

/** One fact per element, so a value cannot pass for another line. */
export type Fact = readonly [label: string, value: string];

function factList(facts: readonly Fact[]): Safe {
  return html`<dl class="note">${facts.map(([label, value]) => html`<dt>${label}</dt><dd>${value}</dd>`)}</dl>`;
}

export function secretsPage(options: {
  token: string;
  title: string;
  target: readonly Fact[];
  fields: readonly { label: string }[];
  error?: string;
}): Response {
  return page({
    title: options.title,
    status: options.error ? 400 : 200,
    body: html`<h1>${options.title}</h1>
<p>What you type goes straight to a Claude Platform vault. It does not appear in the conversation.</p>
${OWN_REQUEST}
<p>Check that every address below is the one you expect. That is where your secret will be used.</p>
${factList(options.target)}
${options.error && html`<pre class="note error" role="alert">${options.error}</pre>`}
<form method="post" action="/link">
<input type="hidden" name="token" value="${options.token}">
<input type="hidden" name="step" value="save">
${options.fields.map(
  (field, index) => html`<label for="s${String(index)}">${field.label}</label>
<textarea id="s${String(index)}" name="s${String(index)}" required autocomplete="off" spellcheck="false"></textarea>`,
)}
<div class="row"><button class="main">Save</button></div>
</form>`,
  });
}

export function downloadPage(token: string, name: string, organization?: string): Response {
  return page({
    title: "Download a file",
    body: html`<h1>Download a file from the Claude Platform</h1>
${OWN_REQUEST_DOWNLOAD}
${factList([...(organization ? [["Organization", organization] as const] : []), ["File", name]])}
<form method="post" action="/link">
<input type="hidden" name="token" value="${token}">
<input type="hidden" name="step" value="save">
<div class="row"><button class="main">Download</button></div>
</form>`,
  });
}

export function uploadPage(token: string, organization?: string): Response {
  return page({
    title: "Upload a file",
    body: html`<h1>Upload a file to the Claude Platform</h1>
<p>Everyone who uses the workspace's API keys can use the file.</p>
${OWN_REQUEST}
${organization && factList([["Organization", organization]])}
<form id="upload" data-token="${token}">
<label for="file">File</label>
<input id="file" name="file" type="file" required>
<div class="row"><button class="main">Upload</button></div>
</form>
<pre id="result" role="status"></pre>`,
    script: `
const form = document.getElementById("upload"), result = document.getElementById("result"), button = form.querySelector("button");
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  button.disabled = true;
  result.textContent = "Uploading.";
  try {
    const response = await fetch("/link/upload", { method: "POST", headers: { "x-link-token": form.dataset.token }, body: new FormData(form) });
    result.textContent = await response.text();
    if (response.ok) return;
  } catch { result.textContent = "The upload did not finish. Check your connection and try again."; }
  button.disabled = false;
});`,
  });
}
