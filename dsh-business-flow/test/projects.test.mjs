/**
 * Metadata-only recent-project aggregation across flow history and module-map storage.
 *
 *   node --test test/projects.test.mjs
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'business-flow-projects-'));
after(() => rmSync(home, { recursive: true, force: true }));
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.DSH_HOME = join(home, '.dsh');

const { apply } = await import('../index.js');
const { createModuleMapStore } = await import('../host/module-map-store.js');
const { MODULE_MAP_FORMAT_VERSION, storageKeyFor } = await import('../host/module-map-schema.js');

const routes = new Map();
apply({
  get: () => undefined,
  webServer: { register: (route) => { routes.set(route.path, route.handler); return () => {}; } },
  effect: (fn) => fn(),
  logger: { warn() {} },
});

async function invoke(path, method = 'GET', body) {
  const handler = routes.get(path);
  assert.ok(handler, `route should be registered: ${path}`);
  const request = new EventEmitter();
  request.method = method;
  request.socket = { remoteAddress: '127.0.0.1' };
  request.headers = { host: '127.0.0.1:3080' };
  request[Symbol.asyncIterator] = async function* chunks() { if (body) yield Buffer.from(JSON.stringify(body)); };
  let status = 0;
  let text = '';
  const response = new EventEmitter();
  response.writeHead = (code) => { status = code; return response; };
  response.end = (chunk) => { text = String(chunk ?? ''); };
  await handler(request, response);
  return { status, body: JSON.parse(text) };
}

function snapshotFor(realRoot, instruction = '') {
  const { mapId } = storageKeyFor(realRoot, instruction);
  return {
    formatVersion: MODULE_MAP_FORMAT_VERSION,
    rulesVersion: 1,
    mapId,
    realRoot,
    instruction,
    version: 1,
    generatedAt: '2026-12-31T00:00:00.000Z',
    nodes: [{
      id: 'mod_root', parentId: null, kind: 'module', name: 'Playback', summary: 'Video playback',
      evidenceIds: ['ev_1'],
    }],
    evidence: [{
      id: 'ev_1', appRoot: '', file: 'src/Playback.ts', role: 'service', line: 1,
      symbol: 'Playback', status: 'located',
    }],
    baseline: {
      scanState: 'complete',
      files: { 'src/Playback.ts': { sha256: 'a'.repeat(64), size: 10, mtimeMs: 1 } },
    },
  };
}

test('projects union flow history and module maps, canonicalize links, and withhold source data', async () => {
  const actual = join(home, 'project-a');
  mkdirSync(actual, { recursive: true });
  const realRoot = realpathSync(actual);
  const alias = join(home, 'project-a-link');
  let linked = true;
  try { symlinkSync(realRoot, alias, 'dir'); } catch { linked = false; }
  const missing = join(home, 'missing-project');
  const historyDir = join(process.env.DSH_HOME, 'business-flow');
  mkdirSync(historyDir, { recursive: true });
  writeFileSync(join(historyDir, 'history.json'), JSON.stringify([
    { id: 'flow-new', projectPath: linked ? alias : realRoot, at: 200, business: 'checkout secret business', graph: { nodes: [], edges: [] } },
    { id: 'flow-old', projectPath: linked ? alias : realRoot, at: 100, business: 'older', graph: { nodes: [], edges: [] } },
    { id: 'flow-missing', projectPath: missing, at: 300, business: 'missing', graph: { nodes: [], edges: [] } },
  ]));

  const store = createModuleMapStore();
  const snapshot = snapshotFor(realRoot, ' grouping instruction must not leak ');
  await store.commitSnapshot(realRoot, snapshot.mapId, snapshot);
  await store.saveDraft(realRoot, snapshot.mapId, {
    instruction: snapshot.instruction, baseVersion: 1, rows: [], next: 0, action: 'update', phase: 'assign',
  });

  const result = await invoke('/api/dsh-business-flow/projects');
  assert.equal(result.status, 200);
  const project = result.body.projects.find(item => item.path === realRoot);
  assert.ok(project, 'linked history and stored map merge into the canonical project root');
  assert.equal(project.exists, true);
  assert.equal(project.latestFlowId, 'flow-new');
  assert.equal(project.flowCount, 2);
  assert.equal(project.mapCount, 1);
  assert.equal(project.draftCount, 1);
  assert.deepEqual(project.types, ['flow', 'module', 'draft']);
  assert.deepEqual(Object.keys(project).sort(), [
    'draftCount', 'exists', 'flowCount', 'latestAt', 'latestFlowAt', 'latestFlowId', 'latestModuleAt',
    'mapCount', 'name', 'path', 'types', 'unavailable',
  ].sort());
  const serialized = JSON.stringify(project);
  assert.equal(serialized.includes('secret business'), false);
  assert.equal(serialized.includes('grouping instruction'), false);
  assert.equal(serialized.includes('src/Playback.ts'), false);

  const unavailable = result.body.projects.find(item => item.path === missing);
  assert.ok(unavailable);
  assert.equal(unavailable.exists, false);
  assert.equal(unavailable.unavailable, 'missing');
  assert.equal(unavailable.latestFlowId, 'flow-missing');
});

test('corrupt module records are reported without failing readable project aggregation', async () => {
  const badRoot = join(process.env.DSH_HOME, 'business-flow', 'modules', 'a'.repeat(16), 'b'.repeat(16));
  mkdirSync(badRoot, { recursive: true });
  writeFileSync(join(badRoot, 'snapshot.json'), '{not json');
  const result = await invoke('/api/dsh-business-flow/projects');
  assert.equal(result.status, 200);
  assert.ok(result.body.projects.length > 0);
  assert.ok(result.body.errors.some(item => item.source === 'modules' && item.code === 'corrupt_entries'));
});

test('unreadable history is reported while stored module projects remain readable', async () => {
  writeFileSync(join(process.env.DSH_HOME, 'business-flow', 'history.json'), '{broken');
  const result = await invoke('/api/dsh-business-flow/projects');
  assert.equal(result.status, 200);
  assert.ok(result.body.errors.some(item => item.source === 'history' && item.code === 'unreadable'));
  assert.ok(result.body.projects.some(item => item.mapCount > 0));
});

test('history and directory selection use real roots without rewriting legacy aliases on read', async t => {
  const actual = join(home, 'history-root');
  const alias = join(home, 'history-alias');
  mkdirSync(actual);
  try { symlinkSync(actual, alias, 'dir'); } catch (error) {
    if (error.code === 'EPERM') return t.skip('symlinks unavailable');
    throw error;
  }
  const { readFileSync } = await import('node:fs');
  const file = join(process.env.DSH_HOME, 'business-flow', 'history.json');
  mkdirSync(join(process.env.DSH_HOME, 'business-flow'), { recursive: true });
  writeFileSync(file, JSON.stringify([{ id: 'legacy', projectPath: alias, graph: { nodes: [] } }]));
  const root = realpathSync(actual);
  assert.equal((await invoke('/api/dsh-business-flow/resolve-project', 'POST', { projectPath: alias })).body.projectPath, root);
  assert.equal((await invoke('/api/dsh-business-flow/history')).body.entries[0].projectPath, root);
  assert.equal(JSON.parse(readFileSync(file, 'utf8'))[0].projectPath, alias);
  const deleted = await invoke('/api/dsh-business-flow/history/delete', 'POST', { projectPath: root });
  assert.deepEqual(deleted.body.entries, []);
});
