import { TerminalSession, normalizeColors } from './session.js';
import { terminalSize } from './launch-command.js';

export const MAX_RUNNING_TERMINALS = 8;
const MAX_EXITED_TERMINALS = 20;
const ROSTER_COALESCE_MS = 100;
const OUTPUT_COALESCE_MS = 12;
const OUTPUT_FLUSH_BYTES = 64 * 1024;
const HEARTBEAT_MS = 15_000;
const MAX_SUBSCRIBER_BUFFER = 2 * 1024 * 1024;

function sseFrame(event, payload) {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
}

export class TerminalRegistry {
  #sessions = new Map();
  #subscribers = new Map();
  #colors = null;
  #disposed = false;
  #rosterTimer = null;
  #lastRosterAt = 0;
  #heartbeatTimer = null;
  #logger;
  #now;

  constructor(logger, { now = () => Date.now() } = {}) {
    this.#logger = logger;
    this.#now = now;
  }

  count() {
    return this.#sessions.size;
  }

  runningCount() {
    let count = 0;
    for (const session of this.#sessions.values()) {
      if (!session.aborted && session.process !== 'exited') count += 1;
    }
    return count;
  }

  get(id) {
    return this.#sessions.get(id) || null;
  }

  list() {
    const items = [];
    for (const session of this.#sessions.values()) {
      if (session.aborted) continue;
      items.push(session.info());
    }
    return items.reverse();
  }

  #findActiveBySession(sessionId) {
    if (!sessionId) return null;
    for (const session of this.#sessions.values()) {
      if (session.sessionId === sessionId && !session.aborted && session.process !== 'exited') {
        return session;
      }
    }
    return null;
  }

  #pruneExited() {
    const exited = [];
    for (const session of this.#sessions.values()) {
      if (session.process === 'exited') exited.push(session);
    }
    if (exited.length <= MAX_EXITED_TERMINALS) return;
    exited.sort((a, b) => (a.exitedAt ?? a.startedAt) - (b.exitedAt ?? b.startedAt));
    const excess = exited.length - MAX_EXITED_TERMINALS;
    for (let i = 0; i < excess; i += 1) {
      const target = exited[i];
      target.disposeVt();
      this.#sessions.delete(target.id);
    }
  }

  async resume(subprocess, plan, meta, rawSize) {
    if (typeof subprocess?.spawnTerminal !== 'function') {
      throw new Error('This DSH profile does not provide an interactive terminal');
    }
    if (this.#disposed) throw new Error('Workspace is shutting down');
    const size = terminalSize(rawSize);
    const sessionId = typeof meta?.sessionId === 'string' && meta.sessionId !== '' ? meta.sessionId : null;
    const existing = this.#findActiveBySession(sessionId);
    if (existing) {
      await existing.ready;
      if (existing.aborted) throw new Error('Terminal was closed while starting');
      return { id: existing.id, reused: true };
    }
    return this.#launch(subprocess, plan, { ...meta, sessionId }, size);
  }

  async create(subprocess, plan, meta, rawSize) {
    if (typeof subprocess?.spawnTerminal !== 'function') {
      throw new Error('This DSH profile does not provide an interactive terminal');
    }
    if (this.#disposed) throw new Error('Workspace is shutting down');
    const size = terminalSize(rawSize);
    return this.#launch(subprocess, plan, { ...meta, sessionId: null }, size);
  }

  async #launch(subprocess, plan, meta, size) {
    if (this.runningCount() >= MAX_RUNNING_TERMINALS) {
      throw Object.assign(
        new Error(`Maximum of ${MAX_RUNNING_TERMINALS} running terminals reached. Close one first.`),
        { code: 'limitReached', status: 409 },
      );
    }
    const session = new TerminalSession({
      sessionId: meta.sessionId ?? null,
      agentId: meta.agentId,
      agentName: meta.agentName,
      projectPath: meta.projectPath ?? plan.cwd ?? '',
      defaultTitle: meta.title,
      cols: size.cols,
      rows: size.rows,
      colors: this.#colors,
      onOutput: (id, seq, data) => this.#onSessionOutput(id, seq, data),
      onChange: () => {
        this.#pruneExited();
        this.#scheduleRoster();
      },
      logger: this.#logger,
      now: this.#now,
    });
    this.#sessions.set(session.id, session);
    this.#scheduleRoster();
    try {
      await session.start(subprocess, plan);
      if (session.aborted) throw new Error('Terminal was closed while starting');
      return { id: session.id, reused: false };
    } catch (error) {
      if (session.process === 'starting') {
        session.disposeVt();
        this.#sessions.delete(session.id);
        this.#scheduleRoster();
      }
      throw error;
    }
  }

  subscribe(clientId, request, response) {
    if (this.#disposed) {
      response.writeHead(503).end();
      return;
    }
    // Replace any stale connection with the same clientId.
    const previous = this.#subscribers.get(clientId);
    if (previous) this.#removeSubscriber(previous, true);

    // Disable Nagle's algorithm so small PTY echo SSE frames flush immediately
    // without 40-200ms TCP Delayed-ACK stalls (especially noticeable on Windows).
    request.socket?.setNoDelay?.(true);
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    response.flushHeaders?.();

    const sub = {
      clientId,
      response,
      attachedId: null,
      attachedSeq: 0,
      generation: 0,
      snapshotting: false,
      queuedAfterSnap: [],
      pendingOutput: '',
      pendingSeq: 0,
      pendingBytes: 0,
      lastOutputAt: 0,
      outputTimer: null,
      dropping: false,
      closed: false,
    };
    this.#subscribers.set(clientId, sub);
    this.#ensureHeartbeat();

    const cleanup = () => this.#removeSubscriber(sub, false);
    request.on('close', cleanup);
    response.on('close', cleanup);
    response.on('error', cleanup);

    this.#writeFrame(sub, sseFrame('roster', { terminals: this.list(), limit: MAX_RUNNING_TERMINALS }));
  }

  #ensureHeartbeat() {
    if (this.#heartbeatTimer || this.#disposed) return;
    this.#heartbeatTimer = setInterval(() => {
      for (const sub of this.#subscribers.values()) {
        if (sub.closed || sub.dropping) continue;
        try {
          sub.response.write(': keepalive\n\n');
        } catch {
          this.#removeSubscriber(sub, false);
        }
      }
    }, HEARTBEAT_MS);
    this.#heartbeatTimer.unref?.();
  }

  #removeSubscriber(sub, endResponse) {
    if (sub.closed) return;
    sub.closed = true;
    clearTimeout(sub.outputTimer);
    sub.outputTimer = null;
    if (this.#subscribers.get(sub.clientId) === sub) {
      this.#subscribers.delete(sub.clientId);
    }
    if (this.#subscribers.size === 0 && this.#heartbeatTimer) {
      clearInterval(this.#heartbeatTimer);
      this.#heartbeatTimer = null;
    }
    if (endResponse) {
      try {
        sub.response.end();
      } catch {
        // ignore
      }
    }
  }

  #writeFrame(sub, frame) {
    if (sub.closed) return false;
    try {
      const ok = sub.response.write(frame);
      const backlog = sub.response.writableLength || 0;
      if (!ok && backlog > MAX_SUBSCRIBER_BUFFER) {
        this.#enterDropMode(sub);
        return false;
      }
      return ok;
    } catch {
      this.#removeSubscriber(sub, false);
      return false;
    }
  }

  #enterDropMode(sub) {
    if (sub.dropping || sub.closed) return;
    sub.dropping = true;
    clearTimeout(sub.outputTimer);
    sub.outputTimer = null;
    sub.pendingOutput = '';
    sub.pendingSeq = 0;
    sub.pendingBytes = 0;
    sub.queuedAfterSnap = [];
    const recover = () => {
      if (sub.closed || !sub.dropping) return;
      sub.dropping = false;
      this.#writeFrame(sub, sseFrame('roster', { terminals: this.list(), limit: MAX_RUNNING_TERMINALS }));
      if (sub.attachedId && this.#sessions.has(sub.attachedId)) {
        void this.#sendSnapshot(sub, this.#sessions.get(sub.attachedId));
      }
    };
    if (sub.response.writableNeedDrain) {
      sub.response.once('drain', recover);
    } else {
      setImmediate(recover);
    }
  }

  #scheduleRoster() {
    if (this.#disposed || this.#subscribers.size === 0) return;
    const elapsed = this.#now() - this.#lastRosterAt;
    if (elapsed >= ROSTER_COALESCE_MS && !this.#rosterTimer) {
      this.#flushRoster();
      return;
    }
    if (this.#rosterTimer) return;
    const wait = Math.max(1, ROSTER_COALESCE_MS - elapsed);
    this.#rosterTimer = setTimeout(() => {
      this.#rosterTimer = null;
      this.#flushRoster();
    }, wait);
    this.#rosterTimer.unref?.();
  }

  #flushRoster() {
    if (this.#disposed || this.#subscribers.size === 0) return;
    this.#lastRosterAt = this.#now();
    const frame = sseFrame('roster', { terminals: this.list(), limit: MAX_RUNNING_TERMINALS });
    for (const sub of [...this.#subscribers.values()]) {
      if (sub.closed || sub.dropping) continue;
      this.#writeFrame(sub, frame);
    }
  }

  #onSessionOutput(id, seq, data) {
    if (this.#subscribers.size === 0) return;
    let bytes = -1;
    for (const sub of this.#subscribers.values()) {
      if (sub.closed || sub.attachedId !== id) continue;
      if (bytes < 0) bytes = Buffer.byteLength(data, 'utf8');
      this.#queueOutput(sub, seq, data, bytes);
    }
  }

  #queueOutput(sub, seq, data, bytes) {
    if (sub.dropping) return;
    if (sub.snapshotting) {
      sub.queuedAfterSnap.push({ seq, data, bytes });
      sub.pendingBytes += bytes;
      if (sub.pendingBytes > MAX_SUBSCRIBER_BUFFER) this.#enterDropMode(sub);
      return;
    }
    if (seq <= sub.attachedSeq) return;
    if (sub.pendingBytes + bytes + (sub.response.writableLength || 0) > MAX_SUBSCRIBER_BUFFER) {
      this.#enterDropMode(sub);
      return;
    }
    if (!sub.pendingOutput) sub.startSeq = seq;
    sub.pendingOutput += data;
    sub.pendingSeq = seq;
    sub.pendingBytes += bytes;
    if (sub.pendingBytes >= OUTPUT_FLUSH_BYTES && !sub.response.writableNeedDrain) {
      clearTimeout(sub.outputTimer);
      sub.outputTimer = null;
      this.#flushSubscriberOutput(sub);
      return;
    }
    if (!sub.outputTimer) {
      const elapsed = this.#now() - sub.lastOutputAt;
      if (elapsed >= OUTPUT_COALESCE_MS) {
        this.#flushSubscriberOutput(sub);
      } else {
        sub.outputTimer = setTimeout(() => {
          sub.outputTimer = null;
          this.#flushSubscriberOutput(sub);
        }, Math.max(1, OUTPUT_COALESCE_MS - elapsed));
        sub.outputTimer.unref?.();
      }
    }
  }

  #flushSubscriberOutput(sub) {
    if (sub.closed || sub.dropping || sub.snapshotting || !sub.pendingOutput) return;
    const id = sub.attachedId;
    const seq = sub.pendingSeq;
    const data = sub.pendingOutput;
    sub.pendingOutput = '';
    sub.pendingSeq = 0;
    sub.pendingBytes = 0;
    sub.lastOutputAt = this.#now();
    sub.attachedSeq = Math.max(sub.attachedSeq, seq);
    this.#writeFrame(sub, sseFrame('output', { id, startSeq: sub.startSeq, seq, data }));
  }

  async #sendSnapshot(sub, session, size) {
    // Invalidate pending batches and older requests before yielding to the PTY.
    const generation = ++sub.generation;
    sub.attachedId = session.id;
    sub.snapshotting = true;
    sub.queuedAfterSnap = [];
    clearTimeout(sub.outputTimer);
    sub.outputTimer = null;
    sub.pendingOutput = '';
    sub.pendingSeq = 0;
    sub.pendingBytes = 0;

    const stale = () => sub.closed || sub.generation !== generation || sub.attachedId !== session.id || sub.dropping;
    let snap;
    try {
      if (size) await session.resize(size.cols, size.rows);
      if (stale()) return;
      snap = await session.snapshot();
    } catch (error) {
      if (!stale()) {
        sub.attachedId = null;
        sub.snapshotting = false;
        sub.queuedAfterSnap = [];
        sub.pendingBytes = 0;
      }
      throw error;
    }
    if (stale()) return;
    sub.snapshotting = false;
    sub.attachedSeq = snap.seq;
    this.#writeFrame(sub, sseFrame('snapshot', snap));

    const trailing = sub.queuedAfterSnap;
    sub.queuedAfterSnap = [];
    sub.pendingBytes = 0;
    for (const item of trailing) {
      if (item.seq > snap.seq) this.#queueOutput(sub, item.seq, item.data, item.bytes);
    }
  }

  async attach({ client, id, cols, rows, colors }) {
    const sub = this.#subscribers.get(client);
    if (!sub || sub.closed) {
      throw Object.assign(new Error('Unknown event stream client'), { status: 404 });
    }
    if (colors) this.setColors(colors);
    if (id === null || id === undefined) {
      sub.attachedId = null;
      sub.snapshotting = false;
      clearTimeout(sub.outputTimer);
      sub.outputTimer = null;
      sub.pendingOutput = '';
      sub.pendingBytes = 0;
      sub.queuedAfterSnap = [];
      return {};
    }
    const session = this.#sessions.get(id);
    if (!session || session.aborted) {
      throw Object.assign(new Error('Terminal is no longer available'), { status: 404 });
    }
    const size = cols !== undefined && rows !== undefined && session.process === 'running' ? { cols, rows } : null;
    await this.#sendSnapshot(sub, session, size);
    return {};
  }

  setColors(colors) {
    const normalized = normalizeColors(colors);
    if (!normalized) return;
    this.#colors = { ...(this.#colors || {}), ...normalized };
    for (const session of this.#sessions.values()) {
      session.setColors(normalized);
    }
  }

  async input({ id, data }) {
    const session = this.#sessions.get(id);
    if (!session || session.aborted) {
      throw Object.assign(new Error('Terminal is no longer available'), { status: 404 });
    }
    await session.write(data);
    return {};
  }

  async resize({ id, cols, rows }) {
    const session = this.#sessions.get(id);
    if (!session || session.aborted) {
      throw Object.assign(new Error('Terminal is no longer available'), { status: 404 });
    }
    await session.resize(cols, rows);
    return {};
  }

  seen({ id, revision }) {
    const session = this.#sessions.get(id);
    if (!session || session.aborted) {
      throw Object.assign(new Error('Terminal is no longer available'), { status: 404 });
    }
    if (!Number.isInteger(revision) || revision < 1) {
      throw Object.assign(new Error('Valid revision required'), { status: 400 });
    }
    session.markSeen(revision);
    return {};
  }

  rename({ id, title }) {
    const session = this.#sessions.get(id);
    if (!session || session.aborted) {
      throw Object.assign(new Error('Terminal is no longer available'), { status: 404 });
    }
    session.rename(title);
    return {};
  }

  async close(id) {
    const session = this.#sessions.get(id);
    if (!session) return {};
    await session.close();
    this.#sessions.delete(id);
    for (const sub of this.#subscribers.values()) {
      if (sub.attachedId === id) {
        sub.attachedId = null;
        sub.pendingOutput = '';
        sub.pendingBytes = 0;
      }
    }
    this.#scheduleRoster();
    return {};
  }

  async dispose() {
    this.#disposed = true;
    clearTimeout(this.#rosterTimer);
    this.#rosterTimer = null;
    clearInterval(this.#heartbeatTimer);
    this.#heartbeatTimer = null;
    for (const sub of [...this.#subscribers.values()]) {
      this.#removeSubscriber(sub, true);
    }
    await Promise.allSettled([...this.#sessions.keys()].map((id) => this.close(id).catch((error) => {
      this.#logger?.warn?.('[agent-workspace] terminal cleanup failed', error);
    })));
  }
}
