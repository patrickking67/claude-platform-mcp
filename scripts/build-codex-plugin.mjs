#!/usr/bin/env node
// Builds the Codex / ChatGPT desktop plugin from this repository's .mcpb.
//
// The plugin is the same server the .mcpb ships, wrapped in the DivergeIT desktop
// plugin layout (the codex-desktop-plugins marketplace format):
//
//   <name>/
//     plugin.json                 Agent Plugins manifest with the com.openai interface block
//     .codex-plugin/plugin.json   Codex manifest (skills + mcp.codex.json)
//     .claude-plugin/plugin.json  Claude Code manifest (skills + .mcp.json)
//     mcp.json / mcp.codex.json / .mcp.json
//     launcher.mjs                maps saved settings to the manifest's environment, then imports the server
//     configure.py                interactive settings helper; never prints credentials
//     settings.schema.json / settings.example.json
//     runtime/                    the unpacked .mcpb: manifest, dist, production node_modules
//     skills/<name>/SKILL.md         the repository's skills/ folder (the same files the server serves)
//     assets/icon.png, README.md
//
// and zips it to dist/<name>-codex-plugin-<version>.zip (unzip it to get the folder). Nothing is downloaded and
// no credential is read: settings stay outside the package.
//
// Usage: npm run pack && node scripts/build-codex-plugin.mjs [path/to/bundle.mcpb ...]

import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, cpSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const TEMPLATE = join(ROOT, 'packaging', 'codex');
const bundles = process.argv.slice(2).length
  ? process.argv.slice(2)
  : readdirSync(join(ROOT, 'dist')).filter((f) => f.endsWith('.mcpb')).map((f) => join('dist', f));
if (bundles.length === 0) {
  console.error('No .mcpb found in dist/. Run npm run pack first.');
  process.exit(1);
}

const PLATFORM_ENV = ['DIVERGEIT_MCP_CONFIG_DIR', 'XDG_CONFIG_HOME', 'APPDATA', 'LOCALAPPDATA', 'HOME', 'USERPROFILE',
  'PATH', 'ComSpec', 'ProgramFiles', 'ProgramFiles(x86)', 'NODE_EXTRA_CA_CERTS'];
const json = (v) => JSON.stringify(v, null, 2) + '\n';
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

for (const bundle of bundles) {
  // Staged on local temp disk, then zipped into dist/: synced and mounted
  // repository folders do not always handle a large unzip cleanly.
  const stage = join(tmpdir(), `codex-plugin-${process.pid}`);
  const manifest = JSON.parse(execFileSync('unzip', ['-p', join(ROOT, bundle), 'manifest.json'], { encoding: 'utf8' }));
  // Plugin name: package.json mcpServer.pluginName, else the bundle name. Claude Code
  // refuses third-party plugin names that start with "claude-" or "anthropic-", so a
  // bundle named that way sets pluginName. Saved settings stay keyed on the bundle name.
  const name = pkg.mcpServer?.pluginName ?? manifest.name;
  const display = manifest.display_name ?? name;
  const out = join(stage, name);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, '.codex-plugin'), { recursive: true });
  mkdirSync(join(out, '.claude-plugin'), { recursive: true });
  mkdirSync(join(out, 'assets'), { recursive: true });
  // Unzipped straight into place: a recursive copy trips on some synced and
  // mounted filesystems, and unzip keeps the bundle's own file modes.
  execFileSync('unzip', ['-q', join(ROOT, bundle), '-d', join(out, 'runtime')]);

  const tools = manifest.tools ?? [];
  const writes = existsSync(join(ROOT, 'mutations.json')) || tools.some((t) => /_(create|update|delete|run|set)_/.test(t.name));
  const description = manifest.description ?? `${display} tools`;
  const iface = {
    displayName: display,
    // First clause, cut at a word boundary: the directory shows at most about 80 characters.
    shortDescription: ((c) => (c.length <= 80 ? c : c.slice(0, 81).replace(/\s+\S*$/, '')))((manifest.description ?? display).split(/[.;:]/)[0].trim()),
    // Same wording as the .mcpb: the long description is written once, in the manifest.
    longDescription: manifest.long_description ?? description,
    developerName: manifest.author?.name ?? 'DivergeIT',
    category: 'IT & Security',
    capabilities: writes ? ['Read', 'Write'] : ['Read'],
    defaultPrompt: [`Check the ${display} connection, then help me find what needs attention.`],
    logo: './assets/icon.png',
  };
  const author = { name: manifest.author?.name ?? 'DivergeIT' };
  writeFileSync(join(out, 'plugin.json'), json({
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    name, version: manifest.version, description, author, ...(manifest.license ? { license: manifest.license } : {}),
    extensions: { 'com.openai': { interface: iface } },
  }));
  writeFileSync(join(out, '.codex-plugin', 'plugin.json'), json({
    name, version: manifest.version, description, author, ...(manifest.license ? { license: manifest.license } : {}), skills: './skills/', mcpServers: './mcp.codex.json', interface: iface,
  }));
  writeFileSync(join(out, '.claude-plugin', 'plugin.json'), json({
    name, version: manifest.version, description, author, ...(manifest.license ? { license: manifest.license } : {}), skills: './skills/', mcpServers: './.mcp.json',
  }));
  writeFileSync(join(out, 'mcp.json'), json({
    $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
    mcpServers: { [name]: { type: 'stdio', command: 'node', args: ['${PLUGIN_ROOT}/launcher.mjs'], cwd: '${PLUGIN_ROOT}' } },
  }));
  const envVars = [...Object.keys(manifest.server?.mcp_config?.env ?? {}), ...PLATFORM_ENV];
  writeFileSync(join(out, 'mcp.codex.json'), json({
    mcpServers: { [name]: { command: 'node', args: ['./launcher.mjs'], cwd: '.', env_vars: envVars, startup_timeout_sec: 30, tool_timeout_sec: 300 } },
  }));
  writeFileSync(join(out, '.mcp.json'), json({ mcpServers: { [name]: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/launcher.mjs'] } } }));

  const fields = manifest.user_config ?? {};
  const properties = {};
  const example = {};
  for (const [key, f] of Object.entries(fields)) {
    properties[key] = { type: f.type === 'directory' || f.type === 'file' ? 'string' : f.type, title: f.title ?? key, description: f.description ?? '' };
    if (f.default !== undefined && !f.sensitive) properties[key].default = f.default;
    example[key] = f.sensitive ? '' : f.default ?? (f.type === 'boolean' ? false : '');
  }
  writeFileSync(join(out, 'settings.schema.json'), json({ type: 'object', additionalProperties: false, properties }));
  writeFileSync(join(out, 'settings.example.json'), json(example));

  if (existsSync(join(ROOT, 'LICENSE'))) writeFileSync(join(out, 'LICENSE'), readFileSync(join(ROOT, 'LICENSE')));
  for (const f of ['launcher.mjs', 'configure.py']) writeFileSync(join(out, f), readFileSync(join(TEMPLATE, f)));
  const icon = ['icon.png', 'assets/icon.png'].map((p) => join(ROOT, p)).find(existsSync);
  if (icon) writeFileSync(join(out, 'assets', 'icon.png'), readFileSync(icon));

  const repoSkills = join(ROOT, 'skills');
  if (existsSync(repoSkills)) {
    cpSync(repoSkills, join(out, 'skills'), { recursive: true });
  } else {
    mkdirSync(join(out, 'skills', `${name}-workflow`), { recursive: true });
    writeFileSync(join(out, 'skills', `${name}-workflow`, 'SKILL.md'), `---
name: ${name}-workflow
description: >-
  Use the ${display} tools to inspect state, find records, troubleshoot, and carry
  out explicitly requested administration in the selected account.
---

Start with the diagnostics: the \`*_status_server\` and \`*_test_connection\` tools say
whether the server is configured and the credential works. Resolve the client
(organization, tenant or company) from the request before any scoped call, pass it
explicitly, and never guess between similar names.

Tool names are \`<prefix>_<verb>_<noun>\`. The verb tells you the kind: list, get,
search, find, report, test, status, plan, preview and view only read; everything
else writes. Writes are off unless the operator set the mode to write, and every
write needs \`confirm: true\`. Do not change settings to get past a refusal; report
the refusal and the setting it names.

Describe exactly what a write will change before calling it, get the user's
explicit go-ahead for production changes, and read the result back afterwards.
Keep credentials and secret fields out of the conversation.
`);
  }

  const rows = Object.entries(manifest.server?.mcp_config?.env ?? {})
    .map(([v, t]) => { const k = /\$\{user_config\.([^}]+)\}/.exec(t)?.[1]; return k ? `| \`${k}\` | \`${v}\` | ${fields[k]?.sensitive ? 'Secret' : fields[k]?.type ?? 'string'} |` : null; })
    .filter(Boolean).join('\n');
  writeFileSync(join(out, 'README.md'), `# ${display} ${manifest.version}

Codex / ChatGPT desktop plugin for the ${display} MCP server: the same server, tools
(${tools.length}), settings and write gates as \`${manifest.name}-${manifest.version}.mcpb\`. Needs Node.js 20
or newer on the host. Runtime dependencies are bundled; nothing is downloaded at start.

## Install

Codex: add this folder (or the zip) to your local plugin marketplace and install
\`${name}\`. Claude Code can load the same folder through \`.claude-plugin/plugin.json\`.

## Settings

Run \`python3 configure.py\` here (Windows: \`python configure.py\`). It asks for the same
fields as the .mcpb, hides secrets while typing, and saves them outside the plugin at
\`~/.config/divergeit-mcp/${manifest.name}.json\` (Windows \`%APPDATA%\\DivergeIT\\MCP\\${manifest.name}.json\`),
owner-only. A non-empty environment variable always wins over the saved file.

| Setting | Environment variable | Type |
| --- | --- | --- |
${rows}

Writes stay off until you set the mode to write; the destructive tier needs the second
switch too. Check the setup from inside the client with the server's
\`*_status_server\` and \`*_test_connection\` tools.
`);

  const zip = join(ROOT, 'dist', `${name}-codex-plugin-${manifest.version}.zip`);
  rmSync(zip, { force: true });
  execFileSync('zip', ['-qr', zip, name], { cwd: stage });
  rmSync(stage, { recursive: true, force: true });
  console.log(`${name}: ${tools.length} tools -> ${zip.slice(ROOT.length + 1)}`);
}
