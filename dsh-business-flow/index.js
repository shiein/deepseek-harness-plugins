/**
 * Business Flow Analyst — Host half.
 *
 * Serves a small JSON API over the Harness web server (`/api/dsh-business-flow/*`) so the
 * package's Client half can ask the configured agent to map a project's data
 * business flow and to turn node requirements into precise session prompts.
 * All routes are loopback-only.
 */

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { mkdir, readFile, readdir, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';

import { isLoopbackRequest } from './host/loopback.js';
import { createModuleMapRoutes } from './host/module-map-router.js';
import { isSecretFile, MODULE_MAP_RULES_VERSION, redactSecrets } from './host/module-map-schema.js';
import { createModuleMapScanner, hashFileCapture } from './host/module-map-scanner.js';
import { shortlist } from './host/module-map-chat.js';
import { createModuleMapStore } from './host/module-map-store.js';

/** Hard dependency: the browser HTTP carrier that serves the Web GUI this page renders in. */
export const inject = ['webServer'];

const PREFIX = '/api/dsh-business-flow';
const MAX_BODY_BYTES = 512 * 1024;
/** Older clients post their whole saved history at once. */
const MAX_HISTORY_BODY_BYTES = 8 * 1024 * 1024;
const ANALYSIS_TIMEOUT_MS = 8 * 60 * 1000;
/** Live analysis agents kept for follow-up drafts; each holds memory until disposed. */
const MAX_LIVE_SESSIONS = 8;

const NODE_KINDS = new Set(['entry', 'process', 'decision', 'end', 'data', 'permission', 'external']);
const EDGE_KINDS = new Set(['flow', 'data', 'auth']);
/** Table access as the model reports it, folded onto the three values the panel shows. */
const TABLE_ACCESS = new Map([
  ['read', 'read'], ['r', 'read'], ['select', 'read'], ['query', 'read'],
  ['write', 'write'], ['w', 'write'], ['insert', 'write'], ['update', 'write'], ['delete', 'write'],
  ['readwrite', 'readwrite'], ['read-write', 'readwrite'], ['read_write', 'readwrite'], ['rw', 'readwrite'],
  ['both', 'readwrite'], ['crud', 'readwrite'],
]);
const MAX_TABLES_PER_NODE = 20;
/** Files read per analysis to check that a reported table name really occurs in the project. */
const TABLE_EVIDENCE_FILE_LIMIT = 60;
const TABLE_EVIDENCE_FILE_BYTES = 400_000;

const SKIP_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', 'target', 'vendor',
  '.next', '.nuxt', 'coverage', '__pycache__', '.venv', 'venv', '.idea', '.vscode',
  '.gradle', 'Pods', 'DerivedData', '.turbo', '.cache',
]);
const TEXT_EXT = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.java', '.kt', '.kts', '.go', '.py',
  '.rb', '.php', '.cs', '.rs', '.sql', '.md', '.yml', '.yaml', '.toml', '.xml',
  '.properties', '.gradle', '.vue', '.svelte', '.html', '.css', '.scss',
]);
const CANDIDATE_RE = /(controller|service|route|router|handler|api|mapper|dao|repository|schema|model|entity|migration|permission|auth|login|middleware|interceptor|config|index|main|app|readme|package\.json|pom\.xml|build\.gradle)/i;
const HISTORY_FILE = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'business-flow', 'history.json');
/** Where the plugin kept its history while it was named `bizflow`; moved to HISTORY_FILE on first use. */
const LEGACY_HISTORY_FILE = join(homedir(), '.dsh', 'bizflow', 'history.json');

/**
 * One-time move of the pre-rename history file. Only when the new file does not exist yet, so a
 * later legacy copy can never overwrite newer records; a failed move is reported, not ignored.
 */
async function migrateLegacyHistory() {
  if (await pathExists(HISTORY_FILE) || !await pathExists(LEGACY_HISTORY_FILE)) return;
  try {
    await mkdir(dirname(HISTORY_FILE), { recursive: true });
    await rename(LEGACY_HISTORY_FILE, HISTORY_FILE);
  } catch (error) {
    throw bizError(
      `cannot move the old history ${LEGACY_HISTORY_FILE} to ${HISTORY_FILE}: ${error?.message ?? String(error)}`,
      500,
    );
  }
}

async function pathExists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Saved analyses, kept in the DSH home so a new GUI port keeps them. One read returns both the
 * records this code understands and the ones it does not (kept on disk so a later write does not
 * destroy them).
 */
async function readHistoryState() {
  await migrateLegacyHistory();
  let text;
  try {
    text = await readFile(HISTORY_FILE, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return { entries: [], unreadable: [] };
    throw bizError(`cannot read the history file: ${error?.message ?? String(error)}`, 500);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Refuse to continue: a write now would replace the unreadable file and lose every record.
    throw bizError(`history file is not valid JSON, fix or move it first: ${HISTORY_FILE}`, 500);
  }
  if (!Array.isArray(parsed)) throw bizError(`history file is not a list: ${HISTORY_FILE}`, 500);
  return { entries: parsed.filter(isHistoryEntry), unreadable: parsed.filter((entry) => !isHistoryEntry(entry)) };
}

/** History is unbounded by design (the user decides what to delete); newest first on disk. */
async function writeHistoryFile(entries, unreadable) {
  const sorted = [...entries].sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));
  try {
    await mkdir(dirname(HISTORY_FILE), { recursive: true });
    const temporary = `${HISTORY_FILE}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify([...sorted, ...unreadable]), 'utf8');
    await rename(temporary, HISTORY_FILE);
    return sorted;
  } catch (error) {
    throw bizError(`cannot write the history file: ${error?.message ?? String(error)}`, 500);
  }
}

/** History reads and read-modify-writes run one at a time, so two saves cannot drop each other's records. */
let historyQueue = Promise.resolve();
function withHistory(task) {
  const run = historyQueue.then(task, task);
  historyQueue = run.then(() => {}, () => {});
  return run;
}

function isHistoryEntry(entry) {
  return Boolean(entry && typeof entry.id === 'string' && entry.id !== ''
    && typeof entry.projectPath === 'string'
    && entry.graph && Array.isArray(entry.graph.nodes));
}

const MAX_DIGEST_CHARS = 20000;
const MAX_NODE_DIGEST_CHARS = 26000;
const MAX_EXCERPT_CHARS = 3000;
const MAX_PROJECT_FILES = 6000;
/** How much of the project is searched for the business keywords. */
const MAX_SCANNED_FILES = 800;
const MAX_SCANNED_BYTES = 30 * 1024 * 1024;
const MAX_KEYWORDS = 16;
const KEYWORD_HITS_CAP = 5;
const KEYWORD_PATH_SCORE = 10;
const HEAD_LINES = 12;
const LINES_BEFORE_HIT = 8;
const LINES_AFTER_HIT = 12;
const KEYWORD_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'flow', 'process', 'business', 'data', 'feature', 'module', 'system',
  '业务', '流程', '功能', '模块', '系统', '数据', '相关', '逻辑', '处理',
]);
/** Common business terms and how code usually spells them. */
const BUSINESS_TERMS = [
  ['订单', ['order']], ['下单', ['order', 'checkout']], ['支付', ['pay', 'payment']], ['付款', ['pay', 'payment']],
  ['退款', ['refund']], ['售后', ['aftersale', 'refund']], ['发货', ['ship', 'delivery']], ['物流', ['logistics', 'shipping']],
  ['购物车', ['cart']], ['商品', ['product', 'goods', 'sku']], ['库存', ['stock', 'inventory']], ['优惠', ['coupon', 'discount']],
  ['促销', ['promotion']], ['会员', ['member', 'vip']], ['用户', ['user']], ['账号', ['account']], ['账户', ['account']],
  ['登录', ['login', 'signin', 'auth']], ['注册', ['register', 'signup']], ['权限', ['permission', 'role']], ['角色', ['role']],
  ['菜单', ['menu']], ['租户', ['tenant']], ['审批', ['approval', 'audit']], ['审核', ['audit', 'review']], ['通知', ['notify', 'notification']],
  ['消息', ['message']], ['上传', ['upload']], ['下载', ['download']], ['导出', ['export']], ['导入', ['import']],
  ['报表', ['report']], ['统计', ['statistics', 'stat']], ['日志', ['log']], ['配置', ['config', 'setting']], ['定时', ['schedule', 'cron']],
  ['发票', ['invoice']], ['合同', ['contract']], ['客户', ['customer', 'client']], ['员工', ['employee', 'staff']], ['部门', ['department', 'dept']],
];

/** Read a text file with a size fence, or `undefined` when it is not usable. */
async function safeRead(fullPath, maxBytes, signal) {
  signal?.throwIfAborted();
  try {
    const info = await stat(fullPath);
    if (!info.isFile() || info.size > maxBytes) return undefined;
    return await readFile(fullPath, { encoding: 'utf8', signal });
  } catch {
    signal?.throwIfAborted();
    return undefined;
  }
}

function insideProject(root, file) {
  const path = relative(root, file);
  return path !== '' && path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
}

/**
 * Resolve `rel` (a model-listed path) inside the project, or return `undefined`. The path is fenced to the
 * root both as written and after resolving links, so a symlink inside a cloned project cannot pull a
 * file from elsewhere on the machine into the prompt. `realRoot` is the root's own real path.
 */
async function resolveProjectFile(absoluteRoot, realRoot, rel) {
  const full = resolve(absoluteRoot, rel);
  if (!insideProject(absoluteRoot, full)) return undefined;
  let real;
  try {
    real = await realpath(full);
  } catch {
    return undefined;
  }
  if (!insideProject(realRoot, real)) return undefined;
  return real;
}

/** Real path of a project root, or the path itself when it cannot be resolved. */
async function realRootOf(absoluteRoot) {
  try {
    return await realpath(absoluteRoot);
  } catch {
    return absoluteRoot;
  }
}

const EXCERPT_LINE_CHARS = 400;

/** Lines to send for a file with keyword hits: its head plus the code around each hit, in file order. */
function linesAroundHits(lines, keywords, maxLines) {
  const keep = new Set(Array.from({ length: Math.min(HEAD_LINES, lines.length) }, (_, index) => index));
  for (let index = 0; index < lines.length && keep.size < maxLines; index += 1) {
    const line = lines[index].toLowerCase();
    if (!keywords.some((keyword) => line.includes(keyword))) continue;
    const end = Math.min(lines.length, index + LINES_AFTER_HIT + 1);
    for (let at = Math.max(0, index - LINES_BEFORE_HIT); at < end && keep.size < maxLines; at += 1) keep.add(at);
  }
  const chosen = [];
  let previous = -1;
  for (const index of [...keep].sort((a, b) => a - b)) {
    if (index !== previous + 1) chosen.push('…');
    chosen.push(`${index + 1}| ${lines[index]}`);
    previous = index;
  }
  return chosen;
}

/**
 * A file as prompt text, or '' for a file that must not be excerpted. With `keywords`, a file that
 * contains one is excerpted around those lines; otherwise it is its first `maxLines` lines.
 */
function excerptOf(rel, text, maxLines, keywords = []) {
  if (isSecretFile(rel)) return '';
  const lines = redactSecrets(text).split('\n')
    .map((line) => (line.length > EXCERPT_LINE_CHARS ? `${line.slice(0, EXCERPT_LINE_CHARS)}…` : line));
  const hit = keywords.length > 0 && lines.some((line) => {
    const lower = line.toLowerCase();
    return keywords.some((keyword) => lower.includes(keyword));
  });
  return (hit ? linesAroundHits(lines, keywords, maxLines) : lines.slice(0, maxLines).map((line, i) => `${i + 1}| ${line}`)).join('\n').trim();
}

/** Every regular file under `root`, skipping build/dependency directories; breadth first, so a large directory cannot use up the limit. */
async function listProjectFiles(root, signal) {
  const files = [];
  const queue = [{ dir: root, depth: 0 }];
  for (let next = 0; next < queue.length && files.length < MAX_PROJECT_FILES; next += 1) {
    signal?.throwIfAborted();
    const { dir, depth } = queue[next];
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (files.length >= MAX_PROJECT_FILES) break;
      const full = join(dir, entry.name);
      if (isSecretFile(relative(root, full))) continue;
      if (entry.isDirectory()) {
        if (depth < 7 && !entry.name.startsWith('.') && !SKIP_DIRS.has(entry.name)) queue.push({ dir: full, depth: depth + 1 });
      } else if (entry.isFile()) {
        files.push(full);
      }
    }
  }
  return files;
}

/** Search terms from the business description; code is usually English even when the request is not. */
function businessKeywords(business) {
  const spaced = business.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  const found = new Set();
  for (const word of spaced.match(/[a-z][a-z0-9]{2,}/g) ?? []) {
    if (!KEYWORD_STOP_WORDS.has(word)) found.add(word);
  }
  for (const run of spaced.match(/[一-鿿]{2,}/g) ?? []) {
    if (!KEYWORD_STOP_WORDS.has(run)) found.add(run);
    for (const [term, english] of BUSINESS_TERMS) {
      if (run.includes(term)) for (const word of english) found.add(word);
    }
  }
  return [...found].slice(0, MAX_KEYWORDS);
}

/** How strongly a file matches, capped per keyword so one repetitive file cannot dominate. */
function keywordScore(rel, text, keywords) {
  const path = rel.toLowerCase();
  const lower = text.toLowerCase();
  let score = 0;
  for (const keyword of keywords) {
    if (path.includes(keyword)) score += KEYWORD_PATH_SCORE;
    let hits = 0;
    for (let at = lower.indexOf(keyword); at !== -1 && hits < KEYWORD_HITS_CAP; at = lower.indexOf(keyword, at + keyword.length)) {
      hits += 1;
    }
    score += hits;
  }
  return score;
}

/**
 * Pre-read the project so the model starts with evidence instead of spending many tool round-trips
 * exploring: a file index plus excerpts. Files that mention the business come first and are excerpted
 * around those lines; general entry/service/data/permission files fill what remains.
 */
async function buildProjectDigest(root, business, signal) {
  const absoluteRoot = resolve(root);
  const absolute = await listProjectFiles(absoluteRoot, signal);
  const keywords = businessKeywords(business);
  const searchTests = /(?:测试|用例|\b(?:tests?|spec|e2e)\b)/i.test(business);
  const noise = /(?:^|\/)(?:__tests__|tests?|fixtures?|__mocks__|e2e)\/|(?:\.test|\.spec|_test)\.\w+$/i;
  // Forward slashes on every platform: the model and the node `files` lists speak POSIX paths.
  const rels = absolute.map((file) => relative(absoluteRoot, file).split(sep).join('/'))
    .filter(rel => !isSecretFile(rel) && (searchTests || !noise.test(rel)));
  const ranked = rels
    .map((rel) => {
      const ext = extname(rel).toLowerCase();
      let score = TEXT_EXT.has(ext) ? 3 : -100;
      if (CANDIDATE_RE.test(rel)) score += 6;
      if (TEXT_EXT.has(ext)) score += keywordScore(rel, '', keywords);
      score -= rel.split('/').length * 2;
      if (/(^|\/)(readme|package\.json|pom\.xml|build\.gradle|requirements\.txt)$/i.test(rel)) score += 4;
      return { rel, ext, score, match: 0 };
    })
    .filter((item) => item.score > -50)
    .sort((a, b) => b.score - a.score);
  const texts = new Map();
  let scannedBytes = 0;
  // Read a bounded batch at a time. Apply the byte budget in ranking order.
  const batchSize = 8;
  const limit = Math.min(ranked.length, MAX_SCANNED_FILES);
  for (let start = 0; start < limit && scannedBytes < MAX_SCANNED_BYTES; start += batchSize) {
    signal?.throwIfAborted();
    const batch = ranked.slice(start, Math.min(limit, start + batchSize));
    const values = await Promise.all(batch.map(({ rel }) => safeRead(join(absoluteRoot, rel), 200_000, signal)));
    for (const [i, item] of batch.entries()) {
      const text = values[i];
      if (text === undefined || text.includes('\0')) continue;
      scannedBytes += Buffer.byteLength(text);
      if (scannedBytes > MAX_SCANNED_BYTES) break;
      texts.set(item.rel, text);
      item.match = keywordScore(item.rel, text, keywords);
    }
  }
  // Resolve one explicit local import hop from each high-ranking hit. Only
  // existing project files can be promoted; never evaluate import paths.
  const byPath = new Map(ranked.map(item => [item.rel, item]));
  const top = ranked.filter(item => item.match).sort((a, b) => b.match - a.match).slice(0, 12);
  for (const source of top) {
    const imports = /(?:\bfrom\s*|\b(?:import|require)\s*\(?\s*)['"]((?:\.{1,2}|@)\/[^'"]{1,220})['"]/g;
    for (const m of texts.get(source.rel).matchAll(imports)) {
      const parts = source.rel.split('/');
      const src = parts.lastIndexOf('src');
      const alias = m[1].startsWith('@/');
      if (alias && (src < 0 || m[1].split('/').includes('..'))) continue;
      const base = alias ? parts.slice(0, src + 1).join('/') + '/' + m[1].slice(2)
        : join(dirname(source.rel), m[1]).split(sep).join('/');
      const stem = base.replace(/\.jsx?$/, '');
      for (const path of [base, ...['.ts', '.tsx', '.js', '.jsx', '.vue', '/index.ts', '/index.js'].map(s => stem + s)]) {
        const dependency = byPath.get(path);
        if (!dependency) continue;
        dependency.related = true;
        break;
      }
    }
  }
  const ordered = [...ranked].sort((a, b) => b.match - a.match
    || Number(!!b.related) - Number(!!a.related) || b.score - a.score);
  const matched = ordered.filter((item) => item.match > 0).length;
  const parts = [];
  let total = 0;
  for (const item of ordered) {
    if (parts.length >= 24 || total >= MAX_DIGEST_CHARS) break;
    signal?.throwIfAborted();
    // An explicitly imported module may lie beyond the ranked sample.
    const text = texts.get(item.rel) ?? (item.related ? await safeRead(join(absoluteRoot, item.rel), 200_000, signal) : undefined);
    if (!text || text.includes('\0')) continue;
    const excerpt = clip(excerptOf(item.rel, text, 80, keywords), MAX_EXCERPT_CHARS);
    if (excerpt === '') continue;
    const block = `--- ${item.rel} ---\n${excerpt}`;
    if (total + block.length > MAX_DIGEST_CHARS) continue;
    parts.push(block);
    total += block.length;
  }
  const tree = [...new Set([...ordered.map((item) => item.rel), ...rels])].slice(0, 400);
  return { tree: tree.join('\n'), excerpts: parts.join('\n\n'), keywords, matched };
}

/** Excerpts of the files the graph associates with one node (fenced to the root). */
async function buildNodeDigest(root, files, signal) {
  const absoluteRoot = resolve(root);
  const realRoot = await realRootOf(absoluteRoot);
  const parts = [];
  let total = 0;
  const list = Array.isArray(files) ? [...new Set(files)].slice(0, 10) : [];
  for (const rel of list) {
    signal?.throwIfAborted();
    if (typeof rel !== 'string' || !rel || isAbsolute(rel) || rel.split(/[\\/]/).includes('..') || isSecretFile(rel)) continue;
    const requested = relative(absoluteRoot, resolve(absoluteRoot, rel));
    if (isSecretFile(requested) || !TEXT_EXT.has(extname(requested).toLowerCase())) continue;
    const real = await resolveProjectFile(absoluteRoot, realRoot, rel);
    if (real === undefined) continue;
    const actual = relative(realRoot, real);
    if (isSecretFile(actual) || !TEXT_EXT.has(extname(actual).toLowerCase())) continue;
    const text = await safeRead(real, 200_000, signal);
    if (!text || text.includes('\0')) continue;
    const excerpt = excerptOf(actual, text, 160);
    if (excerpt === '') continue;
    const block = `--- ${rel} ---\n${excerpt}`;
    if (total + block.length > MAX_NODE_DIGEST_CHARS) break;
    parts.push(block);
    total += block.length;
  }
  return parts.join('\n\n');
}

/** Resolve a client-supplied project path to an existing directory, or throw a 400. */
function resolveProjectPath(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (raw === '') throw bizError('requires projectPath');
  const absolute = resolve(raw);
  let stat;
  try {
    stat = statSync(absolute);
  } catch {
    throw bizError(`project directory does not exist: ${absolute}`);
  }
  if (!stat.isDirectory()) throw bizError(`project path is not a directory: ${absolute}`);
  return absolute;
}

function bizError(message, status = 400) {
  const error = new Error(`business-flow: ${message}`);
  error.status = status;
  return error;
}

function requireService(ctx, name) {
  const service = ctx.get(name);
  if (service === undefined) throw bizError(`service "${name}" is unavailable in this profile`, 503);
  return service;
}

/** Join the text blocks of one assistant message. */
function messageText(message) {
  if (typeof message !== 'object' || message === null) return '';
  const content = Array.isArray(message.content) ? message.content : [];
  return content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n');
}

/**
 * The message carried by a Session event: `assistant/message` nests it under
 * `data.message`, while `user/message` stores the message itself as `data`.
 */
function eventMessage(event) {
  if (typeof event !== 'object' || event === null) return undefined;
  const data = event.data;
  if (typeof data === 'object' && data !== null) {
    if (data.message !== undefined) return data.message;
    if (typeof data.role === 'string') return data;
  }
  return event.message;
}

/** The profile's configured model as agent options, when it is readable. */
function configuredAgentOptions(ctx) {
  try {
    const selection = ctx.get('agentDefaultModel')?.currentSelection?.();
    if (selection
      && typeof selection.provider === 'string' && selection.provider !== ''
      && typeof selection.model === 'string' && selection.model !== '') {
      return { provider: selection.provider, model: selection.model };
    }
  } catch {
    /* unconfigured or unavailable */
  }
  return undefined;
}

/**
 * Put a new analysis Session under the DSH file sandbox's `read-only` mode (the same `sandbox/mode`
 * event `setSandboxMode` appends), so "do not modify files" no longer rests on the prompt alone.
 * Throws rather than run the analysis without it.
 */
function makeSessionReadOnly(handle) {
  const session = handle?.agent?.session;
  if (typeof session?.append !== 'function') {
    throw bizError('cannot make the analysis session read-only; it was not started', 503);
  }
  session.append('sandbox/mode', { mode: 'read-only' });
}

/**
 * Start a new analysis Session for `cwd`. Every analysis gets its own, so earlier analyses of the
 * project neither add to its context nor colour its answer; the prompt refinements of that analysis
 * continue in it.
 *
 * `agents.create` publishes a running agent bound to the project directory
 * without touching UI navigation (unlike `uiWorkspace.connectWorkspace`, which
 * selects the Session and would pull the user out of this panel).
 */
async function createAnalysisSession(ctx, liveSessions, cwd) {
  const agents = requireService(ctx, 'agents');
  const sessionId = randomUUID();
  const handle = await agents.create({
    sessionId,
    meta: { cwd },
    agentOptions: configuredAgentOptions(ctx),
  });
  try {
    makeSessionReadOnly(handle);
  } catch (error) {
    await handle?.dispose?.();
    throw error;
  }
  const entry = { sessionId: handle?.agent?.id ?? sessionId, handle, cwd, inFlight: 0, failed: false };
  liveSessions.set(entry.sessionId, entry);
  for (const candidate of liveSessions.values()) {
    if (liveSessions.size <= MAX_LIVE_SESSIONS) break;
    if (candidate.inFlight === 0 && candidate !== entry) disposeAnalysisSession(liveSessions, candidate);
  }
  return entry;
}

function disposeAnalysisSession(liveSessions, entry) {
  liveSessions.delete(entry.sessionId);
  Promise.resolve()
    .then(() => entry.handle?.dispose?.())
    .catch(() => { /* already gone */ });
}

/** sessionId → tail of the turns queued on that Session by this plugin. */
const sessionTurnTails = new Map();

/**
 * Run `task` after every earlier turn this plugin queued on `sessionId` has settled.
 *
 * Turn results are read off the Session's shared event stream; two overlapping requests on one
 * Session would both follow the first turn and return its answer, so turns are strictly serial.
 */
function withSessionTurn(sessionId, task) {
  const previous = sessionTurnTails.get(sessionId) ?? Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.then(() => {}, () => {});
  sessionTurnTails.set(sessionId, tail);
  tail.then(() => {
    if (sessionTurnTails.get(sessionId) === tail) sessionTurnTails.delete(sessionId);
  });
  return run;
}

/**
 * Who submitted a `user/message`: `prompt.requestId` is persisted on the accepted message as
 * `source.rpcId` ('user-rpc' source). Without it, fall back to the prompt text marker.
 * @returns {'mine' | 'other' | 'unknown'}
 */
function promptOwner(event, requestId, promptMarker) {
  const message = eventMessage(event);
  const rpcId = message?.source?.rpcId;
  if (typeof rpcId === 'string' && rpcId !== '') return rpcId === requestId ? 'mine' : 'other';
  return messageText(message).replace(/\s+/g, ' ').trim() === promptMarker ? 'mine' : 'unknown';
}

/** True when a `user/message` carries a prompt correlation id, i.e. ownership is decidable. */
function hasRpcId(event) {
  const rpcId = eventMessage(event)?.source?.rpcId;
  return typeof rpcId === 'string' && rpcId !== '';
}

/** Reason of a `turn/end` event: `detail` for diagnostics, `failed` when the turn did not finish its work. */
function describeTurnEnd(event) {
  const reason = event.data?.reason ?? event.reason;
  const kind = typeof reason?.kind === 'string' ? reason.kind : 'unknown';
  if (kind !== 'error' && kind !== 'aborted') return { detail: kind, failed: kind !== 'completed' };
  const failure = reason?.error ?? reason?.reason;
  return { detail: `${kind}: ${failure?.message ?? failure?.kind ?? 'unknown'}`, failed: true };
}

/**
 * Run one turn of the configured agent in `cwd` and return the last assistant text.
 *
 * The configured provider (e.g. an ACP adapter) only answers inside a real
 * Session step, so the analysis runs as a genuine Session turn: the agent is
 * created (or reused) for the project, `prompt` submits the request, and
 * `follow` streams events until `turn/end`.
 */
async function runAgentTurn(ctx, liveSessions, entry, promptText, signal) {
  const controller = requireService(ctx, 'sessionController');
  entry.inFlight += 1;
  // Most recently used last: eviction walks the map from the oldest.
  liveSessions.delete(entry.sessionId);
  liveSessions.set(entry.sessionId, entry);
  try {
    return await withSessionTurn(entry.sessionId, () => runSessionTurn(controller, entry.sessionId, promptText, signal));
  } catch (error) {
    entry.failed = true;
    throw error;
  } finally {
    entry.inFlight -= 1;
    // A failed turn may still be running, so stop it, but not under a turn queued behind it.
    if (entry.failed && entry.inFlight === 0) disposeAnalysisSession(liveSessions, entry);
  }
}

/** One serialized prompt → `turn/end` round on `sessionId` (see `withSessionTurn`). */
async function runSessionTurn(controller, sessionId, promptText, signal) {
  if (signal?.aborted) throw bizError('analysis timed out or was cancelled', 504);
  // The timeout starts once this turn owns the Session, not while it waits behind another.
  const timeout = AbortSignal.timeout(ANALYSIS_TIMEOUT_MS);
  const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
  const requestId = randomUUID();

  let answer = '';
  let turnEnded = false;
  let turnDetail = '';
  let turnFailed = false;
  let sawMessage = false;
  const seenTypes = new Map();
  const followError = { value: undefined };

  // A reused analysis agent can replay earlier turns in the first snapshot. Only its own correlated
  // prompt can start this call's turn in the snapshot. Live events use the watermark as a fallback.
  const promptMarker = promptText.replace(/\s+/g, ' ').trim();
  let baselineSeq = -1;
  let armed = false;
  // This call's own user/message has been seen; once true, only events of that turn are taken.
  let ownSeen = false;
  // Some user/message carried a correlation id, so a turn/end before our own message is foreign.
  let rpcVisible = false;
  const resetTurn = () => {
    answer = '';
    sawMessage = false;
    turnDetail = '';
  };

  const follow = controller.follow(
    { address: { kind: 'session', sessionId } },
    combined,
  );
  const collect = (async () => {
    try {
      const take = (event) => {
        if (event === undefined || event === null) return;
        if (typeof event.type === 'string') seenTypes.set(event.type, (seenTypes.get(event.type) ?? 0) + 1);
        if (event.type === 'user/message' && !ownSeen) {
          if (hasRpcId(event)) rpcVisible = true;
          const owner = promptOwner(event, requestId, promptMarker);
          if (owner === 'mine') {
            // Our turn starts here: drop anything taken from a turn that was still running before it.
            ownSeen = true;
            armed = true;
            resetTurn();
            return;
          }
          if (owner === 'other') {
            // Another prompt's turn (e.g. a cancelled earlier request still finishing): skip it.
            armed = false;
            resetTurn();
            return;
          }
        }
        if (!armed) {
          const seq = typeof event.seq === 'number' ? event.seq : undefined;
          if (seq === undefined || baselineSeq < 0 || seq <= baselineSeq) return;
          armed = true;
        }
        if (event.type === 'assistant/message') {
          const text = messageText(eventMessage(event));
          if (text.trim() !== '') {
            sawMessage = true;
            answer = text;
          }
        } else if (event.type === 'turn/end') {
          if (rpcVisible && !ownSeen) {
            // A turn that started before ours ended; keep following for our own turn.
            armed = false;
            resetTurn();
            return;
          }
          turnEnded = true;
          ({ detail: turnDetail, failed: turnFailed } = describeTurnEnd(event));
        }
      };
      for await (const frame of follow) {
        if (frame === undefined || frame === null) continue;
        if (frame.type === 'snapshot' && Array.isArray(frame.records)) {
          for (const record of frame.records) {
            const event = record?.event;
            const isUser = event?.type === 'user/message';
            if (isUser && hasRpcId(event)) rpcVisible = true;
            const seq = event?.seq;
            if (typeof seq === 'number' && seq > baselineSeq) baselineSeq = seq;
            // Text can only correlate live events because an older turn may contain the same full prompt.
            if (ownSeen || (isUser && eventMessage(event)?.source?.rpcId === requestId)) take(event);
            if (turnEnded) return;
          }
          continue;
        }
        if (frame.type === 'event') take(frame.event);
        if (turnEnded) return;
      }
    } catch (error) {
      followError.value = error;
    }
  })();

  try {
    await controller.prompt({
      requestId,
      sessionId,
      mode: 'queue',
      content: [{ type: 'text', text: promptText }],
    }, combined);
    await collect;
  } catch (error) {
    if (combined.aborted) throw bizError('analysis timed out or was cancelled', 504);
    throw error;
  } finally {
    // The session is left in the workspace for transparency; detach the follower.
    try {
      await follow.return?.();
    } catch {
      /* follower already ended */
    }
  }

  if (!turnEnded) {
    if (combined.aborted) throw bizError('analysis timed out or was cancelled', 504);
    if (followError.value !== undefined) {
      throw bizError(`session follow failed: ${followError.value?.message ?? String(followError.value)}`, 502);
    }
    const seen = [...seenTypes.entries()].map(([type, count]) => `${type}×${count}`).join(', ') || 'none';
    throw bizError(`agent turn did not finish (no turn/end; events: ${seen}) — retry`, 502);
  }
  if (!sawMessage) {
    const seen = [...seenTypes.entries()].map(([type, count]) => `${type}×${count}`).join(', ') || 'none';
    throw bizError(
      `agent produced no assistant message (turn: ${turnDetail === '' ? 'no turn/end' : turnDetail}; events: ${seen}) — retry the analysis`,
      502,
    );
  }
  // The last message of a failed turn is mid-work text ("let me check…"), not the answer.
  if (turnFailed) throw bizError(`agent turn did not finish (${turnDetail}) — retry`, 502);
  return { answer, sessionId };
}

/** Every balanced top-level {...} JSON object found in model output. */
function extractJsonObjects(text) {
  const found = [];
  let from = 0;
  while (from < text.length) {
    const start = text.indexOf('{', from);
    if (start === -1) break;
    let depth = 0;
    let inString = false;
    let escape = false;
    let end = -1;
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (inString) {
        if (escape) escape = false;
        else if (c === '\\') escape = true;
        else if (c === '"') inString = false;
        continue;
      }
      if (c === '"') inString = true;
      else if (c === '{') depth += 1;
      else if (c === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    let parsed;
    let isJson = false;
    if (end !== -1) {
      try {
        parsed = JSON.parse(text.slice(start, end + 1));
        isJson = true;
      } catch {
        /* prose in braces; the real object may sit inside it */
      }
    }
    if (isJson) {
      found.push(parsed);
      from = end + 1;
    } else {
      // A stray `{` in the model's prose must not hide the JSON after it.
      from = start + 1;
    }
  }
  return found;
}

/** An explicit negative answer takes precedence over any alternative graph. */
function pickGraphObject(text) {
  const objects = extractJsonObjects(text);
  if (objects.length === 0) return undefined;
  return objects.find(value => value?.status === 'not_found')
    ?? objects.find(value => Array.isArray(value?.nodes))
    ?? objects[0];
}

/** Whether a parsed value carries at least one node object. */
function usableGraph(value) {
  if (typeof value !== 'object' || value === null) return false;
  const nodes = Array.isArray(value.nodes) ? value.nodes : [];
  return nodes.some(node => field(node?.name) !== '');
}

function clip(text, max) {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n…(truncated ${text.length - max} chars)`;
}

/**
 * Tables one node reads or writes, as the model listed them: `{ name, access, note }`.
 * Names are kept as written in the code (schema-qualified names included); quoting
 * characters are stripped, duplicates merged (read + write → readwrite).
 */
function normalizeTables(value) {
  if (!Array.isArray(value)) return [];
  const byName = new Map();
  for (const raw of value) {
    const item = typeof raw === 'string' ? { name: raw } : raw;
    if (typeof item !== 'object' || item === null || typeof item.name !== 'string') continue;
    const name = item.name.replace(/[`"'[\]]/g, '').trim().slice(0, 80);
    if (name === '' || /\s/.test(name)) continue;
    const accessKey = typeof item.access === 'string' ? item.access.trim().toLowerCase() : '';
    const access = TABLE_ACCESS.get(accessKey) ?? '';
    const note = typeof item.note === 'string' ? item.note.trim().slice(0, 120) : '';
    const key = name.toLowerCase();
    const existing = byName.get(key);
    if (existing === undefined) {
      byName.set(key, { name, access, note });
      continue;
    }
    if (existing.access !== access && access !== '') {
      existing.access = existing.access === '' ? access : 'readwrite';
    }
    if (existing.note === '' && note !== '') existing.note = note;
  }
  return [...byName.values()].slice(0, MAX_TABLES_PER_NODE);
}

/** Index statements once per file. An identifier in a component, comment or
 * another node's file cannot establish that this node accessed a table. */
function tableOperations(text) {
  const hits = new Map();
  const code = text.replace(/\/\*[\s\S]*?\*\/|(?:^|[ \t])(?:\/\/|--|#)[^\n]*/gm,
    part => part.replace(/[^\n]/g, ' ')).replace(/[\x60"[\]]/g, '');
  const add = (name, operation, offset) => {
    const key = name.toLowerCase();
    if (!hits.has(key)) hits.set(key, {});
    const item = hits.get(key);
    if (!item[operation]) item[operation] = offset;
  };
  const sql = /\b(delete\s+from|insert\s+(?:ignore\s+)?into|replace\s+into|merge\s+into|update|from|join)\s+([\p{L}_$][\p{L}\p{N}_$.]*)/giu;
  for (const m of code.matchAll(sql)) {
    const verb = m[1].toLowerCase();
    // Skip ES import/export clauses and prose containing "from".
    if (verb === 'from') {
      const before = code.slice(Math.max(0, m.index - 2048), m.index).split(';').pop();
      if (!/\bselect\b/i.test(before)) continue;
    }
    add(m[2], /^(from|join)$/.test(verb) ? 'read' : 'write', m.index + 1);
  }
  const models = /\b([\p{L}_$][\p{L}\p{N}_$]*)\.(find(?:Many|Unique|First|One|All|ByPk)?|count|aggregate|create(?:Many)?|save|upsert|insert|update(?:Many)?|delete(?:Many)?|destroy)\s*\(/giu;
  for (const m of code.matchAll(models)) {
    add(m[1], /^(find|count|aggregate)/i.test(m[2]) ? 'read' : 'write', m.index + 1);
  }
  const builders = /\.(from|join|insert|insertInto|update|deleteFrom|delete)\(\s*'?([\p{L}_$][\p{L}\p{N}_$.]*)'?\s*\)/giu;
  for (const m of code.matchAll(builders)) add(m[2], /^(from|join)$/i.test(m[1]) ? 'read' : 'write', m.index + 1);
  const breaks = [];
  for (const m of code.matchAll(/\n/g)) breaks.push(m.index);
  for (const item of hits.values()) {
    for (const key of Object.keys(item)) {
      let low = 0, high = breaks.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (breaks[mid] < item[key] - 1) low = mid + 1;
        else high = mid;
      }
      item[key] = low + 1;
    }
  }
  return hits;
}

// One per analysis. Share text across both checks, keeping their independent
// limits so many table lookups cannot starve symbol verification.
async function evidenceReader(root, signal) {
  const realRoot = await realRootOf(root);
  const cache = new Map();
  return async rel => {
    signal?.throwIfAborted();
    if (cache.has(rel)) return cache.get(rel);
    const file = !isSecretFile(rel) && await resolveProjectFile(root, realRoot, rel);
    const text = file && !isSecretFile(relative(realRoot, file))
      ? await safeRead(file, TABLE_EVIDENCE_FILE_BYTES, signal) : undefined;
    cache.set(rel, text);
    return text;
  };
}

async function attachTableEvidence(graph, read, signal) {
  const cache = new Map();
  const operations = async rel => {
    if (cache.has(rel)) return cache.get(rel);
    if (cache.size >= TABLE_EVIDENCE_FILE_LIMIT || isSecretFile(rel)) return undefined;
    const text = await read(rel);
    const index = text === undefined ? undefined : tableOperations(text);
    cache.set(rel, index);
    return index;
  };
  for (const node of graph.nodes) {
    if (!node.tables.length) continue;
    const paths = new Set(node.files);
    if (node.evidence) paths.add(node.evidence.file);
    const indexes = new Map();
    const qualified = new Map();
    for (const file of paths) {
      signal?.throwIfAborted();
      const index = await operations(file);
      indexes.set(file, index);
      // A short name cannot combine operations from two different schemas.
      for (const name of index?.keys() ?? []) {
        if (!name.includes('.')) continue;
        const short = name.slice(name.lastIndexOf('.') + 1);
        if (!qualified.has(short)) qualified.set(short, name);
        else if (qualified.get(short) !== name) qualified.set(short, null);
      }
    }
    for (const table of node.tables) {
      signal?.throwIfAborted();
      const hits = {};
      const name = table.name.toLowerCase();
      let unchecked = !paths.size;
      for (const [file, index] of indexes) {
        if (!index) { unchecked = true; continue; }
        const match = index.get(name) ?? index.get(qualified.get(name));
        if (match?.read) hits.read ??= { file, line: match.read };
        if (match?.write) hits.write ??= { file, line: match.write };
        if (hits.read && hits.write) break;
      }
      const hit = hits[table.access] ?? hits.read ?? hits.write;
      table.foundIn = hit?.file ?? null;
      if (hit) {
        table.evidence = hit;
        table.operations = hits;
        table.operation = hits.read && hits.write ? 'readwrite' : hits.read ? 'read' : 'write';
        if (table.access && table.operation !== 'readwrite' && table.access !== table.operation) {
          if (unchecked) table.accessUnchecked = true;
          else table.accessMismatch = true;
        }
      } else if (unchecked) table.unchecked = true;
      await yieldToEventLoop();
    }
  }
  return graph;
}

function field(value, limit = 100) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

// A source hit proves only that the named symbol occurs on this line. Never trust a model's "verified" flag.
function reference(raw) {
  const file = field(raw?.file, 400);
  const symbol = field(raw?.symbol);
  if (!file || !symbol || !Number.isSafeInteger(raw.line) || raw.line < 1) return null;
  if (isSecretFile(file) || file.startsWith('/') || file.includes('\\') || file.split('/').includes('..')) return null;
  return { file, symbol, line: raw.line };
}

async function checkReferences(graph, read, signal) {
  const cache = new Map();
  for (const item of [...graph.nodes, ...graph.edges]) {
    signal?.throwIfAborted();
    const ref = item.evidence;
    item.confidence = 'unchecked';
    if (!ref) continue;
    if (!cache.has(ref.file) && cache.size < TABLE_EVIDENCE_FILE_LIMIT) {
      const text = await read(ref.file);
      cache.set(ref.file, text?.split('\n'));
    }
    const lines = cache.get(ref.file);
    if (!lines) continue;
    const line = lines[ref.line - 1];
    // A standalone identifier must not be just a substring of a different identifier.
    const identifier = /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(ref.symbol);
    const matched = identifier
      ? new RegExp('(?<![\\p{L}\\p{N}_$])' + ref.symbol.replaceAll('$', '\\$') + '(?![\\p{L}\\p{N}_$])', 'u').test(line ?? '')
      : line?.includes(ref.symbol);
    item.confidence = matched ? 'located' : 'inferred';
  }
  return graph;
}

function attachGraphChecks(graph) {
  const warnings = [];
  const nodes = graph.nodes ?? [];
  const edges = graph.edges ?? [];
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const incomingFlow = new Map(nodes.map((node) => [node.id, 0]));
  const outgoing = new Map(nodes.map((node) => [node.id, []]));
  const validEdges = [];
  for (const edge of edges) {
    if (!nodeById.has(edge.from) || !nodeById.has(edge.to)) continue;
    validEdges.push(edge);
    outgoing.get(edge.from).push(edge);
    if (edge.kind === 'flow') {
      incomingFlow.set(edge.to, (incomingFlow.get(edge.to) ?? 0) + 1);
    }
  }
  const entryNodes = nodes.filter((node) => node.kind === 'entry');
  if (entryNodes.length === 0) warnings.push({ code: 'entry_missing', count: 1 });
  const mainKind = kind => kind === 'entry' || kind === 'process' || kind === 'decision' || kind === 'end';
  const auxiliaryKind = kind => kind === 'data' || kind === 'permission' || kind === 'external';
  const starts = entryNodes.length > 0 ? entryNodes
    : nodes.filter((node) => mainKind(node.kind) && (incomingFlow.get(node.id) ?? 0) === 0);
  const reachable = new Set();
  const queue = starts.map((node) => node.id);
  while (queue.length > 0) {
    const id = queue.shift();
    if (reachable.has(id)) continue;
    reachable.add(id);
    for (const edge of outgoing.get(id) ?? []) if (edge.kind === 'flow') queue.push(edge.to);
  }
  // Auth/data edges often point from the resource towards the process using it. They make an
  // auxiliary node reachable in either direction, but they must never promote another backbone
  // node: otherwise an isolated process could become reachable merely by touching a data table.
  let grew = true;
  while (grew) {
    grew = false;
    for (const edge of validEdges) {
      if (edge.kind === 'flow') continue;
      for (const [id, other] of [[edge.from, edge.to], [edge.to, edge.from]]) {
        const node = nodeById.get(id);
        if (!node || !auxiliaryKind(node.kind) || reachable.has(id) || !reachable.has(other)) continue;
        reachable.add(id);
        grew = true;
      }
    }
  }
  const unreachable = nodes.filter((node) => !reachable.has(node.id));
  for (const node of unreachable) node.reachable = false;
  if (unreachable.length > 0) {
    warnings.push({ code: 'unreachable_nodes', count: unreachable.length, nodes: unreachable.slice(0, 8).map((node) => node.name) });
  }
  const incompleteDecisions = [];
  const unlabeledExits = [];
  for (const node of nodes.filter((item) => item.kind === 'decision')) {
    const exits = (outgoing.get(node.id) ?? []).filter((edge) => edge.kind === 'flow');
    if (exits.length < 2) incompleteDecisions.push(node);
    const missing = exits.filter((edge) => !edge.condition);
    if (missing.length > 0) unlabeledExits.push({ node, count: missing.length });
    node.exitCount = exits.length;
    node.exitsIncomplete = exits.length < 2 || missing.length > 0;
  }
  if (incompleteDecisions.length > 0) {
    warnings.push({ code: 'decision_exits_missing', count: incompleteDecisions.length, nodes: incompleteDecisions.slice(0, 8).map((node) => node.name) });
  }
  if (unlabeledExits.length > 0) {
    warnings.push({ code: 'decision_conditions_missing', count: unlabeledExits.reduce((sum, item) => sum + item.count, 0), nodes: unlabeledExits.slice(0, 8).map((item) => item.node.name) });
  }
  if (!nodes.some((node) => node.kind === 'end')) warnings.push({ code: 'end_missing', count: 1 });
  const inferred = (graph.invalidReferences ?? 0) + [...nodes, ...edges].filter((item) => item.evidence && item.confidence === 'inferred').length;
  const unchecked = [...nodes, ...edges].filter((item) => item.evidence && item.confidence === 'unchecked').length;
  if (inferred > 0) warnings.push({ code: 'invalid_references', count: inferred });
  if (unchecked > 0) warnings.push({ code: 'unchecked_references', count: unchecked });
  const unverifiedTables = nodes.reduce((sum, node) => sum + (node.tables ?? []).filter((table) => table.foundIn === null || table.unchecked || table.accessMismatch || table.accessUnchecked).length, 0);
  if (unverifiedTables > 0) warnings.push({ code: 'table_evidence_insufficient', count: unverifiedTables });
  graph.warnings = warnings;
  return graph;
}

function normalizeGraph(value, rootPath) {
  if (typeof value !== 'object' || value === null) throw bizError('model did not return a graph object', 502);
  const nodes = [];
  const ids = new Set();
  const rawNodes = Array.isArray(value.nodes) ? value.nodes : [];
  for (const raw of rawNodes) {
    if (!field(raw?.name) && !field(raw?.id)) continue;
    const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : `n${nodes.length + 1}`;
    if (ids.has(id)) continue;
    ids.add(id);
    nodes.push({
      id,
      name: typeof raw.name === 'string' && raw.name !== '' ? raw.name : id,
      kind: NODE_KINDS.has(raw.kind) ? raw.kind : 'process',
      summary: typeof raw.summary === 'string' ? raw.summary : '',
      files: Array.isArray(raw.files) ? raw.files.filter((f) => typeof f === 'string').slice(0, 12) : [],
      tables: normalizeTables(raw.tables),
      actor: field(raw.actor), before: field(raw.before), after: field(raw.after),
      evidence: reference(raw.evidence),
    });
  }
  const edges = [];
  const rawEdges = Array.isArray(value.edges) ? value.edges : [];
  for (const raw of rawEdges) {
    if (typeof raw !== 'object' || raw === null) continue;
    if (!ids.has(raw.from) || !ids.has(raw.to) || (raw.from === raw.to && !field(raw.condition) && !field(raw.label))) continue;
    edges.push({
      from: raw.from,
      to: raw.to,
      label: [...new Set([field(raw.condition), field(raw.label)].filter(Boolean))].join(' · '),
      condition: field(raw.condition), state: field(raw.state), evidence: reference(raw.evidence),
      kind: EDGE_KINDS.has(raw.kind) ? raw.kind : 'flow',
    });
  }
  if (nodes.length === 0) throw bizError('model returned an empty graph', 502);
  const keptNodes = nodes.slice(0, 40);
  const keptIds = new Set(keptNodes.map((node) => node.id));
  return {
    business: typeof value.business === 'string' && value.business !== '' ? value.business : '',
    rootPath,
    truncated: nodes.length > 40 || edges.length > 80,
    invalidReferences: rawEdges.length - edges.length
      + [...rawNodes, ...rawEdges].filter(raw => raw?.evidence && !reference(raw.evidence)).length,
    nodes: keptNodes,
    edges: edges.filter((edge) => keptIds.has(edge.from) && keptIds.has(edge.to)).slice(0, 80),
  };
}

const ANALYZE_PROMPT = (business, digest) => [
  `请分析当前项目（你的工作目录就是项目根目录）中以下业务的「数据业务流程」：${business}`,
  '',
  '服务端已预扫描并摘录了项目文件，通常足以直接给出结论；只有摘录明显不足时才用工具补充，最多 3 次只读工具调用。',
  '不要修改任何文件，不要安装依赖或运行命令，不要创建子代理、团队或任务。',
  '',
  '项目文件索引（节选）：',
  digest.tree === '' ? '(空)' : digest.tree,
  '',
  '关键文件摘录：',
  digest.source === 'module' ? '（按业务名唯一匹配模块地图，所列文件已核对内容指纹。请用当前源码验证业务步骤。）'
    : digest.source === 'focus' ? '（仅列出选中节点指定的代码位置。）'
    : digest.matched > 0
    ? `（按业务关键词 ${digest.keywords.join('、')} 排序，${digest.matched} 个文件命中，摘录围绕命中的代码行，… 表示省略）`
    : '（项目文件未命中业务关键词，以下只是通用入口文件；请先用工具搜索定位相关代码）',
  digest.excerpts === '' ? '(无可用摘录，请自行用工具少量查看)' : digest.excerpts,
  '',
  FLOW_FORMAT,
].join('\n');

const FLOW_FORMAT = [
  '严格限定指定业务。没有找到实现时只输出 {"status":"not_found","nodes":[],"edges":[]}。禁止换成相近业务、凑节点或编造代码。',
  '仅返回 JSON。业务动作优先于技术模块。按实际代码展示入口、判断、分支条件、状态流转、角色、驳回/异常/重试及结束。无法确定的字段留空。',
  '每个节点和判断分支尽量带 evidence，file 是项目相对路径，line 是从 1 开始的原文件行号（摘录行号在 | 前），symbol 是该行真实函数名、字段或条件片段，不含敏感值。',
  '{"business":"业务名","nodes":[{"id":"n1","name":"业务动作","kind":"entry|process|decision|end|data|permission|external","actor":"操作角色","before":"前置状态","after":"完成状态","summary":"说明","files":["相对路径"],"tables":[{"name":"原始表名","access":"read|write|readwrite"}],"evidence":{"file":"相对路径","line":1,"symbol":"标识符"}}],',
  '"edges":[{"from":"n1","to":"n2","kind":"flow|data|auth","label":"动作","condition":"分支条件","state":"目标状态","evidence":{"file":"相对路径","line":1,"symbol":"标识符"}}]}',
  '业务顺序和回退用 flow。每条判断出口都写具体条件。数据、权限和外部系统的关联用 data/auth，方向从使用它们的主干节点指向辅助节点。只列该节点直接读写且源码可查的表，否则 tables 为空数组。主图最多 40 节点、80 条边。',
].join('\n');

const TABLE_ACCESS_LABEL = { read: '读', write: '写', readwrite: '读写' };

/** `节点涉及的表：orders(读写), order_item(写)` for the draft prompt, or '' when none are known. */
function tablesLine(tables) {
  const list = normalizeTables(tables);
  if (list.length === 0) return '';
  const items = list.map((table) => {
    const access = TABLE_ACCESS_LABEL[table.access];
    return access === undefined ? table.name : `${table.name}(${access})`;
  });
  return `节点涉及的表：${items.join(', ')}`;
}

const DRAFT_PROMPT = ({ business, node, neighbors, requirement, filesDigest }) => [
  '你是一名资深工程师。当前项目（你的工作目录即项目根目录）的数据业务流程中有一个节点，需要把用户的粗略需求改写成一段可直接执行的精准实现 prompt。',
  '',
  `业务流程：${business === '' ? '(未命名)' : business}`,
  `选中节点：${node.name} [${typeof node.kind === 'string' ? node.kind : 'process'}]`,
  typeof node.summary === 'string' && node.summary !== '' ? `节点说明：${node.summary}` : '',
  neighbors === '' ? '' : `业务相邻关系：\n${neighbors}`,
  [node.actor, node.before, node.after].filter(Boolean).join(' → '),
  tablesLine(node.tables),
  '',
  '服务端已摘录节点关联文件，通常可直接据此输出；确需确认细节时最多 2 次只读工具调用。',
  '不要修改任何文件，不要创建子代理、团队或任务。',
  filesDigest === '' ? '' : `关联文件摘录：\n${filesDigest}`,
  '',
  `用户需求：${requirement}`,
  '',
  '然后输出且仅输出最终 prompt 文本本身（markdown，不要解释、不要前后缀），要求：',
  '- 一句话重述目标；',
  '- 点名需要改动的具体文件/符号及原因；',
  '- 描述期望行为，包含数据与权限影响；',
  '- 列出验收标准；',
  '- 全文不超过 400 字。',
].filter((part) => part !== '').join('\n');

// A map is a hint for choosing files, never a substitute for current evidence.
// Do not expose a saved instruction, model summary, or paths from an unverified snapshot.
async function flowDigest(project, business, body, store, signal) {
  const full = async reason => {
    signal?.throwIfAborted();
    return { ...await buildProjectDigest(project, business, signal), source: 'project', reason };
  };
  if (body.focus?.name) {
    const excerpts = await buildNodeDigest(project, body.focus.files, signal);
    if (excerpts) return { source: 'focus', tree: '', excerpts };
    return full('missing_focus');
  }
  const root = await realRootOf(project);
  let map;
  try {
    let id = body.mapId;
    if (!id) {
      const { maps } = await store.listMaps(root);
      const saved = maps.filter(m => m.version && !m.corrupt && !m.needsUpgrade);
      if (saved.length !== 1) return full('no_unique_map');
      id = saved[0].mapId;
    }
    map = await store.readSnapshot(root, id);
    if (!map || map.mapId !== id || map.realRoot !== root || map.rulesVersion !== MODULE_MAP_RULES_VERSION
      || map.baseline?.scanState !== 'complete' || map.evidence.some(item => item.legacyRole)
      || (body.mapId && body.expectedVersion !== map.version)) return full('map_changed');
  } catch (error) {
    signal?.throwIfAborted();
    return full(error.code === 'corrupt_snapshot' ? 'corrupt_map' : 'unavailable_map');
  }
  const key = s => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  const query = key(business);
  const hits = map.nodes.filter(n => n.kind !== 'api_summary' && key(n.name) === query);
  if (hits.length !== 1 || query.length < 2) return full('no_unique_node');
  const scanner = createModuleMapScanner();
  const candidates = shortlist(scanner.nodeEvidence(map, hits[0].id));
  const keywords = businessKeywords(business);
  const parts = [], files = [];
  const pending = new Set((map.coverage?.uncovered ?? []).map(item => item.path));
  let total = 0;
  for (const { file, symbol } of candidates) {
    signal?.throwIfAborted();
    if (pending.has(file)) return full('stale_evidence');
    if (isSecretFile(file) || !TEXT_EXT.has(extname(file).toLowerCase())) continue;
    const actual = await resolveProjectFile(root, root, file);
    if (!actual || actual !== resolve(root, file)) return full('stale_evidence');
    let capture;
    try {
      capture = await hashFileCapture(actual, 200_000, undefined, signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (!error?.code) throw error;
      return full('stale_evidence');
    }
    const text = capture.sample;
    if (!text || text.includes('\0') || capture.sha256 !== map.baseline.files[file]?.sha256) return full('stale_evidence');
    const excerpt = clip(excerptOf(file, text, 80, symbol ? [symbol.toLowerCase(), ...keywords] : keywords), MAX_EXCERPT_CHARS);
    const block = `--- ${file} ---\n${excerpt}`;
    if (!excerpt || total + block.length > MAX_DIGEST_CHARS) continue;
    parts.push(block);
    files.push(file);
    total += block.length + 2;
  }
  if (!parts.length || parts.length < Math.min(2, candidates.length)) return full('insufficient_evidence');
  return { source: 'module', excerpts: parts.join('\n\n'), tree: files.join('\n') };
}

async function handleAnalyze(ctx, liveSessions, body, signal, moduleStore) {
  const business = typeof body.business === 'string' ? body.business.trim() : '';
  if (business === '') throw bizError('analyze requires a business description');
  const projectPath = resolveProjectPath(body.projectPath);

  let digest;
  try {
    digest = await flowDigest(projectPath, business, body, moduleStore, signal);
  } catch (error) {
    signal?.throwIfAborted();
    throw bizError(`cannot read project directory: ${error?.message ?? String(error)}`);
  }
  if (body.focus?.name) {
    digest.excerpts = '仅展开该节点内部步骤和分支：' + field(body.focus.name)
      + '\n' + digest.excerpts;
  }
  signal?.throwIfAborted();
  const retrieval = { source: digest.source, reason: digest.reason };
  const entry = await createAnalysisSession(ctx, liveSessions, projectPath);
  let { answer } = await runAgentTurn(ctx, liveSessions, entry, ANALYZE_PROMPT(business, digest), signal);
  let parsed = pickGraphObject(answer);
  const absent = data => data?.status === 'not_found' || (Array.isArray(data?.nodes) && data.nodes.length === 0);
  if (!absent(parsed) && !usableGraph(parsed)) {
    const retry = await runAgentTurn(ctx, liveSessions, entry, '上一条格式无效，请修正。\n' + FLOW_FORMAT, signal);
    parsed = pickGraphObject(retry.answer);
  }
  if (absent(parsed)) {
    disposeAnalysisSession(liveSessions, entry);
    return { status: 'not_found', graph: null, retrieval };
  }
  if (!usableGraph(parsed)) {
    disposeAnalysisSession(liveSessions, entry);
    throw bizError('agent returned no usable graph', 502);
  }
  const read = await evidenceReader(projectPath, signal);
  const graph = await attachTableEvidence(normalizeGraph(parsed, projectPath), read, signal);
  await checkReferences(graph, read, signal);
  attachGraphChecks(graph);
  return { graph, sessionId: entry.sessionId, retrieval };
}

async function handleDraft(ctx, liveSessions, body, signal) {
  const projectPath = resolveProjectPath(body.projectPath);
  const node = typeof body.node === 'object' && body.node !== null ? body.node : undefined;
  const requirement = typeof body.requirement === 'string' ? body.requirement.trim() : '';
  if (node === undefined || typeof node.name !== 'string') throw bizError('draft requires a selected node');
  if (requirement === '') throw bizError('draft requires a requirement');

  const business = typeof body.business === 'string' ? body.business : '';
  let neighbors = '';
  const graph = typeof body.graph === 'object' && body.graph !== null ? body.graph : undefined;
  if (graph !== undefined && Array.isArray(graph.edges) && Array.isArray(graph.nodes)) {
    const byId = new Map(graph.nodes.map((n) => [n?.id, n]));
    const related = [];
    for (const edge of graph.edges) {
      if (edge?.from === node.id) related.push(`→ ${byId.get(edge.to)?.name ?? edge.to} (${edge.kind}${edge.label ? `: ${edge.label}` : ''})`);
      if (edge?.to === node.id) related.push(`← ${byId.get(edge.from)?.name ?? edge.from} (${edge.kind}${edge.label ? `: ${edge.label}` : ''})`);
    }
    if (related.length > 0) neighbors = related.slice(0, 12).join('\n');
  }

  const filesDigest = await buildNodeDigest(projectPath, node.files, signal);
  signal?.throwIfAborted();
  // Only a Session this plugin started for this project, so it is known to be read-only.
  const known = liveSessions.get(body.sessionId);
  const entry = known?.cwd === projectPath && !known.failed
    ? known
    : await createAnalysisSession(ctx, liveSessions, projectPath);
  const { answer } = await runAgentTurn(
    ctx, liveSessions, entry, DRAFT_PROMPT({ business, node, neighbors, requirement, filesDigest }), signal,
  );
  const trimmed = answer.trim();
  if (trimmed === '') throw bizError('agent returned an empty prompt — retry', 502);
  return { prompt: clip(trimmed, 12000), sessionId: entry.sessionId };
}

// Project menus, history and the directory picker must agree on the same root.
// Keep the original record on disk when presenting legacy symlink aliases.
async function historyView(entries, roots = new Map()) {
  for (const { projectPath } of entries) {
    if (!isAbsolute(projectPath) || roots.has(projectPath)) continue;
    const info = await existingRealDirectory(projectPath);
    roots.set(projectPath, info.exists ? info.path : projectPath);
  }
  return entries.map(entry => {
    const path = roots.get(entry.projectPath);
    return path && path !== entry.projectPath ? { ...entry, projectPath: path } : entry;
  });
}

function handleHistoryGet() {
  return withHistory(async () => {
    const { entries } = await readHistoryState();
    return { entries: await historyView(entries.sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))) };
  });
}

/**
 * Merge entries into the history (by id). Never deletes: an old page that still posts its whole
 * (possibly truncated) list can no longer wipe records — deletions go through /history/delete.
 */
function handleHistoryMerge(body) {
  const entries = Array.isArray(body.entries) ? body.entries.filter(isHistoryEntry) : undefined;
  if (entries === undefined) throw bizError('history save requires an entries array');
  return withHistory(async () => {
    const state = await readHistoryState();
    const byId = new Map(state.entries.map((entry) => [entry.id, entry]));
    for (const entry of entries) {
      const existing = byId.get(entry.id);
      if (existing === undefined || (Number(entry.at) || 0) >= (Number(existing.at) || 0)) byId.set(entry.id, entry);
    }
    return { entries: await historyView(await writeHistoryFile([...byId.values()], state.unreadable)) };
  });
}

/** Insert or replace one entry; `replaceSameRun` also drops older records of the same project + business. */
function handleHistoryUpsert(body) {
  const entry = body.entry;
  if (!isHistoryEntry(entry)) throw bizError('history upsert requires a valid entry');
  return withHistory(async () => {
    const state = await readHistoryState();
    const roots = new Map();
    const [current, ...others] = await historyView(body.replaceSameRun === true ? [entry, ...state.entries] : [entry], roots);
    const rest = state.entries.filter((other, i) => other.id !== entry.id && !(body.replaceSameRun === true
      && others[i].projectPath === current.projectPath && (other.business ?? '') === (entry.business ?? '')));
    const saved = await writeHistoryFile([{ ...current, at: Number(entry.at) || Date.now() }, ...rest], state.unreadable);
    return { entries: await historyView(saved, roots) };
  });
}

/** Delete by ids, by project folder, or everything (`all: true`). */
function handleHistoryDelete(body) {
  const ids = Array.isArray(body.ids) ? new Set(body.ids.filter((id) => typeof id === 'string')) : null;
  const project = typeof body.projectPath === 'string' && body.projectPath !== '' ? body.projectPath : null;
  if (body.all !== true && ids === null && project === null) {
    throw bizError('history delete requires ids, projectPath or all');
  }
  return withHistory(async () => {
    if (body.all === true) return { entries: await writeHistoryFile([], []) };
    const state = await readHistoryState();
    const roots = new Map();
    const [target, ...rows] = project === null ? [] : await historyView([{ projectPath: project }, ...state.entries], roots);
    const kept = state.entries.filter((entry, i) => !(
      (ids !== null && ids.has(entry.id)) || (project !== null && rows[i].projectPath === target.projectPath)));
    return { entries: await historyView(await writeHistoryFile(kept, state.unreadable), roots) };
  });
}

/**
 * How a related file is shown, per platform. Never "run with the default app": a model-listed file in a
 * cloned project could be a .command / .bat that would execute. macOS opens it in the default text
 * editor; Windows and Linux reveal it in the file manager.
 */
export function revealCommand(file, platform = process.platform) {
  if (platform === 'darwin') return { command: '/usr/bin/open', args: ['-t', file] };
  if (platform === 'win32') {
    const root = process.env.SystemRoot || 'C:\\Windows';
    return { command: join(root, 'explorer.exe'), args: [`/select,${file}`] };
  }
  return { command: 'xdg-open', args: [dirname(file)] };
}

/** Open one file of the analysed project (fenced to the project root, must be an existing file). */
async function handleOpenFile(body) {
  const projectPath = resolveProjectPath(body.projectPath);
  const rel = typeof body.file === 'string' ? body.file.trim() : '';
  if (rel === '') throw bizError('open-file requires a file');
  const full = resolve(projectPath, rel);
  if (!insideProject(projectPath, full)) throw bizError('file is outside the project', 403);
  let info;
  try {
    info = await stat(full);
  } catch {
    throw bizError(`file does not exist: ${rel}`, 404);
  }
  if (!info.isFile()) throw bizError(`not a file: ${rel}`);
  // A symlink inside the project must not open a file outside it.
  const [realRoot, realFile] = await Promise.all([realpath(projectPath), realpath(full)]);
  if (!insideProject(realRoot, realFile)) throw bizError('file is outside the project', 403);
  const { command, args } = revealCommand(realFile);
  await new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true });
    child.once('error', (error) => reject(bizError(`cannot open the file: ${error.message}`, 500)));
    child.once('spawn', () => { child.unref(); resolvePromise(); });
  });
  return { opened: rel };
}

function projectDisplayName(path) {
  const parts = String(path || '').split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : String(path || '');
}

async function existingRealDirectory(path) {
  try {
    const real = await realpath(path);
    const info = await stat(real);
    if (!info.isDirectory()) return { exists: false, path, reason: 'not_directory' };
    return { exists: true, path: real, reason: '' };
  } catch {
    return { exists: false, path, reason: 'missing' };
  }
}

/**
 * Metadata-only union of flow history and module-map storage. Graphs, business text, grouping
 * instructions, scan rows and source clues deliberately stay in their owner endpoints; this list
 * carries only the ids/counts needed to reopen those endpoints without a model call.
 */
async function handleProjectsGet(moduleStore) {
  const errors = [];
  const merged = new Map();
  const directoryCache = new Map();
  const checkDirectory = async (path) => {
    if (!directoryCache.has(path)) directoryCache.set(path, await existingRealDirectory(path));
    return directoryCache.get(path);
  };
  const bucketFor = (key, path) => {
    if (!merged.has(key)) {
      merged.set(key, {
        path, name: projectDisplayName(path), exists: false, unavailable: '', latestAt: 0,
        latestFlowId: null, flowCount: 0, mapCount: 0, draftCount: 0, types: [],
        latestFlowAt: 0, latestModuleAt: 0,
      });
    }
    return merged.get(key);
  };
  const finish = (bucket) => {
    bucket.types = [
      ...(bucket.flowCount > 0 ? ['flow'] : []),
      ...(bucket.mapCount > 0 ? ['module'] : []),
      ...(bucket.draftCount > 0 ? ['draft'] : []),
    ];
    return bucket;
  };

  let historyEntries = [];
  try {
    const state = await withHistory(readHistoryState);
    historyEntries = state.entries;
    if (state.unreadable.length) {
      errors.push({ source: 'history', code: 'corrupt_entries', message: `${state.unreadable.length} unreadable history record(s) skipped` });
    }
  } catch (error) {
    errors.push({ source: 'history', code: 'unreadable', message: error.message });
  }
  for (const entry of historyEntries) {
    if (typeof entry.projectPath !== 'string' || entry.projectPath.trim() === '') continue;
    const absolute = resolve(entry.projectPath);
    const info = await checkDirectory(absolute);
    const key = info.exists ? `real:${info.path}` : `missing:${absolute}`;
    const bucket = bucketFor(key, info.exists ? info.path : absolute);
    bucket.exists = bucket.exists || info.exists;
    if (!info.exists && bucket.unavailable === '') bucket.unavailable = info.reason;
    bucket.flowCount++;
    const at = Number(entry.at) || 0;
    if (at >= bucket.latestFlowAt && typeof entry.id === 'string') bucket.latestFlowId = entry.id;
    bucket.latestFlowAt = Math.max(bucket.latestFlowAt, at);
    bucket.latestAt = Math.max(bucket.latestAt, at);
  }

  let stored = { projects: [], corruptCount: 0 };
  try {
    if (typeof moduleStore?.listStoredProjects === 'function') stored = await moduleStore.listStoredProjects();
  } catch (error) {
    errors.push({ source: 'modules', code: 'unreadable', message: error.message });
  }
  if (stored.corruptCount > 0) {
    errors.push({ source: 'modules', code: 'corrupt_entries', message: `${stored.corruptCount} unreadable module map record(s) skipped` });
  }
  for (const row of stored.projects ?? []) {
    if (typeof row.realRoot !== 'string' || row.realRoot === '') continue;
    const info = await checkDirectory(row.realRoot);
    const rootChanged = info.exists && info.path !== row.realRoot;
    const usable = info.exists && !rootChanged;
    const key = usable ? `real:${info.path}` : `missing:${row.realRoot}`;
    const bucket = bucketFor(key, usable ? info.path : row.realRoot);
    bucket.exists = bucket.exists || usable;
    if (!usable && bucket.unavailable === '') bucket.unavailable = rootChanged ? 'root_changed' : info.reason;
    bucket.mapCount += row.mapCount ?? 0;
    bucket.draftCount += row.draftCount ?? 0;
    const at = Date.parse(row.updatedAt || '') || 0;
    bucket.latestModuleAt = Math.max(bucket.latestModuleAt, at);
    bucket.latestAt = Math.max(bucket.latestAt, at);
  }

  const projects = [...merged.values()].map(finish)
    .sort((a, b) => b.latestAt - a.latestAt || a.path.localeCompare(b.path));
  return { projects, errors };
}

function handlePing(ctx) {
  let configured = false;
  let provider = '';
  let model = '';
  try {
    const selection = ctx.get('agentDefaultModel')?.currentSelection?.();
    if (selection && typeof selection.provider === 'string' && typeof selection.model === 'string'
      && selection.provider !== '' && selection.model !== '') {
      configured = true;
      provider = selection.provider;
      model = selection.model;
    }
  } catch {
    /* unconfigured */
  }
  return { configured, provider, model };
}

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

function writeJson(response, status, body) {
  try {
    response.writeHead(status, JSON_HEADERS);
    response.end(JSON.stringify(body));
  } catch {
    /* the browser may have navigated away */
  }
}

async function readJsonBody(request, limit = MAX_BODY_BYTES) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > limit) throw bizError(`request body exceeds ${limit} bytes`, 413);
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') return {};
  try {
    const value = JSON.parse(text);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw bizError('request body must be a JSON object');
    }
    return value;
  } catch (error) {
    if (error && error.status) throw error;
    throw bizError('request body is not valid JSON');
  }
}

export function apply(ctx, options = {}) {
  /** sessionId → live analysis Session, oldest use first. */
  const liveSessions = new Map();
  const moduleMapDeps = options?.moduleMapDeps ?? {};
  const moduleStore = moduleMapDeps.store ?? createModuleMapStore(moduleMapDeps.storeDeps);
  // One route per path: the carrier keys exact routes by path, so methods are
  // dispatched inside the handler instead of registering the path again.
  const ROUTES = [
    ['/ping', ['GET'], async () => handlePing(ctx)],
    ['/projects', ['GET'], async () => handleProjectsGet(moduleStore)],
    ['/resolve-project', ['POST'], async body => ({ projectPath: await realpath(resolveProjectPath(body.projectPath)) })],
    ['/analyze', ['POST'], async (body, signal) => handleAnalyze(ctx, liveSessions, body, signal, moduleStore)],
    ['/draft', ['POST'], async (body, signal) => handleDraft(ctx, liveSessions, body, signal)],
    ['/history', ['GET'], async () => handleHistoryGet()],
    ['/history/save', ['POST'], async (body) => handleHistoryMerge(body), MAX_HISTORY_BODY_BYTES],
    ['/history/upsert', ['POST'], async (body) => handleHistoryUpsert(body)],
    ['/history/delete', ['POST'], async (body) => handleHistoryDelete(body)],
    ['/history/clear', ['POST'], async () => handleHistoryDelete({ all: true })],
    ['/open-file', ['POST'], async (body) => handleOpenFile(body)],
    ...createModuleMapRoutes(ctx, {
      resolveProjectPath,
      realRootOf: realpath,
      openFile: handleOpenFile,
      isSecretFile,
      redactSecrets,
      ...moduleMapDeps,
      store: moduleStore,
    }),
  ];

  ctx.effect(() => {
    const disposers = [];
    for (const [suffix, methods, handler, bodyLimit] of ROUTES) {
      try {
        disposers.push(ctx.webServer.register({
        kind: 'exact',
        path: `${PREFIX}${suffix}`,
        handler: async (request, response) => {
          try {
            if (!isLoopbackRequest(request, { checkReferer: true })) {
              writeJson(response, 403, { ok: false, error: { code: 'forbidden', message: 'forbidden: loopback-only' } });
              return;
            }
            if (!methods.includes(request.method)) {
              writeJson(response, 405, { ok: false, error: { code: 'method', message: `expected ${methods.join(' or ')}` } });
              return;
            }
            const hasBody = request.method !== 'GET' && request.method !== 'DELETE';
            const body = hasBody ? await readJsonBody(request, bodyLimit) : {};
            const controller = new AbortController();
            // 'aborted' on IncomingMessage is deprecated; a response closed before it finished
            // means the browser went away, so stop the (possibly minutes-long) agent turn.
            response.on('close', () => {
              if (!response.writableFinished) controller.abort();
            });
            const payload = await handler(body, controller.signal, request.method);
            writeJson(response, 200, { ok: true, ...payload });
          } catch (error) {
            const status = error && error.status ? error.status : 500;
            const code = suffix.startsWith('/modules/') && typeof error?.code === 'string' && error.code
              ? error.code : 'internal';
            const message = error instanceof Error ? error.message : String(error);
            writeJson(response, status, { ok: false, error: { code, message } });
          }
        },
        }));
      } catch (error) {
        // A route left behind by an earlier activation still owns this path; the
        // panel keeps working, and the fresh handler takes over after a restart.
        ctx.logger?.warn?.(`business-flow: route ${PREFIX}${suffix} is already registered`, error);
      }
    }
    return () => {
      for (const dispose of disposers) {
        try {
          dispose();
        } catch {
          /* ignore disposal errors */
        }
      }
      for (const entry of [...liveSessions.values()]) disposeAnalysisSession(liveSessions, entry);
    };
  }, 'business-flow: routes');
}
