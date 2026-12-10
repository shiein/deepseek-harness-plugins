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
