/**
 * Rewrite manifest.json's `tools` array from what the server actually registers.
 *
 * The manifest has to list every tool, and the repo's own checklist says to add
 * an entry by hand for each one. At 130+ tools that hand-maintained list drifts
 * from the code silently, and a manifest that disagrees with the server is worse
 * than none — it is what the host shows the user before anything runs.
 *
 * So this asks the built server over stdio and writes down the answer. Run it
 * after adding or removing a tool; `npm run validate` runs it automatically.
 *
 * Only the `tools` array is touched. Everything else in the manifest is authored
 * by hand and left exactly as it is.
 *
 * With `--check` nothing is written: it exits 1 if manifest.json or the README
 * table disagrees with the built server. `npm run check` and CI use that mode.
 */

import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const checkOnly = process.argv.includes("--check");
const stale = [];

/** Write `next` to `path`, or in --check mode just record whether it differs. */
async function emit(path, current, next, label) {
  if (checkOnly) {
    if (current !== next) stale.push(label);
    return;
  }
  await writeFile(path, next);
}
const manifestPath = join(root, "manifest.json");
const entry = join(root, "server", "index.js");

/** First sentence of a tool description, for the manifest's one-line summary. */
function summarize(description) {
  const firstSentence = /^(.*?[.!?])(\s|$)/.exec(description.trim());
  let text = (firstSentence?.[1] ?? description.trim()).replace(/\s+/g, " ");
  if (text.length > 300) text = `${text.slice(0, 297).trimEnd()}...`;
  return text;
}

let serverVersion = "";
const tools = await new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [entry], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      // Deliberately no credentials: listing tools must not depend on auth.
      ANT_MCPB_API_KEY: "",
      ANT_MCPB_ADMIN_API_KEY: "",
      // `ant_run_command` registers only when enabled, but the manifest documents the
      // whole surface a user could turn on, so enumerate with it present.
      ANT_MCPB_ALLOW_RAW_COMMAND: "true",
    },
  });

  let buffer = "";
  const timer = setTimeout(() => {
    child.kill("SIGKILL");
    reject(new Error("timed out waiting for tools/list"));
  }, 30_000);

  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let index;
    while ((index = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.id === 1) serverVersion = message.result?.serverInfo?.version ?? "";
      if (message.id === 2 && message.result?.tools) {
        clearTimeout(timer);
        child.kill("SIGTERM");
        resolve(message.result.tools);
      }
    }
  });

  child.on("error", reject);

  const send = (payload) => child.stdin.write(`${JSON.stringify(payload)}\n`);
  send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "sync-manifest", version: "0" },
    },
  });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
});

const manifestText = await readFile(manifestPath, "utf8");
const manifest = JSON.parse(manifestText);

// The version lives in three places (package.json, manifest.json, the server's
// own handshake) and nothing else ties them together. A host shows the manifest
// one and compares it to decide whether a bundle is an update.
{
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  if (pkg.version !== manifest.version || pkg.version !== serverVersion) {
    console.error(
      `version mismatch: package.json ${pkg.version}, manifest.json ${manifest.version}, server ${serverVersion || "(none reported)"}. ` +
        "Set all three (src/server.ts holds the server's) and rebuild.",
    );
    process.exit(1);
  }
}

// Registration order is meaningful (resource group by resource group), so keep it
// rather than sorting alphabetically.
manifest.tools = tools.map((tool) => ({
  name: tool.name,
  description: summarize(tool.description ?? ""),
}));

await emit(manifestPath, manifestText, `${JSON.stringify(manifest, null, 2)}\n`, "manifest.json tools array");
if (!checkOnly) console.log(`manifest.json: ${manifest.tools.length} tools written`);

// ── README table ─────────────────────────────────────────────────────────────
// Same reasoning as the manifest: a hand-maintained table of this size drifts,
// and a table that disagrees with the server is worse than no table.

const readmePath = join(root, "README.md");
const BEGIN = "<!-- TOOLS:BEGIN";
const END = "<!-- TOOLS:END -->";

const readme = await readFile(readmePath, "utf8");
const beginIndex = readme.indexOf(BEGIN);
const endIndex = readme.indexOf(END);

if (beginIndex === -1 || endIndex === -1) {
  console.error(`README.md is missing the ${BEGIN} / ${END} markers; table not updated.`);
  process.exit(1);
}

const beginLineEnd = readme.indexOf("\n", beginIndex);
const writeCount = tools.filter((tool) => tool.annotations?.readOnlyHint !== true).length;

const rows = tools.map((tool) => {
  const kind = tool.annotations?.readOnlyHint === true ? "read" : "write";
  const summary = summarize(tool.description ?? "").replace(/\|/g, "\\|");
  return `| \`${tool.name}\` | ${kind} | ${summary} |`;
});

const table = [
  "",
  `${tools.length} tools with every feature enabled (${tools.length - 1} without the \`ant_run_command\` escape hatch).`,
  `${tools.length - writeCount} read, ${writeCount} write. Read tools are safe to call freely; every write tool requires \`confirm: true\`.`,
  "",
  "Tools whose description says an Admin API key or an org:admin profile is required return setup",
  "instructions instead of data until that credential is configured.",
  "",
  "| Tool | Kind | What it does |",
  "|---|---|---|",
  ...rows,
  "",
].join("\n");

await emit(readmePath, readme, readme.slice(0, beginLineEnd + 1) + table + readme.slice(endIndex), "README.md tool table");
if (!checkOnly) console.log(`README.md: ${rows.length} tool rows written`);

if (checkOnly) {
  if (stale.length > 0) {
    console.error(`Out of date with the built server: ${stale.join(", ")}. Run \`npm run sync-manifest\` and commit the result.`);
    process.exit(1);
  }
  console.log(`sync check ok: manifest.json and README.md match the ${tools.length} registered tools`);
}
