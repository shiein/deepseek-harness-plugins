import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

// Probe the self-contained browser factory without exposing private helpers to DSH.
const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
let factory;
runInNewContext(source.replace("inject: ['slots'],", "inject: ['slots'], graphDiff, EN, ZH, findCachedAnalysis, moduleMapCacheAction, previewBlockReason, previewBridge, PAGE_STATE, flowStateKey, setFlowState,"), {
  window: { __ModuleLoader__: { load(plugin) { factory = plugin.factory; } } },
  setTimeout, clearTimeout, AbortController,
});
const {
  graphDiff, EN, ZH, findCachedAnalysis, moduleMapCacheAction, previewBlockReason, previewBridge,
  PAGE_STATE, flowStateKey, setFlowState,
} = factory(() => ({}));

test('client warning keys and interpolations agree in both locales', () => {
  assert.deepEqual(Object.keys(EN).sort(), Object.keys(ZH).sort());
  const fields = text => (text.match(/\{\w+\}/g) ?? []).sort();
  for (const key of Object.keys(EN)) assert.deepEqual(fields(EN[key]), fields(ZH[key]), key);
  const host = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  const warnings = [...host.matchAll(/warnings\.push\(\{ code: '([^']+)'/g)];
  assert.ok(warnings.length > 0);
  for (const [, code] of warnings) assert.ok(ZH['warning_' + code], code);
});

test('same-name flow steps survive id changes, reordering and state changes', () => {
  const start = { id: 'a', name: '审批', evidence: { file: 'manager.ts' }, after: '等待复核' };
  const end = { id: 'b', name: '审批', evidence: { file: 'finance.ts' }, after: '已付款' };
  const base = { nodes: [start, end], edges: [{ from: 'a', to: 'b', kind: 'flow', state: 'pending' }] };
  const next = {
    nodes: [{ ...end, id: 'x' }, { ...start, id: 'y' }],
    edges: [{ from: 'y', to: 'x', kind: 'flow', state: 'pending' }],
  };
  for (const entries of Object.values(graphDiff(base, next))) assert.equal(entries.length, 0);
  next.nodes[1].after = '等待确认';
  next.edges[0].state = 'confirm';
  const diff = graphDiff(base, next);
  assert.equal(diff.changedNodes.length, 1);
  assert.equal(diff.changedNodes[0].changes[0].before, '等待复核');
  assert.equal(diff.addedEdges[0].state, 'confirm');
  assert.equal(diff.removedEdges[0].state, 'pending');
});



test('flow page state keys isolate concurrent projects', () => {
  setFlowState('/repo/a', { graph: 'graph-a', busy: 'analyze', error: 'old-a' });
  setFlowState('/repo/b', { graph: 'graph-b', busy: '', error: '' });
  assert.notEqual(flowStateKey('/repo/a'), flowStateKey('/repo/b'));
  assert.equal(PAGE_STATE.get(flowStateKey('/repo/a') + ':graph'), 'graph-a');
  assert.equal(PAGE_STATE.get(flowStateKey('/repo/b') + ':graph'), 'graph-b');
  assert.equal(PAGE_STATE.get(flowStateKey('/repo/a') + ':busy'), 'analyze');
  assert.equal(PAGE_STATE.get(flowStateKey('/repo/b') + ':busy'), '');
});

test('same project and business reuse the newest matching history entry only', () => {
  const graph = text => ({ business: text, nodes: [], edges: [] });
  const entries = [
    { id: 'older', projectPath: '/repo/app', at: 10, business: ' checkout ', graph: graph('checkout') },
    { id: 'other-project', projectPath: '/repo/other', at: 30, business: 'checkout', graph: graph('checkout') },
    { id: 'newer', projectPath: '/repo/app', at: 20, business: 'checkout', graph: graph('checkout') },
    { id: 'other-business', projectPath: '/repo/app', at: 40, business: 'invoice', graph: graph('invoice') },
  ];
  assert.equal(findCachedAnalysis(entries, '/repo/app', 'checkout')?.id, 'newer');
  assert.equal(findCachedAnalysis(entries, '/repo/app', 'unknown'), null);
  assert.equal(findCachedAnalysis(entries, '', 'checkout'), null);
});


const cacheShape = value => ({ action: value.action, mapId: value.mapId });

test('same normalized module instruction opens or increments cache before any rebuild', () => {
  const maps = [
    { mapId: 'aaaa1111bbbb2222', instruction: ' split gateway\r\nignore demo ' },
    { mapId: 'cccc3333dddd4444', instruction: 'other' },
  ];
  assert.deepEqual(cacheShape(moduleMapCacheAction(maps, '', 'split gateway\nignore demo', false)), {
    action: 'open', mapId: 'aaaa1111bbbb2222',
  });
  assert.deepEqual(cacheShape(moduleMapCacheAction(maps, 'aaaa1111bbbb2222', 'split gateway\nignore demo', true)), {
    action: 'update', mapId: 'aaaa1111bbbb2222',
  });
  assert.deepEqual(cacheShape(moduleMapCacheAction(maps, 'aaaa1111bbbb2222', 'new grouping', true)), {
    action: 'generate', mapId: '',
  });
  assert.deepEqual(cacheShape(moduleMapCacheAction([{ ...maps[0], corrupt: true }], '', 'split gateway\nignore demo', false)), {
    action: 'generate', mapId: '',
  });
});

test('preview availability reasons distinguish offline, changed, dynamic, multiple, legacy and unverified', () => {
  const targetless = { ui: { dynamicRouteCandidates: [{}], previewCandidates: [], pageCount: 1 } };
  assert.equal(previewBlockReason(targetless, { supported: false }), 'mmPreviewReasonOffline');
  assert.equal(previewBlockReason({ previewTarget: { file: 'a.ts' } }, { supported: true, changed: true }), 'mmPreviewReasonChanged');
  assert.equal(previewBlockReason(targetless, { supported: true }), 'mmPreviewReasonDynamic');
  assert.equal(previewBlockReason({ ui: { previewCandidates: [{}, {}], pageCount: 2 } }, { supported: true }), 'mmPreviewReasonMultiple');
  assert.equal(previewBlockReason({ ui: { pageCount: 0 } }, { supported: true, upgrade: true }), 'mmPreviewReasonLegacy');
  assert.equal(previewBlockReason({ ui: { pageCount: 0 } }, { supported: true }), 'mmPreviewReasonUnverified');
  assert.equal(previewBlockReason({ previewTarget: { file: 'a.ts' } }, { supported: true }), '');
});

test('preview navigation tolerates the previously mounted session while the target arrives', async () => {
  let mountedNow = 'old-session';
  const listeners = new Set();
  const mounted = {
    getSnapshot: () => mountedNow,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
  const emit = () => { for (const listener of [...listeners]) listener(); };
  const calls = [];
  previewBridge.scope = {
    sidebarRight: { mounted },
    workspaces: { async create() { return { workspaceId: 'workspace-1' }; } },
    uiWorkspace: {
      async connectWorkspace(id) { assert.equal(id, 'workspace-1'); return 'target-session'; },
      openSession(id) {
        assert.equal(id, 'target-session');
        setTimeout(() => { mountedNow = id; emit(); }, 0);
      },
    },
    remote: {
      pagePreview: {
        async openMappedPage(sessionId, request) {
          calls.push([sessionId, request.file]);
          return { ok: true, value: { status: 'ok' } };
        },
      },
    },
    layout: { selectPanel() {} },
  };
  await previewBridge.open('/repo/app', { file: 'src/page.tsx', sha256: 'abc' }, () => true, key => key);
  assert.deepEqual(calls, [['target-session', 'src/page.tsx']]);
  assert.match(source, /'remote\.pagePreview'/);
});

test('the active draft can progress instead of re-opening the same empty view', () => {
  const draft = { mapId: 'draft', hasDraft: true, instruction: 'build' };
  assert.equal(moduleMapCacheAction([draft], '', 'build', false).action, 'open');
  assert.equal(moduleMapCacheAction([draft], 'draft', 'build', false).action, 'resume');
});
