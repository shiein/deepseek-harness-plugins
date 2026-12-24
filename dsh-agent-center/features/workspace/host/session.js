import { randomUUID } from 'node:crypto';
import { finished } from 'node:stream/promises';
import { StringDecoder } from 'node:string_decoder';
import { Terminal as HostTerminal, SerializeAddon as HostSerializeAddon, Unicode11Addon } from '../../../generated/host-vt.js';
import { resumeDirectory } from '../../history/host/launch.js';
import { projectName } from '../../history/host/model.js';
import { terminalCommand, terminalSize } from './launch-command.js';
import { StatusTracker } from './status.js';

const SCROLLBACK = 2000;
const MAX_INPUT_BYTES = 64 * 1024;
const DEFAULT_COLORS = {
  background: '#151517',
  foreground: '#f1f3f7',
  cursor: '#f1f3f7',
};

function parseHexColor(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const hex6 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(trimmed);
  if (hex6) return `#${hex6[1]}${hex6[2]}${hex6[3]}`.toLowerCase();
  const hex3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(trimmed);
  if (hex3) return `#${hex3[1]}${hex3[1]}${hex3[2]}${hex3[2]}${hex3[3]}${hex3[3]}`.toLowerCase();
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*[,/]\s*[\d.]+%?)?\s*\)$/i.exec(trimmed);
  if (rgb) {
    const parts = [rgb[1], rgb[2], rgb[3]].map((n) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0'));
    return `#${parts.join('')}`;
  }
  return null;
}

export function hexToOscRgb(hex) {
  const normalized = parseHexColor(hex) || '#000000';
  const r = normalized.slice(1, 3);
  const g = normalized.slice(3, 5);
  const b = normalized.slice(5, 7);
  return `rgb:${r}${r}/${g}${g}/${b}${b}`;
}

export function normalizeColors(colors) {
  if (!colors || typeof colors !== 'object') return null;
  const out = {};
  for (const key of ['background', 'foreground', 'cursor']) {
    const parsed = parseHexColor(colors[key]);
    if (parsed) out[key] = parsed;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export class TerminalSession {
  #abort = new AbortController();
  #handle = null;
  #vt;
  #serialize;
  #status;
  #colors = { ...DEFAULT_COLORS };
  #seq = 0;
  #parsedSeq = 0;
  #cursorHidden = false;
  #cursorShape = 0;
  #disposed = false;
  #closing = null;
  #onOutput;
  #onChange;
  #logger;

  constructor({
    id = randomUUID(),
    sessionId = null,
    agentId,
    agentName,
    projectPath,
    defaultTitle,
    cols,
    rows,
    colors,
    onOutput,
    onChange,
    logger,
    now,
  }) {
    this.id = id;
    this.sessionId = sessionId;
    this.agentId = agentId || '';
    this.agentName = agentName || agentId || 'Agent';
    this.projectPath = projectPath || '';
    this.projectName = projectName(this.projectPath);
    this.defaultTitle = typeof defaultTitle === 'string' && defaultTitle.trim() !== '' ? defaultTitle.trim().slice(0, 80) : '';
    this.customTitle = null;
    this.cols = cols;
    this.rows = rows;
    this.process = 'starting';
    this.exitCode = null;
    this.error = null;
    this.startedAt = (now || Date.now)();
    this.exitedAt = null;
    this.ready = null;
    this.#onOutput = onOutput;
    this.#onChange = onChange;
    this.#logger = logger;
    this.#status = new StatusTracker(now);
    const normalized = normalizeColors(colors);
    if (normalized) Object.assign(this.#colors, normalized);

    this.#vt = new HostTerminal({
      cols,
      rows,
      scrollback: SCROLLBACK,
      allowProposedApi: true,
      ...(process.platform === 'win32' ? { windowsPty: { backend: 'conpty' } } : null),
    });
    this.#vt.loadAddon(new Unicode11Addon());
    this.#vt.unicode.activeVersion = '11';
    this.#serialize = new HostSerializeAddon();
    this.#vt.loadAddon(this.#serialize);

    // Host alone replies to terminal queries (DA1, DA2, DSR, CPR, DECRQM, DECRQSS).
    this.#vt.onData((reply) => {
      this.#writeToPty(reply);
    });

    // OSC 7501 status updates and capability queries.
    this.#vt.parser.registerOscHandler(7501, (data) => {
      const { changed, reply } = this.#status.handleOsc7501(data);
      if (reply) this.#writeToPty(reply);
      if (changed) this.#onChange?.(this);
      return true;
    });

    // OSC 10/11/12 theme color queries answered by Host using frontend-reported colors.
    for (const [osc, key] of [[10, 'foreground'], [11, 'background'], [12, 'cursor']]) {
      this.#vt.parser.registerOscHandler(osc, (data) => {
        if (data === '?') {
          this.#writeToPty(`\x1b]${osc};${hexToOscRgb(this.#colors[key])}\x1b\\`);
          return true;
        }
        return false;
      });
    }

    // Notifications (BEL, OSC 9, OSC 777) set notified flag without altering status state.
    this.#vt.onBell(() => {
      if (this.#status.notify()) this.#onChange?.(this);
    });
    for (const osc of [9, 777]) {
      this.#vt.parser.registerOscHandler(osc, () => {
        if (this.#status.notify()) this.#onChange?.(this);
        return true;
      });
    }

    // SerializeAddon omits DECTCEM and DECSCUSR. Replay them on attach.
    for (const final of ['h', 'l']) {
      this.#vt.parser.registerCsiHandler({ prefix: '?', final }, (params) => {
        if (params.includes(25)) this.#cursorHidden = final === 'l';
        return false;
      });
    }
    this.#vt.parser.registerCsiHandler({ intermediates: ' ', final: 'q' }, ([shape]) => {
      if (Number.isInteger(shape) && shape >= 0 && shape <= 6) this.#cursorShape = shape;
      return false;
    });

    // Full terminal reset (RIS: ESC c) clears all status records.
    this.#vt.parser.registerEscHandler({ final: 'c' }, () => {
      this.#cursorHidden = false;
      this.#cursorShape = 0;
      if (this.#status.reset()) this.#onChange?.(this);
      return false;
    });
  }

  get title() {
    return this.customTitle || this.defaultTitle || this.agentName;
  }

  get seq() {
    return this.#seq;
  }

  get aborted() {
    return this.#abort.signal.aborted;
  }

  info() {
    return {
      id: this.id,
      sessionId: this.sessionId,
      agentId: this.agentId,
      agentName: this.agentName,
      projectPath: this.projectPath,
      projectName: this.projectName,
      title: this.title,
      cols: this.cols,
      rows: this.rows,
      process: this.process,
      exitCode: this.exitCode,
      error: this.error,
      startedAt: this.startedAt,
      exitedAt: this.exitedAt,
      status: this.#status.status,
      notified: this.#status.notified,
    };
  }

  setColors(colors) {
    const normalized = normalizeColors(colors);
    if (normalized) Object.assign(this.#colors, normalized);
  }

  rename(rawTitle) {
    if (typeof rawTitle !== 'string') throw new Error('Title must be a string');
    const title = rawTitle.trim();
    if (title.length < 1 || title.length > 80) throw new Error('Title must be 1 to 80 characters');
    if (/[\x00-\x1f\x7f-\x9f]/.test(title)) throw new Error('Title cannot contain control characters');
    if (this.customTitle === title) return false;
    this.customTitle = title;
    this.#onChange?.(this);
    return true;
  }

  markSeen(revision) {
    if (!this.#status.markSeen(revision)) return false;
    this.#onChange?.(this);
    return true;
  }

  start(subprocess, plan) {
    this.ready = this.#spawn(subprocess, plan);
    return this.ready;
  }

  async #spawn(subprocess, plan) {
    const cwd = await resumeDirectory(plan);
    const signal = AbortSignal.any([this.#abort.signal, AbortSignal.timeout(15_000)]);
    signal.throwIfAborted();
    const launch = terminalCommand(plan, cwd);
    const handle = await subprocess.spawnTerminal({
      ...launch,
      cwd,
      cols: this.cols,
      rows: this.rows,
      terminalType: 'xterm-256color',
      graceMs: 1000,
      signal,
    });
    this.#handle = handle;
    this.process = 'running';
    this.#status.onRunning();
    this.#onChange?.(this);

    const decoder = new StringDecoder('utf8');
    const enqueueText = (text) => {
      if (!text || this.#disposed) return;
      const seq = ++this.#seq;
      this.#onOutput?.(this.id, seq, text);
      this.#vt.write(text, () => {
        if (this.#disposed) return;
        this.#parsedSeq = seq;
      });
    };

    handle.output.on('data', (chunk) => {
      const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
      enqueueText(text);
    });
    handle.output.on('end', () => {
      enqueueText(decoder.end());
    });

    Promise.all([handle.done, finished(handle.output, { cleanup: true })]).then(([outcome]) => {
      this.#finishExit(outcome?.exitCode ?? null, null);
    }, (error) => {
      this.#finishExit(null, String(error?.message ?? error));
    });
  }

  #finishExit(exitCode, errorMessage) {
    const finalize = () => {
      if (this.process === 'exited') return;
      this.process = 'exited';
      this.exitCode = exitCode;
      this.error = errorMessage;
      this.exitedAt = Date.now();
      this.#status.onExit(exitCode);
      this.#onChange?.(this);
    };
    if (this.#disposed) {
      finalize();
      return;
    }
    this.#vt.write('', finalize);
  }

  #writeToPty(data) {
    if (!this.#handle || this.process !== 'running' || !data) return;
    void Promise.resolve(this.#handle.write(data)).catch((error) => {
      this.#logger?.warn?.('[agent-workspace] terminal reply write failed', error);
    });
  }

  async write(data) {
    if (typeof data !== 'string' || Buffer.byteLength(data, 'utf8') > MAX_INPUT_BYTES) {
      throw new Error('Invalid terminal input');
    }
    if (this.process !== 'running' || !this.#handle) return;
    if (this.#status.onUserInput(data)) this.#onChange?.(this);
    await this.#handle.write(data);
  }

  async resize(cols, rows) {
    const size = terminalSize({ cols, rows });
    if (this.cols === size.cols && this.rows === size.rows) return;
    this.cols = size.cols;
    this.rows = size.rows;
    if (!this.#disposed) this.#vt.resize(size.cols, size.rows);
    if (this.process === 'running' && this.#handle) {
      await this.#handle.resize(size.cols, size.rows);
    }
  }

  snapshot() {
    if (this.#disposed) {
      return Promise.resolve({ id: this.id, seq: this.#parsedSeq, cols: this.cols, rows: this.rows, screen: '' });
    }
    return new Promise((resolve) => {
      this.#vt.write('', () => {
        if (this.#disposed) {
          resolve({ id: this.id, seq: this.#parsedSeq, cols: this.cols, rows: this.rows, screen: '' });
          return;
        }
        let screen = this.#serialize.serialize({ scrollback: SCROLLBACK });
        if (this.#cursorShape) screen += `\x1b[${this.#cursorShape} q`;
        if (this.#cursorHidden) screen += '\x1b[?25l';
        resolve({
          id: this.id,
          seq: this.#parsedSeq,
          cols: this.cols,
          rows: this.rows,
          screen,
        });
      });
    });
  }

  async close() {
    if (!this.#handle) this.#abort.abort();
    this.#closing ??= (async () => {
      await Promise.allSettled([this.ready]);
      if (this.#handle && this.process !== 'exited') {
        await this.#handle.terminate();
      }
      this.#abort.abort();
      this.disposeVt();
    })();
    try {
      await this.#closing;
    } finally {
      this.#closing = null;
    }
  }

  disposeVt() {
    if (this.#disposed) return;
    this.#disposed = true;
    try {
      this.#serialize.dispose();
    } catch {
      // ignore
    }
    try {
      this.#vt.dispose();
    } catch {
      // ignore
    }
  }
}
