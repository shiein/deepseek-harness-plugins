import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { apply as applyHistory } from '../../history/index.js';
import { apply as applyWorkspace } from '../index.js';
import { terminalCommand } from '../host/launch-command.js';
import { OSC_7501_QUERY_REPLY } from '../host/status.js';

function parseSseFrames(chunks) {
  const raw = chunks.join('');
  const frames = [];
  for (const block of raw.split('\n\n')) {
    if (!block.trim() || block.startsWith(':')) continue;
    let event = 'message';
    let data = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('event: ')) event = line.slice(7);
      else if (line.startsWith('data: ')) data += line.slice(6);
    }
    if (data) frames.push({ event, data: JSON.parse(data) });
  }
  return frames;
}

async function createWorkspaceHarness(t, { agents, sessions, spawnImpl }) {
  const dataDir = await mkdtemp(join(tmpdir(), 'agent-workspace-test-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const defaultAgents = agents || [
    { id: 'demo', name: 'Demo Agent', resume: { kind: 'cli', command: 'demo-cli', args: ['--resume', '{id}'] } },
    { id: 'dsh', name: 'DSH', resume: { kind: 'dsh' } },
  ];
  const defaultSessions = (sessions || [
    { id: 'demo:42', agentId: 'demo', nativeId: '42', title: 'Fix login', projectPath: dataDir },
  ]).map((s) => ({ projectPath: dataDir, ...s }));
  await writeFile(join(dataDir, 'last-scan.json'), JSON.stringify({ format: 1, agents: defaultAgents, sessions: defaultSessions }));

  const routes = new Map();
  const disposers = [];
  const ctx = {
    get(name) {
      if (name === 'subprocess') return { spawnTerminal: spawnImpl };
      return undefined;
    },
    webServer: {
      register(route) {
        routes.set(route.path, route.handler);
        return () => routes.delete(route.path);
      },
    },
    effect(start) {
      disposers.push(start());
    },
  };
  const history = applyHistory(ctx, { dataDir });
  applyWorkspace(ctx, { history });

  let disposed = false;
  async function dispose() {
    if (disposed) return;
    disposed = true;
    for (const fn of [...disposers].reverse()) await fn?.();
  }
  t.after(dispose);

  async function request(method, path, body, extraHeaders = {}, remoteAddress = '127.0.0.1') {
    const url = `/api/dsh-agent-workspace/${path}`;
    const payload = method === 'POST' ? [Buffer.from(JSON.stringify(body ?? {}))] : [];
    const req = Object.assign(Readable.from(payload), {
      method,
      url,
      socket: { remoteAddress },
      headers: {
        host: '127.0.0.1:3080',
        referer: 'http://127.0.0.1:3080/',
        'sec-fetch-site': 'same-origin',
        ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
        ...extraHeaders,
      },
    });
    let status = 0;
    let json = null;
    const pathname = url.split('?')[0];
    await routes.get(pathname)(req, {
      writeHead(code) { status = code; },
      end(text) { json = text ? JSON.parse(text) : null; },
    });
    return { status, json };
  }

  function openSse(clientId, { slow = false } = {}) {
    const req = new EventEmitter();
    req.method = 'GET';
    req.url = `/api/dsh-agent-workspace/events?client=${encodeURIComponent(clientId)}`;
    req.socket = { remoteAddress: '127.0.0.1' };
    req.headers = {
      host: '127.0.0.1:3080',
      referer: 'http://127.0.0.1:3080/',
      'sec-fetch-site': 'same-origin',
    };
    const res = new EventEmitter();
    const chunks = [];
    res.writableLength = 0;
    res.writableNeedDrain = false;
    res.writeHead = (code, headers) => {
      res.statusCode = code;
      res.headers = headers;
    };
    res.flushHeaders = () => {};
    res.write = (chunk) => {
      chunks.push(String(chunk));
      if (slow) {
        res.writableLength += Buffer.byteLength(String(chunk), 'utf8');
        res.writableNeedDrain = true;
        return false;
      }
      return true;
    };
    res.end = () => { res.ended = true; };
    routes.get('/api/dsh-agent-workspace/events')(req, res);
    return {
      req,
      res,
      chunks,
      frames: () => parseSseFrames(chunks),
      close: () => req.emit('close'),
      drain: () => {
        res.writableLength = 0;
        res.writableNeedDrain = false;
        res.emit('drain');
      },
    };
  }

  return { dataDir, request, openSse, dispose };
}

test('Host alone replies once to terminal queries (DA1, OSC 11, OSC 7501) even with zero clients connected', async (t) => {
  const output = new PassThrough();
  const exit = Promise.withResolvers();
  const replies = [];
  const harness = await createWorkspaceHarness(t, {
    spawnImpl: async () => ({
      output,
      done: exit.promise,
      async write(data) { replies.push(data); },
      async resize() {},
      async terminate() {},
    }),
  });

  const resumed = await harness.request('POST', 'resume', { sessionId: 'demo:42', cols: 80, rows: 24 });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.json.ok, true);

  // Set light background color before querying OSC 11.
  await harness.request('POST', 'colors', { client: 'c1', background: '#ffffff', foreground: '#24292f', cursor: '#24292f' });

  // Send DA1, OSC 11 ?, and OSC 7501 ? with NO SSE clients connected.
  output.write('\x1b[c\x1b]11;?\x1b\\\x1b]7501;?\x1b\\');
  await new Promise((r) => setTimeout(r, 30));

  const da1 = replies.filter((r) => /^\x1b\[\?[\d;]+c$/.test(r));
  const osc11 = replies.filter((r) => r.startsWith('\x1b]11;rgb:'));
  const osc7501 = replies.filter((r) => r === OSC_7501_QUERY_REPLY);
  assert.equal(da1.length, 1, `expected exactly 1 DA1 reply, got ${JSON.stringify(replies)}`);
  assert.deepEqual(osc11, ['\x1b]11;rgb:ffff/ffff/ffff\x1b\\']);
  assert.equal(osc7501.length, 1);
});

test('split UTF-8 bytes and split OSC 7501 sequences across chunks decode cleanly and rebuild fullscreen snapshots', async (t) => {
  const output = new PassThrough();
  const exit = Promise.withResolvers();
  const harness = await createWorkspaceHarness(t, {
    spawnImpl: async () => ({
      output,
      done: exit.promise,
      async write() {},
      async resize() {},
      async terminate() {},
    }),
  });

  const { json: { id } } = await harness.request('POST', 'resume', { sessionId: 'demo:42', cols: 80, rows: 24 });

  // Split 3-byte UTF-8 '中' (E4 B8 AD) across two chunks, plus split an OSC 7501 sequence across two chunks.
  const zh = Buffer.from('中', 'utf8');
  output.write(Buffer.concat([Buffer.from('\x1b[?1049h\x1b[2;5H\x1b[32mVIM '), zh.subarray(0, 1)]));
  output.write(Buffer.concat([zh.subarray(1), Buffer.from('文\x1b[0m\x1b]7501;state=wor')]));
  output.write(Buffer.from(`king:app=grok:msg=${Buffer.from('运行中', 'utf8').toString('base64')}\x1b\\`));
  await new Promise((r) => setTimeout(r, 30));

  // Two windows attach to the same terminal; closing window 1 must not affect window 2.
  const win1 = harness.openSse('win-1');
  const win2 = harness.openSse('win-2');
  await harness.request('POST', 'attach', { client: 'win-1', id, cols: 80, rows: 24 });
  await harness.request('POST', 'attach', { client: 'win-2', id, cols: 80, rows: 24 });

  const snap1 = win1.frames().find((f) => f.event === 'snapshot');
  const snap2 = win2.frames().find((f) => f.event === 'snapshot');
  assert.ok(snap1 && snap2);
  assert.equal(snap1.data.screen, snap2.data.screen);
  assert.ok(snap1.data.screen.includes('VIM 中文'), 'fullscreen alt-buffer snapshot preserves split UTF-8');
  assert.ok(!snap1.data.screen.includes('\uFFFD'), 'no replacement chars from split UTF-8');

  // Verify split OSC 7501 status reached roster.
  const roster = win1.frames().find((f) => f.event === 'roster');
  assert.equal(roster.data.terminals[0].status.state, 'working');
  assert.equal(roster.data.terminals[0].status.message, '运行中');

  // Close window 1; subsequent live output still arrives on window 2 with strictly greater seq.
  win1.close();
  output.write('LIVE_AFTER_CLOSE');
  await new Promise((r) => setTimeout(r, 40));

  const out2 = win2.frames().filter((f) => f.event === 'output');
  assert.ok(out2.length >= 1);
  assert.ok(out2.every((f) => f.data.seq > snap2.data.seq));
  assert.ok(out2.map((f) => f.data.data).join('').includes('LIVE_AFTER_CLOSE'));
});

test('slow subscriber hitting 2 MiB backlog drops queued output and recovers via snapshot without stalling fast subscriber', async (t) => {
  const output = new PassThrough();
  const exit = Promise.withResolvers();
  const harness = await createWorkspaceHarness(t, {
    spawnImpl: async () => ({
      output,
      done: exit.promise,
      async write() {},
      async resize() {},
      async terminate() {},
    }),
  });

  const { json: { id } } = await harness.request('POST', 'resume', { sessionId: 'demo:42', cols: 80, rows: 24 });
  const fast = harness.openSse('fast-win');
  const slow = harness.openSse('slow-win', { slow: true });
  await harness.request('POST', 'attach', { client: 'fast-win', id });
  await harness.request('POST', 'attach', { client: 'slow-win', id });

  // Flood > 2.2 MiB of output.
  const big = `${'X'.repeat(64 * 1024)}\r\n`;
  for (let i = 0; i < 36; i += 1) output.write(big);
  output.write('FINAL_MARKER\r\n');
  await new Promise((r) => setTimeout(r, 120));

  // Fast subscriber received FINAL_MARKER cleanly.
  const fastText = fast.frames().filter((f) => f.event === 'output').map((f) => f.data.data).join('');
  assert.ok(fastText.includes('FINAL_MARKER'));

  // Slow subscriber drains and gets a fresh recovery snapshot containing FINAL_MARKER.
  const snapsBeforeDrain = slow.frames().filter((f) => f.event === 'snapshot').length;
  slow.drain();
  await new Promise((r) => setTimeout(r, 50));
  const snapsAfterDrain = slow.frames().filter((f) => f.event === 'snapshot');
  assert.ok(snapsAfterDrain.length > snapsBeforeDrain, 'slow subscriber should recover with a new snapshot');
  assert.ok(snapsAfterDrain.at(-1).data.screen.includes('FINAL_MARKER'));
});

test('resume deduplicates concurrent requests, /create enforces project & CLI restrictions, and close/dispose terminate cleanly', async (t) => {
  const gate = Promise.withResolvers();
  let spawnCount = 0;
  const specs = [];
  const terminated = [];
  const harness = await createWorkspaceHarness(t, {
    spawnImpl: async (spec) => {
      spawnCount += 1;
      specs.push(spec);
      if (spawnCount === 1) await gate.promise;
      const idx = spawnCount;
      return {
        output: new PassThrough(),
        done: Promise.withResolvers().promise,
        async write() {},
        async resize() {},
        async terminate() { terminated.push(idx); },
      };
    },
  });

  // Concurrent resume spawns only one PTY.
  const r1 = harness.request('POST', 'resume', { sessionId: 'demo:42', cols: 80, rows: 24 });
  const r2 = harness.request('POST', 'resume', { sessionId: 'demo:42', cols: 80, rows: 24 });
  await setImmediate();
  gate.resolve();
  const [res1, res2] = await Promise.all([r1, r2]);
  assert.equal(spawnCount, 1);
  assert.equal(res1.json.id, res2.json.id);

  // /create rejects non-CLI agent, unallowed projectPath, and missing directory.
  assert.equal((await harness.request('POST', 'create', { agentId: 'dsh', projectPath: harness.dataDir, cols: 80, rows: 24 })).status, 404);
  assert.equal((await harness.request('POST', 'create', { agentId: 'demo', projectPath: '/tmp/not-allowed', cols: 80, rows: 24 })).status, 403);

  // /create for allowed project runs ONLY bare executable with zero args.
  const created = await harness.request('POST', 'create', { agentId: 'demo', projectPath: harness.dataDir, cols: 80, rows: 24 });
  assert.equal(created.status, 200);
  assert.equal(spawnCount, 2);
  if (process.platform === 'win32') {
    assert.equal(specs[1].env.AGENT_HISTORY_RESUME, 'demo-cli');
  } else {
    assert.equal(specs[1].argv.at(-1), 'demo-cli');
  }

  // Rename and idempotent close.
  const renamed = await harness.request('POST', 'rename', { id: created.json.id, title: '  My Task  ' });
  assert.equal(renamed.status, 200);
  assert.equal((await harness.request('POST', 'rename', { id: created.json.id, title: '   ' })).status, 400);
  assert.equal((await harness.request('POST', 'close', { id: created.json.id })).status, 200);
  assert.equal((await harness.request('POST', 'close', { id: created.json.id })).status, 200);
  assert.deepEqual(terminated, [2]);

  // Dispose releases remaining terminal.
  await harness.dispose();
  assert.deepEqual(terminated, [2, 1]);
});

test('security: loopback + Referer + JSON fences and command argument isolation (POSIX and Windows)', async (t) => {
  // Windows argument isolation (migrated from embedded-terminal.test.mjs).
  const project = String.raw`\\server\Share Name\A&B`;
  const plan = { command: String.raw`C:\Program Files\Agent\agent.cmd`, args: ['--resume', 'team%QA%!42'] };
  const winLaunch = terminalCommand(plan, project, 'win32');
  assert.deepEqual(winLaunch.argv.slice(1), ['/d', '/v:off', '/s', '/c', '%AGENT_HISTORY_RESUME%']);
  assert.equal(winLaunch.env.AGENT_HISTORY_RESUME, `pushd "${project}" && "${plan.command}" --resume "team%QA%!42"`);
  assert.throws(() => terminalCommand({ ...plan, args: ['title with "quotes"'] }, project, 'win32'), /unsupported quote/);

  // POSIX argument isolation: payload in session id or folder name cannot execute commands (migrated from host-security.test.mjs).
  if (process.platform !== 'win32' && existsSync('/bin/zsh')) {
    const dir = await mkdtemp(join(tmpdir(), 'ws-posix-sec-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const marker = join(dir, 'executed');
    const payload = `$(touch ${marker})`;
    const cwd = join(dir, 'proj $(id)');
    mkdirSync(cwd);
    const posixLaunch = terminalCommand(
      { command: '/bin/echo', args: ['--resume', `abc${payload}\`touch ${marker}\``] },
      cwd,
      process.platform,
    );
    const out = execFileSync(posixLaunch.argv[0], posixLaunch.argv.slice(1), { encoding: 'utf8' });
    assert.equal(existsSync(marker), false, 'shell metacharacters must stay literal');
    assert.ok(out.includes(payload));
  }

  // Loopback & Referer fence on workspace routes.
  const harness = await createWorkspaceHarness(t, { spawnImpl: async () => { throw new Error('unused'); } });
  assert.equal((await harness.request('GET', 'health', null, {}, '192.0.2.10')).status, 403);
  assert.equal((await harness.request('GET', 'health', null, { referer: 'http://127.0.0.1:5173/' })).status, 403);
  assert.equal((await harness.request('POST', 'resume', { sessionId: 'demo:42' }, { 'content-type': 'text/plain' })).status, 403);
  assert.equal((await harness.request('GET', 'health')).status, 200);
});

test('SSE output declares its full sequence range and snapshots retain cursor mode', async (t) => {
  const output = new PassThrough();
  const harness = await createWorkspaceHarness(t, {
    spawnImpl: async () => ({
      output, done: Promise.withResolvers().promise,
      async write() {}, async resize() {}, async terminate() {},
    }),
  });
  const { json: { id } } = await harness.request('POST', 'resume', { sessionId: 'demo:42', cols: 80, rows: 24 });
  const win = harness.openSse('win-range');
  const attach = () => harness.request('POST', 'attach', { client: 'win-range', id });
  await attach();
  for (const data of ['A', 'B', 'C', '\x1b[5 q\x1b[?25l']) output.write(data);
  await new Promise((resolve) => setTimeout(resolve, 45));
  const frames = win.frames().filter((f) => f.event === 'output');
  let next = 1;
  for (const { data } of frames) {
    assert.equal(data.startSeq, next);
    next = data.seq + 1;
  }
  assert.equal(next, 5);
  await attach();
  const screen = win.frames().at(-1).data.screen;
  assert.ok(screen.includes('\x1b[?25l'));
  assert.ok(screen.includes('\x1b[5 q'));
});

test('host and serialized screen use two columns for 😀 and Chinese, one for combining e', async (t) => {
  const output = new PassThrough();
  const replies = [];
  const harness = await createWorkspaceHarness(t, {
    spawnImpl: async () => ({
      output, done: Promise.withResolvers().promise,
      async write(data) { replies.push(data); }, async resize() {}, async terminate() {},
    }),
  });
  const { json: { id } } = await harness.request('POST', 'resume', { sessionId: 'demo:42', cols: 80, rows: 24 });
  const win = harness.openSse('win-unicode');
  output.write('中😀e\u0301A\x1b[6n');
  await harness.request('POST', 'attach', { client: 'win-unicode', id });
  assert.deepEqual(replies, ['\x1b[1;7R']);
  const snap = win.frames().find((f) => f.event === 'snapshot');
  assert.ok(snap.data.screen.includes('中😀e\u0301A'));
});

test('a delayed resize cannot replace a newer attach or block its live output', async (t) => {
  const started = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const outputs = [];
  const harness = await createWorkspaceHarness(t, {
    spawnImpl: async () => {
      const output = new PassThrough();
      outputs.push(output);
      return {
        output, done: Promise.withResolvers().promise,
        async write() {}, async terminate() {},
        async resize() {
          started.resolve();
          await gate.promise;
        },
      };
    },
  });
  const create = async () => (await harness.request('POST', 'create', {
    agentId: 'demo', projectPath: harness.dataDir, cols: 80, rows: 24,
  })).json.id;
  const first = await create();
  const second = await create();
  const win = harness.openSse('win-switch');
  const slow = harness.request('POST', 'attach', { client: 'win-switch', id: first, cols: 81, rows: 24 });
  await started.promise;
  await harness.request('POST', 'attach', { client: 'win-switch', id: second });
  gate.resolve();
  await slow;
  outputs[0].write('OLD');
  outputs[1].write('NEW');
  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.deepEqual(win.frames().filter((frame) => frame.event === 'snapshot').map(({ data }) => data.id), [second]);
  assert.deepEqual(win.frames().filter((frame) => frame.event === 'output').map(({ data }) => data.data), ['NEW']);
});
