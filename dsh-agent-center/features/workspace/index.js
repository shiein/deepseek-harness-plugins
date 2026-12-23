/**
 * Agent Workspace — Host half.
 *
 * Manages Host-owned PTY terminals, headless xterm snapshots, OSC 7501 status tracking,
 * and multiplexed SSE streaming + POST control endpoints under `/api/dsh-agent-workspace/`.
 */

import { stat } from 'node:fs/promises';
import manifest from '../../package.json' with { type: 'json' };
import { isLoopbackRequest } from './host/loopback.js';
import { TerminalRegistry } from './host/registry.js';

const ROUTES = {
  health: '/api/dsh-agent-workspace/health',
  catalog: '/api/dsh-agent-workspace/catalog',
  events: '/api/dsh-agent-workspace/events',
  attach: '/api/dsh-agent-workspace/attach',
  resume: '/api/dsh-agent-workspace/resume',
  create: '/api/dsh-agent-workspace/create',
  input: '/api/dsh-agent-workspace/input',
  resize: '/api/dsh-agent-workspace/resize',
  colors: '/api/dsh-agent-workspace/colors',
  seen: '/api/dsh-agent-workspace/seen',
  rename: '/api/dsh-agent-workspace/rename',
  close: '/api/dsh-agent-workspace/close',
};

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
};

function writeJson(res, status, body) {
  try {
    res.writeHead(status, JSON_HEADERS);
    res.end(JSON.stringify(body));
  } catch {
    // Socket may already be gone.
  }
}

function isWorkspaceRequest(request) {
  if (!isLoopbackRequest(request, { checkReferer: true })) return false;
  if (request.method === 'POST') {
    return /^application\/json\s*(;|$)/i.test(request.headers['content-type'] || '');
  }
  return true;
}

function requestUrl(request) {
  try {
    return new URL(request.url || '/', 'http://127.0.0.1');
  } catch {
    return new URL('http://127.0.0.1/');
  }
}

function readJsonBody(request) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > 256 * 1024) {
        request.destroy();
        resolve(null);
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        resolve(null);
      }
    });
    request.on('error', () => resolve(null));
  });
}

function isValidClientId(value) {
  return typeof value === 'string' && value.length >= 1 && value.length <= 64 && /^[A-Za-z0-9._-]+$/.test(value);
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ history: ReturnType<import('../history/index.js').apply>, config?: Record<string, unknown> }} options
 */
export function apply(ctx, { history } = {}) {
  const logger = typeof ctx.logger?.info === 'function' ? ctx.logger : null;
  const registry = new TerminalRegistry(logger);

  const postRoute = (path, run) => ({
    kind: 'exact',
    path,
    handler: async (request, response) => {
      if (request.method !== 'POST') {
        if (!isLoopbackRequest(request, { checkReferer: true })) {
          return writeJson(response, 403, { ok: false, error: 'forbidden: loopback-only' });
        }
        return writeJson(response, 405, { ok: false, error: `method not allowed: ${request.method}` });
      }
      if (!isWorkspaceRequest(request)) {
        return writeJson(response, 403, { ok: false, error: 'forbidden: same-origin JSON required' });
      }
      const body = await readJsonBody(request);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return writeJson(response, 400, { ok: false, error: 'request body must be a JSON object' });
      }
      try {
        const result = await run(body, request);
        writeJson(response, 200, { ok: true, ...(result || {}) });
      } catch (error) {
        const status = Number(error?.status) || (error?.code === 'cwdMissing' ? 400 : 400);
        writeJson(response, status, {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          ...(error?.code ? { code: error.code } : {}),
        });
      }
    },
  });

  const routes = [
    {
      kind: 'exact',
      path: ROUTES.health,
      handler: (request, response) => {
        if (!isLoopbackRequest(request, { checkReferer: true })) {
          return writeJson(response, 403, { ok: false, error: 'forbidden: loopback-only' });
        }
        if (request.method !== 'GET') {
          return writeJson(response, 405, { ok: false, error: `method not allowed: ${request.method}` });
        }
        writeJson(response, 200, {
          ok: true,
          plugin: manifest.name,
          feature: 'workspace',
          version: manifest.version,
          terminals: registry.count(),
          running: registry.runningCount(),
        });
      },
    },
    {
      kind: 'exact',
      path: ROUTES.catalog,
      handler: async (request, response) => {
        if (!isLoopbackRequest(request, { checkReferer: true })) {
          return writeJson(response, 403, { ok: false, error: 'forbidden: loopback-only' });
        }
        if (request.method !== 'GET') {
          return writeJson(response, 405, { ok: false, error: `method not allowed: ${request.method}` });
        }
        try {
          const [agents, projects] = await Promise.all([
            history?.listCliAgents?.() ?? [],
            history?.listProjects?.() ?? [],
          ]);
          writeJson(response, 200, { ok: true, agents, projects });
        } catch (error) {
          writeJson(response, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      },
    },
    {
      kind: 'exact',
      path: ROUTES.events,
      handler: (request, response) => {
        if (!isLoopbackRequest(request, { checkReferer: true })) {
          return writeJson(response, 403, { ok: false, error: 'forbidden: loopback-only' });
        }
        if (request.method !== 'GET') {
          return writeJson(response, 405, { ok: false, error: `method not allowed: ${request.method}` });
        }
        const clientId = requestUrl(request).searchParams.get('client') || '';
        if (!isValidClientId(clientId)) {
          return writeJson(response, 400, { ok: false, error: 'valid client id required' });
        }
        registry.subscribe(clientId, request, response);
      },
    },
    postRoute(ROUTES.attach, async (body) => {
      if (!isValidClientId(body.client)) throw Object.assign(new Error('valid client id required'), { status: 400 });
      if (body.id !== null && body.id !== undefined && (typeof body.id !== 'string' || body.id.length === 0)) {
        throw Object.assign(new Error('invalid terminal id'), { status: 400 });
      }
      return registry.attach({
        client: body.client,
        id: body.id ?? null,
        cols: body.cols,
        rows: body.rows,
        colors: body.colors,
      });
    }),
    postRoute(ROUTES.resume, async (body) => {
      if (typeof body.sessionId !== 'string' || body.sessionId === '') {
        throw Object.assign(new Error('sessionId required'), { status: 400 });
      }
      if (!history?.buildResumePlan) {
        throw Object.assign(new Error('history service unavailable'), { status: 503 });
      }
      const target = await history.buildResumePlan(body.sessionId);
      if (target.error) {
        throw Object.assign(new Error(target.error), { status: target.status || 404 });
      }
      const { session, agent, plan } = target;
      if (plan.kind !== 'cli') {
        throw Object.assign(new Error(plan.reason || 'session cannot be resumed in workspace terminal'), { status: 400 });
      }
      return registry.resume(
        ctx.get?.('subprocess'),
        plan,
        {
          sessionId: session.id,
          agentId: agent.id,
          agentName: agent.name,
          projectPath: session.projectPath || plan.cwd || '',
          title: session.title || '',
        },
        { cols: body.cols, rows: body.rows },
      );
    }),
    postRoute(ROUTES.create, async (body) => {
      if (typeof body.agentId !== 'string' || body.agentId === '') {
        throw Object.assign(new Error('agentId required'), { status: 400 });
      }
      if (typeof body.projectPath !== 'string' || body.projectPath.trim() === '') {
        throw Object.assign(new Error('projectPath required'), { status: 400 });
      }
      if (!history?.findCreateAgent || !history?.isAllowedProject) {
        throw Object.assign(new Error('history service unavailable'), { status: 503 });
      }
      const agent = await history.findCreateAgent(body.agentId);
      if (!agent) {
        throw Object.assign(new Error(`unknown or non-CLI agent: ${body.agentId}`), { status: 404 });
      }
      const allowed = await history.isAllowedProject(body.projectPath);
      if (!allowed) {
        throw Object.assign(new Error('projectPath must be an opened or scanned project'), { status: 403 });
      }
      const projectPath = body.projectPath.trim();
      const exists = await stat(projectPath).then((info) => info.isDirectory(), () => false);
      if (!exists) {
        throw Object.assign(new Error(`project folder is missing or unreachable: ${projectPath}`), {
          code: 'cwdMissing',
          status: 400,
        });
      }
      const plan = {
        kind: 'cli',
        command: agent.command,
        args: [],
        cwd: projectPath,
        display: agent.command,
      };
      const { id } = await registry.create(
        ctx.get?.('subprocess'),
        plan,
        {
          agentId: agent.id,
          agentName: agent.name,
          projectPath,
          title: '',
        },
        { cols: body.cols, rows: body.rows },
      );
      return { id };
    }),
    postRoute(ROUTES.input, async (body) => {
      if (typeof body.id !== 'string' || body.id === '') throw Object.assign(new Error('terminal id required'), { status: 400 });
      return registry.input({ id: body.id, data: body.data });
    }),
    postRoute(ROUTES.resize, async (body) => {
      if (typeof body.id !== 'string' || body.id === '') throw Object.assign(new Error('terminal id required'), { status: 400 });
      return registry.resize({ id: body.id, cols: body.cols, rows: body.rows });
    }),
    postRoute(ROUTES.colors, (body) => {
      registry.setColors({ background: body.background, foreground: body.foreground, cursor: body.cursor });
      return {};
    }),
    postRoute(ROUTES.seen, (body) => {
      if (typeof body.id !== 'string' || body.id === '') throw Object.assign(new Error('terminal id required'), { status: 400 });
      return registry.seen({ id: body.id, revision: body.revision });
    }),
    postRoute(ROUTES.rename, (body) => {
      if (typeof body.id !== 'string' || body.id === '') throw Object.assign(new Error('terminal id required'), { status: 400 });
      return registry.rename({ id: body.id, title: body.title });
    }),
    postRoute(ROUTES.close, async (body) => {
      if (typeof body.id !== 'string' || body.id === '') throw Object.assign(new Error('terminal id required'), { status: 400 });
      return registry.close(body.id);
    }),
  ];

  ctx.effect(() => () => registry.dispose(), 'agent-workspace: terminals');
  ctx.effect(() => {
    const disposers = routes.map((route) => ctx.webServer.register(route));
    logger?.info?.(`[agent-workspace] mounted ${Object.values(ROUTES).join(', ')}`);
    return () => {
      for (const dispose of disposers) dispose();
    };
  }, 'agent-workspace: routes');

  return { registry };
}
