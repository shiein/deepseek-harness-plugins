/**
 * Copyable command quoting, loopback fence, and system-terminal removal guard.
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { after, test } from 'node:test';

import { apply } from '../index.js';
import { copyableCommand } from '../host/launch.js';

const root = mkdtempSync(join(tmpdir(), 'agent-history-security-'));
after(() => rmSync(root, { recursive: true, force: true }));

test('the copyable command quotes only what needs quoting', { skip: process.platform === 'win32' }, () => {
  const plan = { kind: 'cli', command: 'codex', args: ['resume', 'abc$(id)', '--cd', '/a b'], cwd: '/tmp/x', display: 'x' };
  assert.equal(copyableCommand(plan), "cd '/tmp/x' && codex resume 'abc$(id)' --cd '/a b'");
});

test('the loopback fence accepts only this server as the request source', async () => {
  const routes = new Map();
  apply({
    webServer: { register: (route) => { routes.set(route.path, route.handler); return () => {}; } },
    effect: (fn) => { fn(); },
  }, { dataDir: join(root, 'fence') });
  const statusFor = async (headers, method = 'GET') => {
    const request = { method, socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:3080', ...headers } };
    let status = 0;
    const response = new EventEmitter();
    response.writeHead = (code) => { status = code; };
    response.end = () => {};
    await routes.get('/api/dsh-agent-history/health')(request, response);
    return status;
  };
  assert.equal(await statusFor({}), 200);
  assert.equal(await statusFor({ origin: 'http://127.0.0.1:3080' }), 200);
  assert.equal(await statusFor({ host: '127.0.0.1.evil.example' }), 403);
  assert.equal(await statusFor({ origin: 'http://127.0.0.1:5173' }), 403);
  assert.equal(await statusFor({ origin: 'null' }), 403);
  assert.equal(await statusFor({ 'sec-fetch-site': 'cross-site' }), 403);
  assert.equal(await statusFor({ 'sec-fetch-site': 'same-site' }), 403, 'a page on another local port');
  assert.equal(await statusFor({ 'sec-fetch-site': 'same-origin' }), 200);
  assert.equal(await statusFor({ 'content-type': 'text/plain' }, 'POST'), 403);
  assert.equal(await statusFor({}, 'POST'), 405, 'a bodyless POST (the Client scan) passes the fence');
});

test('launch route keeps dryRun and DSH sessions, refuses system terminal with 400, and warns once on terminalApp config', async () => {
  const dataDir = join(root, 'removed-system');
  const warnings = [];
  const routes = new Map();
  const agent = { id: 'demo', name: 'Demo', resume: { kind: 'cli', command: 'demo-cli', args: ['--resume', '{id}'] } };
  const dshAgent = { id: 'dsh', name: 'DSH', resume: { kind: 'dsh' } };
  const sessions = [
    { id: 'demo:1', agentId: 'demo', nativeId: '1', projectPath: root },
    { id: 'dsh:2', agentId: 'dsh', nativeId: '2', projectPath: root },
  ];
  const { mkdirSync } = await import('node:fs');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, 'last-scan.json'), JSON.stringify({ format: 1, agents: [agent, dshAgent], sessions }));

  apply({
    logger: { info() {}, warn: (msg) => warnings.push(msg) },
    webServer: { register: (route) => { routes.set(route.path, route.handler); return () => {}; } },
    effect: (fn) => { fn(); },
  }, { dataDir, terminalApp: 'iTerm' });

  assert.equal(routes.has('/api/dsh-agent-history/terminal'), false);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /terminalApp/);

  async function postLaunch(body) {
    const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: 'POST',
      url: '/api/dsh-agent-history/launch',
      socket: { remoteAddress: '127.0.0.1' },
      headers: { host: '127.0.0.1:3080', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
    });
    let status = 0;
    let json = null;
    await routes.get('/api/dsh-agent-history/launch')(request, {
      writeHead(code) { status = code; },
      end(payload) { json = JSON.parse(payload); },
    });
    return { status, json };
  }

  const dry = await postLaunch({ sessionId: 'demo:1', dryRun: true });
  assert.equal(dry.status, 200);
  assert.equal(dry.json.ok, true);
  assert.equal(dry.json.dryRun, true);
  assert.match(dry.json.copy, /demo-cli --resume 1/);

  const dsh = await postLaunch({ sessionId: 'dsh:2' });
  assert.equal(dsh.status, 200);
  assert.equal(dsh.json.ok, true);
  assert.equal(dsh.json.handledBy, 'client');

  const systemExplicit = await postLaunch({ sessionId: 'demo:1', terminal: 'system' });
  assert.equal(systemExplicit.status, 400);
  assert.equal(systemExplicit.json.ok, false);

  const systemOmitted = await postLaunch({ sessionId: 'demo:1' });
  assert.equal(systemOmitted.status, 400);
  assert.equal(systemOmitted.json.ok, false);
});
