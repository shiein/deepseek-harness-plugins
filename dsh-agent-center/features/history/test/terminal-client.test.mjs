import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { createClient } from '../../../client-shell.js';
import { apply } from '../index.js';
import { createTerminalPanel } from '../terminal-client.js';

function createMiniReact() {
  const instances = new Map();
  let currentPath = '';
  let hookIndex = 0;
  let scheduled = false;
  let rootComponent = null;
  let rootProps = null;
  let lastTree = null;
  let pendingEffects = [];

  function getInstance(path) {
    let instance = instances.get(path);
    if (!instance) {
      instance = { hooks: [], effects: [] };
      instances.set(path, instance);
    }
    return instance;
  }

  function depsChanged(prev, next) {
    if (!prev || !next || prev.length !== next.length) return true;
    return prev.some((value, index) => !Object.is(value, next[index]));
  }

  function renderNode(node, path, seen) {
    if (node === null || node === undefined || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') {
      return node;
    }
    if (Array.isArray(node)) {
      return node.map((child, index) => renderNode(child, `${path}[${child?.key ?? index}]`, seen));
    }
    if (typeof node.type === 'function') {
      const compPath = `${path}/${node.type.name || 'anon'}:${node.key ?? ''}`;
      seen.add(compPath);
      const prevPath = currentPath;
      const prevIndex = hookIndex;
      currentPath = compPath;
      hookIndex = 0;
      const rendered = node.type(node.props || {});
      currentPath = prevPath;
      hookIndex = prevIndex;
      return renderNode(rendered, compPath, seen);
    }
    const props = { ...(node.props || {}) };
    if (props.ref && typeof props.ref === 'object') {
      props.ref.current ??= {
        clientWidth: 800,
        clientHeight: 480,
        querySelector: () => null,
        querySelectorAll: () => [],
      };
    }
    const children = (node.children || []).map((child, index) => renderNode(child, `${path}.${node.type}[${child?.key ?? index}]`, seen));
    return { type: node.type, props, children };
  }

  function commit() {
    scheduled = false;
    if (!rootComponent) return null;
    const seen = new Set();
    pendingEffects = [];
    lastTree = renderNode({ type: rootComponent, props: rootProps, key: 'root' }, 'root', seen);
    for (const [path, instance] of [...instances.entries()]) {
      if (seen.has(path)) continue;
      for (const effect of instance.effects) {
        if (typeof effect?.cleanup === 'function') effect.cleanup();
      }
      instances.delete(path);
    }
    const toRun = pendingEffects;
    pendingEffects = [];
    for (const item of toRun) {
      if (typeof item.prevCleanup === 'function') item.prevCleanup();
      const cleanup = item.create();
      item.slot.cleanup = typeof cleanup === 'function' ? cleanup : null;
    }
    return lastTree;
  }

  function schedule() {
    if (scheduled || !rootComponent) return;
    scheduled = true;
    queueMicrotask(() => {
      if (scheduled) commit();
    });
  }

  const React = {
    createElement(type, props, ...children) {
      const { key = null, ...rest } = props || {};
      return { type, key, props: rest, children };
    },
    useState(initial) {
      const instance = getInstance(currentPath);
      const index = hookIndex++;
      if (!(index in instance.hooks)) {
        instance.hooks[index] = typeof initial === 'function' ? initial() : initial;
      }
      const setState = (next) => {
        const current = instance.hooks[index];
        const resolved = typeof next === 'function' ? next(current) : next;
        if (!Object.is(current, resolved)) {
          instance.hooks[index] = resolved;
          schedule();
        }
      };
      return [instance.hooks[index], setState];
    },
    useReducer(reducer, initial) {
      const [value, setValue] = React.useState(initial);
      return [value, (action) => setValue((prev) => reducer(prev, action))];
    },
    useRef(initial) {
      const instance = getInstance(currentPath);
      const index = hookIndex++;
      if (!(index in instance.hooks)) instance.hooks[index] = { current: initial };
      return instance.hooks[index];
    },
    useCallback(fn, deps) {
      const instance = getInstance(currentPath);
      const index = hookIndex++;
      const prev = instance.hooks[index];
      if (!prev || depsChanged(prev.deps, deps)) {
        instance.hooks[index] = { fn, deps };
      }
      return instance.hooks[index].fn;
    },
    useEffect(create, deps) {
      const instance = getInstance(currentPath);
      const index = hookIndex++;
      const slot = instance.effects[index];
      if (!slot || deps === undefined || depsChanged(slot.deps, deps)) {
        const nextSlot = { deps, cleanup: slot?.cleanup ?? null };
        instance.effects[index] = nextSlot;
        pendingEffects.push({ create, prevCleanup: slot?.cleanup ?? null, slot: nextSlot });
      }
    },
  };

  function mount(Component, props = {}) {
    rootComponent = Component;
    rootProps = props;
    return commit();
  }

  function unmount() {
    rootComponent = null;
    rootProps = null;
    for (const instance of instances.values()) {
      for (const effect of instance.effects) {
        if (typeof effect?.cleanup === 'function') effect.cleanup();
      }
    }
    instances.clear();
    lastTree = null;
  }

  function findAll(predicate, node = lastTree, out = []) {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) {
      for (const item of node) findAll(predicate, item, out);
      return out;
    }
    if (predicate(node)) out.push(node);
    if (Array.isArray(node.children)) {
      for (const child of node.children) findAll(predicate, child, out);
    }
    return out;
  }

  async function flush() {
    for (let i = 0; i < 10; i += 1) {
      if (scheduled) commit();
      await setImmediate();
      if (scheduled) commit();
    }
  }

  return { React, mount, unmount, flush, findAll, getTree: () => lastTree };
}

test('unmounting AgentCenterPage does not close the terminal; remounting restores tab and output; clicking close terminates it', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'agent-history-client-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const agent = { id: 'demo', name: 'Demo', resume: { kind: 'cli', command: 'demo-cli', args: ['--resume', '{id}'] } };
  const session = { id: 'demo:42', agentId: agent.id, nativeId: '42', title: 'Fix login', projectPath: dataDir };
  await writeFile(join(dataDir, 'last-scan.json'), JSON.stringify({ format: 1, agents: [agent], sessions: [session] }));

  const routes = new Map();
  const disposers = [];
  const output = new PassThrough();
  const exit = Promise.withResolvers();
  let spawnCount = 0;
  let terminated = 0;
  apply({
    get(name) {
      assert.equal(name, 'subprocess');
      return {
        async spawnTerminal() {
          spawnCount += 1;
          return {
            output,
            done: exit.promise,
            async write() {},
            async resize() {},
            async terminate() { terminated += 1; },
          };
        },
      };
    },
    webServer: { register(route) { routes.set(route.path, route.handler); return () => routes.delete(route.path); } },
    effect(start) { disposers.push(start()); },
  }, { dataDir });
  t.after(async () => { for (const fn of [...disposers].reverse()) await fn?.(); });

  const requests = [];
  const storage = new Map();
  const previousFetch = globalThis.fetch;
  const previousResizeObserver = globalThis.ResizeObserver;
  const previousSessionStorage = globalThis.sessionStorage;
  globalThis.sessionStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => { storage.set(key, String(value)); },
    removeItem: (key) => { storage.delete(key); },
  };
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : {};
    requests.push({ url, body });
    const handler = routes.get(url);
    assert.ok(handler, `unexpected fetch url ${url}`);
    const request = Object.assign(Readable.from([Buffer.from(init.body || '{}')]), {
      method: init.method || 'GET',
      url,
      socket: { remoteAddress: '127.0.0.1' },
      headers: {
        host: '127.0.0.1:3080',
        'content-type': 'application/json',
        'sec-fetch-site': 'same-origin',
        referer: 'http://127.0.0.1:3080/',
        ...(init.headers || {}),
      },
    });
    let status = 200;
    let text = '';
    await handler(request, {
      writeHead(code) { status = code; },
      end(payload) { text = String(payload || ''); },
    });
    return { ok: status >= 200 && status < 300, status, async json() { return JSON.parse(text); } };
  };
  t.after(() => {
    globalThis.fetch = previousFetch;
    globalThis.ResizeObserver = previousResizeObserver;
    globalThis.sessionStorage = previousSessionStorage;
  });

  const terminals = [];
  function loadXterm() {
    return {
      Terminal: class FakeTerminal {
        constructor(options) {
          this.options = options;
          this.cols = 80;
          this.rows = 24;
          this.written = [];
          this.disposed = false;
          terminals.push(this);
        }
        loadAddon() {}
        open() {}
        resize(cols, rows) { this.cols = cols; this.rows = rows; }
        onResize() { return { dispose() {} }; }
        onData() { return { dispose() {} }; }
        write(text) { this.written.push(text); }
        writeln(text) { this.written.push(`${text}\n`); }
        reset() { this.written.push('<RESET>'); }
        focus() {}
        dispose() { this.disposed = true; }
      },
      FitAddon: class {
        proposeDimensions() { return { cols: 80, rows: 24 }; }
      },
    };
  }

  let capturedOpenTerminal = null;
  function createHarnessClient() {
    const mini = createMiniReact();
    const { React } = mini;
    const h = React.createElement;
    const fakeLocale = {
      currentLocale: () => 'zh',
    };
    const stubPanel = (name) => () => ({
      Page: function StubPage(props) {
        if (name === 'history') capturedOpenTerminal = props.openTerminal;
        return h('div', { 'data-feature': name });
      },
      props: { t: fakeLocale, subscribeLocale: () => () => {} },
    });
    const mod = createClient(
      (id) => { assert.equal(id, 'react'); return React; },
      { assets: stubPanel('assets'), usage: stubPanel('usage'), history: stubPanel('history') },
      createTerminalPanel,
      loadXterm,
      '',
    );
    let AgentCenterPage;
    mod.apply({
      locale: { getSnapshot: () => ({ active: 'zh' }), register() {} },
      slots: {
        inject: (_name, fn) => fn(),
        register: (config, component) => {
          if (config.name === 'main') AgentCenterPage = component;
          return () => {};
        },
      },
      effect: (fn) => fn(),
    });
    return { mini, AgentCenterPage };
  }

  // First mount: open an embedded terminal and receive output.
  const first = createHarnessClient();
  first.mini.mount(first.AgentCenterPage);
  await first.mini.flush();
  const historyTab = first.mini.findAll((node) => node.type === 'button' && node.props.id === 'agent-center-tab-history')[0];
  historyTab.props.onClick();
  await first.mini.flush();
  assert.equal(typeof capturedOpenTerminal, 'function');

  capturedOpenTerminal('demo:42', 'my-project');
  await first.mini.flush();
  assert.equal(spawnCount, 1);

  output.write('line-1-before-switch\n');
  await setImmediate();
  await new Promise((resolve) => setTimeout(resolve, 160));
  await first.mini.flush();
  assert.ok(terminals[0].written.join('').includes('line-1-before-switch\n'));

  // Simulate switching away from Agent Center (unmount component).
  first.mini.unmount();
  await first.mini.flush();

  const closeRequests = requests.filter((entry) => entry.url === '/api/dsh-agent-history/terminal' && entry.body.action === 'close');
  assert.equal(closeRequests.length, 0, 'unmounting must not send close');
  assert.equal(terminated, 0, 'PTY process must remain alive after unmount');

  // Output produced while user is on another page.
  output.write('line-2-while-away\n');
  await setImmediate();

  // Simulate returning to Agent Center / full page reload (brand new client instance).
  const second = createHarnessClient();
  second.mini.mount(second.AgentCenterPage);
  await second.mini.flush();

  assert.equal(spawnCount, 1, 'remounting must reuse existing PTY instead of spawning another');
  const restoredTabs = second.mini.findAll((node) => node.type === 'button' && node.props.className === 'dac-terminal-title');
  assert.equal(restoredTabs.length, 1, 'restored terminal tab must appear in tab bar');
  assert.equal(restoredTabs[0].props['aria-selected'], true, 'restored active terminal tab must stay selected after reload');
  const restoredCloseButtons = second.mini.findAll((node) => node.type === 'button' && node.props.className === 'dac-terminal-close');
  assert.equal(restoredCloseButtons.length, 1, 'restored terminal close button must appear in tab bar');
  assert.ok(terminals.length >= 2, 'a fresh xterm instance should mount for the restored tab');
  assert.ok(terminals[1].written.join('').includes('line-1-before-switch\n'), 'output before switch must be replayed');
  assert.ok(terminals[1].written.join('').includes('line-2-while-away\n'), 'output while away must be replayed');

  // Clicking the explicit Close button must terminate the PTY once.
  restoredCloseButtons[0].props.onClick();
  await second.mini.flush();

  assert.equal(terminated, 1, 'clicking Close must terminate the PTY once');
  second.mini.unmount();
});
