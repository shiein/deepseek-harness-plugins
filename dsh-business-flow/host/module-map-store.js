/**
 * Each map has one publication point. Current data, undo data and the optional paused
 * generation must change together, even if a rename fails. The menu is derived from
 * these files, so a second index write cannot turn a successful commit into an error.
 */
import * as disk from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import {
  MAP_ID_RE, MODULE_MAP_RULES_VERSION, assertValidMapId, baselineFingerprint, moduleMapError, projectRootHash,
  storageKeyFor, validateMapSnapshot,
} from './module-map-schema.js';

export function defaultModulesBaseDir(env = process.env) {
  return join(env.DSH_HOME || join(homedir(), '.dsh'), 'business-flow', 'modules');
}

const corrupt = (message) => moduleMapError('corrupt_snapshot', message, 500);
const conflict = () => moduleMapError('version_conflict', 'Module map changed. Check for updates again.', 409);
const DRAFT_FORBIDDEN_KEYS = new Set(['excerpt', 'changeExcerpt', 'prompt', 'response', 'rawResponse', 'completion']);

function draftContainsSource(value) {
  if (Array.isArray(value)) return value.some(draftContainsSource);
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, item]) => DRAFT_FORBIDDEN_KEYS.has(key) || draftContainsSource(item));
}

export function createModuleMapStore(deps = {}) {
  const baseDir = deps.baseDir ?? defaultModulesBaseDir();
  const fs = { ...disk, ...deps.fs };
  const now = deps.now ?? Date.now;
  const resolveProjectDir = (root) => join(baseDir, projectRootHash(root));

  function pathsForMap(root, id) {
    const mapId = assertValidMapId(id);
    const projectDir = resolveProjectDir(root);
    const mapDir = join(projectDir, mapId);
    return { projectDir, mapDir, mapId, snapshotFile: join(mapDir, 'snapshot.json') };
  }

  function resolveStoragePaths(root, instruction = '') {
    const key = storageKeyFor(root, instruction);
    return { ...key, ...pathsForMap(root, key.mapId) };
  }

  async function checkEntry(path, directory) {
    try {
      const info = await fs.lstat(path);
      if (directory ? !info.isDirectory() : !info.isFile()) throw corrupt('Unexpected file type in map storage: ' + path);
      return true;
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  }

  function verify(snapshot, root, id) {
    const result = validateMapSnapshot(snapshot);
    if (!result.valid) throw corrupt('Invalid module map: ' + result.errors.slice(0, 3).join(', '));
    if (snapshot.realRoot !== root || snapshot.mapId !== id || storageKeyFor(root, snapshot.instruction).mapId !== id) {
      throw corrupt('Map identity does not match its storage slot');
    }
    return snapshot;
  }

  async function read(root, id) {
    const paths = pathsForMap(root, id);
    const empty = { formatVersion: 1, current: null, previous: null, draft: null };
    if (!await checkEntry(paths.projectDir, true) || !await checkEntry(paths.mapDir, true)
      || !await checkEntry(paths.snapshotFile, false)) return empty;
    let data;
    try {
      data = JSON.parse(await fs.readFile(paths.snapshotFile, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return empty;
      throw corrupt('Cannot read module map ' + id + (error.code ? ' (' + error.code + ')' : ' (invalid JSON)'));
    }
    return validatePublication(data, root, id);
  }

  function validatePublication(data, root, id) {
    if (data?.formatVersion !== 1 || (!data.current && !data.draft) || data.draft === undefined) throw corrupt('Unrecognized module map: ' + id);
    if (data.current !== null) verify(data.current, root, id);
    if (data.previous !== null) verify(data.previous, root, id);
    if (data.draft !== null) {
      const draft = data.draft;
      const validPhase = draft.phase === undefined || ['skeleton', 'assign'].includes(draft.phase);
      const validSkeleton = draft.skeleton === undefined
        || (draft.skeleton && typeof draft.skeleton === 'object' && !Array.isArray(draft.skeleton));
      const validAction = draft.action === undefined || ['generate', 'update'].includes(draft.action);
      if (draft?.formatVersion !== 1 || draft.realRoot !== root || draft.mapId !== id
          || !Array.isArray(draft.rows) || !Number.isInteger(draft.next) || draft.next < 0
          || !validPhase || !validSkeleton || !validAction || draftContainsSource(draft)
          || storageKeyFor(root, draft.instruction).mapId !== id) {
        throw corrupt('Invalid module map draft: ' + id);
      }
    }
    return data;
  }

  async function publish(root, id, data, signal) {
    const { mapDir, snapshotFile } = pathsForMap(root, id);
    await fs.mkdir(mapDir, { recursive: true, mode: 0o700 });
    await checkEntry(mapDir, true);
    const tmp = snapshotFile + '.' + randomUUID() + '.tmp';
    try {
      await fs.writeFile(tmp, JSON.stringify(data), { encoding: 'utf8', mode: 0o600, flag: 'wx', signal });
      signal?.throwIfAborted();
      await fs.rename(tmp, snapshotFile);
      menus.delete(snapshotFile);
    } catch (error) {
      await fs.rm(tmp, { force: true });
      throw error;
    }
  }

  // Project deletes and map publications use the same short critical section.
  // Scanning and LLM calls always happen outside this lock.
  const pidIsAlive = deps.pidAlive ?? ((pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return error?.code !== 'ESRCH';
    }
  });

  function parseLockPayload(text) {
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      return null;
    }
    // Legacy locks contain only a PID. Never signal a process group or an
    // invalid PID, even when the file is truncated or malformed.
    const pid = typeof value === 'number' ? value : value?.pid;
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) return null;
    return { pid, token: value?.token };
  }

  async function inspectLockFile(path) {
    try {
      const info = await fs.lstat(path);
      if (!info.isFile() || info.size > 1024) return 'foreign';
      const payload = parseLockPayload(await fs.readFile(path, 'utf8'));
      if (!payload) return 'foreign';
      return pidIsAlive(payload.pid) ? 'active' : 'stale';
    } catch (error) {
      if (error.code === 'ENOENT') return 'missing';
      throw error;
    }
  }

  async function releaseOwnedFile(path, token) {
    try {
      const info = await fs.lstat(path);
      if (!info.isFile() || info.size > 1024) return undefined;
      const payload = parseLockPayload(await fs.readFile(path, 'utf8'));
      if (payload?.token === token) await fs.unlink(path);
      return undefined;
    } catch (error) {
      return error?.code === 'ENOENT' ? undefined : error;
    }
  }

  async function recoverStaleLockFile(path, depth = 0) {
    if (depth >= 3) return false;
    const guard = path + '.repair';
    const token = randomUUID();
    try {
      await fs.writeFile(guard, JSON.stringify({ pid: process.pid, token, createdAt: new Date(now()).toISOString() }), {
        encoding: 'utf8', flag: 'wx', mode: 0o600,
      });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (!await recoverStaleLockFile(guard, depth + 1)) return false;
      return recoverStaleLockFile(path, depth + 1);
    }
    try {
      const state = await inspectLockFile(path);
      if (state === 'missing') return true;
      if (state !== 'stale') return false;
      await fs.unlink(path);
      return true;
    } finally {
      const error = await releaseOwnedFile(guard, token);
      if (error) throw error;
    }
  }

  async function acquireLock(lock) {
    const token = randomUUID();
    const payload = JSON.stringify({ pid: process.pid, token, createdAt: new Date(now()).toISOString() });
    const busy = () => moduleMapError('lock_busy', 'Map storage is busy. Check the owner of ' + lock + ' if this persists.', 409);
    try {
      await fs.writeFile(lock, payload, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      return token;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    const state = await inspectLockFile(lock);
    if (state !== 'missing' && (state !== 'stale' || !await recoverStaleLockFile(lock))) throw busy();
    try {
      await fs.writeFile(lock, payload, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      return token;
    } catch (error) {
      if (error.code === 'EEXIST') throw busy();
      throw error;
    }
  }

  async function locked(root, callback) {
    const projectDir = resolveProjectDir(root);
    await fs.mkdir(projectDir, { recursive: true, mode: 0o700 });
    await checkEntry(projectDir, true);
    const lock = join(projectDir, '.lock');
    const token = await acquireLock(lock);
    let result;
    let callbackError;
    try {
      result = await callback(projectDir);
    } catch (error) {
      callbackError = error;
    }
    const releaseError = await releaseOwnedFile(lock, token);
    if (callbackError) throw callbackError;
    if (releaseError) throw releaseError;
    return result;
  }

  // The project picker and map menu share only validated metadata. Never use
  // this cache for evidence, reads for mutation, or version/undo decisions.
  const menus = new Map();
  async function menuEntry(rootHash, id) {
    const dir = join(baseDir, rootHash, id);
    const file = join(dir, 'snapshot.json');
    if (!await checkEntry(dir, true)) return null;
    let info;
    try {
      info = await fs.lstat(file, { bigint: true });
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw corrupt('Cannot inspect module map ' + id);
    }
    if (!info.isFile()) throw corrupt('Unexpected file type in map storage: ' + file);
    const stamp = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
    const cached = menus.get(file);
    if (cached?.stamp === stamp) return cached.entry;
    let data;
    try {
      data = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw corrupt('Cannot read module map ' + id);
    }
    const realRoot = (data?.current ?? data?.draft)?.realRoot;
    if (typeof realRoot !== 'string' || !isAbsolute(realRoot) || projectRootHash(realRoot) !== rootHash) {
      throw corrupt('Map identity does not match its storage slot');
    }
    const { current, draft, updatedAt } = validatePublication(data, realRoot, id);
    const entry = {
      realRoot, draftAt: draft?.updatedAt,
      map: {
        mapId: id, instruction: current?.instruction ?? draft?.instruction ?? '',
        version: current?.version ?? 0, generatedAt: current?.generatedAt ?? '',
        updatedAt, scanState: current?.baseline.scanState, nodeCount: current?.nodes.length ?? 0,
        rulesVersion: current?.rulesVersion ?? 0,
        needsUpgrade: Boolean(current && (current.rulesVersion < MODULE_MAP_RULES_VERSION
          || current.evidence.some(item => item.legacyRole))),
        hasDraft: Boolean(draft), corrupt: false,
      },
    };
    if (menus.size >= 128) menus.delete(menus.keys().next().value);
    menus.set(file, { stamp, entry });
    return entry;
  }

  async function mapIds(projectDir) {
    if (!await checkEntry(projectDir, true)) return [];
    const entries = await fs.readdir(projectDir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory() && MAP_ID_RE.test(entry.name)).map(entry => entry.name);
  }

  async function removeMap(root, id) {
    const { snapshotFile, mapDir } = pathsForMap(root, id);
    if (!await checkEntry(mapDir, true) || !await checkEntry(snapshotFile, false)) return false;
    await fs.unlink(snapshotFile);
    menus.delete(snapshotFile);
    try {
      await fs.rmdir(mapDir);
    } catch (error) {
      if (error.code !== 'ENOTEMPTY' && error.code !== 'ENOENT') throw error;
    }
    return true;
  }

  return {
    baseDir, resolveStoragePaths, resolveProjectDir,
    /**
     * Inventory every stored project without trusting the directory names as paths. Corrupt or
     * symlinked entries are skipped and counted; no instruction, graph, evidence, or source rows
     * leave the store in this metadata-only projection.
     */
    async listStoredProjects() {
      const projects = new Map();
      let corruptCount = 0;
      let rootEntries;
      try {
        rootEntries = await fs.readdir(baseDir, { withFileTypes: true });
      } catch (error) {
        if (error.code === 'ENOENT') return { projects: [], corruptCount };
        throw error;
      }
      for (const rootEntry of rootEntries) {
        if (!rootEntry.isDirectory() || !MAP_ID_RE.test(rootEntry.name)) continue;
        const projectDir = join(baseDir, rootEntry.name);
        let mapEntries;
        try {
          mapEntries = await fs.readdir(projectDir, { withFileTypes: true });
        } catch (error) {
          if (error.code !== 'ENOENT') corruptCount++;
          continue;
        }
        for (const mapEntry of mapEntries) {
          if (!mapEntry.isDirectory() || !MAP_ID_RE.test(mapEntry.name)) continue;
          let entry;
          try {
            entry = await menuEntry(rootEntry.name, mapEntry.name);
          } catch (error) {
            if (error.code !== 'corrupt_snapshot') throw error;
            corruptCount++;
            continue;
          }
          if (!entry) continue;
          const { realRoot, map, draftAt } = entry;
          const row = projects.get(realRoot) ?? { realRoot, mapCount: 0, draftCount: 0, updatedAt: '' };
          if (map.version) row.mapCount++;
          if (map.hasDraft) row.draftCount++;
          const stamps = [map.updatedAt, map.generatedAt, draftAt]
            .filter(value => typeof value === 'string' && !Number.isNaN(Date.parse(value)));
          for (const stamp of stamps) {
            if (row.updatedAt === '' || Date.parse(stamp) > Date.parse(row.updatedAt)) row.updatedAt = stamp;
          }
          projects.set(realRoot, row);
        }
      }
      return {
        projects: [...projects.values()].sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0)),
        corruptCount,
      };
    },
    async listMaps(root) {
      const maps = [];
      for (const id of await mapIds(resolveProjectDir(root))) {
        try {
          const entry = await menuEntry(projectRootHash(root), id);
          if (!entry) continue;
          if (entry.realRoot !== root) throw corrupt('Map root mismatch');
          maps.push({ ...entry.map });
        } catch (error) {
          if (error.code !== 'corrupt_snapshot') throw error;
          maps.push({ mapId: id, instruction: '', version: 0, updatedAt: '', corrupt: true, error: error.code });
        }
      }
      maps.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      return { maps, lastUsedMapId: maps.find(m => !m.corrupt && m.version)?.mapId ?? maps[0]?.mapId ?? null };
    },
    async readPublication(root, id) { return read(root, id); },
    async readSnapshot(root, id) {
      const { current, previous } = await read(root, id);
      return current && { ...current, canUndo: Boolean(previous) };
    },
    async readBackup(root, id) { return (await read(root, id)).previous; },
    async readDraft(root, id) { return (await read(root, id)).draft; },
    async commitSnapshot(root, id, snapshot, options = {}) {
      return locked(root, async () => {
        const { current } = await read(root, id);
        if (options.expectedVersion !== undefined && options.expectedVersion !== (current?.version ?? 0)) throw conflict();
        if (options.expectedFingerprint !== undefined && current &&
            options.expectedFingerprint !== baselineFingerprint(current.baseline)) throw conflict();
        if (options.instruction !== undefined && snapshot.instruction !== options.instruction) throw conflict();
        if (snapshot.version !== (current?.version ?? 0) + 1) throw conflict();
        verify(snapshot, root, id);
        const { canUndo, ...next } = snapshot;
        await publish(root, id, { formatVersion: 1, current: next, previous: current,
          draft: null, updatedAt: new Date(now()).toISOString() }, options.signal);
        return { ...next, canUndo: Boolean(current) };
      });
    },
    async saveDraft(root, id, draft, signal) {
      return locked(root, async () => {
        const data = await read(root, id);
        if (draft.baseVersion !== undefined && (draft.baseVersion ?? 0) !== (data.current?.version ?? 0)) throw conflict();
        if (draftContainsSource(draft)) throw corrupt('Module map draft cannot persist source excerpts or raw model replies');
        const updatedAt = new Date(now()).toISOString();
        const stored = { ...draft, formatVersion: 1, realRoot: root, mapId: id, updatedAt };
        await publish(root, id, { ...data, draft: stored, updatedAt: data.updatedAt ?? updatedAt }, signal);
        return stored;
      });
    },
    async undoSnapshot(root, id, options = {}) {
      return locked(root, async () => {
        const { current, previous } = await read(root, id);
        if (!current || !previous) throw moduleMapError('map_not_found', 'No previous map to restore', 404);
        if (options.expectedVersion !== undefined && options.expectedVersion !== current.version) throw conflict();
        const updatedAt = new Date(now()).toISOString();
        const restored = { ...previous, version: current.version + 1, restoredAt: updatedAt };
        await publish(root, id, { formatVersion: 1, current: restored, previous: null, draft: null, updatedAt });
        return { ...restored, canUndo: false };
      });
    },
    async deleteMap(root, id, options = {}) {
      assertValidMapId(id);
      return locked(root, async () => {
        if (options.expectedVersion !== undefined && (await read(root, id)).current?.version !== options.expectedVersion) {
          throw conflict();
        }
        return { removed: await removeMap(root, id), mapId: id };
      });
    },
    async deleteProjectMaps(root) {
      return locked(root, async dir => {
        let removedCount = 0;
        for (const id of await mapIds(dir)) if (await removeMap(root, id)) removedCount++;
        return { removed: removedCount > 0, removedCount };
      });
    },
  };
}
