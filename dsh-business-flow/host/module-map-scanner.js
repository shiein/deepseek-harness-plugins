/**
 * System Module Map — local discovery, change detection, and evidence verification.
 *
 * Strictly read-only: never executes project scripts, never installs dependencies,
 * never runs `git pull`/`fetch`/`svn update`, and enforces project-root & secret boundaries.
 * Discovery evidence excerpts exist only in memory for the current Host planning request;
 * durable baselines contain paths, roles, sizes, mtimes and full-content SHA-256 fingerprints only.
 */

import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path';

import {
  baselineFingerprint,
  checkInstructionSafety,
  DEFAULT_NODE_FILES_LIMIT,
  MAX_API_ENDPOINTS_PER_FILE,
  MAX_NODE_FILES_LIMIT,
  moduleMapError,
} from './module-map-schema.js';

const MAX_SCAN_FILES = 12_000;
const MAX_SCAN_DEPTH = 24;
const MAX_SCAN_TOTAL_BYTES = 128 * 1024 * 1024;
const MAX_SINGLE_FILE_BYTES = 32 * 1024 * 1024;
const HASH_CAPTURE_BYTES = 64 * 1024;

const MAX_EXCERPT_CHARS = 1_500;
const MAX_EXCERPT_LINES = 22;
const SCAN_CONCURRENCY = 8;
const VERIFY_CONCURRENCY = 6;
const VERIFY_TEXT_BYTES = 512 * 1024;

const SKIP_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', 'target', 'vendor',
  '.next', '.nuxt', 'coverage', '__pycache__', '.venv', 'venv', '.idea', '.vscode',
  '.gradle', 'Pods', 'DerivedData', '.turbo', '.cache', 'bin', 'obj',
]);

const MANIFEST_NAMES = new Set([
  'package.json', 'pom.xml', 'go.mod', 'CMakeLists.txt', 'Cargo.toml', 'build.gradle',
  'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', 'composer.json', 'pyproject.toml',
]);

const TEST_DIR_NAMES = new Set([
  '__tests__', '__mocks__', 'e2e', 'test', 'tests', 'spec', 'specs', 'testdata', 'fixture', 'fixtures',
]);
const TEST_FILE_RE = /(?:^|\/)(?:test_[^/]*\.py|[^\/]*(?:_test\.go|_test\.py|_test\.rs|_test\.rb|\.test\.[^\/]+|\.spec\.[^\/]+|\.e2e\.[^\/]+|Test\.java|Spec\.kt|Tests\.cs))$/i;
const TOOLING_CONFIG_RE = /(?:^|\/)(?:vite|vitest|webpack|rollup|tsdown|tsup|esbuild|babel|postcss|tailwind|eslint|prettier|stylelint|jest|playwright|cypress|karma|mocha|commitlint|lint-staged|nodemon|turbo|nx)\.config\.[^\/]+$/i;
const TOOLING_EXACT_NAMES = new Set([
  'go.sum', 'Cargo.lock', 'poetry.lock', 'Pipfile.lock', 'Gemfile.lock', 'flake.lock', 'pnpm-workspace.yaml',
]);
const FILTER_CATEGORIES = Object.freeze(['tests', 'tooling', 'scripts', 'declarations', 'manifests', 'generated']);

// A suffix alone is not evidence of a build. Require the emitted HTML entry
// and a bundled script, and retain projects containing source or a manifest.
function generatedDirectories(files) {
  const roots = new Map();
  for (const { rel } of files) {
    const match = /^((?:[^/]+\/)*(?:[^/]+[-_.]dist|dist[-_.][^/]+)\/)(.+)$/i.exec(rel);
    if (!match) continue;
    const [, dir, child] = match;
    const flags = roots.get(dir) ?? {};
    if (child === 'index.html') flags.html = true;
    if (/^(?:assets|js|static\/js)\/[^/]+[.-][\w-]{8,}\.m?js$/i.test(child)) flags.bundle = true;
    if (/^(?:package\.json|src\/)|\.(?:vue|svelte|jsx|tsx?|java|go|py)$/i.test(child)) flags.source = true;
    roots.set(dir, flags);
  }
  return [...roots].filter(([, f]) => f.html && f.bundle && !f.source).map(([dir]) => dir);
}

function noiseCategoryFor(rel) {
  const normalized = posixPath(rel);
  const name = basename(normalized);
  const lowerName = name.toLowerCase();
  const segments = normalized.toLowerCase().split('/').slice(0, -1);
  if (segments.some((segment) => TEST_DIR_NAMES.has(segment)) || TEST_FILE_RE.test(normalized)) return 'tests';
  if (TOOLING_CONFIG_RE.test(normalized) || TOOLING_EXACT_NAMES.has(name) || TOOLING_EXACT_NAMES.has(lowerName)
    || /^(?:tsconfig|jsconfig)[^/]*\.json$/i.test(name)) return 'tooling';
  if (/\.(?:sh|bat|ps1)$/i.test(name)) return 'scripts';
  if (/\.d\.ts$/i.test(name) || lowerName === 'doc.go') return 'declarations';
  if (MANIFEST_NAMES.has(name)) return 'manifests';
  return null;
}

function emptyFilteredStats() {
  return { tests: 0, tooling: 0, scripts: 0, declarations: 0, manifests: 0, total: 0 };
}

function filteredSummary(stats) {
  return FILTER_CATEGORIES
    .filter((category) => stats[category] > 0)
    .map((category) => ({ path: `<${category}>`, reason: `filtered_${category}`, count: stats[category] }));
}

const SOURCEish_RE = /\.(?:tsx?|jsx?|mjs|cjs|vue|svelte|java|kt|kts|go|py|rb|php|cs|rs|c|cc|cpp|cxx|h|hh|hpp|proto|thrift|sql|ya?ml|toml|xml|json|conf|ini|properties|sh|bat|ps1|html?|dart|swift|razor|jsp|aspx?)$/i;
const SECRET_FALLBACK_RE = /(^|\/)(\.env[^/]*|secrets?(\.[^/]*)?|credentials?(\.[^/]*)?)$|[-_.](prod|production)\.(ya?ml|properties|toml|xml)$/i;
const PRIVATE_KEY_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
const TOKEN_SHAPE_RE = /\b(?:sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{30,}|glpat-[A-Za-z0-9_-]{20,})\b/g;
const QUOTED_SECRET_RE = /((?:passw(?:or)?d|passphrase|secret|token|api[-_.]?key|access[-_.]?key|private[-_.]?key|credential)[\w.-]{0,40}["']?\s*[:=]\s*)(["'`])[^"'`\n]{4,}\2/gi;
const CONFIG_SECRET_RE = /^(\s*-?\s*["']?[\w.-]{0,60}(?:passw(?:or)?d|passphrase|secret|token|api[-_.]?key|access[-_.]?key|private[-_.]?key|credential)[\w.-]{0,40}["']?\s*[:=]\s*)\S.*$/gim;
const URL_PASSWORD_RE = /([a-z][a-z0-9+.-]*:\/\/[^\s:/@'"]+:)[^\s@/'"]+@/gi;
const BEARER_TOKEN_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const LONG_STRING_LITERAL_RE = /(["'`])([^"'`\n]{160,})\1/g;

function throwIfAborted(signal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
}

function defaultSecretPath(path) {
  return SECRET_FALLBACK_RE.test(path.split(sep).join('/'));
}

function defaultRedact(text) {
  return String(text)
    .replace(PRIVATE_KEY_RE, value => value.replace(/[^\r\n]+/g, '***'))
    .replace(BEARER_TOKEN_RE, 'Bearer ***')
    .replace(LONG_STRING_LITERAL_RE, '$1***$1')
    .replace(URL_PASSWORD_RE, '$1***@')
    .replace(TOKEN_SHAPE_RE, '***')
    .replace(QUOTED_SECRET_RE, '$1"***"')
    .replace(CONFIG_SECRET_RE, '$1***');
}

function posixPath(path) {
  return path.split(sep).join('/');
}

function sha256Text(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

async function canonicalRootOf(realRoot) {
  if (typeof realRoot !== 'string' || realRoot.trim() === '') {
    throw moduleMapError('invalid_project', 'canonical project realRoot is required', 400);
  }
  try {
    const root = await realpath(realRoot);
    const info = await stat(root);
    if (!info.isDirectory()) throw new Error('not a directory');
    return root;
  } catch (error) {
    throw moduleMapError('invalid_project', `cannot resolve project real root: ${error?.message ?? String(error)}`, 400);
  }
}

async function mapLimit(items, limit, worker) {
  const output = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const index = next++;
      output[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, run));
  return output;
}

async function hashFileCapture(path, captureBytes = HASH_CAPTURE_BYTES, maxFileBytes = MAX_SINGLE_FILE_BYTES) {
  const before = await stat(path);
  if (!before.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'ENOTFILE' });
  if (before.size > maxFileBytes) {
    const error = new Error(`file exceeds ${maxFileBytes} bytes`);
    error.code = 'ETOOLARGE';
    error.size = before.size;
    throw error;
  }
  const hash = createHash('sha256');
  const captured = [];
  let capturedBytes = 0;
  let size = 0;
  await new Promise((resolvePromise, rejectPromise) => {
    const stream = createReadStream(path);
    stream.on('error', rejectPromise);
    stream.on('data', (chunk) => {
      size += chunk.length;
      hash.update(chunk);
      if (capturedBytes < captureBytes) {
        const part = chunk.subarray(0, captureBytes - capturedBytes);
        captured.push(Buffer.from(part));
        capturedBytes += part.length;
      }
    });
    stream.on('end', resolvePromise);
  });
  const after = await stat(path);
  if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs || size !== before.size) {
    const error = new Error('file changed while it was being fingerprinted');
    error.code = 'ESTALE';
    throw error;
  }
  return {
    sha256: hash.digest('hex'),
    size,
    mtimeMs: after.mtimeMs,
    ctimeMs: after.ctimeMs,
    sample: Buffer.concat(captured).toString('utf8'),
  };
}

async function readTextCapture(path, limit = VERIFY_TEXT_BYTES, expectedHash) {
  const chunks = [];
  for await (const chunk of createReadStream(path, { end: limit })) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  return {
    text: bytes.subarray(0, limit).toString('utf8'), truncated: bytes.length > limit,
    ...(expectedHash ? { unchanged: bytes.length <= limit && createHash('sha256').update(bytes).digest('hex') === expectedHash } : {}),
  };
}

function safeRelative(root, file) {
  if (typeof file !== 'string' || file.trim() === '') return undefined;
  if (isAbsolute(file) || /^[A-Za-z]:/.test(file) || file.includes('\\') || file.split('/').includes('..')) return undefined;
  const full = resolve(root, file);
  if (full !== root && !full.startsWith(`${root}${sep}`)) return undefined;
  return full;
}

function insideRoot(root, path) {
  return path === root || path.startsWith(`${root}${sep}`);
}

function classifyRole(rel, sample = '') {
  const path = rel.toLowerCase();
  const name = basename(path);
  const text = sample.slice(0, 24000).toLowerCase();
  if (/(^|\/)(gateway|proxy|ingress|nginx|envoy|kong|zuul)([-_.\/]|$)/.test(path)
    || /\b(grpc-gateway|api gateway|reverseproxy|reverse proxy|nginx|envoy|kong)\b/.test(text)) return 'gateway';
  if (/(^|\/)(jobs?|tasks?|schedulers?|cron|workers?|consumers?|listeners?|queues?)([-_.\/]|$)/.test(path)
    || /\b(@scheduled|cron\(|setinterval\(|kafka consumer|message listener|worker_main)\b/.test(text)) return 'task';
  if (/(^|\/)(routes?|router|routers|navigation|menu)([-_.\/]|$)/.test(name)
    || /\b(createRouter|createWebHistory|<Route\b|path\s*:\s*['"]|route\()\b/i.test(sample)) return 'route';
  if (/(^|\/)(pages|views|screens)\//.test(path) && !/(^|\/)components?\//.test(path) && SOURCEish_RE.test(name)) return 'page_entry';
  if (/\.(?:proto|thrift)$/.test(name) || /(?:controller|resource|endpoint|handler|api)[-_.\/]/.test(path)
    || /\b(@(?:Get|Post|Put|Delete|Patch|RequestMapping)|app\.(?:get|post|put|delete|patch)|router\.(?:get|post|put|delete|patch)|http\.Handle)\b/.test(sample)
    || /\.HandleFunc\s*\(/.test(sample)) return 'api';
  if (/(?:service|repository|dao|mapper|usecase|interactor|provider|client)[-_.\/]/.test(path)
    || /\b(class\s+\w+Service|interface\s+\w+Service|func\s+\w+Service|def\s+\w+service)\b/i.test(sample)) return 'service';
  if (MANIFEST_NAMES.has(basename(rel)) || /\.(?:ya?ml|toml|xml|json|conf|ini|properties)$/i.test(name)
    || /(^|\/)(config|configs|settings)([-_.\/]|$)/.test(path)) return 'config';
  return 'other';
}

function appKindFromManifest(file, text) {
  const lower = `${file}\n${text}`.toLowerCase();
  if (/gateway|proxy|ingress|nginx|envoy|kong|zuul/.test(lower)) return 'middleware';
  if (/vue|react|svelte|angular|next\"|nuxt|vite\"|pages\//.test(lower)) return 'frontend';
  if (/express|koa|fastify|nestjs|spring|go\.mod|cargo\.toml|pom\.xml|grpc|thrift/.test(lower)) return 'backend';
  if (basename(file) === 'pom.xml' || basename(file) === 'go.mod' || basename(file) === 'Cargo.toml') return 'backend';
  if (basename(file) === 'CMakeLists.txt') return 'service';
  return 'unknown';
}

function appRootFor(rel, apps) {
  let best = '.';
  for (const app of apps) {
    if (app.root === '.') continue;
    if ((rel === app.root || rel.startsWith(`${app.root}/`)) && (best === '.' || app.root.length > best.length)) best = app.root;
  }
  return best;
}

function extractRoute(sample) {
  const patterns = [
    /\bpath\s*:\s*['"]([^'"]+)['"]/,
    /<Route\b[^>]*\bpath\s*=\s*['"]([^'"]+)['"]/i,
    /\b(?:Route|route)\s*\(\s*['"]([^'"]+)['"]/,
    /@(?:Get|Post|Put|Delete|Patch|RequestMapping)\s*\(\s*['"]([^'"]+)['"]/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(sample);
    if (match?.[1]) return match[1].slice(0, 240);
  }
  return undefined;
}

function extractRegistered(sample) {
  const patterns = [
    /\bname\s*:\s*['"]([A-Za-z0-9_.-]{2,120})['"]/,
    /export\s+default\s+(?:async\s+)?(?:function|class)?\s*([A-Za-z_$][\w$]{1,120})/,
    /export\s+(?:async\s+)?(?:function|class|const)\s+([A-Za-z_$][\w$]{1,120})/,
    /(?:class|interface|func|def)\s+([A-Za-z_$][\w$]{1,120})/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(sample);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

function lineOfMatch(text, index) {
  if (index < 0) return undefined;
  return text.slice(0, index).split('\n').length;
}

// Only fingerprints survive a scan. Prioritize changed groups on a long menu or
// router where the first screenful often stays identical for months.
function excerptFor(sample, role, redact, metadata, previous) {
  const lines = defaultRedact(redact(String(sample)))
    .replace(/\bBearer\s+[\w.~+/=-]+/gi, 'Bearer ***').split('\n');
  const groups = [];
  const width = 10;
  for (let i = 0; i < lines.length && groups.length < 512; i += width) {
    groups.push(sha256Text(lines.slice(i, i + width).join('\n')).slice(0, 16));
  }
  metadata.groups = groups;
  if (previous?.groups && previous.sha256 !== metadata.sha256) {
    const changed = [];
    for (let i = 0; i < groups.length; i++) {
      if (previous.groups[i] !== groups[i]) changed.push(i);
    }
    if (changed.length) {
      const middle = changed[Math.floor((changed.length - 1) / 2)];
      const selected = [...new Set([changed[0], middle, changed.at(-1)])].slice(0, 3);
      const budget = Math.max(90, Math.floor(380 / selected.length));
      const fragment = (group) => {
        const offset = group * width;
        const rows = [];
        let used = 0;
        const indices = lines.slice(offset, offset + width).map((_, i) => offset + i);
        const rank = line => /^\s*(?:\/\/|\*|#|$)/.test(line) ? 2
          : /\b(?:path|route|component|export|function|class|HandleFunc|Mapping|router)\b/i.test(line) ? 0 : 1;
        indices.sort((a, b) => rank(lines[a]) - rank(lines[b]));
        for (const index of indices) {
          const text = lines[index].length > 140 ? `${lines[index].slice(0, 140)}…` : lines[index];
          const row = `${index + 1}| ${text}`;
          if (rows.length > 0 && used + row.length + 1 > budget) break;
          rows.push(used + row.length + 1 > budget ? `${row.slice(0, Math.max(8, budget - used - 1))}…` : row);
          used += rows.at(-1).length + 1;
          if (used >= budget) break;
        }
        return rows.join('\n');
      };
      return selected.map(fragment).filter(Boolean).join('\n…\n');
    }
  }
  const needles = {
    page_entry: ['export default', 'definecomponent', '<template', 'function ', 'class '],
    route: ['path:', 'createrouter', '<route', 'routes', 'route('],
    service: ['service', 'repository', 'class ', 'interface ', 'func ', 'def '],
    gateway: ['gateway', 'proxy', 'nginx', 'envoy', 'kong', 'upstream'],
    task: ['scheduled', 'cron', 'consumer', 'worker', 'job', 'task'],
    api: ['@get', '@post', 'router.', 'app.', 'service ', 'rpc ', 'http.handle'],
    config: ['server', 'port', 'name', 'dependencies', 'upstream', 'database'],
    other: [],
  }[role] ?? [];
  let hit = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const lower = lines[index].toLowerCase();
    if (needles.some((needle) => lower.includes(needle))) {
      hit = index;
      break;
    }
  }
  const start = hit === -1 ? 0 : Math.max(0, hit - 5);
  const chosen = lines.slice(start, start + MAX_EXCERPT_LINES);
  const numbered = chosen.map((line, index) => `${start + index + 1}| ${line}`).join('\n');
  return numbered.slice(0, MAX_EXCERPT_CHARS).trim();
}

function cleanInlineText(value, max) {
  const entities = {
    '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'",
  };
  const cleaned = String(value ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39);/gi, (entity) => entities[entity.toLowerCase()] ?? ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\x00-\x1f]/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!cleaned) return undefined;
  const truncated = cleaned.slice(0, max).trim();
  if (!truncated || !checkInstructionSafety(truncated).ok) return undefined;
  return truncated;
}

function extractTitle(sample) {
  const patterns = [
    /<h1\b[^>]*>([\s\S]{1,240}?)<\/h1>/i,
    /<h2\b[^>]*>([\s\S]{1,240}?)<\/h2>/i,
    /<title\b[^>]*>([\s\S]{1,240}?)<\/title>/i,
    /\bmeta\s*:\s*\{[\s\S]{0,240}?\btitle\s*:\s*['"]([^'"]{1,120})['"]/i,
    /\bmeta\.title\s*=\s*['"]([^'"]{1,120})['"]/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(sample);
    const title = match?.[1] && cleanInlineText(match[1], 60);
    if (title) return title;
  }
  const lines = String(sample).split('\n').slice(0, 8);
  for (const line of lines) {
    const match = /^\s*(?:\/\*\*?|\*|\/\/|#+)\s*(.{2,120}?)(?:\*\/\s*)?$/.exec(line);
    if (!match) {
      if (/^\s*(?:import\b|package\b|using\b)/.test(line)) continue;
      if (line.trim() === '') continue;
      break;
    }
    const title = cleanInlineText(match[1].replace(/\*\/\s*$/, ''), 60);
    if (title && !/^(?:license|copyright|spdx)\b/i.test(title)) return title;
  }
  return undefined;
}

function pushSymbol(found, name, index) {
  const cleaned = cleanInlineText(name, 64);
  if (!cleaned || /[\s，。；;:：(){}[\]<>]/.test(cleaned)) return;
  if (/^(?:default|function|class|const|let|var|return|if|for|while|switch|new|export)$/i.test(cleaned)) return;
  if (!found.some((item) => item.name === cleaned)) found.push({ name: cleaned, index });
}

function extractExports(sample) {
  const found = [];
  const patterns = [
    /\bexport\s+default\s+(?:async\s+)?(?:function\*?\s+|class\s+)?([A-Za-z_$][\w$]{0,80})/g,
    /\bexport\s+(?:async\s+)?(?:function\*?\s+|class\s+|interface\s+|type\s+|enum\s+|const\s+|let\s+|var\s+)([A-Za-z_$][\w$]{0,80})/g,
    /\bexport\s+default\s*\{[\s\S]{0,400}?\bname\s*:\s*['"]([A-Za-z_$][\w$-]{0,80})['"]/g,
    /\b(?:class|interface|struct|enum|trait)\s+([A-Za-z_$][\w$]{0,80})/g,
    /\b(?:func|fn|def)\s+(?:\([^)]*\)\s*)?([A-Za-z_$][\w$]{0,80})/g,
    /\bname\s*:\s*['"]([A-Za-z_$][\w$-]{1,80})['"]/g,
  ];
  for (const pattern of patterns) {
    for (const match of sample.matchAll(pattern)) pushSymbol(found, match[1], match.index ?? 0);
  }
  return found.sort((a, b) => a.index - b.index).map((item) => item.name).slice(0, 5);
}

function routeParams(route) {
  const found = [];
  for (const pattern of [/:([A-Za-z_$][\w$]*)/g, /\$\{([A-Za-z_$][\w$]*)\}/g, /\[([A-Za-z_$][\w$-]*)\]/g]) {
    for (const match of String(route ?? '').matchAll(pattern)) {
      if (!found.includes(match[1])) found.push(match[1]);
    }
  }
  return found.slice(0, 6);
}

function uiKindForName(name, routed = false) {
  const lower = String(name ?? '').toLowerCase();
  if (/dialog|modal|drawer|popover|popup/.test(lower)) return 'dialog';
  if (/panel/.test(lower)) return 'panel';
  if (/mainprocess|main_window|browserwindow|electronmain/.test(lower)) return 'main_process';
  if (/(?:Page|Screen)$/.test(name)) return 'page';
  if (/service|server|worker|daemon|controller|handler|repository|mapper|dao/.test(lower)) return 'service';
  if (/button|card|icon|input|table|toolbar|sidebar|header|footer|widget|item|cell|badge|download/.test(lower)) return 'component';
  if (routed) return 'page';
  return 'component';
}

function importName(path) {
  const base = basename(String(path ?? '').replace(/[?#].*$/, '')).replace(/\.[^.]+$/, '');
  const cleaned = base.replace(/[^A-Za-z0-9_$]+(.)?/g, (_, ch) => ch ? ch.toUpperCase() : '');
  if (!cleaned) return undefined;
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

// Resolve only local imports that actually occur in the scan. Never follow an alias
// to disk or execute a bundler. A router is evidence of a mount, not another page.
function linkPageMounts(records, redact) {
  const paths = new Set(records.map(item => item.rel));
  const byFile = new Map();
  for (const { rel, sample } of records) {
    if (!/\.(?:[cm]?[jt]sx?|vue)$/i.test(rel) || !/(?:<\w|component\s*:)/.test(sample)) continue;
    const text = defaultRedact(redact(sample, extname(rel).toLowerCase()));
    const imports = new Map();
    const bind = (name, path, lazy, symbol) => {
      if (!name) return;
      const specifier = path.split(/[?#]/)[0];
      let base;
      if (/^\.\.?\//.test(specifier)) base = posixPath(join(dirname(rel), specifier));
      else if (specifier.startsWith('@/') && !specifier.split('/').includes('..')) {
        // The conventional Vue alias is local to the importing source tree.
        const parts = rel.split('/');
        const src = parts.lastIndexOf('src');
        if (src < 0) return;
        base = parts.slice(0, src + 1).join('/') + '/' + specifier.slice(2);
      } else return;
      const stem = base.replace(/\.jsx?$/, '');
      const target = [base, ...['.tsx', '.jsx', '.vue', '.ts', '.js', '.svelte', '/index.tsx', '/index.jsx', '/index.vue']
        .map(suffix => stem + suffix)].find(file => paths.has(file));
      if (target) imports.set(name, { target, lazy, symbol });
    };
    for (const m of text.matchAll(/\bimport\s+([A-Z][\w$]*|\{[^}]{1,1800}\})\s+from\s*['"]([^'"]+)['"]/g)) {
      for (const pair of m[1].replace(/[{}]/g, '').split(',')) {
        const [original, alias] = pair.trim().split(/\s+as\s+/);
        bind(alias || original, m[2], false, original);
      }
    }
    for (const m of text.matchAll(/\b(?:const|let|var)\s+([A-Z][\w$]*)\s*=\s*(?:React\.)?lazy\(\s*\(\)\s*=>\s*import\(\s*['"]([^'"]+)['"]/g)) {
      bind(m[1], m[2], true, m[1]);
    }
    const mounted = new Set();
    const mount = (name, rawRoute, conditional) => {
      const ref = imports.get(name);
      if (!ref) return;
      const route = cleanInlineText(rawRoute, 160);
      if (!route && (mounted.has(name) || uiKindForName(name) !== 'page')) return;
      const entry = { name: ref.symbol, ...(ref.lazy ? { lazy: true } : {}),
        ...(conditional ? { conditional: true } : {}), ...(route ? { route } : {}) };
      if (!byFile.has(ref.target)) byFile.set(ref.target, []);
      const list = byFile.get(ref.target);
      if (list.length < 64 && !list.some(x => x.name === entry.name && x.route === route)) list.push(entry);
      mounted.add(name);
    };
    for (const m of text.matchAll(/\bpath\s*:\s*['"]([^'"]+)['"][^{}]{0,260}?\bcomponent\s*:\s*(?:\(\)\s*=>\s*import\(\s*['"]([^'"]+)['"]\)|([A-Za-z_$][\w$]*))/g)) {
      const name = m[3] || importName(m[2]);
      if (m[2]) bind(name, m[2], true, name);
      mount(name, m[1], false);
    }
    for (const m of text.matchAll(/<Route\b[^>]{0,360}?\bpath\s*=\s*['"]([^'"]+)['"][^>]{0,360}?(?:element|component)\s*=\s*\{?\s*<?([A-Z][\w$]*)/g)) {
      mount(m[2], m[1], false);
    }
    for (const m of text.matchAll(/<([A-Z][\w$]*)\b/g)) {
      mount(m[1], undefined, /(?:&&|\?|\bif\b|\bcase\b)\s*[^;\n]*$/.test(text.slice(Math.max(0, m.index - 120), m.index)));
    }
  }
  return byFile;
}

function extractUiEntries(file, sample, mounts, embedded) {
  const facts = [];
  const seen = new Set();
  const add = (kind, info = {}) => {
    const name = cleanInlineText(info.name, 80);
    const route = cleanInlineText(info.route, 160);
    const line = Number.isInteger(info.line) && info.line > 0 ? info.line : undefined;
    const key = [kind, name ?? '', route ?? ''].join('\0');
    if (seen.has(key) || facts.length >= 16) return;
    seen.add(key);
    facts.push({
      kind,
      ...(name ? { name, symbol: name } : {}),
      ...(route ? { route } : {}),
      ...(line ? { line } : {}),
      ...(info.lazy === true ? { lazy: true } : {}),
      ...(info.conditional === true ? { conditional: true } : {}),
      ...(info.embedded === true ? { embedded: true } : {}),
      ...(info.realEntry === true ? { realEntry: true } : {}),
      ...(route && routeParams(route).length ? { dynamicParams: routeParams(route) } : {}),
      evidence: 'static',
    });
  };

  const text = String(sample ?? '');
  const lowerFile = file.toLowerCase();
  const isFrontendSource = /\.(?:[cm]?[jt]sx?|vue|svelte|html?|astro|mdx)$/i.test(file);

  if (isFrontendSource) {
    const declarations = new Map();
    if (/\.[jt]sx$/i.test(file) || /<\w+[\s/>]/.test(text)) {
      for (const m of text.matchAll(/\b(?:function|class|const)\s+([A-Z][A-Za-z0-9_$]*)\b/g)) {
        if (!declarations.has(m[1])) declarations.set(m[1], lineOfMatch(text, m.index));
      }
    }
    for (const mount of mounts) {
      add('page', { ...mount, line: declarations.get(mount.name) ?? 1, realEntry: true });
    }
    for (const [name, line] of declarations) {
      const kind = uiKindForName(name);
      if (kind === 'page') {
        if (!mounts.length && !/\blazy\s*\(/.test(text.split('\n')[line - 1] ?? '')) {
          add(kind, { name, line, realEntry: true });
        }
      } else if (['panel', 'dialog'].includes(kind) || name === importName(basename(file)) || text.includes('<' + name)) {
        add(kind, { name, line });
      }
    }

    if (!facts.some(x => x.kind === 'page') && !/(?:^|\/)(?:routes?|router|menu|navigation)\.[jt]sx?$/i.test(file) && /(?:^|\/)(?:pages|views|screens)\//.test(lowerFile)
      && !/(?:^|\/)components?\//.test(lowerFile) && /\.(?:vue|svelte|[jt]sx|astro|mdx)$/i.test(file)) {
      const name = importName(basename(file)) ?? extractRegistered(text);
      const kind = uiKindForName(name, true);
      add(kind, { name, line: declarations.get(name) ?? 1, realEntry: kind === 'page' });
    }

    if (/\.html?$/i.test(file) && /(?:<!doctype\s+html|<html[\s>])/i.test(text)) {
      const shell = /<div\s+id=["'](?:app|root)["']\s*>\s*<\/div>/i.test(text) && /<script\b[^>]*type=["']module["']/i.test(text);
      add(shell ? 'app_bootstrap' : 'page', {
        name: extractTitle(text) ?? importName(basename(file)), line: 1, realEntry: true,
      });
    }

    if (/(?:\bapp\.whenReady\s*\(|\bBrowserWindow\b|\bprocess\.type\b|createRoot\(|\.render\s*\(\s*<)/.test(text)
      && /(?:^|\/)(?:main|index|app|electron-main)\.[cm]?[jt]sx?$/i.test(file)) {
      add(/createRoot\(|\.render\s*\(\s*</.test(text) ? 'app_bootstrap' : 'main_process', {
        name: importName(basename(file)), line: 1, realEntry: true,
      });
    }
  }

  if (/\.go$/i.test(file)) {
    const embedRe = /\/\/go:embed\s+([^\n]+)/g;
    const servesEmbedded = /\bembed\.FS\b|http\.FileServer\s*\(|fs\.Sub\s*\(/.test(text);
    for (const match of text.matchAll(embedRe)) {
      if (!servesEmbedded || !embedded) continue;
      add('embedded_ui', {
        name: cleanInlineText(match[1].trim().split(/\s+/)[0], 80) ?? 'embedded assets',
        line: lineOfMatch(text, match.index ?? 0), embedded: true, realEntry: true,
      });
    }
    if (/\bfunc\s+main\s*\(/.test(text) && /(?:http\.ListenAndServe|\.Run\s*\(|grpc\.NewServer)/.test(text)) {
      add('service', { name: 'main', line: lineOfMatch(text, text.search(/\bfunc\s+main\s*\(/)), realEntry: true });
    }
  }

  return facts;
}

function extractApiEndpoints(file, sample) {
  const text = String(sample ?? '').replace(/^\s*\/\/.*$/gm, line => line.replace(/[^\n]/g, ' '));
  const endpoints = [];
  const seen = new Set();
  const add = (method, path, index, framework, handler) => {
    const cleanPath = cleanInlineText(path, 160);
    if (!cleanPath || !cleanPath.startsWith('/')) return;
    const normalizedMethod = String(method ?? '').toUpperCase().replace(/^ALL$/, '*') || '*';
    const key = `${normalizedMethod}\0${cleanPath}\0${index}`;
    if (seen.has(key) || endpoints.length >= MAX_API_ENDPOINTS_PER_FILE) return;
    seen.add(key);
    endpoints.push({
      method: normalizedMethod,
      path: cleanPath,
      line: lineOfMatch(text, index),
      framework,
      ...(handler ? { handler: cleanInlineText(handler, 80) } : {}),
      evidence: 'static',
    });
  };

  const nodeRe = /\b(?:app|router|server|fastify|koa|hono|[A-Za-z_$][\w$]*(?:Router|Route|Controller))\.(get|post|put|patch|delete|all|use)\s*\(\s*['"`]([^'"`]+)['"`]/gi;
  if (/\.[cm]?[jt]s$/i.test(file) && !/\b(?:vue-router|react-router|axios\.create)\b/.test(text)) for (const match of text.matchAll(nodeRe)) add(match[1], match[2], match.index ?? 0, 'node');

  const springRe = /@(Get|Post|Put|Patch|Delete|Request)Mapping\s*(?:\(\s*(?:value\s*=\s*)?(?:\{\s*)?['"]([^'"]+)['"])?/gi;
  if (/\.(java|kt)$/i.test(file)) for (const match of text.matchAll(springRe)) {
    add(match[1] === 'Request' ? '*' : match[1], match[2] ?? '/', match.index ?? 0, 'spring');
  }

  const goMuxRe = /\b(\w+)\.HandleFunc\s*\(\s*"(?:(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|CONNECT|TRACE)\s+)?([^"]+)"\s*,\s*([A-Za-z_$][\w$.]*)(?:\s*\)\s*\.Methods\s*\(\s*"([A-Z, ]+)"\s*\))?/g;
  if (/\.go$/i.test(file)) for (const match of text.matchAll(goMuxRe)) {
    const methods = (match[2] || match[5] || '*').split(',').map(item => item.trim()).filter(Boolean);
    for (const method of methods) add(method, match[3], match.index, match[5] ? 'go_mux' : 'go_net_http', match[4]);
  }

  const goFrameworkRe = /\.(GET|POST|PUT|PATCH|DELETE|Any)\s*\(\s*"([^"]+)"\s*,\s*([A-Za-z_$][\w$.]*)/g;
  if (/\.go$/i.test(file)) for (const match of text.matchAll(goFrameworkRe)) add(match[1], match[2], match.index ?? 0, 'go_framework', match[3]);

  const flaskRe = /@(?:app|router|bp|blueprint|api)\.(get|post|put|patch|delete|route)\s*\(\s*['"]([^'"]+)['"]/gi;
  if (/\.py$/i.test(file)) for (const match of text.matchAll(flaskRe)) add(match[1] === 'route' ? '*' : match[1], match[2], match.index ?? 0, 'python');

  return endpoints.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
}

function hasServiceImplementation(file, sample, endpoints) {
  if (endpoints.length > 0) return true;
  if (/\.(?:go|java|kt|cs|py|rb|php|rs)$/i.test(file) && /(?:\bhttp\.ListenAndServe\s*\(|@(?:SpringBootApplication|Service|RestController|Controller)\b|createServer\s*\(|grpc\.)/.test(sample)) return true;
  return /(?:express\s*\(|fastify\s*\(|new\s+(?:Hono|Koa)\s*\(|createServer\s*\()/.test(sample) && /\.(?:[cm]?[jt]s)$/i.test(file);
}

function firstKeyDeclaration(sample) {
  const patterns = [
    /\b(?:class|interface|struct|enum|trait)\s+[A-Za-z_$][\w$]{0,80}(?:\s+(?:extends|implements)\s+[^{]+)?/,
    /\b(?:export\s+)?(?:async\s+)?(?:function\*?|func|fn|def)\s+(?:\([^)]*\)\s*)?[A-Za-z_$][\w$]{0,80}\s*\(?/,
    /\b(?:export\s+)?(?:const|let|var)\s+[A-Za-z_$][\w$]{0,80}\b/,
    /\b(?:upstream|server|service|worker|router)\s+[A-Za-z0-9_.-]{1,80}\s*\{?/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(sample);
    const declaration = match?.[0] && cleanInlineText(match[0], 110);
    if (declaration) return declaration;
  }
  return undefined;
}

function compactClue(parts) {
  const clue = parts.filter(Boolean).join('；');
  return clue ? clue.slice(0, 160).trim() : undefined;
}

function clueFields(file, role, sample, redact) {
  const safe = defaultRedact(redact(String(sample)));
  const title = extractTitle(safe);
  const route = extractRoute(safe);
  const exports = extractExports(safe);
  const declaration = title || route || exports.length ? undefined : firstKeyDeclaration(safe);
  const fallback = basename(file).replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
  const routeClue = route === undefined ? undefined : cleanInlineText(route, 80);
  const fallbackClue = cleanInlineText(fallback, 60);
  const shortClue = compactClue([
    title ? `标题:${title}` : '',
    routeClue ? `路由:${routeClue}` : '',
    exports.length ? `符号:${exports.slice(0, 3).join('/')}` : '',
    declaration ? `声明:${declaration}` : '',
    !title && !routeClue && !exports.length && !declaration && fallbackClue ? `文件:${fallbackClue}` : '',
    role ? `角色:${role}` : '',
  ]);
  return {
    ...(title ? { title } : {}),
    ...(exports.length ? { exports } : {}),
    ...(shortClue ? { shortClue } : {}),
  };
}

function makeEntry(file, appRoot, role, sample, redact, metadata, previous, mounts, embedded) {
  // A configuration file supplies structure, never literal settings or connection strings.
  if (/\.(?:json|ya?ml|toml|ini|conf|xml|properties)$/i.test(file)) {
    const keys = [...new Set(sample.match(/\b(?:name|dependencies|scripts|routes?|proxy|server|listen|upstream|gateway|services?|jobs?|tasks?|schedulers?|consumers?|plugins?)\b/gi) ?? [])];
    const shortClue = compactClue([
      keys.length ? `结构键:${keys.slice(0, 6).join('/')}` : '',
      role ? `角色:${role}` : '',
    ]);
    return { file, appRoot, role, excerpt: keys.join(' '), ...(shortClue ? { shortClue } : {}) };
  }
  const clues = clueFields(file, role, sample, redact);
  const rawRoute = extractRoute(sample);
  const route = rawRoute === undefined ? undefined : cleanInlineText(rawRoute, 240);
  const registered = extractRegistered(sample);
  const safeSample = defaultRedact(redact(String(sample)));
  const uiEntries = extractUiEntries(file, safeSample, mounts, embedded);
  const apiEndpoints = extractApiEndpoints(file, safeSample);
  const serviceImplementation = hasServiceImplementation(file, safeSample, apiEndpoints);
  let line;
  if (registered) {
    const at = sample.indexOf(registered);
    line = lineOfMatch(sample, at);
  }
  if (line === undefined && rawRoute) {
    const at = sample.indexOf(rawRoute);
    line = lineOfMatch(sample, at);
  }
  return {
    file,
    appRoot,
    role,
    excerpt: excerptFor(sample, role, redact, metadata, previous),
    ...(line === undefined ? {} : { line }),
    ...(registered === undefined ? {} : { symbol: registered }),
    ...(route === undefined ? {} : { route }),
    ...(registered === undefined ? {} : { registered }),
    ...(uiEntries.length ? { uiEntries } : {}),
    ...(apiEndpoints.length ? { apiEndpoints } : {}),
    ...(serviceImplementation ? { serviceImplementation: true } : {}),
    ...clues,
  };
}

async function enumerateProject(root, signal, limits = {}) {
  const files = [];
  const uncovered = [];
  let scanState = 'complete';
  const queue = [{ dir: root, relDir: '', depth: 0 }];
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    throwIfAborted(signal);
    const item = queue[cursor];
    let entries;
    try {
      if (await realpath(item.dir) !== item.dir) throw new Error("Directory changed");
      entries = await readdir(item.dir, { withFileTypes: true });
    } catch (error) {
      uncovered.push({ path: item.relDir || '.', reason: `directory_unreadable:${error?.code ?? 'unknown'}` });
      scanState = 'skipped';
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = join(item.dir, entry.name);
      const rel = posixPath(join(item.relDir, entry.name));
      if (entry.isSymbolicLink()) {
        uncovered.push({ path: rel, reason: 'symlink_not_followed' });
        continue;
      }
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) {
          uncovered.push({ path: rel, reason: 'excluded_directory' });
          continue;
        }
        if (entry.name.startsWith('.') && entry.name !== '.config') {
          uncovered.push({ path: rel, reason: 'hidden_directory_skipped' });
          continue;
        }
        if (item.depth >= limits.maxDepth) {
          uncovered.push({ path: rel, reason: 'max_depth_exceeded' });
          scanState = 'truncated';
          continue;
        }
        queue.push({ dir: full, relDir: rel, depth: item.depth + 1 });
        continue;
      }
      if (/[\\\x00-\x1f]/.test(rel)) {
        uncovered.push({ path: rel, reason: 'unsupported_path' });
        continue;
      }
      if (!entry.isFile()) {
        uncovered.push({ path: rel, reason: 'non_regular_file_skipped' });
        continue;
      }
      const noiseCategory = noiseCategoryFor(rel);
      const relevant = SOURCEish_RE.test(rel) || MANIFEST_NAMES.has(entry.name) || noiseCategory !== null;
      if (!defaultSecretPath(rel) && (!relevant
        || /(?:^|\/)(?:package-lock|npm-shrinkwrap|composer\.lock|pnpm-lock|yarn\.lock)|\.min\.[jc]s$/i.test(rel))) continue;
      if (files.length >= limits.maxFiles) {
        uncovered.push({ path: rel, reason: 'max_files_exceeded' });
        scanState = 'truncated';
        continue;
      }
      files.push({ full, rel });
    }
  }
  return { files, uncovered, scanState };
}

function defaultExecReadonly(cmd, args, opts = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(cmd, args, {
      timeout: opts.timeout ?? 1500,
      maxBuffer: 64 * 1024,
      windowsHide: true,
    }, (error, stdout) => {
      if (error) rejectPromise(error);
      else resolvePromise(String(stdout));
    });
  });
}

async function detectRepoIdentity(root, execReadonly) {
  const run = execReadonly ?? defaultExecReadonly;
  try {
    const gitDirText = await run('git', ['-C', root, 'rev-parse', '--git-common-dir'], { timeout: 1200 });
    const rawGitDir = gitDirText.trim().split('\n')[0] ?? '';
    if (rawGitDir !== '') {
      const gitDir = await realpath(resolve(root, rawGitDir));
      const identity = await stat(gitDir);
      let label;
      try {
        const head = (await run('git', ['-C', root, 'rev-parse', '--short=12', 'HEAD'], { timeout: 1200 })).trim();
        const branch = (await run('git', ['-C', root, 'branch', '--show-current'], { timeout: 1200 })).trim();
        label = `${branch || 'detached'}@${head}`;
      } catch { label = undefined; }
      return { vcs: 'git', id: sha256Text([gitDir, identity.dev, identity.ino].join('|')).slice(0, 24), ...(label === undefined ? {} : { label }) };
    }
  } catch { /* no git CLI or not a git worktree: discovery remains file-based */ }
  try {
    const uuid = (await run('svn', ['info', '--show-item', 'repos-uuid', root], { timeout: 1200 })).trim();
    if (uuid !== '') {
      let label;
      try {
        const revision = (await run('svn', ['info', '--show-item', 'revision', root], { timeout: 1200 })).trim();
        if (revision !== '') label = `r${revision}`;
      } catch { label = undefined; }
      return { vcs: 'svn', id: uuid, ...(label === undefined ? {} : { label }) };
    }
  } catch { /* no svn CLI or not an svn working copy */ }
  return { vcs: 'none', id: 'unknown' };
}

function compareScanState(current, next) {
  if (current === next) return current;
  if (current === 'skipped' || next === 'skipped') return 'skipped';
  return 'truncated';
}

function sanitizeAppId(root) {
  const base = root === '.' ? 'app' : basename(root).toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'app';
  return base.slice(0, 80);
}

function buildApps(fileRecords) {
  const manifests = fileRecords.filter((item) => MANIFEST_NAMES.has(basename(item.rel)));
  const byRoot = new Map();
  for (const item of manifests) {
    const root = posixPath(dirname(item.rel)) === '.' ? '.' : posixPath(dirname(item.rel));
    const kind = appKindFromManifest(item.rel, item.sample ?? '');
    const previous = byRoot.get(root);
    if (!previous || (previous.kind === 'unknown' && kind !== 'unknown')) {
      byRoot.set(root, { id: sanitizeAppId(root), root, kind, manifest: item.rel });
    }
  }
  if (!byRoot.size) byRoot.set('.', { id: 'app', root: '.', kind: 'unknown' });
  const seen = new Map();
  return [...byRoot.values()].sort((a, b) => a.root.localeCompare(b.root)).map((app) => {
    let id = app.id;
    let suffix = 2;
    while (seen.has(id)) {
      id = `${app.id}-${suffix}`;
      suffix += 1;
    }
    seen.set(id, true);
    return { ...app, id };
  });
}

function affectedNodesForPaths(snapshot, paths) {
  if (!snapshot || !Array.isArray(snapshot.nodes) || !Array.isArray(snapshot.evidence)) return [];
  const nodeById = new Map(snapshot.nodes.map((node) => [node.id, node]));
  const evidenceById = new Map(snapshot.evidence.map((item) => [item.id, item]));
  const affected = new Set();
  const addWithParents = (id) => {
    let cursor = id;
    const seen = new Set();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      affected.add(cursor);
      cursor = nodeById.get(cursor)?.parentId ?? null;
    }
  };
  for (const node of snapshot.nodes) {
    for (const evidenceId of node.evidenceIds ?? []) {
      const file = evidenceById.get(evidenceId)?.file;
      if (typeof file === 'string' && paths.has(file)) addWithParents(node.id);
    }
  }
  return [...affected].sort();
}

const STRUCTURAL_DIR_NAMES = new Set([
  'src', 'source', 'app', 'apps', 'web', 'frontend', 'client', 'server', 'backend', 'main',
  'package', 'packages', 'module', 'modules', 'pages', 'page', 'views', 'view', 'screens', 'screen',
  'components', 'component', 'ui', 'lib', 'libs', 'internal', 'pkg', 'services', 'service',
]);

function businessAreaFor(path, appRoot) {
  const normalized = posixPath(path);
  const prefix = appRoot && appRoot !== '.' && normalized.startsWith(`${appRoot}/`) ? normalized.slice(appRoot.length + 1) : normalized;
  const segments = posixPath(dirname(prefix)).split('/').filter((part) => part && part !== '.');
  return segments.find((part) => !STRUCTURAL_DIR_NAMES.has(part.toLowerCase()))?.toLowerCase() ?? '';
}

function pairUniqueRenames(added, deleted, currentFiles, baselineFiles) {
  const addedCount = new Map();
  const destination = new Map();
  const deletedCount = new Map();
  for (const path of added) {
    const hash = currentFiles[path]?.sha256;
    if (hash) {
      addedCount.set(hash, (addedCount.get(hash) ?? 0) + 1);
      destination.set(hash, path);
    }
  }
  for (const path of deleted) {
    const hash = baselineFiles[path]?.sha256;
    if (hash) deletedCount.set(hash, (deletedCount.get(hash) ?? 0) + 1);
  }
  const remainingAdded = new Set(added);
  const remainingDeleted = new Set(deleted);
  const renamed = [];
  for (const from of deleted) {
    const hash = baselineFiles[from]?.sha256;
    if (!hash || addedCount.get(hash) !== 1 || deletedCount.get(hash) !== 1) continue;
    const to = destination.get(hash);
    if (!to || !remainingAdded.has(to) || !remainingDeleted.has(from)) continue;
    if (baselineFiles[from].appRoot !== currentFiles[to].appRoot ||
        baselineFiles[from].role !== currentFiles[to].role || extname(from) !== extname(to)
        || businessAreaFor(from, baselineFiles[from].appRoot) !== businessAreaFor(to, currentFiles[to].appRoot)) continue;
    renamed.push({ from, to });
    remainingAdded.delete(to);
    remainingDeleted.delete(from);
  }
  return {
    renamed,
    added: [...remainingAdded].sort(),
    deleted: [...remainingDeleted].sort(),
  };
}

function directoriesOf(paths) {
  const dirs = new Set();
  for (const path of paths) {
    let cursor = posixPath(dirname(path));
    while (cursor && cursor !== '.') {
      dirs.add(cursor);
      cursor = posixPath(dirname(cursor));
    }
  }
  return dirs;
}

/**
 * Create a module-map scanner with injectable dependencies.
 *
 * @param {object} [deps]
 * @param {object} [deps.fs] Injectable fs/promises implementation (currently used for evidence reads).
 * @param {(path: string) => boolean} [deps.isSecretFile] Secret path fence (reused from index.js).
 * @param {(text: string, ext: string) => string} [deps.redactSecrets] Secret redactor (reused from index.js).
 * @param {(cmd: string, args: string[], opts?: object) => Promise<string>} [deps.execReadonly] Optional local git/svn label reader.
 * @param {() => number} [deps.now] Clock function.
 */
export function createModuleMapScanner(deps = {}) {
  const isSecretFile = file => defaultSecretPath(file) || deps.isSecretFile?.(file)
    || /(?:^|\/)(?:secrets?|credentials?|\.ssh|\.aws|\.npmrc|\.netrc|id_rsa|id_ed25519)(?:\/|\.|$)|\.(?:pem|key|p12|jks|pfx|keystore)$|[-_.](?:prod|production)\./i.test(file);
  const redactSecrets = deps.redactSecrets ?? ((text) => defaultRedact(text));
  const now = deps.now ?? (() => Date.now());

  async function hashStable(path, maxFileBytes) {
    try {
      return await hashFileCapture(path, HASH_CAPTURE_BYTES, maxFileBytes);
    } catch (error) {
      if (error?.code !== 'ESTALE') throw error;
      return hashFileCapture(path, HASH_CAPTURE_BYTES, maxFileBytes);
    }
  }

  /**
   * Local multi-stack project discovery (0 LLM calls).
   * Returns apps, in-memory entries with redacted numbered excerpts, repo identity and a durable
   * baseline whose file values contain only metadata + complete content fingerprints.
   */
  async function discover(realRoot, options = {}, signal) {
    const root = await canonicalRootOf(realRoot);
    const limits = {
      maxFiles: Number.isInteger(options.maxFiles) && options.maxFiles > 0 ? options.maxFiles : MAX_SCAN_FILES,
      maxDepth: Number.isInteger(options.maxDepth) && options.maxDepth > 0 ? options.maxDepth : MAX_SCAN_DEPTH,
      maxTotalBytes: Number.isInteger(options.maxTotalBytes) && options.maxTotalBytes > 0 ? options.maxTotalBytes : MAX_SCAN_TOTAL_BYTES,
      maxSingleFileBytes: Number.isInteger(options.maxSingleFileBytes) && options.maxSingleFileBytes > 0
        ? options.maxSingleFileBytes
        : MAX_SINGLE_FILE_BYTES,
    };
    const enumerated = await enumerateProject(root, signal, limits);
    const uncovered = [...enumerated.uncovered];
    let scanState = enumerated.scanState;
    let totalBytes = 0;
    let byteCapHit = false;
    const skippedForSecret = [];
    const filteredStats = emptyFilteredStats();
    const generated = generatedDirectories(enumerated.files);

    const records = await mapLimit(enumerated.files, SCAN_CONCURRENCY, async (item) => {
      throwIfAborted(signal);
      if (isSecretFile(item.rel) || defaultRedact(item.rel) !== item.rel) {
        skippedForSecret.push(item.rel);
        return null;
      }
      const noiseCategory = generated.some(dir => item.rel.startsWith(dir)) ? 'generated' : noiseCategoryFor(item.rel);
      if (noiseCategory && noiseCategory !== 'manifests') {
        filteredStats[noiseCategory] = (filteredStats[noiseCategory] ?? 0) + 1;
        filteredStats.total += 1;
        return null;
      }
      if (noiseCategory === 'manifests') {
        filteredStats.manifests += 1;
        filteredStats.total += 1;
      }
      if (byteCapHit) {
        uncovered.push({ path: item.rel, reason: 'max_bytes_exceeded' });
        scanState = 'truncated';
        return null;
      }
      try {
        if (await realpath(item.full) !== item.full) throw new Error('File changed');
        // Focus checks are advisory. Never reuse metadata for planning or publishing.
        const prior = options.quick && options.previous?.[item.rel];
        if (prior?.ctimeMs && !prior.hasEmbed && noiseCategory !== 'manifests') {
          const info = await lstat(item.full);
          if (info.isFile() && prior.ctimeMs === info.ctimeMs && prior.mtimeMs === info.mtimeMs
            && prior.size === info.size && info.size <= limits.maxSingleFileBytes) {
            totalBytes += info.size;
            if (totalBytes <= limits.maxTotalBytes) return { ...item, ...prior, sample: '', reused: true };
            byteCapHit = true;
            scanState = 'truncated';
            uncovered.push({ path: item.rel, reason: 'max_bytes_exceeded' });
            return null;
          }
        }
        const fingerprint = await hashStable(item.full, limits.maxSingleFileBytes);
        if (fingerprint.sample.includes('\0')) {
          uncovered.push({ path: item.rel, reason: 'binary_file' });
          return null;
        }
        totalBytes += fingerprint.size;
        if (totalBytes > limits.maxTotalBytes) {
          byteCapHit = true;
          uncovered.push({ path: item.rel, reason: 'max_bytes_exceeded' });
          scanState = 'truncated';
          return null;
        }
        return { ...item, ...fingerprint };
      } catch (error) {
        if (error?.code === 'ETOOLARGE') {
          uncovered.push({ path: item.rel, reason: 'file_oversized' });
          scanState = 'truncated';
        } else {
          uncovered.push({ path: item.rel, reason: `file_unreadable:${error?.code ?? 'unknown'}` });
          scanState = compareScanState(scanState, 'skipped');
        }
        return null;
      }
    });
    for (const rel of skippedForSecret) uncovered.push({ path: rel, reason: 'secret_file_excluded' });

    // Go projects can serve a prebuilt index from an otherwise excluded
    // directory. Read only that file, under the same path and size checks.
    const embedOwners = new Map();
    const htmlSources = new Set(records.filter(x => x && /\.html?$/i.test(x.rel)).map(x => x.sha256));
    const presentPaths = new Set(records.filter(Boolean).map(item => item.rel));
    for (const item of records.filter(item => item && item.rel.endsWith('.go'))) {
      for (const m of item.sample.matchAll(/^[ \t]*\/\/go:embed[ \t]+(?:all:)?(dist|build|out)(?:\/(?:\*|index\.html))?[ \t]*$/gm)) {
        const rel = posixPath(join(dirname(item.rel), m[1], 'index.html'));
        if (presentPaths.has(rel) || isSecretFile(rel)) continue;
        if (presentPaths.size >= limits.maxFiles || rel.split('/').length - 1 > limits.maxDepth || byteCapHit) {
          scanState = 'truncated';
          continue;
        }
        const full = safeRelative(root, rel);
        if (!full) continue;
        throwIfAborted(signal);
        try {
          if ((await lstat(dirname(full))).isSymbolicLink() || !(await lstat(full)).isFile() || await realpath(full) !== full) continue;
          const fingerprint = await hashStable(full, limits.maxSingleFileBytes);
          if (fingerprint.sample.includes('\0') || !/<(?:!doctype\s+html|html[\s>])/i.test(fingerprint.sample)) continue;
          totalBytes += fingerprint.size;
          if (totalBytes > limits.maxTotalBytes) {
            byteCapHit = true;
            scanState = 'truncated';
            uncovered.push({ path: rel, reason: 'max_bytes_exceeded' });
            continue;
          }
          if (!htmlSources.has(fingerprint.sha256)) records.push({ full, rel, ...fingerprint });
          presentPaths.add(rel);
          embedOwners.set(item.rel, rel);
        } catch (error) {
          if (error.code === 'ENOENT') continue;
          uncovered.push({ path: rel, reason: 'embedded_index_unreadable' });
          scanState = compareScanState(scanState, 'skipped');
        }
      }
    }
    const present = records.filter(Boolean);
    const linked = options.fingerprintsOnly || options.quick ? new Map() : linkPageMounts(present, redactSecrets);
    const apps = buildApps(present);
    const files = {};
    const entries = [];
    const rolePriority = new Map([
      ['page_entry', 0], ['route', 1], ['gateway', 2], ['task', 3], ['service', 4], ['api', 5], ['config', 6], ['other', 7],
    ]);
    for (const item of present) {
      throwIfAborted(signal);
      if (item.reused) {
        files[item.rel] = { ...options.previous[item.rel], appRoot: appRootFor(item.rel, apps) };
        continue;
      }
      const role = classifyRole(item.rel, item.sample);
      const appRoot = appRootFor(item.rel, apps);
      files[item.rel] = {
        sha256: item.sha256,
        size: item.size,
        mtimeMs: item.mtimeMs,
        ctimeMs: item.ctimeMs,
        ...(item.rel.endsWith('.go') && item.sample.includes('//go:embed') ? { hasEmbed: true } : {}),
        appRoot,
        role,
      };
      const previous = options.previous?.[item.rel];
      if (options.fingerprintsOnly || options.quick) {
        if (previous?.mountHash) files[item.rel].mountHash = previous.mountHash;
        continue;
      }
      const mounts = linked.get(item.rel) ?? [];
      const embedded = embedOwners.get(item.rel);
      if (mounts.length || embedded) files[item.rel].mountHash = sha256Text(JSON.stringify([mounts, embedded]));
      if (previous?.sha256 === item.sha256 && previous.appRoot === appRoot && previous.mountHash === files[item.rel].mountHash) {
        if (previous.groups) files[item.rel].groups = previous.groups;
        continue;
      }
      if (noiseCategoryFor(item.rel) === 'manifests') continue;
      const redact = text => redactSecrets(text, extname(item.rel).toLowerCase());
      entries.push(makeEntry(item.rel, appRoot, role, item.sample, redact, files[item.rel], previous, mounts, embedded));
    }
    entries.sort((a, b) => (rolePriority.get(a.role) ?? 9) - (rolePriority.get(b.role) ?? 9)
      || a.file.split('/').length - b.file.split('/').length || a.file.localeCompare(b.file));

    const baseline = {
      scanState,
      files,
      uncovered,
    };
    const repoIdentity = await detectRepoIdentity(root, deps.execReadonly);
    return {
      baseline,
      apps,
      repoIdentity,
      entries,
      scanState,
      uncovered,
      filteredStats,
      generated,
      excluded: filteredSummary(filteredStats),
      fingerprint: baselineFingerprint(baseline),
      scannedAt: new Date(now()).toISOString(),
      reusedFiles: present.filter(item => item.reused).length,
      limits: {
        maxFiles: limits.maxFiles,
        maxDepth: limits.maxDepth,
        maxTotalBytes: limits.maxTotalBytes,
        maxSingleFileBytes: limits.maxSingleFileBytes,
      },
    };
  }

  /**
   * Compare current local files against `baseline` using full content fingerprints.
   * Deletions are reported only when current enumeration is complete; rename pairing requires a
   * unique hash on both sides, so duplicated or edited content is never guessed as a rename.
   */
  async function checkChanges(realRoot, baseline, options = {}, signal) {
    if (!baseline || typeof baseline !== 'object' || !baseline.files || typeof baseline.files !== 'object') {
      throw moduleMapError('invalid_request', 'a valid baseline with file fingerprints is required', 400);
    }
    const before = baseline.files;
    const discovery = await discover(realRoot, { ...options.discovery, previous: before, quick: options.mode === 'quick' }, signal);
    const current = discovery.baseline.files;
    const beforePaths = Object.keys(before);
    const currentPaths = Object.keys(current);
    const currentSet = new Set(currentPaths);
    const addedInitial = currentPaths.filter((path) => before[path] === undefined && noiseCategoryFor(path) === null).sort();
    const modified = currentPaths.filter(path => noiseCategoryFor(path) === null && before[path]
      && (before[path].sha256 !== current[path].sha256 || before[path].appRoot !== current[path].appRoot || before[path].mountHash !== current[path].mountHash)).sort();
    const complete = discovery.scanState === 'complete';
    const deletedInitial = [];
    if (complete) {
      const root = await canonicalRootOf(realRoot);
      for (const file of beforePaths.sort()) {
        if (currentSet.has(file) || noiseCategoryFor(file) !== null ||
          discovery.generated.some(dir => file.startsWith(dir))) continue;
        const path = safeRelative(root, file);
        if (!path) continue;
        if (discovery.uncovered.some(u => file === u.path || file.startsWith(u.path + '/'))) {
          discovery.scanState = discovery.baseline.scanState = 'skipped';
          continue;
        }
        try { await lstat(path); }
        catch (error) {
          if (error.code === 'ENOENT') deletedInitial.push(file);
          else discovery.uncovered.push({ path: file, reason: 'absence_unconfirmed' });
        }
      }
    }
    if (discovery.scanState !== 'complete') deletedInitial.length = 0;
    const paired = pairUniqueRenames(addedInitial, deletedInitial, current, before);

    const changedPaths = new Set([
      ...paired.added,
      ...modified,
      ...paired.deleted,
      ...paired.renamed.flatMap((item) => [item.from, item.to]),
    ]);
    const beforeDirs = directoriesOf(beforePaths);
    const currentDirs = directoriesOf(currentPaths);
    const addedDirectories = [...currentDirs].filter((path) => !beforeDirs.has(path)).sort();
    const snapshotIdentity = options.snapshot?.repoIdentity ?? baseline.repoIdentity;
    const identityConflict = Boolean(snapshotIdentity && discovery.repoIdentity
      && snapshotIdentity.vcs !== 'none' && discovery.repoIdentity.vcs !== 'none'
      && snapshotIdentity.id !== 'unknown' && discovery.repoIdentity.id !== 'unknown'
      && (snapshotIdentity.vcs !== discovery.repoIdentity.vcs || snapshotIdentity.id !== discovery.repoIdentity.id));

    return {
      reusedFiles: discovery.reusedFiles,
      fingerprintVerified: !discovery.reusedFiles,
      identityVerified: discovery.repoIdentity?.id !== 'unknown',
      mode: options.mode === 'quick' ? 'quick' : 'full',
      added: paired.added,
      unresolved: (options.snapshot?.coverage?.uncovered ?? [])
        .filter(item => item.reason === 'unresolved' && (paired.added.includes(item.path) || modified.includes(item.path)))
        .map(item => item.path),
      modified,
      deleted: paired.deleted,
      renamed: paired.renamed,
      addedDirectories,
      affectedNodeIds: affectedNodesForPaths(options.snapshot, changedPaths),
      identityConflict,
      scanState: discovery.scanState,
      uncovered: discovery.uncovered,
      ...(options.mode === 'quick' ? {} : { discovery }),
      deletionSafety: discovery.scanState === 'complete' ? 'complete' : 'deletions_suppressed_incomplete_scan',
      fingerprint: discovery.fingerprint,
    };
  }

  function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function symbolMatcher(symbol) {
    if (typeof symbol !== 'string' || symbol.trim() === '') return undefined;
    const trimmed = symbol.trim();
    if (/^[A-Za-z_$][\w$]*$/.test(trimmed)) return new RegExp(`(?<![\\w$])${escapeRegExp(trimmed)}(?![\\w$])`);
    return new RegExp(escapeRegExp(trimmed));
  }

  /**
   * Independently verify evidence items in batches without the 60-file flow cap.
   * File existence, line presence and symbol match are reported separately; unreadable or
   * truncated files never get upgraded to `located` merely because their path exists.
   */
  async function verifyEvidenceBatch(realRoot, evidenceItems, options = {}, signal) {
    if (!Array.isArray(evidenceItems)) throw moduleMapError('invalid_request', 'evidenceItems must be an array', 400);
    const root = await canonicalRootOf(realRoot);
    const batchSize = Math.max(1, Number.isInteger(options.batchSize) ? options.batchSize : 50);
    const batches = [];
    for (let at = 0; at < evidenceItems.length; at += batchSize) batches.push(evidenceItems.slice(at, at + batchSize));
    const verifiedBatches = [];
    for (const batch of batches) {
      throwIfAborted(signal);
      const verified = await mapLimit(batch, VERIFY_CONCURRENCY, async (item) => {
        throwIfAborted(signal);
        const next = { ...(item ?? {}) };
        const checkedAt = new Date(now()).toISOString();
        if (!item || typeof item !== 'object' || typeof item.file !== 'string') {
          return { ...next, status: 'unchecked', verification: { checkedAt, fileExists: false, invalid: true } };
        }
        const rel = posixPath(item.file);
        if (isSecretFile(rel)) {
          return {
            ...next,
            status: 'unchecked',
            verification: { checkedAt, fileExists: false, secretExcluded: true },
          };
        }
        const requested = safeRelative(root, rel);
        if (requested === undefined) {
          return {
            ...next,
            status: 'unchecked',
            verification: { checkedAt, fileExists: false, outsideRoot: true },
          };
        }
        let realFile;
        try {
          realFile = await realpath(requested);
        } catch {
          return { ...next, status: 'missing', verification: { checkedAt, fileExists: false } };
        }
        if (!insideRoot(root, realFile) || realFile !== requested) {
          return {
            ...next,
            status: 'unchecked',
            verification: { checkedAt, fileExists: false, outsideRoot: true },
          };
        }
        let info;
        try {
          const fileStat = await stat(realFile);
          if (!fileStat.isFile()) throw new Error('not a regular file');
          info = await readTextCapture(realFile, options.maxBytes ?? VERIFY_TEXT_BYTES, options.baseline?.files?.[rel]?.sha256);
        } catch (error) {
          return {
            ...next,
            status: 'unchecked',
            verification: { checkedAt, fileExists: false, unreadable: error?.code ?? 'unknown' },
          };
        }
        const lines = info.text.split('\n');
        const matcher = symbolMatcher(next.symbol);
        const lineIndex = Number.isInteger(next.line) && next.line > 0 ? next.line - 1 : undefined;
        const lineExists = lineIndex !== undefined && lineIndex < lines.length;
        let symbolMatched;
        let lineMatched;
        let correctedLine;
        if (matcher) {
          if (lineExists && matcher.test(lines[lineIndex])) {
            symbolMatched = true;
            lineMatched = true;
          } else {
            const foundAt = lines.findIndex((line) => matcher.test(line));
            symbolMatched = foundAt !== -1;
            lineMatched = false;
            if (foundAt !== -1) correctedLine = foundAt + 1;
          }
        } else {
          lineMatched = lineIndex === undefined || lineExists;
        }
        if (correctedLine !== undefined) {
          next.line = correctedLine;
          next.lineCorrected = true;
          lineMatched = true;
        }
        const insufficientText = info.truncated && matcher && !symbolMatched;
        let status = next.status;
        if (insufficientText) {
          status = next.status === 'missing' ? 'missing' : 'unchecked';
        } else if (matcher && !symbolMatched) {
          status = 'inferred';
        } else if (!lineMatched) {
          status = 'inferred';
        } else {
          status = 'located';
        }
        if (next.status === 'unchecked' && insufficientText) status = 'unchecked';
        const evidenceLevel = matcher && symbolMatched
          ? (lineIndex !== undefined ? 'symbol_line' : 'symbol')
          : lineIndex !== undefined && lineExists ? 'line' : 'file';
        return {
          ...next,
          status,
          verification: {
            checkedAt,
            fileExists: true,
            ...(info.unchanged !== undefined ? { unchanged: info.unchanged } : {}),
            evidenceLevel,
            lineChecked: lineIndex !== undefined,
            lineMatched,
            symbolChecked: Boolean(matcher),
            ...(matcher ? { symbolMatched } : {}),
            ...(info.truncated ? { truncated: true } : {}),
          },
        };
      });
      verifiedBatches.push(...verified);
    }
    return verifiedBatches;
  }

  function descendantIds(nodes, nodeId) {
    const children = new Map();
    for (const node of nodes) {
      const parent = node.parentId ?? null;
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(node.id);
    }
    const result = [];
    const queue = [nodeId];
    const seen = new Set();
    while (queue.length) {
      const id = queue.shift();
      if (seen.has(id)) continue;
      seen.add(id);
      result.push(id);
      queue.push(...(children.get(id) ?? []));
    }
    return result;
  }

  // Both the paginated view and the chat shortlist must use the same descendant scope.
  function nodeEvidence(snapshot, nodeId, file) {
    if (!snapshot || !Array.isArray(snapshot.nodes) || !Array.isArray(snapshot.evidence)) {
      throw moduleMapError('invalid_request', 'a valid snapshot with nodes and evidence is required', 400);
    }
    const node = snapshot.nodes.find((item) => item.id === nodeId);
    if (!node) throw moduleMapError('map_not_found', `module map node "${String(nodeId)}" not found`, 404);
    const ids = new Set(node.kind === 'module' ? descendantIds(snapshot.nodes, nodeId) : [nodeId]);
    const evidenceById = new Map(snapshot.evidence.map((item) => [item.id, item]));
    const byIdentity = new Map();
    for (const current of snapshot.nodes) {
      if (!ids.has(current.id)) continue;
      for (const evidenceId of current.evidenceIds ?? []) {
        const evidence = evidenceById.get(evidenceId);
        if (!evidence || (file && evidence.file !== file)) continue;
        const key = [evidence.file, evidence.role, evidence.line ?? 0, evidence.symbol ?? ''].join('\0');
        const existing = byIdentity.get(key);
        if (existing) {
          if (!existing.nodeIds.includes(current.id)) existing.nodeIds.push(current.id);
          if (!existing.evidenceIds.includes(evidence.id)) existing.evidenceIds.push(evidence.id);
        } else {
          byIdentity.set(key, { ...evidence, evidenceIds: [evidence.id], nodeIds: [current.id] });
        }
      }
    }
    return [...byIdentity.values()];
  }

  async function getNodeFiles(snapshot, nodeId, pagination = {}) {
    const offset = Math.max(0, Number.isInteger(pagination.offset) ? pagination.offset : 0);
    const limit = Math.min(
      MAX_NODE_FILES_LIMIT,
      Math.max(1, Number.isInteger(pagination.limit) ? pagination.limit : DEFAULT_NODE_FILES_LIMIT),
    );
    const all = nodeEvidence(snapshot, nodeId, pagination.file).sort((a, b) => String(a.file).localeCompare(String(b.file))
      || (a.line ?? 0) - (b.line ?? 0) || String(a.role).localeCompare(String(b.role)));
    return {
      items: all.slice(offset, offset + limit),
      total: all.length,
      hasMore: offset + limit < all.length,
    };
  }

  return {
    discover,
    checkChanges,
    verifyEvidenceBatch,
    nodeEvidence,
    getNodeFiles,
  };
}
