import { apply as applyAssets } from './features/assets/index.js';
import { apply as applyUsage } from './features/usage/index.js';
import { apply as applyHistory } from './features/history/index.js';
import { apply as applyWorkspace } from './features/workspace/index.js';

export const name = 'agent-center';
export const inject = ['webServer'];

// Check for Host rows from profiles upgraded from the standalone bundles before starting MCP.
const FEATURE_HEALTH_ROUTES = [
  '/api/dsh-agent-assets/health',
  '/api/dsh-agent-usage/health',
  '/api/dsh-agent-history/health',
  '/api/dsh-agent-workspace/health',
];

export function apply(ctx, config = {}) {
  for (const path of FEATURE_HEALTH_ROUTES) {
    try {
      ctx.webServer.register({ kind: 'exact', path, handler: (_request, response) => response.writeHead(503).end() })();
    } catch (cause) {
      throw new Error(`Agent Center route ${path} is already registered. Remove the retired Agent bundles from this profile and restart DSH.`, { cause });
    }
  }

  applyAssets(ctx);
  applyUsage(ctx, config.usage);
  const history = applyHistory(ctx, config.history);
  applyWorkspace(ctx, { history, config: config.workspace });
}
