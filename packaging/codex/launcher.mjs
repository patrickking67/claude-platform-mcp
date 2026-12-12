import { readFileSync, existsSync, statSync, lstatSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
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

// Optional 1Password source for the two API keys, used only when neither the
// saved settings nor the environment supply them. The private sources file
// (~/Library/Application Support/Patrick King MCP/sources.json, owner-only)
// names an Environment under vendors["claude-platform"]; `op run` resolves it
// in a short-lived child that hands back only the named fields over a pipe.
// Values go into this process's environment only: never to disk or stdout.
// A failure never stops the server; the tools then report the missing key.
export const SOURCES_VENDOR = 'claude-platform';
export const OP_FIELDS = { ANTHROPIC_API_KEY: 'ANT_MCPB_API_KEY', ANTHROPIC_ADMIN_KEY: 'ANT_MCPB_ADMIN_API_KEY' };

function privateOwned(path, kind) {
  const s = lstatSync(path);
  const uid = typeof process.getuid === 'function' ? process.getuid() : -1;
  return s.uid === uid && (s.mode & 0o077) === 0 && (kind === 'file' ? s.isFile() : s.isDirectory());
}

export function from1Password(saved, env = process.env) {
  if (process.platform !== 'darwin' || env.ANT_MCPB_1PASSWORD === 'off') return {};
  const missing = Object.values(OP_FIELDS).filter((v) => !env[v]);
  const savedKey = { ANT_MCPB_API_KEY: 'apiKey', ANT_MCPB_ADMIN_API_KEY: 'adminApiKey' };
  if (!missing.length || missing.every((v) => saved[savedKey[v]])) return {};
  const dir = join(env.HOME || homedir(), 'Library', 'Application Support', 'Patrick King MCP');
  const file = join(dir, 'sources.json');
  if (!existsSync(file)) return {};
  try {
    if (!privateOwned(dir, 'dir') || !privateOwned(file, 'file')) throw new Error('perm');
    const settings = JSON.parse(readFileSync(file, 'utf8'));
    const source = settings.vendors?.[SOURCES_VENDOR];
    if (!source) return {};
    const names = Object.keys(OP_FIELDS);
    const required = Array.isArray(source.required) ? source.required : [];
    if (!required.every((k) => names.includes(k))) throw new Error('fields');
    if (typeof settings.op !== 'string' || typeof settings.node !== 'string' || typeof settings.account !== 'string') throw new Error('shape');
    const args = ['run', '--account', settings.account];
    const childEnv = { HOME: env.HOME || homedir(), PATH: '/usr/bin:/bin:/opt/homebrew/bin' };
    if (typeof source.environment === 'string') args.push('--environment', source.environment);
    for (const [key, ref] of Object.entries(source.references ?? {})) {
      if (!names.includes(key) || typeof ref !== 'string' || !ref.startsWith('op://')) throw new Error('ref');
      childEnv[key] = ref;
    }
    const select = 'const o={};for(const k of process.argv.slice(1)){if(process.env[k])o[k]=process.env[k]}process.stdout.write(JSON.stringify(o))';
    args.push('--no-masking', '--', settings.node, '-e', select, ...names);
    const values = JSON.parse(execFileSync(settings.op, args, { cwd: '/', env: childEnv, stdio: ['ignore', 'pipe', 'ignore'], timeout: 45_000, maxBuffer: 65_536, encoding: 'utf8' }));
    if (!required.every((k) => typeof values[k] === 'string' && values[k])) throw new Error('missing');
    const out = {};
    for (const [field, variable] of Object.entries(OP_FIELDS)) {
      if (!env[variable] && !saved[savedKey[variable]] && typeof values[field] === 'string' && values[field]) out[variable] = values[field];
    }
    return out;
  } catch {
    process.stderr.write('Plugin setup: could not read the Claude Platform keys from 1Password; continuing without them.\n');
    return {};
  }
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
  Object.assign(process.env, from1Password(saved, process.env));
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
