// GENERATED from shared/host/scan-in-worker.js. Edit that file, then run: node scripts/sync-shared.mjs
import { Worker } from 'node:worker_threads';

const WORKER_IDLE_MS = 120_000;
/** @type {Map<string, { worker: Worker, busy: boolean, idleTimer: ReturnType<typeof setTimeout>|null }>} */
const warmPool = new Map();
let nextJobId = 1;

function dropEntry(key, entry) {
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
  if (warmPool.get(key) === entry) warmPool.delete(key);
}

/**
 * Run one scan on a worker thread (see scan-worker.js for why it must leave the Host thread).
 * Reuses a warm idle worker per workerUrl (unref'd + 2 min idle timeout) so repeat refreshes avoid
 * the Windows Worker isolate / ESM module graph / cache reload cold floor.
 * @param {URL} workerUrl
 * @param {{dataDir: string, config: Record<string, unknown>, onWorker: (worker: Worker|null) => void}} options
 * @returns {Promise<any>} the finished snapshot
 */
export function runScanInWorker(workerUrl, { dataDir, config, onWorker }) {
  const key = String(workerUrl);
  // Profile config is plain YAML data; a JSON round-trip drops anything a worker cannot clone.
  const clonedConfig = JSON.parse(JSON.stringify(config ?? {}));
  const existing = warmPool.get(key);
  let entry;
  if (existing && !existing.busy) {
    entry = existing;
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
    entry.worker.ref();
  } else {
    const worker = new Worker(workerUrl);
    entry = { worker, busy: false, idleTimer: null };
    if (!existing) {
      warmPool.set(key, entry);
      worker.once('exit', () => dropEntry(key, entry));
    }
  }
  const isPooled = warmPool.get(key) === entry;
  entry.busy = true;
  const { worker } = entry;
  onWorker?.(worker);
  const jobId = nextJobId++;

  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = (terminateNow) => {
      worker.off('message', onMessage);
      worker.off('error', onError);
      worker.off('exit', onExit);
      entry.busy = false;
      if (terminateNow || !isPooled) {
        dropEntry(key, entry);
        onWorker?.(null);
        void worker.terminate();
      } else {
        worker.unref();
        entry.idleTimer = setTimeout(() => {
          if (!entry.busy) {
            dropEntry(key, entry);
            onWorker?.(null);
            void worker.terminate();
          }
        }, WORKER_IDLE_MS);
        entry.idleTimer.unref?.();
      }
    };
    const settle = (fn, value, terminateNow) => {
      if (settled) return;
      settled = true;
      cleanup(terminateNow);
      fn(value);
    };
    const onMessage = (message) => {
      if (!message || message.id !== jobId) return;
      if (message.ok) settle(resolve, message.snapshot, false);
      else settle(reject, new Error(`scan worker failed: ${message.error ?? 'unknown error'}`), false);
    };
    const onError = (error) => settle(reject, error, true);
    const onExit = (code) => {
      dropEntry(key, entry);
      onWorker?.(null);
      if (!settled) {
        settled = true;
        worker.off('message', onMessage);
        worker.off('error', onError);
        entry.busy = false;
        reject(new Error(`scan worker exited with code ${code} before reporting`));
      }
    };
    worker.on('message', onMessage);
    worker.once('error', onError);
    worker.once('exit', onExit);
    worker.postMessage({ id: jobId, dataDir, config: clonedConfig });
  });
}
