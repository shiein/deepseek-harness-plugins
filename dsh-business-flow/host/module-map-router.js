/**
 * System Module Map — independent Host HTTP route table (`/api/dsh-business-flow/modules/*`).
 *
 * Returns route tuples `[suffix, methods, handler, bodyLimit?]` compatible with `index.js` so
 * all routes automatically reuse loopback checks, HTTP method checks, 512 KiB body limit,
 * JSON body parsing, AbortController cancellation, and structured error serialization.
 *
 * Clients never send full graphs or storage paths — only projectPath, instruction/mapId,
 * expectedVersion, nodeId, pagination, and confirmedScope.
 */

import {
  CHECK_MODE_SET, assertValidMapId,
  DEFAULT_NODE_FILES_LIMIT,
  DELETE_SCOPE_SET,
  MAX_NODE_FILES_LIMIT,
  checkInstructionSafety,
  moduleMapError,
  storageKeyFor,
  toCompactTree,
} from './module-map-schema.js';
import { createModuleMapStore } from './module-map-store.js';
import { createModuleMapScanner } from './module-map-scanner.js';
import { createModuleMapEngine } from './module-map-engine.js';
import { moduleChatContext } from './module-map-chat.js';

function optionalString(value) {
  return typeof value === 'string' ? value : '';
}

function requireNonEmptyString(value, fieldName) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw moduleMapError('invalid_request', `requires non-empty ${fieldName}`, 400);
  }
  return value.trim();
}

function requirePositiveInt(value, fieldName) {
  if (!Number.isInteger(value) || value < 1) {
    throw moduleMapError('invalid_request', `requires positive integer ${fieldName}`, 400);
  }
  return value;
}

function parsePagination(body) {
  const offset = body.offset === undefined ? 0 : Number(body.offset);
  const limit = body.limit === undefined ? DEFAULT_NODE_FILES_LIMIT : Number(body.limit);
  if (!Number.isInteger(offset) || offset < 0) {
    throw moduleMapError('invalid_request', 'offset must be a non-negative integer', 400);
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_NODE_FILES_LIMIT) {
    throw moduleMapError('invalid_request', `limit must be an integer between 1 and ${MAX_NODE_FILES_LIMIT}`, 400);
  }
  return { offset, limit };
}

/**
 * Build the `/modules/*` route table with injectable dependencies.
 *
 * @param {object} ctx DSH Host context.
 * @param {object} [deps]
 * @param {(raw: unknown) => string} deps.resolveProjectPath Required project path validator from index.js.
 * @param {(abs: string) => Promise<string>} deps.realRootOf Canonical real-path resolver from index.js.
 * @param {object} [deps.store] Override `createModuleMapStore`.
 * @param {object} [deps.scanner] Override `createModuleMapScanner`.
 * @param {object} [deps.engine] Override `createModuleMapEngine`.
 * @param {(path: string) => boolean} [deps.isSecretFile] Shared secret path predicate.
 * @param {(text: string, ext: string) => string} [deps.redactSecrets] Shared secret redactor.
 */
export function createModuleMapRoutes(ctx, deps = {}) {
  const resolveProjectPath = deps.resolveProjectPath;
  const realRootOf = deps.realRootOf;
  if (typeof resolveProjectPath !== 'function' || typeof realRootOf !== 'function') {
    throw new TypeError('createModuleMapRoutes requires deps.resolveProjectPath');
  }

  const store = deps.store ?? createModuleMapStore(deps.storeDeps);
  const scanner = deps.scanner ?? createModuleMapScanner({
    isSecretFile: deps.isSecretFile,
    redactSecrets: deps.redactSecrets,
    ...deps.scannerDeps,
  });
  const engine = deps.engine ?? createModuleMapEngine({
    ctx,
    store,
    scanner,
    ...deps.engineDeps,
  });

  async function resolveRealRoot(body) {
    const projectPath = resolveProjectPath(body.projectPath);
    return realRootOf(projectPath);
  }

  function resolveMapLookup(realRoot, body) {
    const explicitMapId = optionalString(body.mapId).trim();
    if (body.mapId !== undefined) return { mapId: assertValidMapId(explicitMapId) };
    const key = storageKeyFor(realRoot, optionalString(body.instruction));
    return { mapId: key.mapId, instruction: key.normalizedInstruction };
  }

  function validateInstructionOrThrow(rawInstruction) {
    if (rawInstruction !== undefined && typeof rawInstruction !== 'string') {
      throw moduleMapError('invalid_instruction', 'instruction must be a string', 400);
    }
    const check = checkInstructionSafety(optionalString(rawInstruction));
    if (!check.ok) throw moduleMapError(check.code, check.message, 400);
    return check.normalized;
  }

  return [
    // List saved maps for a project (metadata only, 0 LLM calls).
    ['/modules/list', ['POST'], async (body) => {
      const realRoot = await resolveRealRoot(body);
      const result = await store.listMaps(realRoot);
      return {
        realRoot,
        maps: Array.isArray(result?.maps) ? result.maps : [],
        lastUsedMapId: result?.lastUsedMapId ?? null,
      };
    }],

    // Load compact tree for a saved map (0 LLM calls).
    ['/modules/get', ['POST'], async (body) => {
      const realRoot = await resolveRealRoot(body);
      const { mapId } = resolveMapLookup(realRoot, body);
      const publication = typeof store.readPublication === 'function'
        ? await store.readPublication(realRoot, mapId)
        : {
          current: await store.readSnapshot(realRoot, mapId),
          draft: typeof store.readDraft === 'function' ? await store.readDraft(realRoot, mapId) : null,
        };
      const snapshot = publication.current && 'previous' in publication
        ? { ...publication.current, canUndo: Boolean(publication.previous) }
        : publication.current;
      const draft = publication.draft ?? null;
      return {
        realRoot,
        mapId,
        map: snapshot ? toCompactTree(snapshot) : null,
        hasDraft: Boolean(draft), draftAction: draft?.action,
      };
    }],

    // Paginated evidence & related file details for one node (0 LLM calls).
    ['/modules/node-files', ['POST'], async (body) => {
      const realRoot = await resolveRealRoot(body);
      const { mapId } = resolveMapLookup(realRoot, body);
      const nodeId = requireNonEmptyString(body.nodeId, 'nodeId');
      const pagination = parsePagination(body);
      const snapshot = await store.readSnapshot(realRoot, mapId);
      if (snapshot === null) throw moduleMapError('map_not_found', `module map "${mapId}" not found`, 404);
      if (body.expectedVersion !== undefined && body.expectedVersion !== snapshot.version) {
        throw moduleMapError('version_conflict', '地图已更新，请重新打开。', 409);
      }
      const page = await scanner.getNodeFiles(snapshot, nodeId, pagination);
      return { realRoot, mapId, nodeId, ...page };
    }],

    // Only resolve the clicked map revision. Re-check the shortlisted files locally, without AI.
    ['/modules/chat-context', ['POST'], async (body, signal) => {
      const realRoot = await resolveRealRoot(body);
      const mapId = assertValidMapId(body.mapId);
      const snapshot = await store.readSnapshot(realRoot, mapId);
      if (!snapshot || snapshot.realRoot !== realRoot || snapshot.version !== requirePositiveInt(body.expectedVersion, 'expectedVersion')) {
        throw moduleMapError('version_conflict', '地图已更新，请重新打开。', 409);
      }
      return { realRoot, mapId, ...await moduleChatContext(snapshot, scanner, body, signal) };
    }],

    // Revalidate membership and real path on click, including when a source was replaced by a link.
    ['/modules/open-file', ['POST'], async (body, signal) => {
      const realRoot = await resolveRealRoot(body);
      const { mapId } = resolveMapLookup(realRoot, body);
      const snapshot = await store.readSnapshot(realRoot, mapId);
      if (!snapshot || snapshot.version !== requirePositiveInt(body.expectedVersion, 'expectedVersion')) {
        throw moduleMapError('version_conflict', '地图已更新，请重新打开。', 409);
      }
      const file = requireNonEmptyString(body.file, 'file');
      // Directory rows without an owner are restricted to the stored static index.
      const items = body.unassigned === true
        ? (snapshot.coverage?.unassignedPages ?? []).filter(page => page.file === file && page.kind === 'page').slice(0, 1)
        : (await scanner.getNodeFiles(snapshot, requireNonEmptyString(body.nodeId, 'nodeId'), { file, limit: 1 })).items;
      const [entry] = await scanner.verifyEvidenceBatch(realRoot, items, {}, signal);
      if (!entry?.verification?.fileExists) throw moduleMapError('invalid_request', '文件已失效，请检查更新。', 404);
      return deps.openFile({ projectPath: realRoot, file: entry.file });
    }],

    // Local change check against saved baseline (0 LLM calls).
    ['/modules/check', ['POST'], async (body, signal) => {
      const realRoot = await resolveRealRoot(body);
      const { mapId } = resolveMapLookup(realRoot, body);
      const mode = body.mode === undefined ? 'full' : String(body.mode);
      if (!CHECK_MODE_SET.has(mode)) {
        throw moduleMapError('invalid_request', `check mode must be "quick" or "full", got "${mode}"`, 400);
      }
      const snapshot = await store.readSnapshot(realRoot, mapId);
      if (snapshot === null) throw moduleMapError('map_not_found', `module map "${mapId}" not found`, 404);
      const { discovery, ...report } = await scanner.checkChanges(realRoot, snapshot.baseline, { mode, snapshot }, signal);
      return { realRoot, mapId, version: snapshot.version, report };
    }],

    ['/modules/progress', ['POST'], async (body) => {
      const realRoot = await resolveRealRoot(body);
      return {
        realRoot,
        progress: typeof engine.getProgress === 'function' ? engine.getProgress(realRoot) : null,
      };
    }],

    // Zero-LLM pre-flight plan & cost estimate for generate or incremental update.
    ['/modules/plan', ['POST'], async (body, signal) => {
      const realRoot = await resolveRealRoot(body);
      const action = body.action === undefined ? 'generate' : String(body.action);
      if (action !== 'generate' && action !== 'update') {
        throw moduleMapError('invalid_request', `plan action must be "generate" or "update", got "${action}"`, 400);
      }
      if (action === 'generate') {
        const instruction = validateInstructionOrThrow(body.instruction);
        const plan = await engine.planBuild(realRoot, instruction, {}, signal);
        return { realRoot, action, plan };
      }
      const { mapId } = resolveMapLookup(realRoot, body);
      const expectedVersion = requirePositiveInt(body.expectedVersion, 'expectedVersion');
      const plan = await engine.planUpdate(realRoot, mapId, expectedVersion, {}, signal);
      return { realRoot, action, mapId, plan };
    }],

    // Full build or resume a budget-paused generation draft.
    ['/modules/generate', ['POST'], async (body, signal) => {
      const realRoot = await resolveRealRoot(body);
      const instruction = validateInstructionOrThrow(body.instruction);
      const result = await engine.generateMap(realRoot, instruction, {
        confirmedScope: body.confirmedScope,
      }, signal);
      return {
        realRoot,
        status: result?.status ?? 'completed',
        map: result?.snapshot ? toCompactTree(result.snapshot) : (result?.map ?? null),
        audit: result?.audit ?? null,
        draft: result?.draft ?? null,
      };
    }],

    // Scoped incremental update with CAS version check.
    ['/modules/update', ['POST'], async (body, signal) => {
      const realRoot = await resolveRealRoot(body);
      const { mapId } = resolveMapLookup(realRoot, body);
      const expectedVersion = requirePositiveInt(body.expectedVersion, 'expectedVersion');
      const result = await engine.applyIncrementalUpdate(realRoot, mapId, expectedVersion, body.confirmedScope, {}, signal);
      return {
        realRoot,
        mapId,
        status: result?.status ?? 'completed',
        map: result?.snapshot ? toCompactTree(result.snapshot) : (result?.map ?? null),
        audit: result?.audit ?? null,
        draft: result?.draft ?? null,
      };
    }],

    // Undo the most recent update (restores map + baseline together).
    ['/modules/undo', ['POST'], async (body) => {
      const realRoot = await resolveRealRoot(body);
      if (engine.isBusy?.(realRoot)) throw moduleMapError('lock_busy', '请先取消生成任务。', 409);
      const { mapId } = resolveMapLookup(realRoot, body);
      const expectedVersion = body.expectedVersion === undefined
        ? undefined
        : requirePositiveInt(body.expectedVersion, 'expectedVersion');
      const restored = await store.undoSnapshot(realRoot, mapId, { expectedVersion });
      return {
        realRoot,
        mapId,
        map: restored ? toCompactTree(restored) : null,
      };
    }],

    // Delete either one map (including draft & backup) or all module maps for this project.
    ['/modules/delete', ['POST'], async (body) => {
      const realRoot = await resolveRealRoot(body);
      if (engine.isBusy?.(realRoot)) throw moduleMapError('lock_busy', '请先取消生成任务。', 409);
      const scope = body.scope;
      if (scope === 'map') assertValidMapId(body.mapId);
      if (!DELETE_SCOPE_SET.has(scope)) {
        throw moduleMapError('invalid_request', `delete scope must be "map" or "project", got "${scope}"`, 400);
      }
      if (scope === 'project') {
        const deleted = await store.deleteProjectMaps(realRoot);
        return { realRoot, scope, deleted };
      }
      const { mapId } = resolveMapLookup(realRoot, body);
      const deleted = await store.deleteMap(realRoot, mapId, { expectedVersion: body.expectedVersion });
      return { realRoot, scope, mapId, deleted };
    }],
  ];
}
