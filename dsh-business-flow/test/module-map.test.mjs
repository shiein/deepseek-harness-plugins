/**
 * Contract tests for System Module Map routes, schema validation, and DI wiring.
 *
 *   node --test test/module-map.test.mjs
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { apply } from '../index.js';
import {
  MODULE_MAP_FORMAT_VERSION,
  MODULE_MAP_RULES_VERSION,
  checkInstructionSafety,
  isSecretFile,
  redactSecrets,
  instructionHash,
  normalizeInstruction,
  storageKeyFor,
  toCompactTree,
  validateMapSnapshot,
} from '../host/module-map-schema.js';
import { createModuleMapStore } from '../host/module-map-store.js';

const tmpRoot = mkdtempSync(join(tmpdir(), 'bf-mm-skel-'));
after(() => rmSync(tmpRoot, { recursive: true, force: true }));
const projectDir = join(tmpRoot, 'sample-project');
mkdirSync(projectDir, { recursive: true });

function mountRoutes(moduleMapDeps) {
  const routes = new Map();
  apply(
    {
      get: () => undefined,
      webServer: {
        register: (route) => {
          routes.set(route.path, route.handler);
          return () => {};
        },
      },
      effect: (fn) => fn(),
      logger: { warn() {} },
    },
    moduleMapDeps ? { moduleMapDeps } : undefined,
  );
  return routes;
}

async function invoke(routes, path, { method = 'POST', body, remoteAddress = '127.0.0.1', rawText } = {}) {
  const handler = routes.get(path);
  assert.ok(handler, `route should be registered: ${path}`);
  const request = new EventEmitter();
  request.method = method;
  request.socket = { remoteAddress };
  request.headers = { host: '127.0.0.1:3080' };
  request[Symbol.asyncIterator] = async function* chunks() {
    if (rawText !== undefined) yield Buffer.from(rawText, 'utf8');
    else if (body !== undefined) yield Buffer.from(JSON.stringify(body), 'utf8');
  };
  let status = 0;
  let text = '';
  const response = new EventEmitter();
  response.writeHead = (code) => {
    status = code;
    return response;
  };
  response.end = (chunk) => {
    text = String(chunk ?? '');
  };
  await handler(request, response);
  return { status, body: JSON.parse(text) };
}

function makeValidSnapshot(nodeCount = 3) {
  const nodes = [
    {
      id: 'mod_root',
      parentId: null,
      kind: 'module',
      name: 'Playback',
      summary: 'Video playback module',
      tags: [],
      alsoUsedIn: [],
      apiRefs: ['api_sum'],
      evidenceIds: ['ev_1'],
      needsVerification: false,
    },
    {
      id: 'api_sum',
      parentId: null,
      kind: 'api_summary',
      name: 'Backend APIs',
      summary: 'Aggregated backend API groups',
      evidenceIds: ['ev_1'],
    },
  ];
  for (let i = 2; i < nodeCount; i += 1) {
    nodes.push({
      id: `page_${i}`,
      parentId: 'mod_root',
      kind: i % 2 === 0 ? 'page' : 'feature',
      name: `Item ${i}`,
      summary: `Capability ${i}`,
      evidenceIds: ['ev_1'],
    });
  }
  return {
    formatVersion: MODULE_MAP_FORMAT_VERSION,
    rulesVersion: 1,
    mapId: instructionHash(''),
    realRoot: projectDir,
    instruction: '',
    version: 1,
    generatedAt: '2026-12-31T00:00:00.000Z',
    nodes,
    evidence: [
      {
        id: 'ev_1',
        appRoot: 'apps/web',
        file: 'apps/web/src/views/Playback.vue',
        role: 'page_entry',
        line: 12,
        symbol: 'PlaybackView',
        status: 'located',
        route: '/playback',
      },
    ],
    baseline: {
      scanState: 'complete',
      files: { 'apps/web/src/views/Playback.vue': { sha256: 'a'.repeat(64), size: 10, mtimeMs: 1 } },
    },
  };
}

test('schema normalizes instructions and derives stable storage keys without VCS state', () => {
  assert.equal(normalizeInstruction('  line1\r\nline2 \r '), 'line1\nline2');
  assert.match(instructionHash('   '), /^[0-9a-f]{16}$/);
  const k1 = storageKeyFor('/repo/app', 'split gateway\r\nignore demo');
  const k2 = storageKeyFor('/repo/app', '  split gateway\nignore demo  ');
  const k3 = storageKeyFor('/repo/app', 'different instruction');
  assert.equal(k1.compositeKey, k2.compositeKey);
  assert.notEqual(k1.compositeKey, k3.compositeKey);

  const safe = checkInstructionSafety('按业务能力分组，网关单列');
  assert.equal(safe.ok, true);
  const unsafe = checkInstructionSafety('use api_key=supersecretvalue12345');
  assert.equal(unsafe.ok, false);
  assert.equal(unsafe.code, 'instruction_contains_secret');

  const store = createModuleMapStore({ baseDir: join(tmpRoot, 'modules-store') });
  const paths = store.resolveStoragePaths(projectDir, '');
  assert.equal(paths.instructionHash, instructionHash(''));
  assert.match(paths.snapshotFile, /snapshot\.json$/);
});

test('schema validates snapshots (>40 nodes allowed), rejects cycles/duplicate api_summary, and compacts tree', () => {
  const big = makeValidSnapshot(55);
  assert.deepEqual(validateMapSnapshot(big), { valid: true, errors: [] });

  const compact = toCompactTree(big);
  assert.equal(compact.nodes.length, 55);
  assert.equal(compact.rulesVersion, 1);
  assert.equal(compact.needsUpgrade, true);
  assert.equal('baseline' in compact, false);
  assert.equal('evidence' in compact, false);
  assert.equal(compact.nodes[0].evidenceCount, 1);
  assert.equal(compact.nodes[0].fileCount, 1);
  assert.equal(compact.totalFileCount, 1);
  assert.equal(compact.nodes[0].ui?.hasFrontend, true);
  assert.equal(compact.nodes[0].ui?.pageCount, 1);
  assert.equal(compact.nodes[0].ui?.previewState, 'unverified');
  assert.equal(compact.nodes[0].ui?.previewCandidates?.[0]?.file, 'apps/web/src/views/Playback.vue');
  assert.equal(compact.nodes[0].ui?.previewCandidates?.[0]?.verified, false);

  const dupApi = makeValidSnapshot(3);
  dupApi.nodes.push({
    id: 'api_sum_2',
    parentId: null,
    kind: 'api_summary',
    name: 'Duplicate API Summary',
    summary: '',
    evidenceIds: [],
  });
  const dupResult = validateMapSnapshot(dupApi);
  assert.equal(dupResult.valid, false);
  assert.ok(dupResult.errors.some((e) => /at most one api_summary/.test(e)));

  const cyclic = makeValidSnapshot(3);
  cyclic.nodes[0].parentId = 'page_2';
  const cyclicResult = validateMapSnapshot(cyclic);
  assert.equal(cyclicResult.valid, false);
  assert.ok(cyclicResult.errors.some((e) => /cycle detected/.test(e)));

  const threeLevel = makeValidSnapshot(3);
  threeLevel.nodes.push({
    id: 'sub_mod', parentId: 'mod_root', kind: 'module', name: 'Playback detail', summary: '', evidenceIds: [],
  });
  threeLevel.nodes.find((node) => node.id === 'page_2').parentId = 'sub_mod';
  assert.equal(validateMapSnapshot(threeLevel).valid, true);

  const tooDeep = structuredClone(threeLevel);
  tooDeep.nodes.push({
    id: 'third_mod', parentId: 'sub_mod', kind: 'module', name: 'Too deep', summary: '', evidenceIds: [],
  });
  tooDeep.nodes.find((node) => node.id === 'page_2').parentId = 'third_mod';
  const depthResult = validateMapSnapshot(tooDeep);
  assert.equal(depthResult.valid, false);
  assert.ok(depthResult.errors.some((e) => /three-level hierarchy/.test(e)));

  const rootLeaf = makeValidSnapshot(3);
  rootLeaf.nodes.find((node) => node.id === 'page_2').parentId = null;
  assert.equal(validateMapSnapshot(rootLeaf).valid, false);
});

test('store lists v1 upgrade state and accepts two-phase drafts without source excerpts', async () => {
  const store = createModuleMapStore({ baseDir: join(tmpRoot, 'modules-v1-draft') });
  const snapshot = makeValidSnapshot(4);
  await store.commitSnapshot(projectDir, snapshot.mapId, snapshot, {});
  const [listed] = (await store.listMaps(projectDir)).maps;
  assert.equal(listed.rulesVersion, 1);
  assert.equal(listed.needsUpgrade, true);
  const skeleton = {
    nodes: [{ id: 'node-plan', key: 'node-plan', parentKey: null, kind: 'module', name: 'Playback', depth: 1 }],
    apiDomains: [],
  };
  const draft = await store.saveDraft(projectDir, snapshot.mapId, {
    key: 'resume-key', next: 0, rows: [], skeleton, phase: 'assign', action: 'generate', instruction: '', baseVersion: 1,
  });
  assert.equal(draft.next, 0);
  assert.deepEqual((await store.readDraft(projectDir, snapshot.mapId)).skeleton, skeleton);
  assert.doesNotMatch(JSON.stringify(draft), /excerpt/);
  await assert.rejects(store.saveDraft(projectDir, snapshot.mapId, {
    key: 'bad-key', next: 0, rows: [{ file: 'a.js', outcome: 'changed', excerpt: 'source' }],
    action: 'generate', instruction: '', baseVersion: 1,
  }), { code: 'corrupt_snapshot' });
  assert.equal(MODULE_MAP_RULES_VERSION, 3);
});

test('modules routes are registered alongside flow routes, enforce loopback/method/validation, and require scope confirmation', async () => {
  const routes = mountRoutes({ storeDeps: { baseDir: join(tmpRoot, 'modules') } });
  const expectedModulesRoutes = [
    '/api/dsh-business-flow/modules/list',
    '/api/dsh-business-flow/modules/get',
    '/api/dsh-business-flow/modules/node-files',
    '/api/dsh-business-flow/modules/chat-context',
    '/api/dsh-business-flow/modules/open-file',
    '/api/dsh-business-flow/modules/check',
    '/api/dsh-business-flow/modules/progress',
    '/api/dsh-business-flow/modules/plan',
    '/api/dsh-business-flow/modules/generate',
    '/api/dsh-business-flow/modules/update',
    '/api/dsh-business-flow/modules/undo',
    '/api/dsh-business-flow/modules/delete',
  ];
  for (const path of expectedModulesRoutes) {
    assert.ok(routes.has(path), `missing route ${path}`);
  }
  // Original routes remain registered.
  assert.ok(routes.has('/api/dsh-business-flow/ping'));
  assert.ok(routes.has('/api/dsh-business-flow/analyze'));
  assert.ok(routes.has('/api/dsh-business-flow/history'));

  // Loopback & HTTP method checks.
  const nonLoopback = await invoke(routes, '/api/dsh-business-flow/modules/list', {
    body: { projectPath: projectDir },
    remoteAddress: '10.0.0.5',
  });
  assert.equal(nonLoopback.status, 403);
  assert.equal(nonLoopback.body.error.code, 'forbidden');

  const wrongMethod = await invoke(routes, '/api/dsh-business-flow/modules/list', { method: 'GET' });
  assert.equal(wrongMethod.status, 405);

  // Input validation before hitting services.
  const badCheck = await invoke(routes, '/api/dsh-business-flow/modules/check', {
    body: { projectPath: projectDir, mode: 'invalid' },
  });
  assert.equal(badCheck.status, 400);
  assert.equal(badCheck.body.error.code, 'invalid_request');

  const badDelete = await invoke(routes, '/api/dsh-business-flow/modules/delete', {
    body: { projectPath: projectDir, scope: 'everything' },
  });
  assert.equal(badDelete.status, 400);

  const listRes = await invoke(routes, '/api/dsh-business-flow/modules/list', {
    body: { projectPath: projectDir },
  });
  assert.equal(listRes.status, 200);
  assert.deepEqual(listRes.body.maps, []);
  const unsafe = await invoke(routes, '/api/dsh-business-flow/modules/delete', {
    body: { projectPath: projectDir, mapId: '../' },
  });
  assert.equal(unsafe.status, 400);

  const genRes = await invoke(routes, '/api/dsh-business-flow/modules/generate', {
    body: { projectPath: projectDir, instruction: '按业务能力分组' },
  });
  assert.equal(genRes.status, 400);
  assert.equal(genRes.body.error.code, 'confirmation_required');
});

test('opening an unassigned page checks directory membership, version and the actual file', async () => {
  const snapshot = makeValidSnapshot(3);
  snapshot.coverage = { unassignedPages: [{ file: 'standalone.html', kind: 'page' }] };
  for (const file of ['standalone.html', 'not-listed.html']) writeFileSync(join(projectDir, file), '<html></html>');
  const opened = [];
  const routes = mountRoutes({
    store: { readSnapshot: async () => snapshot },
    openFile: async ({ file }) => { opened.push(file); return {}; },
  });
  const open = (file, expectedVersion = snapshot.version) => invoke(routes, '/api/dsh-business-flow/modules/open-file', {
    body: { file, projectPath: projectDir, mapId: instructionHash(''), expectedVersion, unassigned: true },
  });
  assert.equal((await open('not-listed.html')).status, 404);
  assert.equal((await open('standalone.html', snapshot.version + 1)).status, 409);
  assert.equal((await open('standalone.html')).status, 200);
  rmSync(join(projectDir, 'standalone.html'));
  assert.equal((await open('standalone.html')).status, 404);
  assert.deepEqual(opened, ['standalone.html']);
});

test('modules router dispatches cleanly to injected store, scanner, and engine', async () => {
  const snapshot = makeValidSnapshot(4);
  const calls = [];
  const routes = mountRoutes({
    store: {
      async listMaps(realRoot) {
        calls.push(['listMaps', realRoot]);
        return { maps: [{ mapId: instructionHash(''), instruction: '', version: 1 }], lastUsedMapId: instructionHash('') };
      },
      async readSnapshot(realRoot, mapId) {
        calls.push(['readSnapshot', realRoot, mapId]);
        return snapshot;
      },
      async undoSnapshot(realRoot, mapId, opts) {
        calls.push(['undoSnapshot', realRoot, mapId, opts.expectedVersion]);
        return { ...snapshot, version: 1 };
      },
      async deleteMap(realRoot, mapId) {
        calls.push(['deleteMap', realRoot, mapId]);
        return { removed: true };
      },
      async deleteProjectMaps(realRoot) {
        calls.push(['deleteProjectMaps', realRoot]);
        return { removedCount: 1 };
      },
    },
    scanner: {
      async getNodeFiles(snap, nodeId, pagination) {
        calls.push(['getNodeFiles', snap.mapId, nodeId, pagination.offset, pagination.limit]);
        return { items: snap.evidence, total: 1, hasMore: false };
      },
      async checkChanges(realRoot, baseline, opts) {
        calls.push(['checkChanges', realRoot, opts.mode, baseline.scanState]);
        return { mode: opts.mode, scanState: 'complete', added: [], modified: [], deleted: [], renamed: [] };
      },
    },
    engine: {
      getProgress(realRoot) {
        calls.push(['getProgress', realRoot]);
        return { active: true, stage: 'assigning', stageIndex: 3, totalStages: 4 };
      },
      async planBuild(realRoot, instruction) {
        calls.push(['planBuild', realRoot, instruction]);
        return { candidates: 12, estimatedBatches: 1, estimatedChars: 4200, compatible: true };
      },
      async generateMap(realRoot, instruction) {
        calls.push(['generateMap', realRoot, instruction]);
        return { status: 'completed', snapshot, audit: { batches: 1, toolCalls: 0 } };
      },
      async applyIncrementalUpdate(realRoot, mapId, expectedVersion) {
        calls.push(['applyIncrementalUpdate', realRoot, mapId, expectedVersion]);
        return { status: 'completed', snapshot: { ...snapshot, version: 2 }, audit: { batches: 0, toolCalls: 0 } };
      },
    },
  });

  const listed = await invoke(routes, '/api/dsh-business-flow/modules/list', { body: { projectPath: projectDir } });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.maps.length, 1);

  const got = await invoke(routes, '/api/dsh-business-flow/modules/get', { body: { projectPath: projectDir } });
  assert.equal(got.status, 200);
  assert.equal(got.body.map.nodes.length, 4);
  assert.equal('baseline' in got.body.map, false);

  const files = await invoke(routes, '/api/dsh-business-flow/modules/node-files', {
    body: { projectPath: projectDir, nodeId: 'mod_root', offset: 0, limit: 20 },
  });
  assert.equal(files.status, 200);
  assert.equal(files.body.total, 1);

  const checked = await invoke(routes, '/api/dsh-business-flow/modules/check', {
    body: { projectPath: projectDir, mode: 'quick' },
  });
  assert.equal(checked.status, 200);
  assert.equal(checked.body.report.mode, 'quick');

  const progress = await invoke(routes, '/api/dsh-business-flow/modules/progress', {
    body: { projectPath: projectDir },
  });
  assert.equal(progress.status, 200);
  assert.equal(progress.body.progress.stage, 'assigning');

  const planned = await invoke(routes, '/api/dsh-business-flow/modules/plan', {
    body: { projectPath: projectDir, action: 'generate', instruction: 'split gateway' },
  });
  assert.equal(planned.status, 200);
  assert.equal(planned.body.plan.candidates, 12);

  const generated = await invoke(routes, '/api/dsh-business-flow/modules/generate', {
    body: { projectPath: projectDir, instruction: 'split gateway' },
  });
  assert.equal(generated.status, 200);
  assert.equal(generated.body.audit.toolCalls, 0);

  const updated = await invoke(routes, '/api/dsh-business-flow/modules/update', {
    body: { projectPath: projectDir, expectedVersion: 1 },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.map.version, 2);

  const undone = await invoke(routes, '/api/dsh-business-flow/modules/undo', {
    body: { projectPath: projectDir, expectedVersion: 2 },
  });
  assert.equal(undone.status, 200);
  assert.equal(undone.body.map.version, 1);

  const deleted = await invoke(routes, '/api/dsh-business-flow/modules/delete', {
    body: { projectPath: projectDir, scope: 'project' },
  });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.deleted.removedCount, 1);
  assert.equal(calls.length, 12);
});

test('a legacy preview target alone cannot establish a verified page', () => {
  const old = makeValidSnapshot();
  old.nodes[2].previewTarget = { file: old.evidence[0].file, sha256: 'a'.repeat(64) };
  const page = toCompactTree(old).nodes[2];
  assert.equal(page.previewTarget, undefined);
  assert.equal(page.ui.previewState, 'unverified');
});

test('a page with multiple distinct targets exposes no direct preview', () => {
  const map = makeValidSnapshot();
  map.rulesVersion = 3;
  map.nodes[2].previewTarget = { file: map.evidence[0].file, sha256: 'a'.repeat(64) };
  map.evidence[0].verification = { fileExists: true };
  map.evidence[0].uiEntries = [
    { kind: 'page', name: 'Live', route: '/live', evidence: 'static' },
    { kind: 'page', name: 'Detail', route: '/live/:id', dynamicParams: ['id'], evidence: 'static' },
  ];
  const page = toCompactTree(map).nodes[2];
  assert.equal(page.ui.pageCount, 2);
  assert.equal(page.previewTarget, undefined);
  assert.equal(page.ui.dynamicRouteCandidates[0].name, 'Detail');
});

test('distinct verified files allow explicit page selection, never a guessed default', () => {
  const map = makeValidSnapshot();
  map.rulesVersion = MODULE_MAP_RULES_VERSION;
  const first = map.evidence[0];
  first.verification = { fileExists: true };
  first.uiEntries = [{ kind: 'page', name: 'Playback', evidence: 'static' }];
  const second = { ...first, id: 'ev_2', file: 'apps/web/src/views/Search.vue',
    uiEntries: [{ kind: 'page', name: 'Search', evidence: 'static' }] };
  map.nodes[2].evidenceIds.push(second.id);
  map.evidence.push(second);
  map.baseline.files[second.file] = { sha256: 'b'.repeat(64), size: 2, mtimeMs: 1 };
  const page = toCompactTree(map).nodes[2];
  assert.equal(page.previewTarget, undefined);
  assert.deepEqual(page.ui.pages.map(p => p.previewTarget.file).sort(), [first.file, second.file].sort());
  assert.equal(page.ui.pages.find(p => p.file === second.file).previewTarget.sha256, 'b'.repeat(64));
  map.coverage = { uncovered: [{ path: first.file, reason: 'unresolved' }] };
  second.uiEntries.push({ kind: 'page', name: 'Details', evidence: 'static', dynamicParams: ['id'] });
  assert.ok(toCompactTree(map).nodes[2].ui.pages.every(p => !p.previewTarget));
});

function chatFixture() {
  const snapshot = makeValidSnapshot(3);
  snapshot.realRoot = realpathSync(projectDir);
  snapshot.rulesVersion = MODULE_MAP_RULES_VERSION;
  snapshot.evidence = [];
  for (const node of snapshot.nodes) node.evidenceIds = [];
  const add = (file, role, text, extra = {}) => {
    const id = 'e' + snapshot.evidence.length;
    writeFileSync(join(projectDir, file), text);
    snapshot.baseline.files[file] = { sha256: createHash('sha256').update(text).digest('hex') };
    snapshot.evidence.push({ id, file, role, status: 'located', line: 1, ...extra });
    snapshot.nodes[2].evidenceIds.push(id);
  };
  const routes = mountRoutes({ store: { readSnapshot: async () => snapshot } });
  const request = (overrides = {}) => invoke(routes, '/api/dsh-business-flow/modules/chat-context', {
    body: { projectPath: projectDir, mapId: snapshot.mapId, expectedVersion: 1, nodeId: 'page_2', ...overrides },
  });
  return { add, request, snapshot };
}

test('chat resolves only the selected page, checks current symbols and withholds stale lines and sensitive data', async () => {
  const { add, request, snapshot } = chatFixture();
  snapshot.instruction = 'private map instruction';
  snapshot.nodes[2].summary = 'token=secret-value';
  add('sibling.tsx', 'page_entry', 'const Other = 1;', { uiEntries: [{ kind: 'page', name: 'Other' }] });
  add('order.tsx', 'page_entry', 'const Order = 2;', { uiEntries: [
    { kind: 'page', name: 'List', route: '/list' },
    { kind: 'page', name: 'Order', route: '/orders/:id?token=private#order', line: 1, symbol: 'Order' },
  ] });
  add('rules.js', 'service', 'function old() {}');
  add('orders.go', 'api', 'package orders', { apiEndpoints: [{ method: 'GET', path: '/orders?apiKey=private' }] });
  add('.env.secret', 'config', 'private');
  writeFileSync(join(projectDir, 'order.tsx'), '// source-only text\nconst Order = 2;');
  writeFileSync(join(projectDir, 'rules.js'), 'function current() {}');
  const result = await request({ pageIndex: 2, file: 'sibling.tsx', summary: 'client override' });
  assert.equal(result.status, 200);
  const { body } = result;
  assert.deepEqual(body.path, ['Playback', 'Item 2']);
  assert.deepEqual(body.page, { name: 'Order', route: '/orders/:id', located: true });
  assert.deepEqual(body.files[0], { file: 'order.tsx', line: 2, role: 'page_entry', symbol: 'Order' });
  assert.deepEqual(body.files[1], { file: 'rules.js', role: 'service' });
  assert.equal(body.files[2].endpoint, 'GET /orders');
  assert.doesNotMatch(JSON.stringify({ ...body, realRoot: undefined }), /secret|private|client override|source-only|sibling|\.env|sha256|\/list/);
  assert.equal((await request({ pageIndex: -1 })).status, 400);
  assert.equal((await request({ pageIndex: 3 })).status, 400);
  assert.equal((await request({ nodeId: 'missing' })).status, 404);
  assert.equal((await request({ expectedVersion: 2 })).status, 409);
  assert.equal((await request({ expectedVersion: undefined })).status, 400);
});

test('chat ranks distinct roles across all descendants before trimming and never borrows another module', async () => {
  const { add, request, snapshot } = chatFixture();
  for (let i = 0; i < 55; i++) add('a-' + i + '.js', 'other', '// file');
  add('z-entry.html', 'page_entry', '<h1>Index</h1>');
  add('z-api.ts', 'api', '// API');
  add('z-api.ts', 'service', '// API');
  const { body } = await request({ nodeId: 'mod_root' });
  assert.deepEqual(body.path, ['Playback']);
  assert.equal(body.files.length, 10);
  assert.equal(body.files[0].file, 'z-entry.html');
  assert.equal(body.files.filter(file => file.file === 'z-api.ts').length, 1);
  assert.equal(new Set(body.files.map(item => item.file)).size, 10);
  assert.deepEqual((await request({ nodeId: 'api_sum' })).body.files, []);
  snapshot.realRoot = join(projectDir, 'different');
  assert.equal((await request()).status, 409);
});

test('unassigned page chat requires a recorded page and can still identify it after deletion', async () => {
  const { request, snapshot } = chatFixture();
  snapshot.coverage = { unassignedPages: [{ file: 'unassigned.html', kind: 'page', name: 'Report' }] };
  writeFileSync(join(projectDir, 'unassigned.html'), '<html></html>');
  const target = { nodeId: undefined, pageIndex: 0 };
  assert.equal((await request({ nodeId: undefined, file: 'unassigned.html' })).status, 400);
  assert.equal((await request(target)).body.files[0].file, 'unassigned.html');
  rmSync(join(projectDir, 'unassigned.html'));
  const result = await request(target);
  assert.equal(result.status, 200);
  assert.equal(result.body.page.located, false);
  assert.equal(result.body.page.name, 'Report');
  assert.deepEqual(result.body.files, []);
});

test('compact search terms cover direct evidence only, dedupe safely, and stay bounded', () => {
  const map = makeValidSnapshot(5);
  const fingerprint = (letter) => letter.repeat(64);
  const addEvidence = (id, file, role, extra = {}) => {
    map.evidence.push({
      id, appRoot: 'apps/web', file, role, status: 'located', ...extra,
    });
    map.baseline.files[file] = { sha256: fingerprint('abcdef'[map.evidence.length % 6]), size: 10, mtimeMs: 1 };
  };
  for (const node of map.nodes) node.evidenceIds = [];
  addEvidence('ev_order', 'apps/web/src/services/OrderService.ts', 'service', {
    symbol: 'OrderService',
    apiEndpoints: [
      { method: 'GET', path: '/orders?token=private#fragment' },
      { method: 'GET', path: '/orders' },
      { method: 'POST', path: 'https://evil.example/orders' },
    ],
  });
  addEvidence('ev_order_dup', 'apps/web/src/services/OrderService.ts', 'service', {
    symbol: 'OrderService', apiEndpoints: [{ method: 'GET', path: '/orders' }],
  });
  addEvidence('ev_unsafe', '.env.secret', 'config', {
    symbol: 'password=supersecretvalue',
    apiEndpoints: [{ method: 'GET', path: '/bad?apiKey=private' }],
  });
  addEvidence('ev_child', 'apps/web/src/services/ChildWorker.ts', 'service', {
    symbol: 'ChildWorker', apiEndpoints: [{ method: 'GET', path: '/child' }],
  });
  map.nodes[0].evidenceIds = ['ev_order', 'ev_order_dup', 'ev_unsafe'];
  map.nodes[2].evidenceIds = ['ev_child'];

  const compact = toCompactTree(map);
  const parent = compact.nodes.find((node) => node.id === 'mod_root');
  const child = compact.nodes.find((node) => node.id === 'page_2');
  const apiSummary = compact.nodes.find((node) => node.id === 'api_sum');
  assert.deepEqual(parent.searchTerms, ['OrderService.ts', 'OrderService', '/orders']);
  assert.deepEqual(child.searchTerms, ['ChildWorker.ts', 'ChildWorker', '/child']);
  assert.deepEqual(apiSummary.searchTerms, []);
  assert.ok(!parent.searchTerms.some((term) => term.includes('Child')), 'descendant evidence is not duplicated upward');
  assert.doesNotMatch(JSON.stringify(compact.nodes.map((node) => node.searchTerms)), /private|supersecret|evil\.example/);
  // The same node is also searchable via the API badges and endpoint list.
  assert.doesNotMatch(JSON.stringify(parent.api), /private|supersecret|evil\.example|\.env\.secret/);

  const bulkyIds = [];
  for (let index = 0; index < 30; index += 1) {
    const id = `ev_bulk_${index}`;
    bulkyIds.push(id);
    addEvidence(id, `apps/web/src/bulk/VeryLongServiceName${index}.ts`, 'service', {
      symbol: `BulkSymbol${index}${'x'.repeat(150)}`,
      apiEndpoints: [{ method: 'GET', path: `/bulk/${index}/${'p'.repeat(150)}` }],
    });
  }
  map.nodes[3].evidenceIds = bulkyIds;
  const bulky = toCompactTree(map).nodes.find((node) => node.id === map.nodes[3].id);
  assert.ok(bulky.searchTerms.length <= 24);
  assert.ok(bulky.searchTerms.every((term) => term.length <= 120));
  assert.ok(bulky.searchTerms.join('\0').length <= 720 + (bulky.searchTerms.length - 1));
  assert.equal(new Set(bulky.searchTerms.map((term) => term.toLowerCase())).size, bulky.searchTerms.length);
});

test('static feature and unassigned pages require catalog confirmation with a unique baseline hash', () => {
  const map = makeValidSnapshot();
  map.rulesVersion = MODULE_MAP_RULES_VERSION;
  const first = map.evidence[0];
  first.role = 'other';
  first.verification = { fileExists: true };
  first.uiEntries = [{ kind: 'page', name: 'Playback', evidence: 'static' }];
  const orphan = { file: 'views/List.vue', kind: 'page', evidence: 'static', name: 'List' };
  map.coverage = { unassignedPages: [orphan] };
  map.baseline.files[orphan.file] = { sha256: 'b'.repeat(64), size: 2, mtimeMs: 1 };
  const view = toCompactTree(map);
  const page = view.nodes[2].ui.pages[0];
  assert.equal(page.previewTarget, undefined);
  assert.equal(page.catalogTarget.file, first.file);
  assert.equal(view.coverage.unassignedPages[0].catalogTarget.sha256, 'b'.repeat(64));
  assert.equal(orphan.catalogTarget, undefined);
  map.coverage.unassignedPages.push({ ...orphan, route: '/detail/:id' });
  map.coverage.uncovered = [{ path: first.file, reason: 'unresolved' }];
  const blocked = toCompactTree(map);
  assert.ok(blocked.coverage.unassignedPages.every(p => !p.catalogTarget));
  assert.equal(blocked.nodes[2].ui.pages[0].catalogTarget, undefined);
  map.rulesVersion -= 1;
  map.coverage = { unassignedPages: [orphan] };
  assert.equal(toCompactTree(map).coverage.unassignedPages[0].catalogTarget, undefined);
});

test('project and map menus reuse only metadata and detect replacement and corruption across stores', async () => {
  const { readFile } = await import('node:fs/promises');
  const baseDir = join(tmpRoot, 'menu');
  let reads = 0;
  const store = createModuleMapStore({ baseDir, fs: { readFile: (...args) => { reads++; return readFile(...args); } } });
  const writer = createModuleMapStore({ baseDir });
  const snapshot = makeValidSnapshot();
  const id = snapshot.mapId;
  await writer.commitSnapshot(projectDir, id, snapshot);
  assert.equal((await store.listStoredProjects()).projects[0].mapCount, 1);
  const { maps } = await store.listMaps(projectDir);
  maps[0].version = 123;
  assert.equal((await store.listMaps(projectDir)).maps[0].version, 1);
  assert.equal(reads, 1);
  await writer.commitSnapshot(projectDir, id, { ...snapshot, version: 2 });
  assert.equal((await store.listMaps(projectDir)).maps[0].version, 2);
  assert.equal(reads, 2);
  assert.equal((await store.readSnapshot(projectDir, id)).version, 2);
  assert.equal(reads, 3);
  writeFileSync(store.resolveStoragePaths(projectDir).snapshotFile, '{');
  assert.equal((await store.listStoredProjects()).corruptCount, 1);
  assert.ok((await store.listMaps(projectDir)).maps[0].corrupt);
});

test('get uses one publication for map and draft and preserves undo across store adapters', async () => {
  const snapshot = makeValidSnapshot();
  const body = { projectPath: projectDir, mapId: snapshot.mapId };
  const get = store => invoke(mountRoutes({ store }), '/api/dsh-business-flow/modules/get', { body });
  let reads = 0;
  const { body: reply } = await get({
    readPublication: async () => { reads++; return { current: snapshot, previous: snapshot, draft: { action: 'update' } }; },
    readDraft: () => assert.fail('mixed drafts'),
    readSnapshot: () => assert.fail('read twice'),
  });
  assert.equal(reads, 1);
  assert.equal(reply.map.canUndo, true);
  assert.equal(reply.draftAction, 'update');
  assert.ok(!('previous' in reply));
  const legacy = await get({ readSnapshot: async () => ({ ...snapshot, canUndo: true }) });
  assert.equal(legacy.body.map.canUndo, true);
});

test('flow and map redaction covers credential paths, token values and incomplete literals', () => {
  for (const path of ['src/secrets/db.yml', 'credentials/oauth.json', '.ssh/id_rsa', 'dev\\.aws\\config',
    'app-prod.json', '.npmrc.bak', 'server.pem', 'server.key']) assert.equal(isSecretFile(path), true, path);
  assert.equal(isSecretFile('src/SecretList.vue'), false);
  const config = JSON.stringify({ password: "a'b", apiKey: 'fake"value', port: 8080 });
  assert.deepEqual(JSON.parse(redactSecrets(config)), { password: '***', apiKey: '***', port: 8080 });
  assert.equal(redactSecrets('const token = "partial'), 'const token = "***"');
  for (const prefix of ['github_pat_', 'glpat-', 'xoxb-', 'npm_', 'ya29.', 'AIza']) {
    const value = prefix + 'a'.repeat(prefix === 'AIza' ? 35 : 40);
    assert.equal(checkInstructionSafety(value).ok, false);
    assert.equal(redactSecrets(value), '***');
    assert.equal(isSecretFile(value + '.ts'), true);
  }
});

test('empty map directories do not count as broken snapshots', async t => {
  const baseDir = mkdtempSync(join(tmpdir(), 'bf-empty-'));
  t.after(() => rmSync(baseDir, { recursive: true, force: true }));
  const store = createModuleMapStore({ baseDir });
  const { mapDir } = store.resolveStoragePaths(baseDir, '');
  mkdirSync(mapDir, { recursive: true });
  writeFileSync(join(mapDir, '.DS_Store'), 'metadata');
  assert.deepEqual(await store.listStoredProjects(), { projects: [], corruptCount: 0 });
  writeFileSync(join(mapDir, 'snapshot.json'), '{');
  assert.equal((await store.listStoredProjects()).corruptCount, 1);
});

test('shortlist prioritises known roles without sorting the caller’s evidence', async () => {
  const { shortlist } = await import('../host/module-map-chat.js');
  const items = Object.freeze([{ file: 'misc.ts', role: 'unknown' }, { file: 'view.vue', role: 'page_entry' }]);
  assert.deepEqual(shortlist(items).map(x => x.file), ['view.vue', 'misc.ts']);
});

test('undo refuses a busy project without touching published state', async () => {
  let writes = 0;
  const routes = mountRoutes({
    engine: { isBusy: () => true },
    store: { async undoSnapshot() { writes++; return null; } },
  });
  const response = await invoke(routes, '/api/dsh-business-flow/modules/undo', {
    body: { projectPath: tmpdir(), mapId: instructionHash(''), expectedVersion: 2 },
  });
  assert.equal(writes, 0);
  assert.equal(response.status, 409);
  assert.equal(response.body.error.code, 'lock_busy');
});

test('stale PID recovery never takes over a live, unknown or symlinked owner', async t => {
  const { spawnSync } = await import('node:child_process');
  const { symlinkSync, readFileSync, unlinkSync } = await import('node:fs');
  const baseDir = mkdtempSync(join(tmpdir(), 'bf-recover-'));
  t.after(() => rmSync(baseDir, { recursive: true, force: true }));
  const store = createModuleMapStore({ baseDir });
  const dir = store.resolveProjectDir(baseDir);
  mkdirSync(dir);
  const file = join(dir, '.lock');
  const run = () => store.deleteProjectMaps(baseDir);
  for (const value of [String(process.pid), 'unknown', '0', '', '-12', '0.5', '2147483648']) {
    writeFileSync(file, value);
    await assert.rejects(run(), { code: 'lock_busy' });
    assert.equal(readFileSync(file, 'utf8'), value);
  }
  const exited = spawnSync(process.execPath, ['-e', '']);
  assert.equal(exited.status, 0);
  writeFileSync(file, String(exited.pid));
  assert.equal((await run()).removed, false);
  const other = join(baseDir, 'other');
  writeFileSync(other, String(exited.pid));
  try { symlinkSync(other, file); } catch (error) {
    if (error.code === 'EPERM') return;
    throw error;
  }
  await assert.rejects(run(), { code: 'lock_busy' });
  assert.equal(readFileSync(other, 'utf8'), String(exited.pid));
  unlinkSync(file);
});

test('lock recovery serializes rival stores and leaves a replacement owner intact', async t => {
  const { readdir, unlink } = await import('node:fs/promises');
  const { readFileSync } = await import('node:fs');
  const baseDir = mkdtempSync(join(tmpdir(), 'bf-competing-stores-'));
  t.after(() => rmSync(baseDir, { recursive: true, force: true }));
  let entered = false;
  const competitor = createModuleMapStore({ baseDir });
  const dir = competitor.resolveProjectDir(baseDir);
  const lock = join(dir, '.lock');
  mkdirSync(dir);
  writeFileSync(lock, '12345');
  const store = createModuleMapStore({
    baseDir, pidAlive: pid => pid !== 12345,
    fs: { async readdir(path, options) {
      if (path === dir) {
        entered = true;
        await assert.rejects(competitor.deleteProjectMaps(baseDir), { code: 'lock_busy' });
        await unlink(lock);
        writeFileSync(lock, String(process.pid));
      }
      return readdir(path, options);
    } },
  });
  await store.deleteProjectMaps(baseDir);
  assert.equal(entered, true);
  assert.equal(readFileSync(lock, 'utf8'), String(process.pid));
});
