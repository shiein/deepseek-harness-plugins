import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { build } from '../build.mjs';

let root;
let bundle;
let manifest;
let apply;

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-agent-center-'));
  bundle = join(root, 'package');
  await mkdir(bundle);
  await Promise.all(['package.json', 'index.js'].map((name) => cp(new URL(`../${name}`, import.meta.url), join(bundle, name))));
  for (const feature of ['assets', 'usage', 'history']) {
    const destination = join(bundle, 'features', feature);
    await mkdir(destination, { recursive: true });
    for (const name of ['index.js', 'host']) {
      await cp(new URL(`../features/${feature}/${name}`, import.meta.url), join(destination, name), { recursive: true });
    }
  }
  await build(join(bundle, 'generated'));
  manifest = JSON.parse(await readFile(join(bundle, 'package.json'), 'utf8'));
  ({ apply } = await import(pathToFileURL(join(bundle, manifest.exports['.']))));
});

after(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

function createHost() {
  const routes = new Map();
  const effects = [];
  const ctx = {
    webServer: {
      register(route) {
        if (routes.has(route.path)) throw new Error(`duplicate route ${route.path}`);
        routes.set(route.path, route);
        return () => routes.delete(route.path);
      },
    },
    effect(setup) { effects.push(setup()); },
    on: () => () => {},
  };
  async function dispose() {
    for (const dispose of effects.reverse()) await dispose?.();
  }
  async function get(path, ip = '127.0.0.1') {
    let status;
    let payload;
    await routes.get(path).handler({
      url: path, method: 'GET', socket: { remoteAddress: ip }, headers: { host: '127.0.0.1:3080' },
    }, {
      writeHead(code) { status = code; },
      end(body) { payload = JSON.parse(body); },
    });
    return { status, payload };
  }
  return { ctx, dispose, effects, get, routes };
}

test('an isolated bundle serves all three features and reads existing data in place', async (t) => {
  const home = join(root, 'home');
  const dshHome = join(home, '.dsh');
  const agentsHome = join(home, '.agents');
  const usageDir = join(dshHome, 'agent-usage');
  const historyDir = join(home, 'custom-history');
  t.mock.method(process, 'cwd', () => home);
  const previous = new Map();
  for (const [key, value] of Object.entries({ DSH_HOME: dshHome, DSH_AGENTS_HOME: agentsHome, DSH_AGENT_USAGE_DATA_DIR: undefined })) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const host = createHost();
  try {
    await Promise.all([usageDir, historyDir, agentsHome].map((path) => mkdir(path, { recursive: true })));
    await Promise.all([
      writeFile(join(usageDir, 'last-scan.json'), JSON.stringify({ format: 1, agents: [], cells: [], totalTokens: 17 })),
      writeFile(join(historyDir, 'last-scan.json'), JSON.stringify({ format: 1, scannedAt: 5, agents: [], sessions: [] })),
    ]);
    apply(host.ctx, { history: { dataDir: historyDir } });

    const assets = await host.get('/api/dsh-agent-assets/bootstrap');
    const usage = await host.get('/api/dsh-agent-usage/snapshot');
    const history = await host.get('/api/dsh-agent-history/snapshot');
    assert.equal(assets.status, 200);
    assert.equal(assets.payload.homes.dshHome, dshHome);
    assert.equal(usage.status, 200);
    assert.equal(usage.payload.snapshot.totalTokens, 17);
    assert.equal(history.status, 200);
    assert.equal(history.payload.snapshot.scannedAt, 5);
    for (const feature of ['assets', 'usage', 'history']) {
      const path = `/api/dsh-agent-${feature}/health`;
      const health = await host.get(path);
      assert.equal(health.payload.plugin, manifest.name);
      assert.equal(health.payload.feature, feature);
      assert.equal(health.payload.version, manifest.version);
      assert.equal((await host.get(path, '192.0.2.10')).status, 403);
    }
  } finally {
    await host.dispose();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  assert.equal(host.routes.size, 0, 'unload releases all endpoints');
});

test('a retired Host row already using a route blocks activation before any effects start', () => {
  for (const feature of ['assets', 'usage', 'history']) {
    const host = createHost();
    const path = `/api/dsh-agent-${feature}/health`;
    const route = { kind: 'exact', path, handler: () => {} };
    host.ctx.webServer.register(route);
    assert.throws(() => apply(host.ctx), (error) => error.message.includes(path) && /Remove the retired Agent bundles/.test(error.message));
    assert.equal(host.effects.length, 0);
    assert.deepEqual([...host.routes.values()], [route]);
  }
});

test('the browser artifact registers one sidebar entry and opens each real feature page', async () => {
  const source = await readFile(join(bundle, manifest.exports['./client']), 'utf8');
  let definition;
  runInNewContext(source, { window: { __ModuleLoader__: { load(value) { assert.equal(definition, undefined); definition = value; } } } });
  assert.equal(definition.id, manifest.name);
  const hooks = [];
  let hookIndex = 0;
  const React = {
    Component: class {},
    createContext: () => ({}),
    createElement: (type, props, ...children) => ({ type, props, children }),
    useEffect() {},
    useReducer: () => [0, () => {}],
    useCallback: (fn) => fn,
    useRef(initial) { return hooks[hookIndex++] ??= { current: initial }; },
    useState(initial) {
      const index = hookIndex++;
      hooks[index] ??= initial;
      return [hooks[index], (next) => { hooks[index] = typeof next === 'function' ? next(hooks[index]) : next; }];
    },
  };
  const registrations = new Map();
  const effects = [];
  const locale = { active: 'zh' };
  definition.factory((id) => { assert.equal(id, 'react'); return React; }).apply({
    locale: { getSnapshot: () => locale, register() {} },
    slots: {
      inject: (_name, setup) => setup(),
      register: (config, component) => {
        assert.equal(registrations.has(config.name), false);
        registrations.set(config.name, { config, component });
        return () => registrations.delete(config.name);
      },
    },
    effect: (fn) => effects.push(fn()),
    get: () => undefined,
  });
  assert.deepEqual([...registrations.keys()], ['sidebar.panellist', 'main']);
  const sidebar = registrations.get('sidebar.panellist').config;
  assert.equal(sidebar.id, 'agent-center');
  assert.equal(sidebar.label(), 'Agent 中心');
  const main = registrations.get('main');
  const render = (props) => {
    hookIndex = 0;
    return main.component(props);
  };
  assert.equal(main.config.key, sidebar.id);
  const useSessions = () => null;
  assert.equal(render({ useSessions }).children[2][0].children[0].props.useSessions, useSessions);

  for (const [index, label, pageTitle] of [
    [0, '资产', /资产/], [1, 'Token 用量', /用量/], [2, '历史对话', /历史/],
  ]) {
    const [,, initialPanels] = render().children;
    assert.equal(initialPanels.filter((panel) => !panel.props.hidden).length, 1);
    const tabbar = render().children[1].children[1];
    const tab = tabbar.children[0][index];
    assert.equal(tab.children[0], label);
    tab.props.onClick();

    const panels = render().children[2];
    const panel = panels[index];
    assert.equal(panel.props.id, tab.props['aria-controls']);
    assert.equal(panel.props.hidden, false);
    assert.ok(panels.every((candidate, i) => i === index || candidate.children[0] === null));
    assert.match(panel.children[0].props.t('page.title'), pageTitle);
  }
  locale.active = 'en';
  assert.equal(sidebar.label(), 'Agent Center');
  assert.equal(render().children[1].children[1].children[0][2].children[0], 'History');
  const openTerminal = render().children[2][2].children[0].props.openTerminal;
  openTerminal('a:1', 'First project');
  render().children[2][2].children[0].props.openTerminal('a:2', 'Second project');
  const page = render();
  const terminalTabs = page.children[1].children[1].children[1].map((entry) => entry.children[0].props);
  assert.deepEqual(Array.from(terminalTabs, (tab) => tab.title), ['Second project · Inactive', 'First project · Inactive']);
  assert.deepEqual(Array.from(terminalTabs, (tab) => tab['aria-selected']), [true, false]);
  const terminalPanels = page.children[3];
  terminalPanels[0].children[0].props.onStatus('terminal-2', 'running');
  assert.equal(render().children[1].children[1].children[1][0].children[0].props.title, 'Second project · Running');
  terminalPanels[0].children[0].props.onStatus('terminal-2', 'closed');
  assert.equal(render().children[1].children[1].children[1][0].children[0].props.title, 'Second project · Closed');
  for (const dispose of effects) dispose();
  assert.equal(registrations.size, 0);
});
