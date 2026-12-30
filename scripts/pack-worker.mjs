/**
 * Build the Worker and write it as one JSON file: the upload metadata and every
 * module. For deploying where Wrangler cannot sign in, through a tool that can
 * call the Cloudflare API. `npm run worker:deploy` is the normal way.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { unstable_readConfig } from "wrangler";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const out = join(root, "dist", "worker");
await rm(out, { recursive: true, force: true });
const built = spawnSync(join(root, "node_modules", ".bin", "wrangler"), ["deploy", "--dry-run", "--outdir", out], {
  cwd: root,
  stdio: ["ignore", "ignore", "inherit"],
});
if (built.status !== 0) process.exit(built.status ?? 1);

const config = unstable_readConfig({ config: join(root, "wrangler.jsonc") });
const TYPES = { js: "application/javascript+module", md: "text/plain", html: "text/plain" };
const modules = [];
for (const name of (await readdir(out)).sort()) {
  const type = TYPES[name.split(".").at(-1)];
  if (!type || name === "README.md") continue;
  const content = await readFile(join(out, name), "utf8");
  modules.push({ name, type, content: content.replace(/\n\/\/# sourceMappingURL=.*\s*$/, "\n") });
}

const metadata = {
  main_module: "index.js",
  compatibility_date: config.compatibility_date,
  compatibility_flags: config.compatibility_flags,
  bindings: [
    ...Object.entries(config.vars).map(([name, text]) => ({ type: "plain_text", name, text })),
    ...config.kv_namespaces.map(({ binding, id }) => ({ type: "kv_namespace", name: binding, namespace_id: id })),
    ...config.ratelimits.map(({ name, namespace_id, simple }) => ({ type: "ratelimit", name, namespace_id, simple })),
  ],
  observability: config.observability,
};

const packed = JSON.stringify({ name: config.name, metadata, modules });
const file = join(root, "dist", "worker.json");
await writeFile(file, packed);
console.log(`${file}\n${packed.length} characters\nsha256 ${createHash("sha256").update(packed).digest("hex")}`);
