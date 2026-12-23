import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { finished } from 'node:stream/promises';
import { cmdQuote, resolveExecutable, resumeDirectory } from './launch.js';

const MAX_TERMINALS = 8;
const MAX_OUTPUT = 512 * 1024;

export function terminalSize({ cols, rows }) {
  if (!Number.isInteger(cols) || cols < 2 || cols > 500 || !Number.isInteger(rows) || rows < 1 || rows > 200) {
    throw new Error('Invalid terminal dimensions');
  }
  return { cols, rows };
}

export function terminalCommand(plan, cwd, platform = process.platform) {
  const args = [plan.command, ...plan.args];
  if (platform === 'win32') {
    // cmd expands the command variable once. Disable AutoRun and delayed expansion, and keep
    // transcript text out of cmd's own argument line. Embedded quotes cannot be passed safely.
    if ([cwd, ...args].some((arg) => /["\x00-\x1f]/.test(arg))) {
      throw new Error('The Windows resume command contains an unsupported quote or control character');
    }
    const command = args.map(cmdQuote).join(' ');
    const line = cwd.startsWith('\\\\') ? `pushd ${cmdQuote(cwd)} && ${command}` : command;
    return {
      argv: [process.env.ComSpec || 'cmd.exe', '/d', '/v:off', '/s', '/c', '%AGENT_HISTORY_RESUME%'],
      env: { AGENT_HISTORY_RESUME: line },
    };
  }
  const resolved = resolveExecutable(plan.command);
  const shell = platform === 'darwin' ? '/bin/zsh' : '/bin/bash';
  return {
    argv: [shell, '-ilc', 'cd -- "$1" || exit; if [ -n "$2" ]; then export PATH="$2:$PATH"; fi; shift 2; exec -- "$@"',
      'agent-history', cwd, resolved ? dirname(resolved) : '', resolved || plan.command, ...plan.args],
  };
}

export class EmbeddedTerminals {
  #terminals = new Map();
  #disposed = false;

  constructor(logger) {
    this.logger = logger;
  }

  #findActiveBySession(sessionId) {
    if (!sessionId) return null;
    for (const [id, entry] of this.#terminals) {
      if (entry.sessionId === sessionId && !entry.abort.signal.aborted && entry.status !== 'closed') {
        return { id, entry };
      }
    }
    return null;
  }

  #activeCount() {
    let count = 0;
    for (const entry of this.#terminals.values()) {
      if (!entry.abort.signal.aborted && entry.status !== 'closed') count += 1;
    }
    return count;
  }

  async start(subprocess, plan, size, meta = {}) {
    if (typeof subprocess?.spawnTerminal !== 'function') {
      throw new Error('This DSH profile does not provide an interactive terminal');
    }
    if (this.#disposed) {
      throw new Error('No terminal slot available. Close an existing terminal and try again.');
    }
    const sessionId = typeof meta.sessionId === 'string' && meta.sessionId !== '' ? meta.sessionId : null;
    const existing = this.#findActiveBySession(sessionId);
    if (existing) {
      await existing.entry.ready;
      existing.entry.abort.signal.throwIfAborted();
      return { id: existing.id, reused: true };
    }
    if (this.#activeCount() >= MAX_TERMINALS) {
      throw new Error('No terminal slot available. Close an existing terminal and try again.');
    }
    const id = randomUUID();
    const abort = new AbortController();
    const title = typeof meta.title === 'string' && meta.title.trim() !== '' ? meta.title.trim().slice(0, 80) : '';
    const projectPath = typeof meta.projectPath === 'string' ? meta.projectPath : (plan.cwd || '');
    const entry = {
      abort,
      sessionId,
      title,
      projectPath,
      cols: size.cols,
      rows: size.rows,
      startedAt: Date.now(),
      status: 'idle',
      output: '',
      offset: 0,
    };
    this.#terminals.set(id, entry);
    entry.ready = this.#spawn(entry, subprocess, plan, size);
    try {
      await entry.ready;
      abort.signal.throwIfAborted();
      return { id, reused: false };
    } catch (error) {
      if (!entry.handle) this.#terminals.delete(id);
      throw error;
    }
  }

  list() {
    const items = [];
    for (const [id, entry] of this.#terminals) {
      if (entry.abort.signal.aborted) continue;
      items.push({
        id,
        sessionId: entry.sessionId,
        title: entry.title,
        projectPath: entry.projectPath,
        cols: entry.cols,
        rows: entry.rows,
        status: entry.status,
        exitCode: entry.exitCode ?? null,
        error: entry.error ?? null,
        startedAt: entry.startedAt,
      });
    }
    return items.reverse();
  }

  async #spawn(entry, subprocess, plan, size) {
    const cwd = await resumeDirectory(plan);
    const signal = AbortSignal.any([entry.abort.signal, AbortSignal.timeout(15_000)]);
    signal.throwIfAborted();
    const launch = terminalCommand(plan, cwd);
    const handle = await subprocess.spawnTerminal({
      ...launch, cwd, ...size, terminalType: 'xterm-256color', graceMs: 1000, signal,
    });
    entry.handle = handle;
    entry.status = 'running';
    handle.output.setEncoding('utf8').on('data', (text) => {
      entry.output += text;
      let excess = entry.output.length - MAX_OUTPUT;
      if (excess <= 0) return;
      // Trim at a Unicode character boundary.
      if (/^[\uDC00-\uDFFF]$/.test(entry.output[excess])) excess += 1;
      entry.output = entry.output.slice(excess);
      entry.offset += excess;
    });
    Promise.all([handle.done, finished(handle.output, { cleanup: true })]).then(([outcome]) => {
      entry.exitCode = outcome.exitCode;
      entry.status = 'closed';
    }, (error) => {
      entry.error = String(error?.message ?? error);
      entry.status = 'closed';
    });
  }

  async request({ id, action, offset, data, cols, rows }) {
    if (action === 'list') {
      return { terminals: this.list() };
    }
    if (action === 'close') {
      await this.close(id);
      return {};
    }
    const entry = this.#terminals.get(id);
    if (!entry || entry.abort.signal.aborted) return null;
    if (action === 'read') {
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > entry.offset + entry.output.length) {
        throw new Error('Invalid terminal output offset');
      }
      return {
        status: entry.status, exitCode: entry.exitCode, error: entry.error,
        output: entry.output.slice(Math.max(0, offset - entry.offset)),
        offset: entry.offset + entry.output.length, truncated: offset < entry.offset,
      };
    }
    if (action !== 'write' && action !== 'resize') throw new Error('Unknown terminal action');
    if (entry.status !== 'running') return { status: entry.status };
    if (action === 'write') {
      if (typeof data !== 'string' || data.length > 64 * 1024) throw new Error('Invalid terminal input');
      await entry.handle.write(data);
    } else {
      const size = terminalSize({ cols, rows });
      entry.cols = size.cols;
      entry.rows = size.rows;
      await entry.handle.resize(size.cols, size.rows);
    }
    return { status: entry.status };
  }

  async close(id) {
    const entry = this.#terminals.get(id);
    if (!entry) return;
    if (!entry.handle) entry.abort.abort();
    entry.closing ??= (async () => {
      await Promise.allSettled([entry.ready]);
      if (entry.handle) await entry.handle.terminate();
      entry.abort.abort();
      this.#terminals.delete(id);
    })();
    try {
      await entry.closing;
    } finally {
      entry.closing = undefined;
    }
  }

  async dispose() {
    this.#disposed = true;
    await Promise.allSettled([...this.#terminals.keys()].map((id) => this.close(id).catch((error) => {
      this.logger?.warn?.('[agent-history] terminal cleanup failed', error);
    })));
  }
}
