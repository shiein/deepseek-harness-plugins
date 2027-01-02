/**
 * Session turn correlation: overlapping requests on one analysis Session must each get the answer
 * of their own turn. Runs against a synthetic sessionController (queue semantics, durable seq).
 *
 *   node --test test/
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { apply } from '../index.js';

const projectDir = mkdtempSync(join(tmpdir(), 'business-flow-turn-'));
const graphJson = JSON.stringify({ business: 'checkout', nodes: [{ id: 'n1', name: 'Order', kind: 'process' }], edges: [] });
const cleanupDirs = [projectDir];
after(() => { for (const dir of cleanupDirs) rmSync(dir, { recursive: true, force: true }); });

/**
 * Fake Session: prompts queue up and run one turn at a time
 * (user/message → assistant/message → turn/end). `answerFor` decides each turn's reply.
 */
function fakeController({ withRpcId = true, answerFor, endReason = { kind: 'completed' } }) {
  const records = [];
  const bus = new EventEmitter();
  const queue = [];
  let busy = false;
  let seq = 0;
  const emit = (type, data) => {
    const event = { type, seq: ++seq, time: Date.now(), data };
    records.push({ event });
    bus.emit('event', event);
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
  const pump = async () => {
    if (busy) return;
    busy = true;
    while (queue.length > 0) {
      const request = queue.shift();
      const text = request.content[0].text;
      const source = withRpcId ? { kind: 'user', rpcId: request.requestId } : { kind: 'user' };
      emit('user/message', { message: { role: 'user', source, content: [{ type: 'text', text }] } });
      await tick();
      emit('assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text: answerFor(text) }] } });
      await tick();
      emit('turn/end', { reason: typeof endReason === 'function' ? endReason(text) : endReason });
    }
    busy = false;
  };
  return {
    prompts: [],
    async prompt(request) {
      this.prompts.push(request);
      queue.push(request);
      setTimeout(pump, 1);
      return { accepted: true };
    },
    follow(_request, signal) {
      const pending = [];
      let wake;
      const onEvent = (event) => {
        pending.push({ type: 'event', event });
        wake?.();
      };
      bus.on('event', onEvent);
      let opened = false;
      let done = false;
      const close = () => {
        done = true;
        bus.off('event', onEvent);
        wake?.();
      };
      signal?.addEventListener('abort', close, { once: true });
      return {
        [Symbol.asyncIterator]() {
          return this;
        },
        async next() {
          if (!opened) {
            opened = true;
            return { done: false, value: { type: 'snapshot', records: [...records] } };
          }
          while (pending.length === 0 && !done) await new Promise((resolve) => { wake = resolve; });
          if (pending.length > 0) return { done: false, value: pending.shift() };
          return { done: true, value: undefined };
        },
        async return() {
          close();
          return { done: true, value: undefined };
        },
      };
    },
  };
}

/** Fake `agents` service; `withSession: false` models a handle the sandbox mode cannot be set on. */
function fakeAgents(log = [], { withSession = true } = {}) {
  return {
    disposed: 0,
    created: [],
    async create({ sessionId }) {
      this.created.push(sessionId);
      const session = { append: (type, data) => log.push({ type, data }) };
      return {
        agent: { id: sessionId, ...(withSession ? { session } : {}) },
        dispose: async () => { this.disposed += 1; },
      };
    },
  };
}

function mountPlugin(controller, agents = fakeAgents(), moduleMapDeps) {
  const routes = new Map();
  const services = { sessionController: controller, agents };
  const ctx = {
    get: (name) => services[name],
    webServer: {
      register(route) {
        routes.set(route.path, route.handler);
        return () => routes.delete(route.path);
      },
    },
    effect(fn) {
      fn();
    },
    logger: { warn() {} },
  };
  apply(ctx, { moduleMapDeps });
  return routes;
}

/** Drive one route handler with a loopback request carrying a JSON body. */
async function call(routes, path, body) {
  const handler = routes.get(`/api/dsh-business-flow${path}`);
  assert.ok(handler, `route ${path} is registered`);
  const request = new EventEmitter();
  request.method = 'POST';
  request.socket = { remoteAddress: '127.0.0.1' };
  request.headers = { host: '127.0.0.1:3080' };
  const payload = Buffer.from(JSON.stringify(body));
  request[Symbol.asyncIterator] = async function* chunks() {
    yield payload;
  };
  let status = 0;
  let text = '';
  const response = new EventEmitter();
  response.writableFinished = false;
  response.writeHead = (code) => {
    status = code;
    return response;
  };
  response.setHeader = () => {};
  response.statusCode = 0;
  response.end = (chunk) => {
    text = String(chunk ?? '');
    response.writableFinished = true;
    status ||= response.statusCode;
  };
  await handler(request, response);
  return { status, body: JSON.parse(text) };
}

const draftBody = (requirement) => ({
  projectPath: projectDir,
  sessionId: 'session-shared',
  business: 'checkout',
  node: { id: 'n1', name: 'Order service', files: [] },
  requirement,
});

for (const withRpcId of [true, false]) {
  test(`overlapping drafts on one Session each get their own answer (rpcId ${withRpcId ? 'present' : 'absent'})`, async () => {
    const controller = fakeController({
      withRpcId,
      answerFor: (text) => `answer:${/REQ-(\w+)/.exec(text)?.[1] ?? '?'}`,
    });
    const routes = mountPlugin(controller);
    const seed = await call(routes, '/draft', draftBody('REQ-seed start the session'));
    const onSession = (requirement) => ({ ...draftBody(requirement), sessionId: seed.body.sessionId });
    const [first, second, third] = await Promise.all([
      call(routes, '/draft', onSession('REQ-alpha add a coupon field')),
      call(routes, '/draft', onSession('REQ-beta validate stock')),
      call(routes, '/draft', onSession('REQ-gamma audit log')),
    ]);
    assert.equal(first.body.prompt, 'answer:alpha');
    assert.equal(second.body.prompt, 'answer:beta');
    assert.equal(third.body.prompt, 'answer:gamma');
    assert.equal(controller.prompts.length, 4);
    assert.equal(new Set(controller.prompts.map((request) => request.sessionId)).size, 1);
  });
}

const analyzeBody = (projectPath = projectDir) => ({ projectPath, business: 'checkout' });

test('each analysis gets its own Session and its drafts continue there', async () => {
  const controller = fakeController({ answerFor: () => graphJson });
  const agents = fakeAgents();
  const routes = mountPlugin(controller, agents);
  const first = await call(routes, '/analyze', analyzeBody());
  const second = await call(routes, '/analyze', analyzeBody());
  assert.notEqual(first.body.sessionId, second.body.sessionId);
  const draft = await call(routes, '/draft', { ...draftBody('REQ-x'), sessionId: first.body.sessionId });
  assert.equal(draft.body.sessionId, first.body.sessionId);
  assert.equal(agents.created.length, 2, 'the draft reused the analysis Session');
});

test('a Session id the plugin does not own, or from another project, gets a fresh read-only Session', async () => {
  const controller = fakeController({ answerFor: () => graphJson });
  const log = [];
  const agents = fakeAgents(log);
  const routes = mountPlugin(controller, agents);
  const foreign = await call(routes, '/draft', { ...draftBody('REQ-x'), sessionId: 'someone-elses-session' });
  assert.notEqual(foreign.body.sessionId, 'someone-elses-session');
  const other = mkdtempSync(join(tmpdir(), 'business-flow-other-'));
  cleanupDirs.push(other);
  const moved = await call(routes, '/draft', { ...draftBody('REQ-x'), projectPath: other, sessionId: foreign.body.sessionId });
  assert.notEqual(moved.body.sessionId, foreign.body.sessionId);
  assert.equal(log.filter((entry) => entry.type === 'sandbox/mode').length, 2);
});

test('a failed turn disposes only its own Session', async () => {
  const controller = fakeController({
    answerFor: () => graphJson,
    endReason: (text) => (text.includes('REQ-bad') ? { kind: 'error', error: { message: 'boom' } } : { kind: 'completed' }),
  });
  const agents = fakeAgents();
  const routes = mountPlugin(controller, agents);
  const healthy = await call(routes, '/analyze', analyzeBody());
  assert.equal((await call(routes, '/draft', { ...draftBody('REQ-bad') })).status, 502);
  assert.equal(agents.disposed, 1);
  const after = await call(routes, '/draft', { ...draftBody('REQ-good'), sessionId: healthy.body.sessionId });
  assert.equal(after.status, 200);
  assert.equal(after.body.sessionId, healthy.body.sessionId);
});

test('idle Sessions beyond the limit are released, oldest first', async () => {
  const controller = fakeController({ answerFor: () => graphJson });
  const agents = fakeAgents();
  const routes = mountPlugin(controller, agents);
  const first = await call(routes, '/analyze', analyzeBody());
  for (let index = 0; index < 8; index += 1) await call(routes, '/analyze', analyzeBody());
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(agents.disposed, 1);
  const created = agents.created.length;
  const draft = await call(routes, '/draft', { ...draftBody('REQ-x'), sessionId: first.body.sessionId });
  assert.notEqual(draft.body.sessionId, first.body.sessionId, 'the released Session is gone');
  assert.equal(agents.created.length, created + 1);
});

test('a new analysis Session is read-only before its first prompt', async () => {
  const log = [];
  const controller = fakeController({ answerFor: () => 'ok' });
  const prompt = controller.prompt.bind(controller);
  controller.prompt = (request) => { log.push({ type: 'prompt' }); return prompt(request); };
  const { sessionId: _unused, ...body } = draftBody('REQ-x anything');
  const result = await call(mountPlugin(controller, fakeAgents(log)), '/draft', body);
  assert.equal(result.status, 200);
  assert.deepEqual(log, [{ type: 'sandbox/mode', data: { mode: 'read-only' } }, { type: 'prompt' }]);
});

test('an analysis that cannot be made read-only never starts', async () => {
  const controller = fakeController({ answerFor: () => 'ok' });
  const agents = fakeAgents([], { withSession: false });
  const { sessionId: _unused, ...body } = draftBody('REQ-x anything');
  const result = await call(mountPlugin(controller, agents), '/draft', body);
  assert.equal(result.status, 503);
  assert.equal(controller.prompts.length, 0);
  assert.equal(agents.disposed, 1);
});

test('credentials never reach the prompt, while ordinary code and config stay readable', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'business-flow-secrets-'));
  cleanupDirs.push(dir);
  writeFileSync(join(dir, 'application.yml'), [
    'server:',
    '  port: 8080',
    'spring:',
    '  datasource:',
    '    url: jdbc:mysql://root:urlsecret1@db.internal/orders',
    '    password: yamlsecret1',
    '  redis:',
    '    api-key: yamlsecret2',
  ].join('\n'));
  writeFileSync(join(dir, 'application-prod.yml'), 'marker: prodfilesecret\n');
  writeFileSync(join(dir, 'config.xml'), '<db><password>xmlsecret1</password><name>orders</name></db>');
  writeFileSync(join(dir, 'auth-service.js'), [
    'const apiKey = "codesecret1";',
    'const leaked = "sk-abcdefghijklmnopqrstuvwxyz123456";',
    'const token = getToken();',
    'export const PEM = `-----BEGIN RSA PRIVATE KEY-----',
    'pemsecret1',
    '-----END RSA PRIVATE KEY-----`;',
  ].join('\n'));
  const controller = fakeController({ answerFor: () => graphJson });
  const result = await call(mountPlugin(controller), '/analyze', { projectPath: dir, business: 'orders' });
  assert.equal(result.status, 200);
  const prompt = controller.prompts[0].content[0].text;
  for (const secret of ['urlsecret1', 'yamlsecret1', 'yamlsecret2', 'prodfilesecret', 'xmlsecret1', 'codesecret1', 'abcdefghijklmnop', 'pemsecret1']) {
    assert.ok(!prompt.includes(secret), secret);
  }
  for (const kept of ['port: 8080', 'db.internal/orders', '<name>orders</name>', 'const token = getToken();']) {
    assert.ok(prompt.includes(kept), kept);
  }
  // A node's files are excerpted under the same rules.
  const draftController = fakeController({ answerFor: () => 'a prompt' });
  await call(mountPlugin(draftController), '/draft', {
    projectPath: dir,
    node: { id: 'n1', name: 'Order', files: ['application-prod.yml', 'application.yml'] },
    requirement: 'x',
  });
  const draftPrompt = draftController.prompts[0].content[0].text;
  assert.ok(!draftPrompt.includes('prodfilesecret') && !draftPrompt.includes('yamlsecret1'));
});

/** A project whose only mention of refunds is deep inside one long, badly named file. */
function refundProject() {
  const dir = mkdtempSync(join(tmpdir(), 'business-flow-relevance-'));
  cleanupDirs.push(dir);
  for (let index = 0; index < 40; index += 1) {
    writeFileSync(join(dir, `controller-${index}.js`), `export const noise${index} = ${'"x".repeat(3)};\n'.repeat(60)}`);
  }
  mkdirSync(join(dir, 'lib', 'a', 'b'), { recursive: true });
  const filler = Array.from({ length: 500 }, (_, index) => `const filler${index} = ${index};`);
  filler[400] = 'export function processRefund(order) { return gateway.reverse(order); }';
  writeFileSync(join(dir, 'lib', 'a', 'b', 'misc.js'), filler.join('\n'));
  return dir;
}

test('the file and lines that mention the business lead the digest, even for a Chinese request', async () => {
  const controller = fakeController({ answerFor: () => graphJson });
  const result = await call(mountPlugin(controller), '/analyze', { projectPath: refundProject(), business: '退款流程' });
  assert.equal(result.status, 200);
  const prompt = controller.prompts[0].content[0].text;
  assert.ok(prompt.includes('processRefund'), 'the hit at line 401 is excerpted');
  assert.ok(!prompt.includes('filler200'), 'lines far from the hit are left out');
  assert.match(prompt, /按业务关键词 .*refund/);
  const index = prompt.indexOf('项目文件索引');
  assert.equal(prompt.slice(index).split('\n')[1], 'lib/a/b/misc.js', 'the matching file heads the file index');
});

test('with no keyword hit the model is told to search', async () => {
  const controller = fakeController({ answerFor: () => graphJson });
  const result = await call(mountPlugin(controller), '/analyze', { projectPath: refundProject(), business: 'quantum teleport' });
  assert.equal(result.status, 200);
  assert.match(controller.prompts[0].content[0].text, /未命中业务关键词/);
});

test('a failed turn is an error, not an answer built from its mid-work message', async () => {
  const controller = fakeController({ answerFor: () => 'let me check the files first', endReason: { kind: 'error', error: { message: 'model overloaded' } } });
  const result = await call(mountPlugin(controller), '/draft', draftBody('REQ-x anything'));
  assert.equal(result.status, 502);
  assert.match(result.body.error.message, /did not finish \(error: model overloaded\)/);
});

test('a token-limit terminator does not make a partial draft successful', async () => {
  const controller = fakeController({ answerFor: () => 'unfinished draft', endReason: { kind: 'max-tokens' } });
  const result = await call(mountPlugin(controller), '/draft', draftBody('REQ-x anything'));
  assert.equal(result.status, 502);
  assert.match(result.body.error.message, /did not finish \(max-tokens\)/);
});

for (const delivery of ['incomplete', 'snapshot', 'snapshot and live']) {
  test(`draft requires a terminal event from ${delivery} delivery`, async () => {
    let submit;
    const submitted = new Promise((resolve) => { submit = resolve; });
    const controller = {
      async prompt(request) { submit(request); },
      async *follow() {
        const request = await submitted;
        const events = [
          { seq: 1, type: 'user/message', data: { message: { source: { rpcId: request.requestId } } } },
          { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'a draft' }] } } },
          { seq: 3, type: 'turn/end', data: { reason: { kind: 'completed' } } },
        ];
        const count = delivery === 'snapshot' ? 3 : delivery === 'snapshot and live' ? 2 : 0;
        yield { type: 'snapshot', records: events.slice(0, count).map((event) => ({ event })) };
        for (const event of events.slice(count, delivery === 'incomplete' ? 2 : undefined)) {
          yield { type: 'event', event };
        }
      },
    };
    const result = await call(mountPlugin(controller), '/draft', draftBody('REQ-x anything'));
    if (delivery === 'incomplete') {
      assert.equal(result.status, 502);
      assert.match(result.body.error.message, /no turn\/end/);
    } else {
      assert.equal(result.status, 200);
      assert.equal(result.body.prompt, 'a draft');
    }
  });
}

for (const [label, wrap] of [
  ['a stray unbalanced brace', (json) => `路由写法是 /api/{id 这样。\n${json}`],
  ['prose in balanced braces', (json) => `{说明 ${json} 结束}`],
]) {
  test(`the graph is still found after ${label} in the model's output`, async () => {
    const controller = fakeController({ answerFor: () => wrap(graphJson) });
    const result = await call(mountPlugin(controller), '/analyze', { projectPath: projectDir, sessionId: 'session-shared', business: 'checkout' });
    assert.equal(result.status, 200);
    assert.equal(result.body.graph.nodes[0].name, 'Order');
  });
}

test('the loopback fence accepts only this server as the request source', async () => {
  const routes = mountPlugin(fakeController({ answerFor: () => '' }));
  const statusFor = async (headers, method = 'GET') => {
    const request = new EventEmitter();
    request.method = method;
    request.socket = { remoteAddress: '127.0.0.1' };
    request.headers = { host: '127.0.0.1:3080', ...headers };
    request[Symbol.asyncIterator] = async function* chunks() {};
    let status = 0;
    const response = new EventEmitter();
    response.writeHead = (code) => { status = code; return response; };
    response.end = () => {};
    await routes.get('/api/dsh-business-flow/ping')(request, response);
    return status;
  };
  assert.equal(await statusFor({}), 200);
  assert.equal(await statusFor({ origin: 'http://127.0.0.1:3080' }), 200);
  assert.equal(await statusFor({ origin: 'http://127.0.0.1:5173' }), 403);
  assert.equal(await statusFor({ referer: 'http://localhost:3080/page' }), 403);
  assert.equal(await statusFor({ origin: 'null' }), 403);
  assert.equal(await statusFor({ host: '127.0.0.1.evil.example' }), 403);
  assert.equal(await statusFor({ 'content-type': 'text/plain' }, 'POST'), 403);
  assert.equal(await statusFor({ 'content-type': 'application/json; charset=utf-8' }, 'POST'), 405);
});

test('a turn still running from an earlier prompt is skipped when ids are visible', async () => {
  const controller = fakeController({
    answerFor: (text) => `answer:${/REQ-(\w+)/.exec(text)?.[1] ?? '?'}`,
  });
  // A foreign prompt (e.g. a cancelled earlier request) is already queued on the Session.
  await controller.prompt({
    requestId: 'foreign',
    sessionId: 'session-shared',
    mode: 'queue',
    content: [{ type: 'text', text: 'REQ-stale leftover' }],
  });
  // Let that turn start, so its user/message is already in the snapshot when our follow opens.
  await new Promise((resolve) => setTimeout(resolve, 3));
  const routes = mountPlugin(controller);
  const result = await call(routes, '/draft', draftBody('REQ-fresh new requirement'));
  assert.equal(result.body.prompt, 'answer:fresh');
});

test('reading the project leaves the event loop free, and table evidence still resolves', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'business-flow-async-'));
  cleanupDirs.push(dir);
  for (let index = 0; index < 50; index += 1) writeFileSync(join(dir, `f${index}.js`), `export const v = ${index};\n`);
  writeFileSync(join(dir, 'orders.sql'), 'SELECT id FROM orders;\n');
  const answer = JSON.stringify({
    business: 'checkout',
    nodes: [{ id: 'n1', name: 'Order', kind: 'data', files: ['orders.sql'], tables: [{ name: 'orders', access: 'read' }, { name: 'ghosts', access: 'read' }] }],
    edges: [],
  });
  const controller = fakeController({ answerFor: () => answer });
  let turns = 0;
  let running = true;
  const spin = () => { if (running) { turns += 1; setImmediate(spin); } };
  setImmediate(spin);
  const prompt = controller.prompt.bind(controller);
  let turnsAtPrompt = -1;
  controller.prompt = (request) => { if (turnsAtPrompt < 0) turnsAtPrompt = turns; return prompt(request); };
  const result = await call(mountPlugin(controller), '/analyze', { projectPath: dir, business: 'orders' });
  running = false;
  assert.equal(result.status, 200);
  assert.ok(turnsAtPrompt > 0, 'other work ran while the project was read');
  assert.deepEqual(result.body.graph.nodes[0].tables.map((table) => table.foundIn), ['orders.sql', null]);
  assert.equal(result.body.graph.nodes[0].tables[0].operation, 'read');
  assert.deepEqual(result.body.graph.nodes[0].tables[0].evidence, { file: 'orders.sql', line: 1 });
});

test('SQL and ORM table access evidence distinguishes writes and reports access mismatches', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'business-flow-table-access-'));
  cleanupDirs.push(dir);
  writeFileSync(join(dir, 'order-repo.js'), 'export async function markPaid(db, orders, id) {\n  return db.update(orders).set({ state: "paid" }).where({ id });\n}\n');
  const answer = JSON.stringify({
    business: 'checkout',
    nodes: [{ id: 'n1', name: 'Mark paid', kind: 'data', files: ['order-repo.js'], tables: [{ name: 'orders', access: 'read' }] }],
    edges: [],
  });
  const controller = fakeController({ answerFor: () => answer });
  const result = await call(mountPlugin(controller), '/analyze', { projectPath: dir, business: 'orders' });
  const table = result.body.graph.nodes[0].tables[0];
  assert.equal(table.foundIn, 'order-repo.js');
  assert.equal(table.operation, 'write');
  assert.equal(table.evidence.line, 2);
  assert.equal(table.accessMismatch, true);
});

test('graph checks report missing entries, unreachable nodes, decision exits, and invalid references', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'business-flow-graph-checks-'));
  cleanupDirs.push(dir);
  writeFileSync(join(dir, 'order.js'), 'function checkOrder() {\n  return state === "ready";\n}\n');
  const answer = JSON.stringify({
    business: 'checkout',
    nodes: [
      { id: 'a', name: 'Submit order', kind: 'entry' },
      { id: 'b', name: 'Approve?', kind: 'decision' },
      { id: 'c', name: 'Finish', kind: 'end' },
      { id: 'd', name: 'Legacy cleanup', kind: 'process', evidence: { file: 'order.js', line: 2, symbol: 'missingSymbol' } },
    ],
    edges: [
      { from: 'a', to: 'b', kind: 'flow' },
      { from: 'b', to: 'c', kind: 'flow', condition: 'approved' },
    ],
  });
  const controller = fakeController({ answerFor: () => answer });
  const result = await call(mountPlugin(controller), '/analyze', { projectPath: dir, business: 'orders' });
  const graph = result.body.graph;
  const codes = new Set(graph.warnings.map((item) => item.code));
  assert.ok(codes.has('unreachable_nodes'));
  assert.ok(codes.has('decision_exits_missing'));
  assert.ok(codes.has('invalid_references'));
  assert.equal(graph.nodes.find((node) => node.id === 'd').reachable, false);
  assert.equal(graph.nodes.find((node) => node.id === 'b').exitsIncomplete, true);
});

test('edges never point at nodes dropped by the 40-node limit', async () => {
  const nodes = Array.from({ length: 45 }, (_, index) => ({ id: `n${index}`, name: `Node ${index}`, kind: 'process' }));
  const edges = [{ from: 'n0', to: 'n1' }, { from: 'n0', to: 'n44' }, { from: 'n44', to: 'n1' }];
  const controller = fakeController({ answerFor: () => JSON.stringify({ business: 'b', nodes, edges }) });
  const result = await call(mountPlugin(controller), '/analyze', analyzeBody());
  assert.equal(result.body.graph.nodes.length, 40);
  assert.deepEqual(result.body.graph.edges.map((edge) => [edge.from, edge.to]), [['n0', 'n1']]);
});

test('a table is "not checked" rather than "not found" when the read limit cut the search short', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'business-flow-limit-'));
  cleanupDirs.push(dir);
  const nodes = Array.from({ length: 7 }, (_, group) => {
    const files = Array.from({ length: 12 }, (_, index) => `g${group}-${index}.js`);
    for (const file of files) writeFileSync(join(dir, file), 'export const x = 1;\n');
    return { id: `n${group}`, name: `N${group}`, kind: 'data', files, tables: [] };
  });
  for (const node of nodes) node.tables = [{ name: 'ghosts', access: 'read' }];
  const controller = fakeController({ answerFor: () => JSON.stringify({ business: 'b', nodes, edges: [] }) });
  const result = await call(mountPlugin(controller), '/analyze', { projectPath: dir, business: 'b' });
  assert.equal(result.body.graph.nodes[0].tables[0].foundIn, null);
  assert.equal(result.body.graph.nodes.at(-1).tables[0].unchecked, true);
});

test('a table is marked unchecked when its only associated file exceeds the byte limit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'business-flow-file-size-'));
  cleanupDirs.push(dir);
  writeFileSync(join(dir, 'orders.sql'), `select * from orders;\n${' '.repeat(400_000)}`);
  const nodes = [{ id: 'n1', name: 'Orders', kind: 'data', files: ['orders.sql'], tables: [{ name: 'orders' }] }];
  const controller = fakeController({ answerFor: () => JSON.stringify({ business: 'orders', nodes, edges: [] }) });
  const { status, body } = await call(mountPlugin(controller), '/analyze', { projectPath: dir, business: 'orders' });
  assert.equal(status, 200);
  assert.equal(body.graph.nodes[0].tables[0].foundIn, null);
  assert.equal(body.graph.nodes[0].tables[0].unchecked, true);
});

test('a symlink inside the project never brings an outside file into a prompt or table evidence', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'business-flow-link-'));
  cleanupDirs.push(dir);
  const project = join(dir, 'project');
  mkdirSync(project);
  writeFileSync(join(dir, 'outside.js'), 'export const leaked = "outsidesecret"; // table: outside_orders\n');
  symlinkSync(join(dir, 'outside.js'), join(project, 'linked.js'));
  writeFileSync(join(project, 'inside.js'), 'select * from inside_orders;\n');
  const nodes = [{ id: 'n1', name: 'Order', kind: 'data', files: ['linked.js', 'inside.js'],
    tables: [{ name: 'outside_orders' }, { name: 'inside_orders' }] }];
  const controller = fakeController({ answerFor: () => JSON.stringify({ business: 'b', nodes, edges: [] }) });
  const analyzed = await call(mountPlugin(controller), '/analyze', { projectPath: project, business: 'orders' });
  assert.equal(analyzed.status, 200);
  const [outside, inside] = analyzed.body.graph.nodes[0].tables;
  assert.equal(outside.foundIn, null);
  assert.equal(inside.foundIn, 'inside.js');
  const draftController = fakeController({ answerFor: () => 'a prompt' });
  await call(mountPlugin(draftController), '/draft', {
    projectPath: project,
    node: { id: 'n1', name: 'Order', files: ['linked.js', 'inside.js'] },
    requirement: 'x',
  });
  const draftPrompt = draftController.prompts[0].content[0].text;
  assert.ok(!draftPrompt.includes('outsidesecret'));
  assert.ok(draftPrompt.includes('inside_orders'));
});

test('absent business never requests a substitute, including after JSON repair', async () => {
  for (const malformed of [true, false]) {
    let count = 0;
    const controller = fakeController({ answerFor: () => {
      count++;
      return malformed && count === 1 ? 'incomplete' : '{"status":"not_found","nodes":[],"edges":[]}';
    } });
    const result = await call(mountPlugin(controller), '/analyze', analyzeBody());
    assert.equal(result.body.status, 'not_found');
    assert.equal(result.body.graph, null);
    assert.equal(count, malformed ? 2 : 1);
    for (const request of controller.prompts) assert.doesNotMatch(request.content[0].text, /最接近的真实|至少 6 个/);
  }
});

test('focused logic checks node and branch symbols in the named lines and keeps retry and state', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'business-flow-rules-'));
  cleanupDirs.push(dir);
  writeFileSync(join(dir, 'order.js'), 'function check() {\n  return amount > 5000;\n}');
  const evidence = { file: 'order.js', line: 2, symbol: 'amount' };
  const controller = fakeController({ answerFor: () => JSON.stringify({
    nodes: [
      { id: 'a', kind: 'decision', name: '金额判断', actor: '经理', before: '已提交', after: '审批中', evidence },
      { id: 'b', kind: 'end', evidence: { ...evidence, line: 3 }, confidence: 'located' },
    ],
    edges: [{ from: 'a', to: 'b', condition: '超过 5000', state: '已批准', evidence },
      { from: 'a', to: 'a', condition: '重试', evidence: { ...evidence, file: '../outside' } }],
  }) });
  const result = await call(mountPlugin(controller), '/analyze', {
    ...analyzeBody(dir), focus: { name: '审批', files: ['order.js'] },
  });
  const { nodes, edges } = result.body.graph;
  assert.deepEqual(nodes.map(n => n.confidence), ['located', 'inferred']);
  assert.deepEqual([nodes[0].kind, nodes[0].actor, nodes[0].before, nodes[0].after],
    ['decision', '经理', '已提交', '审批中']);
  assert.deepEqual(edges.map(e => [e.label, e.state, e.confidence]),
    [['超过 5000', '已批准', 'located'], ['重试', '', 'unchecked']]);
  assert.match(controller.prompts[0].content[0].text, /仅展开该节点内部步骤和分支：审批/);
});

test('explicit not_found wins over a suggested alternative and empty nodes do not count as a graph', async () => {
  const controller = fakeController({ answerFor: () => graphJson + '\n{"status":"not_found"}' });
  const result = await call(mountPlugin(controller), '/analyze', analyzeBody());
  assert.equal(result.body.status, 'not_found');
  const invalid = fakeController({ answerFor: () => '{"nodes":[{}]}' });
  assert.equal((await call(mountPlugin(invalid), '/analyze', analyzeBody())).status, 502);
});

test('a symbol inside another identifier is not evidence and an action survives its condition', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'business-flow-symbol-'));
  cleanupDirs.push(dir);
  writeFileSync(join(dir, 'order.js'), 'const amountDue = 1');
  const controller = fakeController({ answerFor: () => JSON.stringify({
    nodes: [{ id: 'a', name: 'Amount', evidence: { file: 'order.js', line: 1, symbol: 'amount' } }],
    edges: [{ from: 'a', to: 'a', label: '重试', condition: '失败' }],
  }) });
  const { body } = await call(mountPlugin(controller), '/analyze', analyzeBody(dir));
  assert.equal(body.graph.nodes[0].confidence, 'inferred');
  assert.equal(body.graph.edges[0].label, '失败 · 重试');
});

test('redacts long quoted values, bearer literals and short authorization lines while keeping evidence lines', async () => {
  const projectDir = mkdtempSync(join(tmpdir(), 'bf-review-'));
  cleanupDirs.push(projectDir);
  const marker = 'fake-credential-placeholder';
  writeFileSync(
    join(projectDir, 'gateway.ts'),
    [
      'const loginAuth = "Bearer ' + marker + '";',
      'const token = "' + marker + 'x'.repeat(510) + '";',
      'const jwt = "bearer ' + marker + '";',
      'export const doLogin = () => true;',
    ].join('\n'),
  );
  const controller = fakeController({ answerFor: () => graphJson });
  const response = await call(mountPlugin(controller), '/analyze', { projectPath: projectDir, business: '登录' });
  assert.equal(response.status, 200);
  const prompt = controller.prompts[0].content[0].text;
  assert.ok(!prompt.includes(marker));
  assert.match(prompt, /4\| export const doLogin/);
});
test('SQL evidence distinguishes code symbols and files unrelated to the node', async () => {
  const projectDir = mkdtempSync(join(tmpdir(), 'bf-review-'));
  cleanupDirs.push(projectDir);
  writeFileSync(join(projectDir, 'view.tsx'), 'export function LoginPage(){return null}');
  writeFileSync(join(projectDir, 'ledger.sql'), 'SELECT id FROM orders;');
  const controller = fakeController({
    answerFor: () =>
      JSON.stringify({
        nodes: [
          {
            name: '审批',
            kind: 'decision',
            id: 'a',
            files: ['view.tsx', 'missing.ts'],
            tables: [
              { name: 'LoginPage', access: 'write' },
              { name: 'orders', access: 'write' },
            ],
          },
          { name: '入库', id: 'b', kind: 'data', files: ['ledger.sql'], tables: [{ name: 'orders', access: 'read' }] },
        ],
        edges: [{ from: 'c', to: 'b' }],
      }),
  });
  const {
    body: { graph },
  } = await call(mountPlugin(controller), '/analyze', { projectPath: projectDir, business: '审批' });
  assert.ok(graph.warnings.some((item) => item.code === 'entry_missing'));
  assert.ok(graph.warnings.some((item) => item.code === 'decision_exits_missing'));
  assert.ok(graph.warnings.some((item) => item.code === 'invalid_references'));
  assert.equal(graph.nodes[0].tables[0].foundIn, null);
  assert.equal(graph.nodes[0].tables[1].foundIn, null);
  assert.equal(graph.nodes[1].tables[0].foundIn, 'ledger.sql');
});

test('flow retrieval prioritises a local import over unrelated entry points and test fixtures', async () => {
  const projectPath = mkdtempSync(join(tmpdir(), 'bf-flow-recall-'));
  cleanupDirs.push(projectPath);
  mkdirSync(join(projectPath, 'source'));
  writeFileSync(
    join(projectPath, 'source/dispatch.ts'),
    "import { process } from './impl';\nexport const doRefund = () => process();",
  );
  writeFileSync(join(projectPath, 'source/impl.ts'), 'export const process = () => runLedger();');
  writeFileSync(join(projectPath, 'refund.test.ts'), 'const refund = "mock refund"');
  for (let n = 0; n < 30; n++) writeFileSync(join(projectPath, 'service' + n + '.ts'), 'const placeholder = 1');
  const controller = fakeController({ answerFor: () => graphJson });
  await call(mountPlugin(controller), '/analyze', { projectPath, business: '退款' });
  const prompt = controller.prompts[0].content[0].text;
  assert.match(prompt, /runLedger/);
  assert.doesNotMatch(prompt, /mock refund/);
});

test('read and write evidence retain distinct file locations and incomplete coverage stays uncertain', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bf-flow-reads-'));
  cleanupDirs.push(dir);
  writeFileSync(join(dir, 'query.sql'), 'SELECT id FROM orders;');
  writeFileSync(join(dir, 'save.sql'), '-- record payment\nUPDATE orders SET paid = 1;');
  const node = { name: 'Payment', kind: 'data', tables: [{ name: 'orders', access: 'readwrite' }] };
  const controller = fakeController({ answerFor: () => JSON.stringify({
    nodes: [
      { ...node, id: 'a', files: ['query.sql', 'save.sql'] },
      { ...node, id: 'b', files: ['query.sql', 'absent.sql'] },
    ],
    edges: [],
  }) });
  const { body } = await call(mountPlugin(controller), '/analyze', analyzeBody(dir));
  const [both, partial] = body.graph.nodes.map(n => n.tables[0]);
  assert.deepEqual(both.operations, { read: { file: 'query.sql', line: 1 }, write: { file: 'save.sql', line: 2 } });
  assert.equal(partial.accessUnchecked, true);
  assert.equal(partial.accessMismatch, undefined);
});

test('flow retrieval narrows only for current, unambiguous map evidence, and focus avoids global duplicates', async t => {
  const { realpathSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  const { MODULE_MAP_RULES_VERSION, instructionHash } = await import('../host/module-map-schema.js');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bf-business-hints-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const business = '地址治理工作台';
  const mapId = instructionHash('');
  const entries = [
    ['desk.tsx', 'page_entry', 'export function EntryPoint(){}'],
    ['verify.ts', 'service', 'export function VerifyAddress(){}'],
  ];
  const snapshot = {
    realRoot: root, mapId, formatVersion: 1, rulesVersion: MODULE_MAP_RULES_VERSION, version: 4, instruction: '',
    generatedAt: '2026-12-31T00:00:00.000Z',
    nodes: [
      { id: 'main', kind: 'module', name: '地址治理', summary: '业务模块', parentId: null, evidenceIds: [] },
      { id: 'desk', kind: 'page', name: business, summary: '操作入口', parentId: 'main', evidenceIds: ['e0','e1'] },
    ],
    evidence: entries.map(([file, role], index) => ({
      id: 'e' + index, file, appRoot: '.', role, line: 1, status: 'located', verification: { fileExists: true },
    })),
    baseline: { scanState: 'complete', files: {} },
  };
  for (const [file, , text] of entries) {
    writeFileSync(join(root, file), text);
    snapshot.baseline.files[file] = { size: text.length, mtimeMs: 1, sha256: createHash('sha256').update(text).digest('hex') };
  }
  writeFileSync(join(root, 'other.ts'), 'export const unrelated = 123;');
  writeFileSync(join(root, '.env'), 'ACCESS_TOKEN=NEVER_SEND_PRIVATE_VALUE');
  const ask = async (body = {}) => {
    const ctrl = fakeController({ answerFor: () => '{"status":"not_found","nodes":[],"edges":[]}' });
    const result = await call(mountPlugin(ctrl, fakeAgents(), { store: {
      readSnapshot: async () => snapshot, listMaps: async () => ({ maps: [snapshot], lastUsedMapId: mapId }),
    } }), '/analyze', { projectPath: root, business, mapId, expectedVersion: 4, ...body });
    assert.equal(result.status, 200);
    assert.equal(ctrl.prompts.length, 1);
    const text = ctrl.prompts[0].content[0].text;
    assert.ok(!text.includes('NEVER_SEND_PRIVATE_VALUE'));
    return text;
  };
  const text = await ask();
  assert.match(text, /EntryPoint/);
  assert.match(text, /VerifyAddress/);
  assert.doesNotMatch(text, /other\.ts/);
  const focus = await ask({ focus: { name: '入口', files: ['desk.tsx', 'desk.tsx', '.env'] } });
  assert.equal(focus.match(/EntryPoint/g)?.length, 1);
  assert.doesNotMatch(focus, /other\.ts/);
  assert.match(await ask({ expectedVersion: 3 }), /other\.ts/);
  snapshot.nodes.push({ ...snapshot.nodes[1], id: 'another' });
  assert.match(await ask(), /other\.ts/);
  snapshot.nodes.pop();
  snapshot.realRoot = root + '-foreign';
  assert.match(await ask(), /other\.ts/);
  snapshot.realRoot = root;
  const bytes = Buffer.concat([Buffer.from('export const RawBytes = 1; // '), Buffer.from([0xff]), Buffer.alloc(210000, 32)]);
  writeFileSync(join(root, 'verify.ts'), bytes);
  snapshot.baseline.files['verify.ts'] = { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  const raw = await ask();
  assert.match(raw, /RawBytes/);
  assert.doesNotMatch(raw, /other\.ts/);
  bytes[bytes.length - 1] = 33;
  writeFileSync(join(root, 'verify.ts'), bytes);
  assert.match(await ask(), /other\.ts/, 'a change beyond the captured prefix invalidates evidence');
  writeFileSync(join(root, 'desk.tsx'), 'export function Changed(){}');
  writeFileSync(join(root, 'verify.ts'), 'export function ChangedService(){}');
  assert.match(await ask(), /other\.ts/);
});

test('flow excerpts follow relative ESM and local src aliases in TypeScript', async () => {
  const projectPath = mkdtempSync(join(tmpdir(), 'bf-ts-imports-'));
  cleanupDirs.push(projectPath);
  mkdirSync(join(projectPath, 'src'));
  writeFileSync(join(projectPath, 'src/dispatch.ts'), "import make from './make.js'; import fix from '@/fix'; export const refund = () => fix(make());");
  writeFileSync(join(projectPath, 'src/make.ts'), 'export default () => createRecord();');
  writeFileSync(join(projectPath, 'src/fix.tsx'), 'export default () => persistRecord();');
  for (let i = 0; i < 30; i++) writeFileSync(join(projectPath, 'service' + i + '.ts'), 'export const empty = 1;');
  const controller = fakeController({ answerFor: () => graphJson });
  await call(mountPlugin(controller), '/analyze', { projectPath, business: 'refund' });
  const prompt = controller.prompts[0].content[0].text;
  assert.match(prompt, /createRecord/);
  assert.match(prompt, /persistRecord/);
});

test('qualified SQL supports an unambiguous short name without merging schemas across files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bf-sql-schema-'));
  cleanupDirs.push(dir);
  writeFileSync(join(dir, 'query.sql'), 'SELECT id FROM app.orders;');
  writeFileSync(join(dir, 'save.sql'), 'UPDATE audit.orders SET status = 1;');
  const node = { name: 'Order', kind: 'data', tables: ['orders', 'app.orders'] };
  const answer = JSON.stringify({ nodes: [
    { ...node, id: 'one', files: ['query.sql'], evidence: { file: 'query.sql', line: 1, symbol: 'orders' } },
    { ...node, id: 'two', files: ['query.sql', 'save.sql'] },
  ], edges: [] });
  const { body } = await call(mountPlugin(fakeController({ answerFor: () => answer })), '/analyze', analyzeBody(dir));
  const [one, two] = body.graph.nodes;
  assert.equal(one.confidence, 'located');
  assert.equal(one.tables[0].operation, 'read');
  assert.equal(two.tables[0].foundIn, null);
  assert.equal(two.tables[1].operation, 'read');
});

test('node excerpts exclude private directories, keys, unknown extensions and provider tokens', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bf-node-secrets-'));
  cleanupDirs.push(root);
  mkdirSync(join(root, 'secrets'));
  const files = ['secrets/db.yml', 'server.key', 'other.bin', 'app-prod.json', '.npmrc'];
  for (const file of files) writeFileSync(join(root, file), 'unsafe-marker');
  writeFileSync(join(root, 'app.ts'), 'export const marker = "usable";\n// github_pat_' + 'a'.repeat(40) + '\n// ya29.' + 'b'.repeat(40));
  const ctrl = fakeController({ answerFor: () => 'draft' });
  const result = await call(mountPlugin(ctrl), '/draft', {
    ...draftBody('REQ-probe'), projectPath: root, node: { name: 'demo', files: [...files, 'app.ts'] },
  });
  assert.equal(result.status, 200);
  const prompt = ctrl.prompts[0].content[0].text;
  assert.match(prompt, /usable/);
  assert.doesNotMatch(prompt, /unsafe-marker|server\.key|secrets\/db|github_pat_|ya29\./);
});

test('reverse auxiliary edges attach without making unreachable process steps reachable', async () => {
  const nodes = ['entry', 'data', 'permission', 'process'].map(kind => ({ id: kind, kind, name: kind }));
  const edges = [
    { from: 'permission', to: 'entry', kind: 'auth' },
    { from: 'data', to: 'entry', kind: 'data' },
    { from: 'data', to: 'process', kind: 'data' },
  ];
  const controller = fakeController({ answerFor: () => JSON.stringify({ nodes, edges }) });
  const { body } = await call(mountPlugin(controller), '/analyze', analyzeBody());
  assert.deepEqual(body.graph.warnings.find(w => w.code === 'unreachable_nodes')?.nodes, ['process']);
});
