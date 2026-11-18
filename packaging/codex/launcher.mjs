import { readFileSync, existsSync, statSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homedir } from 'node:os';

export function makeEnvironment(manifest, saved, ambient) {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('Settings must be a JSON object.');
  const env = { ...ambient };
  const fields = manifest.user_config || {};
  for (const key of Object.keys(saved)) if (!(key in fields)) throw new Error(`Unknown setting: ${key}`);
  for (const [variable, template] of Object.entries(manifest.server.mcp_config.env || {})) {
    const match = /^\$\{user_config\.([^}]+)\}$/.exec(template);
    if (!match) { if (env[variable] === undefined) env[variable] = template; continue; }
    const key = match[1], field = fields[key];
    if (!field) throw new Error(`Unknown manifest setting: ${key}`);
    // Existing client-provided credentials/settings win. Empty optional values do not mask CLI auth.
    if (env[variable] !== undefined && env[variable] !== '') continue;
    let value = saved[key];
    if ((value === undefined || value === null || value === '') && variable.startsWith('MSE_')) {
      const suffix = variable.slice(4);
      value = ambient[`DGE_${suffix}`] || ambient[`DIT_${suffix}`];
      if (value !== undefined && value !== '') { env[variable] = value; continue; }
    }
    if (value === undefined || value === null || value === '') value = field.default;
    if (value === undefined || value === null || value === '') { delete env[variable]; continue; }
    if (typeof value !== field.type) throw new Error(`Setting ${key} must be ${field.type}.`);
    if (field.type === 'number' && (!Number.isFinite(value) || (field.min !== undefined && value < field.min) || (field.max !== undefined && value > field.max))) throw new Error(`Setting ${key} is outside its allowed range.`);
    env[variable] = variable === 'MSE_AUDIT_LOG'
      ? String(value).replaceAll('${HOME}', ambient.HOME || homedir())
      : String(value);
  }
  return env;
}

export function settingsFile(name, env = process.env) {
  const base = env.DIVERGEIT_MCP_CONFIG_DIR || (process.platform === 'win32'
    ? join(env.APPDATA || homedir(), 'DivergeIT', 'MCP')
    : join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'divergeit-mcp'));
  return join(base, `${name}.json`);
}

export async function main(root = dirname(fileURLToPath(import.meta.url))) {
  const manifest = JSON.parse(readFileSync(join(root, 'runtime', 'manifest.json'), 'utf8'));
  const file = settingsFile(manifest.name);
  let saved = {};
  if (existsSync(file)) {
    if (process.platform !== 'win32' && (statSync(file).mode & 0o077)) throw new Error(`Restrict settings permissions to owner only: chmod 600 "${file}"`);
    try { saved = JSON.parse(readFileSync(file, 'utf8')); }
    catch { throw new Error('The external settings file is not valid JSON. Correct it before starting the plugin.'); }
  }
  const env = makeEnvironment(manifest, saved, process.env);
  Object.assign(process.env, env);
  for (const key of Object.keys(manifest.server.mcp_config.env || {})) if (!(key in env)) delete process.env[key];
  const runtimeRoot = join(root, 'runtime');
  const entry = resolve(runtimeRoot, manifest.server.entry_point);
  const rel = relative(runtimeRoot, entry);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('Runtime entrypoint escapes the plugin.');
  process.chdir(runtimeRoot);
  // Import in the same process: no extra subprocess, downloads, or stdout wrapper.
  await import(pathToFileURL(entry).href);
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((error) => { process.stderr.write(`Plugin setup: ${error.message}\n`); process.exitCode = 1; });
}
