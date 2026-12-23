import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { apply } from '../index.js';
import { terminalCommand } from '../host/embedded-terminal.js';

test('the Windows launch keeps project and session text out of the cmd argument string', () => {
  const project = String.raw`\\server\Share Name\A&B`;
  const plan = { command: String.raw`C:\Program Files\Agent\agent.cmd`, args: ['--resume', 'team%QA%!42'] };
  const launch = terminalCommand(plan, project, 'win32');
  assert.deepEqual(launch.argv.slice(1), ['/d', '/v:off', '/s', '/c', '%AGENT_HISTORY_RESUME%']);
  assert.equal(launch.env.AGENT_HISTORY_RESUME, `pushd "${project}" && "${plan.command}" --resume "team%QA%!42"`);
  assert.throws(() => terminalCommand({ ...plan, args: ['title with "quotes"'] }, project, 'win32'), /unsupported quote/);
});

test('embedded resume runs only the saved launch plan, streams the final output, and releases its PTY', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'agent-history-pty-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const agent = { id: 'demo', name: 'Demo', resume: { kind: 'cli', command: 'demo-cli', args: ['--resume', '{id}'] } };
  const session = { id: 'demo:42', agentId: agent.id, nativeId: '42', projectPath: dataDir };
  await writeFile(join(dataDir, 'last-scan.json'), JSON.stringify({ format: 1, agents: [agent], sessions: [session] }));
  const routes = new Map();
  const disposers = [];
  const output = new PassThrough();
  const exit = Promise.withResolvers();
  let spec;
  let terminated = 0;
  const commands = [];
  const handle = {
    output,
    done: exit.promise,
    async write(text) { commands.push(text); },
    async resize(cols, rows) { commands.push([cols, rows]); },
    async terminate() { terminated += 1; },
  };
  const subprocess = { async spawnTerminal(value) { spec = value; return handle; } };
  apply({
    get(name) { assert.equal(name, 'subprocess'); return subprocess; },
    webServer: { register(route) { routes.set(route.path, route.handler); return () => routes.delete(route.path); } },
    effect(start) { disposers.push(start()); },
  }, { dataDir });
  t.after(async () => { for (const dispose of disposers.reverse()) await dispose(); });

  async function post(route, body, extraHeaders = {}, remoteAddress = '127.0.0.1') {
    const url = `/api/dsh-agent-history/${route}`;
    const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: 'POST', url, socket: { remoteAddress },
      headers: { host: '127.0.0.1:3080', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...extraHeaders },
    });
    let status;
    let json;
    await routes.get(url)(request, {
      writeHead(code) { status = code; },
      end(body) { json = JSON.parse(body); },
    });
    return { status, json };
  }

  const launch = { sessionId: session.id, terminal: 'embedded', cols: 80, rows: 24 };
  assert.equal((await post('launch', { ...launch, terminal: 'invalid' })).status, 400);
  assert.equal((await post('launch', launch, { 'content-type': undefined })).status, 403);
  assert.equal((await post('launch', { ...launch, sessionId: 'missing' })).status, 404);
  assert.equal((await post('launch', { ...launch, dryRun: true })).json.dryRun, true);
  assert.equal(spec, undefined);
  const { json: { id } } = await post('launch', { ...launch, command: 'ignored', cwd: 'ignored' });
  assert.equal(typeof id, 'string');
  assert.equal(spec.cwd, dataDir);
  if (process.platform === 'win32') {
    assert.match(spec.env.AGENT_HISTORY_RESUME, /demo-cli --resume 42$/);
  } else {
    assert.deepEqual(spec.argv.slice(-3), ['demo-cli', '--resume', '42']);
  }

  const send = (action, body = {}, headers) => post('terminal', { id, action, ...body }, headers);
  assert.equal((await send('read', { offset: 0 }, { 'sec-fetch-site': 'same-site' })).status, 403);
  assert.equal((await post('terminal', { id, action: 'read', offset: 0 }, {}, '192.0.2.10')).status, 403);
  const { json: first } = await send('read', { offset: 0 });
  assert.equal(first.status, 'running');
  await send('write', { data: '你好\r' });
  await send('resize', { cols: 100, rows: 31 });
  assert.deepEqual(commands, ['你好\r', [100, 31]]);
  exit.resolve({ exitCode: 7 });
  output.end('最后一行');
  await setImmediate();
  const { json: closed } = await send('read', { offset: first.offset });
  assert.equal(closed.status, 'closed');
  assert.equal(closed.output, '最后一行');
  assert.equal(closed.exitCode, 7);
  await send('close');
  await send('close');
  assert.equal(terminated, 1);
  assert.equal((await send('read', { offset: closed.offset })).status, 404);
});

async function createHistoryHarness(t, sessions, spawnImpl) {
  const dataDir = await mkdtemp(join(tmpdir(), 'agent-history-pty-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const agent = { id: 'demo', name: 'Demo', resume: { kind: 'cli', command: 'demo-cli', args: ['--resume', '{id}'] } };
  const normalized = sessions.map((session) => ({ agentId: agent.id, projectPath: dataDir, ...session }));
  await writeFile(join(dataDir, 'last-scan.json'), JSON.stringify({ format: 1, agents: [agent], sessions: normalized }));
  const routes = new Map();
  const disposers = [];
  const subprocess = { spawnTerminal: spawnImpl };
  apply({
    get(name) { assert.equal(name, 'subprocess'); return subprocess; },
    webServer: { register(route) { routes.set(route.path, route.handler); return () => routes.delete(route.path); } },
    effect(start) { disposers.push(start()); },
  }, { dataDir });
  let disposed = false;
  async function dispose() {
    if (disposed) return;
    disposed = true;
    for (const fn of [...disposers].reverse()) await fn?.();
  }
  t.after(dispose);

  async function post(route, body, extraHeaders = {}, remoteAddress = '127.0.0.1') {
    const url = `/api/dsh-agent-history/${route}`;
    const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: 'POST', url, socket: { remoteAddress },
      headers: { host: '127.0.0.1:3080', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...extraHeaders },
    });
    let status;
    let json;
    await routes.get(url)(request, {
      writeHead(code) { status = code; },
      end(payload) { json = JSON.parse(payload); },
    });
    return { status, json };
  }

  return { dataDir, post, dispose };
}

test('a running terminal stays alive for an hour without any client requests', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const output = new PassThrough();
  const exit = Promise.withResolvers();
  let terminated = 0;
  const harness = await createHistoryHarness(t, [
    { id: 'demo:long', nativeId: 'long', title: 'Long task' },
  ], async () => ({
    output,
    done: exit.promise,
    async write() {},
    async resize() {},
    async terminate() { terminated += 1; },
  }));

  const launched = await harness.post('launch', { sessionId: 'demo:long', terminal: 'embedded', cols: 80, rows: 24 });
  assert.equal(launched.status, 200);
  assert.equal(launched.json.ok, true);
  output.write('before idle\n');
  await setImmediate();

  // Advance wall clock and interval timers by 1 hour with zero requests.
  t.mock.timers.tick(60 * 60 * 1000);
  await setImmediate();

  assert.equal(terminated, 0);
  const listed = await harness.post('terminal', { action: 'list' });
  assert.equal(listed.status, 200);
  assert.equal(listed.json.terminals.length, 1);
  assert.equal(listed.json.terminals[0].id, launched.json.id);
  assert.equal(listed.json.terminals[0].sessionId, 'demo:long');
  assert.equal(listed.json.terminals[0].projectPath, harness.dataDir);
  assert.equal(listed.json.terminals[0].status, 'running');

  const replay = await harness.post('terminal', { id: launched.json.id, action: 'read', offset: 0 });
  assert.equal(replay.status, 200);
  assert.equal(replay.json.status, 'running');
  assert.equal(replay.json.output, 'before idle\n');
});

test('closing a terminal terminates it once and plugin dispose releases every remaining terminal', async (t) => {
  const handles = [];
  const harness = await createHistoryHarness(t, [
    { id: 'demo:1', nativeId: '1', title: 'First task' },
    { id: 'demo:2', nativeId: '2', title: 'Second task' },
  ], async () => {
    const entry = {
      output: new PassThrough(),
      exit: Promise.withResolvers(),
      terminated: 0,
    };
    handles.push(entry);
    return {
      output: entry.output,
      done: entry.exit.promise,
      async write() {},
      async resize() {},
      async terminate() { entry.terminated += 1; },
    };
  });

  const first = await harness.post('launch', { sessionId: 'demo:1', title: 'First tab', terminal: 'embedded', cols: 80, rows: 24 });
  const second = await harness.post('launch', { sessionId: 'demo:2', title: 'Second tab', terminal: 'embedded', cols: 80, rows: 24 });
  assert.equal(first.json.ok, true);
  assert.equal(second.json.ok, true);

  const listed = await harness.post('terminal', { action: 'list' });
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.json.terminals.map((item) => ({
    id: item.id, sessionId: item.sessionId, title: item.title, projectPath: item.projectPath, status: item.status,
  })), [
    { id: second.json.id, sessionId: 'demo:2', title: 'Second tab', projectPath: harness.dataDir, status: 'running' },
    { id: first.json.id, sessionId: 'demo:1', title: 'First tab', projectPath: harness.dataDir, status: 'running' },
  ]);

  const closed = await harness.post('terminal', { id: first.json.id, action: 'close' });
  assert.equal(closed.status, 200);
  assert.equal(handles[0].terminated, 1);
  assert.equal(handles[1].terminated, 0);

  const afterClose = await harness.post('terminal', { action: 'list' });
  assert.deepEqual(afterClose.json.terminals.map((item) => item.id), [second.json.id]);

  await harness.dispose();
  assert.equal(handles[0].terminated, 1);
  assert.equal(handles[1].terminated, 1);
});

test('re-launching an already running or concurrently starting sessionId reuses one PTY', async (t) => {
  const firstSpawnGate = Promise.withResolvers();
  const handles = [];
  let spawnCount = 0;
  const harness = await createHistoryHarness(t, [
    { id: 'demo:dup', nativeId: 'dup', title: 'Dedup task' },
  ], async () => {
    spawnCount += 1;
    const index = spawnCount;
    if (index === 1) await firstSpawnGate.promise;
    const entry = { output: new PassThrough(), exit: Promise.withResolvers(), terminated: 0 };
    handles.push(entry);
    return {
      output: entry.output,
      done: entry.exit.promise,
      async write() {},
      async resize() {},
      async terminate() { entry.terminated += 1; },
    };
  });

  const reqA = harness.post('launch', { sessionId: 'demo:dup', terminal: 'embedded', cols: 80, rows: 24 });
  const reqB = harness.post('launch', { sessionId: 'demo:dup', terminal: 'embedded', cols: 80, rows: 24 });
  await setImmediate();
  firstSpawnGate.resolve();
  const [resA, resB] = await Promise.all([reqA, reqB]);

  assert.equal(spawnCount, 1);
  assert.equal(resA.json.ok, true);
  assert.equal(resB.json.ok, true);
  assert.equal(resA.json.id, resB.json.id);

  const resC = await harness.post('launch', { sessionId: 'demo:dup', terminal: 'embedded', cols: 80, rows: 24 });
  assert.equal(spawnCount, 1);
  assert.equal(resC.json.id, resA.json.id);

  // Once the process exits, launching the same sessionId starts a fresh PTY.
  handles[0].exit.resolve({ exitCode: 0 });
  handles[0].output.end();
  await setImmediate();

  const resD = await harness.post('launch', { sessionId: 'demo:dup', terminal: 'embedded', cols: 80, rows: 24 });
  assert.equal(spawnCount, 2);
  assert.notEqual(resD.json.id, resA.json.id);
});
