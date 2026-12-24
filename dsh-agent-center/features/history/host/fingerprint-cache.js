// GENERATED from shared/host/fingerprint-cache.js. Edit that file, then run: node scripts/sync-shared.mjs
/**
 * Per-file fingerprint cache for provider scans.
 *
 * A scan is the only trigger for reading agent data files. This cache keeps a manual refresh cheap:
 * a file whose size+mtime did not change reuses what was parsed last time. It is persisted as JSON so
 * a restart does not force a full re-parse.
 */

import fs from 'node:fs/promises';
import { join } from 'node:path';
import { writeTextAtomic } from './fs-extra.js';

const CACHE_FORMAT = 1;
const MAX_FILES_PER_PROVIDER = 50000;
const MAX_WARM_CACHES = 4;

/**
 * Process-local warm cache keyed by filePath so repeat scans in a warm worker skip
 * re-reading and JSON.parse'ing multi-megabyte scan-cache.json when disk size+mtime match.
 * @type {Map<string, {size: number, mtimeMs: number, rowsKey: string, versionsKey: string, providers: Map<string, {cacheVersion: number, files: Map<string, any>}>}>}
 */
const warmCaches = new Map();

function cloneProvidersMap(source) {
  const copy = new Map();
  for (const [id, prov] of source) {
    copy.set(id, { cacheVersion: prov.cacheVersion, files: new Map(prov.files) });
  }
  return copy;
}

function versionsSignature(versions) {
  const keys = Object.keys(versions).sort();
  let out = '';
  for (const k of keys) out += `${k}=${versions[k]};`;
  return out;
}

function rememberWarmCache(filePath, size, mtimeMs, rowsKey, versionsKey, providers) {
  if (warmCaches.has(filePath)) warmCaches.delete(filePath);
  warmCaches.set(filePath, {
    size,
    mtimeMs: Math.round(mtimeMs),
    rowsKey,
    versionsKey,
    providers: cloneProvidersMap(providers),
  });
  while (warmCaches.size > MAX_WARM_CACHES) {
    const oldest = warmCaches.keys().next();
    if (!oldest.done) warmCaches.delete(oldest.value);
  }
}

export class FingerprintCache {
  /**
   * @param {{filePath: string, providerVersions: Record<string, number>, rowsKey: string}} options
   *   `rowsKey` names the entry field holding the parsed rows; existing cache files and the
   *   providers reading `peek()` entries depend on it.
   */
  constructor(options) {
    this.filePath = options.filePath;
    this.providerVersions = options.providerVersions || {};
    this.rowsKey = options.rowsKey;
    /** @type {Map<string, {cacheVersion: number, files: Map<string, any>}>} */
    this.providers = new Map();
    /** @type {Map<string, Set<string>>} */
    this.touched = new Map();
    this.loaded = false;
    this.dirty = false;
    this.persisted = false;
    this._versionsKey = versionsSignature(this.providerVersions);
  }

  /** One entry in its stored shape; `state` is omitted when there is none. */
  entry(fp, rows, state) {
    return state === undefined ? { fp, [this.rowsKey]: rows } : { fp, [this.rowsKey]: rows, state };
  }

  /** Read the cache file from disk (best effort), reusing parsed warm state when file size+mtime match. */
  async load() {
    if (this.loaded) return;
    this.loaded = true;
    let st = null;
    try {
      st = await fs.stat(this.filePath);
    } catch {
      warmCaches.delete(this.filePath);
      return;
    }
    const warm = warmCaches.get(this.filePath);
    if (
      warm
      && warm.size === st.size
      && warm.mtimeMs === Math.round(st.mtimeMs)
      && warm.rowsKey === this.rowsKey
      && warm.versionsKey === this._versionsKey
    ) {
      this.providers = cloneProvidersMap(warm.providers);
      this.persisted = true;
      this.dirty = false;
      return;
    }
    let raw = null;
    try {
      raw = await fs.readFile(this.filePath, 'utf8');
    } catch {
      return;
    }
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!parsed || parsed.format !== CACHE_FORMAT || typeof parsed.providers !== 'object') return;
    for (const [id, stored] of Object.entries(parsed.providers)) {
      const wanted = this.providerVersions[id];
      if (typeof wanted !== 'number' || stored?.cacheVersion !== wanted) continue;
      const files = new Map();
      for (const [file, value] of Object.entries(stored.files || {})) {
        if (value && typeof value.fp === 'string' && Array.isArray(value[this.rowsKey])) {
          files.set(file, this.entry(value.fp, value[this.rowsKey], value.state));
        }
        if (files.size >= MAX_FILES_PER_PROVIDER) break;
      }
      this.providers.set(id, { cacheVersion: wanted, files });
    }
    this.persisted = true;
    this.dirty = false;
    rememberWarmCache(this.filePath, st.size, st.mtimeMs, this.rowsKey, this._versionsKey, this.providers);
  }

  /**
   * @param {string} providerId
   * @param {string} filePath
   * @param {string} fingerprint
   * @returns {any[]|undefined} cached rows for the exact fingerprint
   */
  get(providerId, filePath, fingerprint) {
    const provider = this.providers.get(providerId);
    if (!provider) return undefined;
    const entry = provider.files.get(filePath);
    if (!entry || entry.fp !== fingerprint) return undefined;
    this.touch(providerId, filePath);
    return entry[this.rowsKey];
  }

  /**
   * Previous entry for a file regardless of its fingerprint, so a provider can reuse per-item work
   * from its stored resume state (e.g. unchanged rows inside one large database).
   * @param {string} providerId
   * @param {string} filePath
   */
  peek(providerId, filePath) {
    const entry = this.providers.get(providerId)?.files.get(filePath);
    if (entry) this.touch(providerId, filePath);
    return entry;
  }

  /**
   * Every row cached for a provider, whatever its fingerprint: the last successful parse of each
   * file. The scanner uses it to keep a provider's history visible when a later scan of it fails
   * (a locked or momentarily unreadable store must not erase numbers the user already saw).
   * @param {string} providerId
   * @returns {any[]}
   */
  allRows(providerId) {
    const provider = this.providers.get(providerId);
    if (!provider) return [];
    const rows = [];
    for (const entry of provider.files.values()) {
      const value = entry[this.rowsKey];
      if (Array.isArray(value)) rows.push(...value);
    }
    return rows;
  }

  /**
   * File paths cached for a provider, in insertion order. Together with `allRows` this lets the
   * scanner describe a provider that failed this scan using its last successful read.
   * @param {string} providerId
   * @returns {string[]}
   */
  filesOf(providerId) {
    const provider = this.providers.get(providerId);
    if (!provider) return [];
    return [...provider.files.keys()];
  }

  /**
   * @param {string} providerId
   * @param {string} filePath
   * @param {string} fingerprint
   * @param {any[]} rows
   * @param {unknown} [state] provider-defined JSON-serialisable resume state
   */
  set(providerId, filePath, fingerprint, rows, state) {
    let provider = this.providers.get(providerId);
    const cacheVersion = this.providerVersions[providerId] ?? 1;
    if (!provider || provider.cacheVersion !== cacheVersion) {
      provider = { cacheVersion, files: new Map() };
      this.providers.set(providerId, provider);
    }
    if (provider.files.size >= MAX_FILES_PER_PROVIDER && !provider.files.has(filePath)) {
      // Keep the cache bounded: drop the oldest insertion.
      const oldest = provider.files.keys().next();
      if (!oldest.done) provider.files.delete(oldest.value);
    }
    const prev = provider.files.get(filePath);
    if (!prev || prev.fp !== fingerprint || prev[this.rowsKey] !== rows || prev.state !== state) {
      this.dirty = true;
    }
    provider.files.set(filePath, this.entry(fingerprint, rows, state));
    this.touch(providerId, filePath);
  }

  /**
   * Mark a file as still present so pruning keeps it.
   * @param {string} providerId
   * @param {string} filePath
   */
  touch(providerId, filePath) {
    let set = this.touched.get(providerId);
    if (!set) {
      set = new Set();
      this.touched.set(providerId, set);
    }
    set.add(filePath);
  }

  /**
   * Drop entries for files the provider no longer reports, and providers not in this scan. A failed
   * provider reported only part of its files, so its entries stay: one transient error must not
   * force a full re-parse.
   * @param {string[]} activeProviderIds
   * @param {string[]} [failedProviderIds]
   */
  prune(activeProviderIds, failedProviderIds = []) {
    const active = new Set(activeProviderIds);
    const failed = new Set(failedProviderIds);
    for (const id of [...this.providers.keys()]) {
      if (failed.has(id)) continue;
      if (!active.has(id)) {
        this.providers.delete(id);
        this.dirty = true;
        continue;
      }
      const touched = this.touched.get(id) || new Set();
      const provider = this.providers.get(id);
      for (const file of [...provider.files.keys()]) {
        if (!touched.has(file)) {
          provider.files.delete(file);
          this.dirty = true;
        }
      }
    }
    this.touched.clear();
  }

  /** Persist the cache as JSON (atomic replace, best effort). Skips rewrite when nothing changed. */
  async save() {
    if (!this.dirty && this.persisted) return;
    const payload = { format: CACHE_FORMAT, savedAt: Date.now(), providers: {} };
    for (const [id, provider] of this.providers) {
      payload.providers[id] = { cacheVersion: provider.cacheVersion, files: Object.fromEntries(provider.files) };
    }
    // A read-only data directory must not fail a scan.
    const ok = await writeTextAtomic(this.filePath, JSON.stringify(payload));
    if (ok) {
      this.dirty = false;
      this.persisted = true;
      try {
        const st = await fs.stat(this.filePath);
        rememberWarmCache(this.filePath, st.size, st.mtimeMs, this.rowsKey, this._versionsKey, this.providers);
      } catch {
        // ignore stat errors
      }
    }
  }

  /** @param {string} providerId */
  clearProvider(providerId) {
    if (this.providers.delete(providerId)) this.dirty = true;
    this.touched.delete(providerId);
  }

  /** Number of files currently cached (diagnostics). */
  size() {
    let total = 0;
    for (const provider of this.providers.values()) total += provider.files.size;
    return total;
  }
}

/** @param {string} dataDir @returns {string} */
export function cachePathIn(dataDir) {
  return join(dataDir, 'scan-cache.json');
}
