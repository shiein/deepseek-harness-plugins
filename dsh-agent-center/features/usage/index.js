/**
 * Agent Token Usage — Host half.
 *
 * Serves the local usage snapshot of every supported AI coding agent through a small read-only
 * JSON API, and scans the local session files only when the browser asks for a refresh.
 *
 *   GET  /api/dsh-agent-usage/snapshot  -> last snapshot (from memory or last-scan.json)
 *   POST /api/dsh-agent-usage/scan      -> run one full scan and return the new snapshot
 *   GET  /api/dsh-agent-usage/health    -> plugin/route diagnostics
 *
 * The dashboard is embedded in the Agent Center panel.
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import manifest from '../../package.json' with { type: 'json' };
import { isLoopbackRequest } from './host/loopback.js';
import { runScanInWorker } from './host/scan-in-worker.js';
import { loadSnapshot } from './host/scanner.js';

const SCAN_WORKER_URL = new URL('./host/scan-worker.js', import.meta.url);

const ROUTES = {
  snapshot: '/api/dsh-agent-usage/snapshot',
  scan: '/api/dsh-agent-usage/scan',
  health: '/api/dsh-agent-usage/health',
};

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
};

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 */
function writeJson(res, status, body) {
  try {
    res.writeHead(status, JSON_HEADERS);
    res.end(JSON.stringify(body));
  } catch {
    // Socket may already be gone.
  }
}

/**
 * @param {string} dataDir
 * @returns {string}
 */
function resolveDataDir(config) {
  if (config && typeof config.dataDir === 'string' && config.dataDir.trim() !== '') return config.dataDir.trim();
  if (process.env.DSH_AGENT_USAGE_DATA_DIR) return process.env.DSH_AGENT_USAGE_DATA_DIR;
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh');
  return join(dshHome, 'agent-usage');
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, unknown>} [config]
 */
export function apply(ctx, config = {}) {
  const dataDir = resolveDataDir(config);
  /** @type {import('./host/scanner.js').Snapshot|null} */
  let snapshot = null;
  /** @type {Promise<void>|null} */
  let snapshotLoad = null;
  /** @type {Promise<{snapshot: import('./host/scanner.js').Snapshot}>|null} */
  let scanning = null;
  /** @type {import('node:worker_threads').Worker|null} */
  let activeWorker = null;

  const logger = typeof ctx.logger?.info === 'function' ? ctx.logger : null;
  const dataDirJson = JSON.stringify(dataDir);
  let cachedSnapRef = null;
  let cachedSnapJson = 'null';

  function writeSnapshotResponse(res, current, isScanning) {
    if (current !== cachedSnapRef) {
      cachedSnapRef = current;
      cachedSnapJson = current ? JSON.stringify(current) : 'null';
    }
    try {
      res.writeHead(200, JSON_HEADERS);
      res.end(`{"ok":true,"scanning":${isScanning},"dataDir":${dataDirJson},"snapshot":${cachedSnapJson}}`);
    } catch {
      // Socket may already be gone.
    }
  }

  /** Load the last persisted snapshot once (never scans). */
  async function getSnapshot() {
    if (snapshot !== null) return snapshot;
    snapshotLoad ??= loadSnapshot(dataDir).then((saved) => { snapshot ??= saved; });
    await snapshotLoad;
    return snapshot;
  }

  /** Run (or join) one scan. */
  function ensureScan() {
    if (scanning !== null) return scanning;
    scanning = (async () => {
      const result = await runScanInWorker(SCAN_WORKER_URL, { dataDir, config, onWorker: (worker) => { activeWorker = worker; } });
      snapshot = result;
      return { snapshot: result };
    })().finally(() => {
      scanning = null;
    });
    return scanning;
  }

  /** @type {import('@deepseek-ai/dsh-host-webserver').WebRoute[]} */
  const routes = [
    {
      kind: 'exact',
      path: ROUTES.snapshot,
      handler: async (request, response) => {
        if (!isLoopbackRequest(request)) {
          writeJson(response, 403, { ok: false, error: 'forbidden: loopback-only' });
          return;
        }
        if (request.method !== 'GET') {
          writeJson(response, 405, { ok: false, error: `method not allowed: ${request.method}` });
          return;
        }
        try {
          const current = await getSnapshot();
          writeSnapshotResponse(response, current, scanning !== null);
        } catch (error) {
          writeJson(response, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      },
    },
    {
      kind: 'exact',
      path: ROUTES.scan,
      handler: async (request, response) => {
        if (!isLoopbackRequest(request)) {
          writeJson(response, 403, { ok: false, error: 'forbidden: loopback-only' });
          return;
        }
        if (request.method !== 'POST') {
          writeJson(response, 405, { ok: false, error: `method not allowed: ${request.method}` });
          return;
        }
        try {
          const started = Date.now();
          const { snapshot: next } = await ensureScan();
          logger?.info?.(`[agent-usage] scan finished in ${Date.now() - started}ms: ${next.cells.length} cells, ${next.agents.length} agents`);
          writeSnapshotResponse(response, next, false);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          logger?.warn?.(`[agent-usage] scan failed: ${message}`);
          writeJson(response, 500, { ok: false, scanning: false, error: message });
        }
      },
    },
    {
      kind: 'exact',
      path: ROUTES.health,
      handler: async (request, response) => {
        if (!isLoopbackRequest(request)) {
          writeJson(response, 403, { ok: false, error: 'forbidden: loopback-only' });
          return;
        }
        if (request.method !== 'GET') {
          writeJson(response, 405, { ok: false, error: `method not allowed: ${request.method}` });
          return;
        }
        let current = null;
        try {
          current = await getSnapshot();
        } catch {
          current = null;
        }
        writeJson(response, 200, {
          ok: true,
          plugin: manifest.name,
          feature: 'usage',
          version: manifest.version,
          dataDir,
          scanning: scanning !== null,
          lastScannedAt: current?.scannedAt ?? null,
          agents: current?.agents?.length ?? 0,
        });
      },
    },
  ];

  ctx.effect(() => () => {
    // Plugin stop / hot reload: do not leave a scan worker reading databases in the background.
    void activeWorker?.terminate();
    activeWorker = null;
  }, 'agent-usage: scan worker');

  ctx.effect(() => {
    const disposers = routes.map((route) => ctx.webServer.register(route));
    logger?.info?.(`[agent-usage] mounted ${ROUTES.snapshot}, ${ROUTES.scan}, ${ROUTES.health}; dataDir=${dataDir}`);
    return () => {
      for (const dispose of disposers) dispose();
    };
  }, 'agent-usage: routes');
}
