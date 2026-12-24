/**
 * Resume launch plan helpers: turn one historical session into a launch plan or copyable shell command.
 *
 * Two modes:
 * - `dsh`  — a DeepSeek Harness session is resumed inside the running Web GUI by the Client half
 *            (`ctx.uiWorkspace.openSession`), so the Host only answers what to open.
 * - `cli`  — an external agent CLI is resumed inside the Agent Workspace embedded terminal, or copied
 *            as a shell command for manual execution.
 *
 * The command templates come from the providers' `meta.resume` (trusted, code-owned constants);
 * the session id itself always comes from a transcript file.
 */

import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import { delimiter, extname, join } from 'node:path';

const EXEC_CACHE_TTL_MS = 60_000;
/** @type {Map<string, { resolved: string|null, at: number }>} */
const execCache = new Map();

function buildCandidatePaths(command, env = {}) {
  const isWin = platform() === 'win32';
  const home = (isWin ? process.env.USERPROFILE : process.env.HOME) || process.env.HOME || homedir();
  const pathEntries = [env.PATH || '', process.env.PATH || '']
    .join(delimiter)
    .split(delimiter)
    .filter((entry) => entry && entry.trim() !== '');
  const extra = isWin
    ? [
        join(home, '.local', 'bin'),
        join(home, '.opencode', 'bin'),
        join(home, '.grok', 'bin'),
        join(home, '.codex', 'bin'),
        join(home, '.claude', 'local'),
      ]
    : [
        join(home, '.local', 'bin'),
        join(home, '.opencode', 'bin'),
        join(home, '.grok', 'bin'),
        join(home, '.codex', 'bin'),
        join(home, '.claude', 'local'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        '/usr/bin',
        join(home, '.local', 'share', 'mise', 'shims'),
      ];
  const suffixes = [''];
  if (isWin && extname(command) === '') {
    const rawExts = (env.PATHEXT || process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD')
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const ext of rawExts) suffixes.push(ext.toLowerCase());
  }
  const seen = new Set();
  const dirs = [];
  for (const dir of [...extra, ...pathEntries]) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    dirs.push(dir);
  }
  return { dirs, suffixes };
}

function execCacheKey(command, env) {
  return `${command}\0${env?.PATH || ''}\0${process.env.PATH || ''}\0${platform()}`;
}

/**
 * @typedef {Object} LaunchPlan
 * @property {'dsh'|'cli'|'unsupported'} kind
 * @property {string} [sessionId]
 * @property {string} [command]      Bare command name or absolute path.
 * @property {string[]} [args]
 * @property {string} [cwd]
 * @property {string} [display]      Human-readable command line.
 * @property {string} [reason]       Why the agent cannot resume.
 */

/**
 * @param {import('./types.js').AgentSnapshot} agent
 * @param {import('./types.js').SessionSummary} session
 * @param {Record<string, unknown>} [config]
 * @returns {LaunchPlan}
 */
export function buildLaunchPlan(agent, session, config = {}) {
  const overrides = config?.commands && typeof config.commands === 'object' ? config.commands : {};
  const override = overrides[session.agentId];
  let command = agent?.resume?.command;
  let args = agent?.resume?.args ? [...agent.resume.args] : null;
  if (Array.isArray(override) && override.length > 0) {
    command = String(override[0]);
    args = override.slice(1).map((value) => String(value));
  }
  const kind = override ? 'cli' : agent?.resume?.kind || 'none';
  if (kind === 'dsh') {
    return { kind: 'dsh', sessionId: session.nativeId, display: `open DSH session ${session.nativeId}` };
  }
  if (kind !== 'cli' || !command || !args) {
    return {
      kind: 'unsupported',
      reason: `${agent?.name || session.agentId} does not expose a local resume command in this plugin`,
    };
  }
  const cwd = session.projectPath || '';
  const substituted = args.map((arg) => arg.replaceAll('{id}', session.nativeId).replaceAll('{cwd}', cwd));
  const display = [command, ...substituted].join(' ');
  return { kind: 'cli', command, args: substituted, cwd, display };
}

/**
 * Find an executable the way a terminal would, but predictable enough to probe from the Host:
 * absolute paths are returned directly, bare names are searched in PATH plus usual agent install dirs.
 * @param {string} command
 * @param {Record<string, string>} [env]
 * @returns {string|null} absolute path or null
 */
export function resolveExecutable(command, env = {}) {
  if (typeof command !== 'string' || command.trim() === '') return null;
  if (command.includes('/') || command.includes('\\')) return command;
  const key = execCacheKey(command, env);
  const cached = execCache.get(key);
  const now = Date.now();
  if (cached && now - cached.at < EXEC_CACHE_TTL_MS) return cached.resolved;
  const { dirs, suffixes } = buildCandidatePaths(command, env);
  let resolved = null;
  outer: for (const dir of dirs) {
    for (const suffix of suffixes) {
      const candidate = join(dir, `${command}${suffix}`);
      try {
        if (existsSync(candidate)) {
          resolved = candidate;
          break outer;
        }
      } catch {
        // ignore
      }
    }
  }
  execCache.set(key, { resolved, at: now });
  return resolved;
}

/**
 * Non-blocking version of {@link resolveExecutable} with shared 60s TTL cache so Host HTTP routes
 * never stall the event loop probing PATH directories on Windows.
 * @param {string} command
 * @param {Record<string, string>} [env]
 * @returns {Promise<string|null>}
 */
export async function resolveExecutableAsync(command, env = {}) {
  if (typeof command !== 'string' || command.trim() === '') return null;
  if (command.includes('/') || command.includes('\\')) return command;
  const key = execCacheKey(command, env);
  const cached = execCache.get(key);
  const now = Date.now();
  if (cached && now - cached.at < EXEC_CACHE_TTL_MS) return cached.resolved;
  const { dirs, suffixes } = buildCandidatePaths(command, env);
  let resolved = null;
  outer: for (const dir of dirs) {
    const checks = await Promise.all(
      suffixes.map(async (suffix) => {
        const candidate = join(dir, `${command}${suffix}`);
        try {
          await fs.access(candidate);
          return candidate;
        } catch {
          return null;
        }
      }),
    );
    const hit = checks.find(Boolean);
    if (hit) {
      resolved = hit;
      break outer;
    }
  }
  execCache.set(key, { resolved, at: Date.now() });
  return resolved;
}

/** POSIX single-quote; safe for paths and ids with spaces or quotes. @param {string} value */
function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/** {@link shellQuote} only when needed, so a copied command stays readable. @param {string} value */
function shellWord(value) {
  const text = String(value);
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(text) ? text : shellQuote(text);
}

/** Windows cmd quoting for one argument (spaces and cmd metacharacters). @param {string} value */
export function cmdQuote(value) {
  const text = String(value);
  return /[\s"&|<>^()%!,;=]/.test(text) || text === '' ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function resumeDirectory(plan) {
  const cwd = plan.cwd || homedir();
  if (plan.cwd && !(await fs.stat(cwd).then((info) => info.isDirectory(), () => false))) {
    throw Object.assign(new Error(`project folder is missing or unreachable: ${cwd}`), { code: 'cwdMissing' });
  }
  return cwd;
}

/**
 * A shell command the user can copy when they would rather resume manually.
 * @param {LaunchPlan} plan
 * @returns {string}
 */
export function copyableCommand(plan) {
  if (plan.kind === 'dsh') return '';
  if (!plan.display) return '';
  if (platform() === 'win32') {
    const line = [plan.command, ...(plan.args || [])].map(cmdQuote).join(' ');
    return plan.cwd ? `cd /d ${cmdQuote(plan.cwd)} && ${line}` : line;
  }
  const dir = plan.cwd ? `cd ${shellQuote(plan.cwd)} && ` : '';
  return `${dir}${[plan.command, ...(plan.args || [])].map(shellWord).join(' ')}`;
}
