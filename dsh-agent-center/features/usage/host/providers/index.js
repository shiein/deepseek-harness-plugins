/**
 * Provider registry: discovers every `host/providers/*.js` module (except `_template.js`,
 * `self-test.mjs` and this file) and validates its shape. Dropping a new provider file into this
 * directory is enough for the dashboard to pick it up.
 */

import { readdir, stat } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKIP = new Set(['index.js', '_template.js', 'self-test.mjs']);
const CACHE_TTL_MS = 30_000;

/** @type {any[]|null} */
let cachedProviders = null;
let cachedAt = 0;
/** @type {Promise<any[]>|null} */
let inflightLoad = null;

/**
 * @returns {Promise<Array<{meta: import('../scanner-types.js').ProviderMeta, module?: any,
 *   error?: Error, scan?: Function}>>}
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
          return { ...module.meta, meta: module.meta, module, scan: module.scan };
        } catch (error) {
          return {
            meta: { id: fallbackId, name: fallbackId, color: '#8a8a8a' },
            error,
          };
        }
      }),
    );
    cachedProviders = providers;
    cachedAt = Date.now();
    return providers;
  })().finally(() => {
    inflightLoad = null;
  });
  return inflightLoad;
}
