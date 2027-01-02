/** Read-only, bounded context for an editable project draft. Never include source or the map instruction. */
import { checkInstructionSafety, moduleMapError, nodeUi } from './module-map-schema.js';

const FILE_LIMIT = 10;
const ROLES = ['page_entry', 'route', 'service', 'api', 'gateway', 'task', 'other', 'config'];

function label(value, limit = 100) {
  if (typeof value !== 'string' || !checkInstructionSafety(value).ok || value.includes('://')) return '';
  const text = value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length > limit ? text.slice(0, limit - 1) + '…' : text;
}

function routePath(value) {
  const path = typeof value === 'string' ? value.split(/[?#]/, 1)[0] : '';
  return path.startsWith('/') && !path.startsWith('//') && path.length <= 160 ? label(path, 160) : '';
}

// Rank before pagination. Reserve space for distinct roles so a large page directory
// cannot crowd out its router, services and API handlers.
export function shortlist(items, page) {
  const first = new Map();
  const rest = [];
  const seen = new Set();
  if (page) {
    const origin = items.find(item => item.file === page.file);
    if (!origin) throw moduleMapError('invalid_request', '页面不属于所选节点。', 400);
    first.set('selected', {
      file: page.file, role: page.kind === 'page' ? 'page_entry' : origin.role,
      line: page.line ?? origin.line, symbol: page.symbol ?? (page.line ? undefined : origin.symbol),
    });
    seen.add(page.file);
  }
  const rank = role => ROLES.includes(role) ? ROLES.indexOf(role) : ROLES.length;
  for (const item of [...items].sort((a, b) => rank(a.role) - rank(b.role)
    || Number(b.status === 'located') - Number(a.status === 'located') || a.file.localeCompare(b.file))) {
    if (seen.has(item.file) || (page && item.role === 'page_entry')) continue;
    seen.add(item.file);
    if (first.has(item.role)) rest.push(item);
    else first.set(item.role, item);
  }
  return [...first.values(), ...rest].slice(0, FILE_LIMIT);
}

export async function moduleChatContext(snapshot, scanner, { nodeId, pageIndex }, signal) {
  const byId = new Map(snapshot.nodes.map(node => [node.id, node]));
  const node = byId.get(nodeId);
  if (nodeId != null && !node) throw moduleMapError('map_not_found', '模块节点不存在。', 404);
  // Resolve the index against the same versioned directory projection the user saw.
  // No client-supplied file paths, routes or descriptions become draft content.
  let page;
  if (pageIndex !== undefined) {
    const ui = node && nodeUi(snapshot, node);
    const pages = node ? [...(ui?.pages ?? []), ...(ui?.embedded ?? [])] : snapshot.coverage?.unassignedPages;
    page = Number.isSafeInteger(pageIndex) && pageIndex >= 0 && pages?.[pageIndex];
    if (!page || !['page', 'embedded_ui'].includes(page.kind)) {
      throw moduleMapError('invalid_request', '页面已失效，请重新打开地图。', 400);
    }
  }
  if (!node && !page) throw moduleMapError('invalid_request', '请选择模块或页面。', 400);

  const path = [];
  for (let item = node; item; item = byId.get(item.parentId)) path.unshift(label(item.name, 72));
  const items = node ? scanner.nodeEvidence(snapshot, nodeId) : [page];
  const verified = await scanner.verifyEvidenceBatch(snapshot.realRoot, shortlist(items, page), {
    baseline: snapshot.baseline,
  }, signal);
  const files = [];
  for (const { file, role, line, symbol, verification: check, apiEndpoints } of verified) {
    if (!check?.fileExists || !file || label(file, 320) !== file || /[?#]/.test(file)) continue;
    const record = { file, role };
    if (check.symbolMatched && label(symbol, 96) === symbol) record.symbol = symbol;
    if (check.lineMatched && (check.unchanged || record.symbol) && Number.isInteger(line)) record.line = line;
    if (check.unchanged && Array.isArray(apiEndpoints)) {
      const endpoint = apiEndpoints.find(item => routePath(item.path));
      if (endpoint) record.endpoint = [label(endpoint.method, 10), routePath(endpoint.path)].filter(Boolean).join(' ');
    }
    files.push(record);
  }
  return {
    path: path.filter(Boolean), summary: label(node?.summary, 220),
    ...(page ? { page: {
      name: label(page.name), route: routePath(page.route),
      located: files.some(record => record.file === page.file),
    } } : {}),
    files,
  };
}
