/**
 * History provider registry: discovers every `host/providers/*.js` module (except `_template.js`,
 * `self-test.mjs` and this file) and validates its shape. Dropping a new provider file into this
 * directory is enough for the panel to pick it up.
 */

import { readdir, stat } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKIP = new Set(['index.js', '_template.js', 'self-test.mjs']);
const CACHE_TTL_MS = 30_000;

/** @type {any[]|null} */
let cachedProviders = null;
/** @type {Map<string, any>|null} */
let cachedById = null;
let cachedAt = 0;
/** @type {Promise<any[]>|null} */
let inflightLoad = null;

/**
 * @returns {Promise<Array<{meta: any, module?: any, error?: Error,
 *   scan?: (ctx: import('../types.js').ScanContext) => Promise<{sources: any[], sessions: any[]}>,
 *   readMessages?: (ctx: import('../types.js').ScanContext, session: any) => Promise<{messages: any[]}>}>>}
 */
export async function loadProviders() {
  const now = Date.now();
  if (cachedProviders && now - cachedAt < CACHE_TTL_MS) return cachedProviders;
  if (inflightLoad) return inflightLoad;
  inflightLoad = (async () => {
    let entries = [];
    try {
      entries = await readdir(HERE, { withFileTypes: true });
    } catch {
      return [];
    }
    const files = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.js') && !entry.name.startsWith('_') && !SKIP.has(entry.name))
      .map((entry) => entry.name)
      .sort();
    const providers = await Promise.all(
      files.map(async (file) => {
        const fallbackId = file.replace(/\.js$/, '');
        try {
          const filePath = join(HERE, file);
          let revision = 0;
          try {
            revision = Math.round((await stat(filePath)).mtimeMs);
          } catch {
            revision = 0;
          }
          const module = await import(`${pathToFileURL(filePath).href}?m=${revision}`);
          if (!module || typeof module.scan !== 'function' || !module.meta || typeof module.meta.id !== 'string') {
            throw new Error('module must export `meta` (with id) and `scan(ctx)`');
          }
          return { ...module.meta, meta: module.meta, module, scan: module.scan, readMessages: module.readMessages };
        } catch (error) {
          return {
            meta: { id: fallbackId, name: fallbackId, color: '#8a8a8a' },
            error,
          };
        }
      }),
    );
    cachedProviders = providers;
    cachedById = new Map();
    for (const p of providers) {
      if (p?.meta?.id) cachedById.set(p.meta.id, p);
    }
    cachedAt = Date.now();
    return providers;
  })().finally(() => {
    inflightLoad = null;
  });
  return inflightLoad;
}

/** O(1) cached lookup for transcript reads (avoids re-statting all 25 provider files per session). */
export async function getProviderById(agentId) {
  if (!cachedById) await loadProviders();
  const hit = cachedById?.get(agentId);
  if (hit) return hit;
  // Refresh if cache expired and ID wasn't found.
  if (Date.now() - cachedAt >= CACHE_TTL_MS) {
    await loadProviders();
    return cachedById?.get(agentId) || null;
  }
  return null;
}
