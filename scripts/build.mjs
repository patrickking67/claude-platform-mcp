import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outfile = join(root, "server", "index.js");

await rm(join(root, "server"), { recursive: true, force: true });
await mkdir(join(root, "server"), { recursive: true });

await build({
  entryPoints: [join(root, "src", "index.ts")],
  outfile,
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  // The MCP Apps view (one HTML file) and the bundled SKILL.md files, inlined as strings.
  loader: { ".html": "text", ".md": "text" },
  sourcemap: false,
  minify: false,
  legalComments: "none",
  // ESM output plus CommonJS dependencies: give the bundle the CJS interop
  // globals those dependencies expect at runtime.
  banner: {
    js: [
      "import { createRequire as __createRequire } from 'node:module';",
      "import { fileURLToPath as __fileURLToPath } from 'node:url';",
      "import { dirname as __dirname_of } from 'node:path';",
      "const require = __createRequire(import.meta.url);",
      "const __filename = __fileURLToPath(import.meta.url);",
      "const __dirname = __dirname_of(__filename);",
    ].join("\n"),
  },
});

console.log(`built ${outfile}`);
