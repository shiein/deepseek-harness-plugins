import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

// Probe the self-contained browser factory without exposing private helpers to DSH.
const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
let factory;
let hostFetch;
runInNewContext(source.replace("inject: ['slots'],", "inject: ['slots'], moduleStateKey, runModuleJob, rememberProject, sameWorkspace, graphDiff, EN, ZH, findCachedAnalysis, moduleMapCacheAction, focusForModuleView, previewBlockReason, previewBridge, PAGE_STATE, flowStateKey, setFlowState, openModuleChat, moduleChatPrompt,"), {
  window: { __ModuleLoader__: { load(plugin) { factory = plugin.factory; } } },
  fetch: (...args) => hostFetch(...args),
  setTimeout, clearTimeout, AbortController,
});
const {
  moduleStateKey, runModuleJob, rememberProject, sameWorkspace, graphDiff, EN, ZH, findCachedAnalysis, moduleMapCacheAction, focusForModuleView, previewBlockReason, previewBridge,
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

test('preview rechecks the previous session alias before reuse', async t => {
  const original = previewBridge.scope;
  t.after(() => {
    previewBridge.scope = original;
    previewBridge.sessions.delete('/canonical');
    hostFetch = undefined;
  });
  let path = '/canonical';
  let connected = 0;
  let mounted = 'previous';
  hostFetch = async (url, { body }) => {
    assert.equal(url, '/api/dsh-business-flow/resolve-project');
    assert.equal(JSON.parse(body).projectPath, '/link');
    return { ok: true, json: async () => ({ ok: true, projectPath: path }) };
  };
  previewBridge.sessions.set('/canonical', 'previous');
  previewBridge.scope = {
    get: () => ({ list: { getSnapshot: () => ({ byId: { previous: { cwd: '/link' } } }) } }),
    sidebarRight: { mounted: { getSnapshot: () => mounted, subscribe: () => () => {} } },
    workspaces: { create: async () => ({ id: 'app' }) },
    uiWorkspace: {
      connectWorkspace: async () => { connected++; return 'new'; },
      openSession: id => { mounted = id; },
    },
    remote: { pagePreview: { openMappedPage: async () => ({ ok: true, value: { status: 'ok' } }) } },
    layout: { selectPanel() {} },
  };
  const open = () => previewBridge.open('/canonical', { file: 'index.html' }, () => true, key => key);
  await open();
  assert.equal(connected, 0);
  path = '/other';
  await open();
  assert.equal(connected, 1);
  assert.equal(mounted, 'new');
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
    unsupported: 'mmPreviewUnsupported', needs_configuration: 'mmPreviewConfig',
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

test('preview preflight classifies layouts and ambiguous routes before changing panels', async t => {
  const original = previewBridge.scope;
  t.after(() => { previewBridge.scope = original; previewBridge.sessions.clear(); previewBridge.lastCatalog = null; });
  let reads = 0;
  let navigated = false;
  let calls = 0;
  const service = {
    async catalog() {
      reads++;
      return { ok: true, value: { limited: false, apps: [
        { root: './web', pages: [
          { file: 'layout.vue', layout: true }, { file: 'index.vue', route: '/index' },
          { file: 'many.vue', route: '/a' }, { file: 'many.vue', route: '/b' },
          { file: 'dyn.vue', route: '/detail/:id' }, { file: 'shared.vue' },
        ] },
        { root: '.', pages: [{ file: 'web/shared.vue' }] },
      ] } };
    },
    async openMappedPage() { calls++; return { ok: true, value: { status: 'ok' } }; },
  };
  const scope = previewBridge.scope = {
    sidebarRight: { mounted: { getSnapshot: () => 'target', subscribe: () => () => {} } },
    workspaces: { create: async () => ({ workspaceId: 'shop' }) },
    uiWorkspace: { connectWorkspace: async () => 'target', openSession() { navigated = true; } },
    remote: { pagePreview: service },
    layout: { selectPanel() {} },
    get: () => ({ list: { getSnapshot: () => ({ byId: { other: { cwd: '/different' } } }) } }),
  };
  assert.equal(previewBridge.catalog('/shop', 'v1'), null);
  assert.equal(reads, 0);
  const [reasonFor] = await Promise.all([1, 2].map(() => previewBridge.catalog('/shop', 'v1', 'target')));
  assert.equal(reads, 1);
  for (const [file, key] of Object.entries({
    layout: 'mmPreviewLayout', many: 'mmPreviewChoice', dyn: 'mmPreviewReasonDynamic',
    shared: 'mmPreviewChoice', missing: 'mmPreviewMissing', index: '',
  })) assert.equal(reasonFor('web/' + file + '.vue'), key);
  const open = file => previewBridge.open('/shop', { file, requiresCatalog: true }, () => true, k => k, 'v1');
  await assert.rejects(open('web/layout.vue'), error => error.previewReason === 'mmPreviewLayout');
  assert.equal(navigated, false);
  assert.equal(calls, 0);
  await open('web/index.vue');
  assert.equal(reads, 1);
  assert.equal(calls, 1);
  await previewBridge.catalog('/shop', 'v2', 'target');
  assert.equal(reads, 2);
  scope.remote.pagePreview.catalog = undefined;
  await assert.rejects(open('web/index.vue'), /mmPreviewCatalogFailed/);
  assert.equal(calls, 1);
});

test('preview troubleshooting draft accepts only translated local causes', () => {
  const remote = 'raw diagnostic private path';
  const base = moduleChatPrompt(chatContext, k => ZH[k]);
  assert.equal(moduleChatPrompt({ ...chatContext, previewReason: remote }, k => ZH[k]), base);
  const draft = moduleChatPrompt({ ...chatContext, previewReason: 'mmPreviewReasonChanged' }, k => ZH[k]);
  assert.ok(draft.includes(ZH.mmPreviewReasonChanged));
  assert.ok(draft.length <= 2000);
});


test('leaving page selection restores the containing module instead of an empty leaf', () => {
  const module = { id: 'orders', parentId: null };
  const leaf = { id: 'details', parentId: module.id };
  const children = new Map([[module.id, [leaf]]]);
  assert.equal(focusForModuleView('pages', leaf, children), leaf.id);
  for (const mode of ['cards', 'list', 'graph']) {
    assert.equal(focusForModuleView(mode, leaf, children), module.id);
    assert.equal(focusForModuleView(mode, module, children), module.id);
    assert.equal(focusForModuleView(mode, { id: 'standalone' }, children), null);
    assert.equal(focusForModuleView(mode, null, children), null);
  }
});

test('recent project eviction protects drafts and active analysis and matches workspace separators', () => {
  const add = (id, extra = {}) => {
    setFlowState(id, { graph: { nodes: [] }, ...extra });
    rememberProject(id);
  };
  add('/pending', { busy: 'analyze' });
  add('/draft', { requirement: 'keep' });
  add('/parent', { parents: [{ prompt: 'keep' }] });
  add('/old');
  for (let i = 0; i < 9; i++) add('/repo' + i);
  const hasGraph = path => PAGE_STATE.has(flowStateKey(path) + ':graph');
  assert.equal(hasGraph('/old'), false);
  for (const path of ['/pending', '/draft', '/parent', '/repo8']) assert.equal(hasGraph(path), true);
  assert.ok(sameWorkspace('/shop/', '/shop'));
  assert.ok(sameWorkspace('C:\\shop\\', 'C:/shop'));
  assert.ok(!sameWorkspace('/shop-v2', '/shop'));
});

test('one module request survives project changes and keeps its target for the next panel', async () => {
  const a = moduleStateKey('/job/a');
  const b = moduleStateKey('/job/b');
  const plan = { mapId: 'a', scope: 'confirmed' };
  let resolveRequest;
  let calls = 0;
  const pending = runModuleJob(a, 'generate', { instruction: 'first' }, plan, (kind, body, signal) => {
    calls++;
    assert.equal(kind, 'generate');
    assert.equal(body.confirmedScope, plan.scope);
    assert.equal(signal.aborted, false);
    return new Promise(resolve => { resolveRequest = resolve; });
  });
  await runModuleJob(a, 'generate', {}, plan, () => { calls++; });
  await runModuleJob(b, 'update', {}, { mapId: 'b' }, async () => ({ status: 'completed' }));
  rememberProject('/job/a');
  for (let i = 0; i < 12; i++) rememberProject('/other/' + i);
  assert.equal(calls, 1);
  assert.equal(PAGE_STATE.get(a + ':job').controller.signal.aborted, false);
  assert.equal(PAGE_STATE.get(b + ':result').resetExpansion, false);
  resolveRequest({ status: 'completed' });
  await pending;
  assert.equal(PAGE_STATE.get(a + ':job'), null);
  assert.equal(PAGE_STATE.get(a + ':result').mapId, 'a');
  assert.equal(PAGE_STATE.get(a + ':result').resetExpansion, true);
});

test('cancelled and failed first builds preserve the requested map and instruction', async () => {
  const key = moduleStateKey('/job/first');
  const start = post => runModuleJob(key, 'generate', { instruction: 'keep' }, { mapId: 'target' }, post);
  const pending = start((kind, body, signal) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  PAGE_STATE.get(key + ':job').controller.abort();
  await pending;
  assert.deepEqual({ ...PAGE_STATE.get(key + ':result') }, { mapId: 'target', instruction: 'keep' });
  await start(async () => { throw new Error('model timeout'); });
  assert.deepEqual({ ...PAGE_STATE.get(key + ':result') }, {
    mapId: 'target', instruction: 'keep', error: 'model timeout',
  });
});
