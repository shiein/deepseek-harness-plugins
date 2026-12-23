const MAX_PAYLOAD_BYTES = 4096;
const MAX_MSG_BYTES = 2048;
const MAX_TITLE_BYTES = 192;
const MAX_SEGMENT_CHARS = 32;
const MAX_RECORDS = 256;

const VALID_STATES = new Set(['idle', 'working', 'done', 'blocked', 'error', 'clear']);
const VALID_KINDS = new Set(['permission', 'question', 'auth']);
const RECORD_PRIORITY = {
  blocked: 1,
  error: 2,
  working: 3,
  done: 4,
  idle: 5,
};

const CONTROL_CHARS = /[\x00-\x1f\x7f-\x9f]/;
const BIDI_CHARS = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g;
const SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const BASE64_STD_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const BASE64_URL_RE = /^[A-Za-z0-9_-]+={0,2}$/;
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

export const OSC_7501_QUERY_REPLY = '\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\';

function isValidSegmentList(value, allowHierarchy) {
  if (typeof value !== 'string' || value.length === 0) return false;
  const segments = allowHierarchy ? value.split('/') : [value];
  if (segments.length > 16) return false;
  for (const segment of segments) {
    if (segment.length === 0 || segment.length > MAX_SEGMENT_CHARS) return false;
    if (!SEGMENT_RE.test(segment)) return false;
  }
  return true;
}

function decodeBase64Field(encoded, maxBytes) {
  if (encoded === '') return { ok: true, value: null };
  if (encoded.length % 4 === 1) return { ok: false };
  const isStd = BASE64_STD_RE.test(encoded);
  const isUrl = !isStd && BASE64_URL_RE.test(encoded);
  if (!isStd && !isUrl) return { ok: false };
  const eqIndex = encoded.indexOf('=');
  if (eqIndex !== -1 && eqIndex < encoded.length - 2) return { ok: false };
  if (eqIndex !== -1 && encoded.length % 4 !== 0) return { ok: false };
  let normalized = isUrl ? encoded.replace(/-/g, '+').replace(/_/g, '/') : encoded;
  while (normalized.length % 4 !== 0) normalized += '=';
  const buf = Buffer.from(normalized, 'base64');
  // Verify canonical length (catches malformed trailing bits / truncated input).
  const padding = normalized.endsWith('==') ? 2 : normalized.endsWith('=') ? 1 : 0;
  if (buf.length !== (normalized.length / 4) * 3 - padding) return { ok: false };
  if (buf.length > maxBytes) return { ok: false };
  let text;
  try {
    text = utf8Decoder.decode(buf);
  } catch {
    return { ok: false };
  }
  if (CONTROL_CHARS.test(text)) return { ok: false };
  const cleaned = text.replace(BIDI_CHARS, '');
  return { ok: true, value: cleaned };
}

/**
 * Parse a single OSC 7501 payload (after `7501;`).
 * Returns `null` if invalid, oversized, or missing a recognized `state`.
 */
export function parseOsc7501(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  if (raw === '?') return { query: true };
  if (Buffer.byteLength(raw, 'utf8') > MAX_PAYLOAD_BYTES) return null;

  let state = null;
  let kind = null;
  let app = null;
  let id = null;
  let message = null;
  let title = null;
  let progress = null;

  for (const part of raw.split(':')) {
    if (part === '') continue;
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq);
    const value = part.slice(eq + 1);
    switch (key) {
      case 'state':
        if (!VALID_STATES.has(value)) return null;
        state = value;
        break;
      case 'kind':
        if (VALID_KINDS.has(value)) kind = value;
        break;
      case 'app':
        if (!isValidSegmentList(value, false)) return null;
        app = value;
        break;
      case 'id':
        if (!isValidSegmentList(value, true)) return null;
        id = value;
        break;
      case 'msg': {
        const decoded = decodeBase64Field(value, MAX_MSG_BYTES);
        if (!decoded.ok) return null;
        message = decoded.value;
        break;
      }
      case 'title': {
        const decoded = decodeBase64Field(value, MAX_TITLE_BYTES);
        if (!decoded.ok) return null;
        title = decoded.value;
        break;
      }
      case 'progress': {
        const num = Number(value);
        if (Number.isFinite(num) && num >= 0 && num <= 100) progress = num;
        break;
      }
      default:
        // Unknown keys are ignored per spec.
        break;
    }
  }

  if (state === null) return null;
  return {
    query: false,
    state,
    kind: state === 'blocked' ? kind : null,
    app,
    id,
    message,
    title,
    progress,
  };
}

export class StatusTracker {
  #records = new Map();
  #process = 'starting';
  #exitCode = null;
  #notified = false;
  #revision = 1;
  #since;
  #current;
  #now;
  #order = 0;

  constructor(now = () => Date.now()) {
    this.#now = now;
    this.#since = now();
    this.#current = this.#compute();
  }

  get notified() {
    return this.#notified;
  }

  get status() {
    return { ...this.#current };
  }

  onRunning() {
    if (this.#process !== 'starting') return false;
    this.#process = 'running';
    return this.#refresh();
  }

  onExit(exitCode) {
    this.#process = 'exited';
    this.#exitCode = exitCode ?? null;
    for (const [key, record] of [...this.#records]) {
      if (record.state === 'working' || record.state === 'blocked') {
        this.#records.delete(key);
      }
    }
    return this.#refresh();
  }

  reset() {
    this.#records.clear();
    this.#notified = false;
    return this.#refresh();
  }

  notify() {
    if (this.#notified) return false;
    this.#notified = true;
    this.#revision += 1;
    this.#current = { ...this.#current, revision: this.#revision };
    return true;
  }

  handleOsc7501(raw) {
    const parsed = parseOsc7501(raw);
    if (!parsed) return { changed: false, reply: null };
    if (parsed.query) return { changed: false, reply: OSC_7501_QUERY_REPLY };

    if (parsed.state === 'clear') {
      if (parsed.id === null) {
        if (this.#records.size === 0) return { changed: false, reply: null };
        this.#records.clear();
      } else {
        const prefix = `${parsed.id}/`;
        let deleted = false;
        for (const key of [...this.#records.keys()]) {
          if (key === parsed.id || key.startsWith(prefix)) {
            this.#records.delete(key);
            deleted = true;
          }
        }
        if (!deleted) return { changed: false, reply: null };
      }
      return { changed: this.#refresh(), reply: null };
    }

    const key = parsed.id ?? '';
    if (!this.#records.has(key) && this.#records.size >= MAX_RECORDS) {
      return { changed: false, reply: null };
    }
    this.#records.set(key, {
      state: parsed.state,
      kind: parsed.kind,
      app: parsed.app,
      message: parsed.message,
      title: parsed.title,
      progress: parsed.progress,
      seen: false,
      order: ++this.#order,
      updatedAt: this.#now(),
    });
    return { changed: this.#refresh(true), reply: null };
  }

  markSeen(revision) {
    if (!Number.isInteger(revision) || revision !== this.#revision) return false;
    let mutated = false;
    if (this.#notified) {
      this.#notified = false;
      mutated = true;
    }
    if (this.#current.state === 'done') {
      for (const record of this.#records.values()) {
        if (record.state === 'done' && !record.seen) {
          record.seen = true;
          mutated = true;
        }
      }
    }
    if (!mutated) return false;
    return this.#refresh(true);
  }

  onUserInput(data) {
    if (this.#process !== 'running' || typeof data !== 'string' || !/[\r\n]/.test(data)) return false;
    if (this.#current.state !== 'error') return false;
    let deleted = false;
    for (const [key, record] of [...this.#records]) {
      if (record.state === 'error') {
        this.#records.delete(key);
        deleted = true;
      }
    }
    if (!deleted) return false;
    return this.#refresh(true);
  }

  #pickOscRecord() {
    let best = null;
    let bestRank = Infinity;
    for (const record of this.#records.values()) {
      const effectiveState = record.state === 'done' && record.seen ? 'idle' : record.state;
      const rank = RECORD_PRIORITY[effectiveState] ?? 99;
      if (rank < bestRank || (rank === bestRank && best && record.order > best.order)) {
        best = { ...record, effectiveState };
        bestRank = rank;
      }
    }
    return best;
  }

  #compute() {
    const picked = this.#pickOscRecord();
    if (this.#process === 'exited') {
      if (picked && (picked.effectiveState === 'error' || picked.effectiveState === 'done')) {
        return {
          state: picked.effectiveState,
          kind: null,
          message: picked.message ?? picked.title ?? null,
          progress: picked.progress ?? null,
          since: this.#since,
          revision: this.#revision,
          source: 'osc7501',
        };
      }
      const normalExit = this.#exitCode === 0 || this.#exitCode === 130;
      return {
        state: normalExit ? 'exited' : 'error',
        kind: null,
        message: null,
        progress: null,
        since: this.#since,
        revision: this.#revision,
        source: 'process',
      };
    }

    if (picked) {
      return {
        state: picked.effectiveState,
        kind: picked.effectiveState === 'blocked' ? picked.kind : null,
        message: picked.effectiveState === 'idle' ? null : (picked.message ?? picked.title ?? null),
        progress: picked.effectiveState === 'idle' ? null : (picked.progress ?? null),
        since: this.#since,
        revision: this.#revision,
        source: 'osc7501',
      };
    }

    return {
      state: this.#process === 'starting' ? 'starting' : 'unknown',
      kind: null,
      message: null,
      progress: null,
      since: this.#since,
      revision: this.#revision,
      source: 'process',
    };
  }

  #refresh(forceBump = false) {
    const prev = this.#current;
    const next = this.#compute();
    const stateChanged = prev.state !== next.state;
    const contentChanged = stateChanged
      || prev.kind !== next.kind
      || prev.message !== next.message
      || prev.progress !== next.progress
      || prev.source !== next.source;
    if (!contentChanged && !forceBump) return false;
    if (stateChanged) this.#since = this.#now();
    this.#revision += 1;
    this.#current = { ...next, since: this.#since, revision: this.#revision };
    return true;
  }
}
