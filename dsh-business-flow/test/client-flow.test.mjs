import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

// Probe the self-contained browser factory without exposing private helpers to DSH.
const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
let factory;
runInNewContext(source.replace("inject: ['slots'],", "inject: ['slots'], graphDiff, EN, ZH, findCachedAnalysis, moduleMapCacheAction, previewBlockReason, previewBridge, PAGE_STATE, flowStateKey, setFlowState, openModuleChat, moduleChatPrompt,"), {
  window: { __ModuleLoader__: { load(plugin) { factory = plugin.factory; } } },
  setTimeout, clearTimeout, AbortController,
});
const {
  graphDiff, EN, ZH, findCachedAnalysis, moduleMapCacheAction, previewBlockReason, previewBridge,
  PAGE_STATE, flowStateKey, setFlowState, openModuleChat, moduleChatPrompt,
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

test('preview failure identifies the blocking condition and returns to the module panel', async t => {
  let status;
  const panels = [];
  const original = previewBridge.scope;
  t.after(() => { previewBridge.scope = original; previewBridge.sessions.delete('/shop'); });
  previewBridge.scope = {
    sidebarRight: { mounted: { getSnapshot: () => 'target', subscribe: () => () => {} } },
    workspaces: { create: async () => ({ workspaceId: 'shop' }) },
    uiWorkspace: { connectWorkspace: async () => 'target', openSession() {} },
    remote: { pagePreview: { openMappedPage: async () => ({ ok: true, value: { status } }) } },
    layout: { selectPanel: panel => panels.push(panel) },
  };
  const reasons = {
    session_busy: 'mmPreviewSessionBusy', panel_unavailable: 'mmPreviewPanel',
    root_mismatch: 'mmPreviewRoot', needs_selection: 'mmPreviewChoice', not_found: 'mmPreviewMissing',
  };
  for (const [code, reason] of Object.entries(reasons)) {
    status = code;
    await assert.rejects(previewBridge.open('/shop', { file: 'index.html' }, () => true, key => ZH[key]),
      error => error.message.includes(ZH[reason]));
    assert.equal(panels.pop(), 'business-flow');
  }
});

const chatMap = { realRoot: '/projects/shop', mapId: 'abc123' };
const chatContext = {
  ...chatMap, path: ['商城', '订单', '订单详情'], summary: '管理订单',
  page: { name: 'OrderView', route: '/orders/:id', located: true },
  files: [{ file: 'web/Order.vue', role: 'page_entry', line: 13, symbol: 'OrderView' },
    { file: 'api/Order.java', role: 'api', endpoint: 'GET /orders/:id' }],
};

test('module chat initializes an editable workspace draft without preview, extra navigation or submission', async () => {
  const starts = [];
  const services = {
    workspaces: { async create({ path }) { assert.equal(path, chatMap.realRoot); return { workspaceId: 'shop' }; } },
    uiWorkspace: { startSession(id, options) { starts.push({ id, ...options }); } },
  };
  const ctx = { get(key) { assert.ok(Object.hasOwn(services, key), key); return services[key]; } };
  await openModuleChat(ctx, chatMap, chatContext, new AbortController().signal, key => ZH[key]);
  assert.equal(starts.length, 1);
  const [{ id, prompt, whenDraftExists }] = starts;
  assert.equal(id, 'shop');
  assert.equal(whenDraftExists, 'append');
  for (const hint of ['商城 / 订单 / 订单详情', '管理订单', 'OrderView', '/orders/:id', 'web/Order.vue:13', 'GET /orders/:id']) {
    assert.ok(prompt.includes(hint), hint);
  }
  assert.ok(prompt.endsWith('我的需求\n'));
  assert.ok(!prompt.includes('/projects/'));
  const many = Array.from({ length: 10 }, (_, i) => ({ file: 'src/' + 'm'.repeat(260) + i + '.ts', role: 'service' }));
  const bounded = moduleChatPrompt({ ...chatContext, files: [...chatContext.files, ...many] }, key => EN[key]);
  assert.ok(bounded.length <= 2000 && bounded.includes('web/Order.vue:13'));
  assert.ok(!bounded.includes(many.at(-1).file));
  assert.ok(bounded.endsWith('My request\n'));
});

test('module chat refuses cross-project, cross-map and superseded draft initialization', async () => {
  const controller = new AbortController();
  let creates = 0;
  const services = {
    workspaces: { async create() { creates++; controller.abort(); return { id: 'late' }; } },
    uiWorkspace: { startSession() { assert.fail('must not navigate'); } },
  };
  const open = changes => openModuleChat({ get: key => services[key] }, chatMap,
    { ...chatContext, ...changes }, controller.signal, key => key);
  await assert.rejects(open({ realRoot: '/another' }), /mmChatUnavailable/);
  await assert.rejects(open({ mapId: 'another' }), /mmChatUnavailable/);
  assert.equal(creates, 0);
  await assert.rejects(open({}), { name: 'AbortError' });
  assert.equal(creates, 1);
});
