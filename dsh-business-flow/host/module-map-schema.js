/**
 * System Module Map — shared schema constants, key derivation, and structural validators.
 *
 * Single source of truth for Host modules (`module-map-store.js`, `module-map-scanner.js`,
 * `module-map-engine.js`, `module-map-router.js`) and contract tests.
 * No side effects or disk I/O in this file.
 */

import { createHash } from 'node:crypto';

export const MODULE_MAP_FORMAT_VERSION = 1;
export const MODULE_MAP_RULES_VERSION = 3;
export const MAX_API_ENDPOINTS_PER_FILE = 16;

export const NODE_KINDS = Object.freeze(['module', 'page', 'feature', 'api_summary']);
export const NODE_KIND_SET = new Set(NODE_KINDS);

export const NODE_TAGS = Object.freeze(['middleware']);
export const NODE_TAG_SET = new Set(NODE_TAGS);

export const EVIDENCE_STATUSES = Object.freeze(['located', 'inferred', 'unchecked', 'missing']);
export const EVIDENCE_STATUS_SET = new Set(EVIDENCE_STATUSES);

export const EVIDENCE_ROLES = Object.freeze([
  'page_entry',
  'route',
  'service',
  'gateway',
  'task',
  'api',
  'config',
  'other',
]);
export const EVIDENCE_ROLE_SET = new Set(EVIDENCE_ROLES);

export const SCAN_STATES = Object.freeze(['complete', 'truncated', 'skipped']);
export const SCAN_STATE_SET = new Set(SCAN_STATES);

export const CHECK_MODES = Object.freeze(['quick', 'full']);
export const CHECK_MODE_SET = new Set(CHECK_MODES);

export const CHANGE_OUTCOMES = Object.freeze(['changed', 'no_op', 'unresolved']);
export const CHANGE_OUTCOME_SET = new Set(CHANGE_OUTCOMES);

export const DELETE_SCOPES = Object.freeze(['map', 'project']);
export const DELETE_SCOPE_SET = new Set(DELETE_SCOPES);

export const DEFAULT_NODE_FILES_LIMIT = 50;
export const MAX_NODE_FILES_LIMIT = 200;

/** Structured error for module-map routes; preserves HTTP status and machine-readable code. */
export function moduleMapError(code, message, status = 400, details) {
  const error = new Error(`business-flow[modules]: ${message}`);
  error.code = code;
  error.status = status;
  if (details !== undefined) error.details = details;
  return error;
}

/**
 * Normalize user grouping instruction without altering its meaning:
 * unify CRLF/CR to LF and trim leading/trailing whitespace only.
 */
export function normalizeInstruction(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\r\n?/g, '\n').trim();
}

/** Deterministic hex digest for a normalized instruction. */
export function instructionHash(normalizedInstruction) {
  const normalized = normalizeInstruction(normalizedInstruction);
  // Even the empty/default instruction uses the same strict 16-hex-digit key shape,
  // so a mapId can always be validated before it is ever concatenated into a path.
  return createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16);
}

export const MAP_ID_RE = /^[0-9a-f]{16}$/;

export function assertValidMapId(mapId) {
  if (typeof mapId !== 'string' || !MAP_ID_RE.test(mapId)) {
    throw moduleMapError('invalid_request', 'mapId must be exactly 16 lowercase hexadecimal characters', 400);
  }
  return mapId;
}

/** Deterministic hex digest for a canonical project real root. */
export function projectRootHash(realRoot) {
  const canonical = typeof realRoot === 'string' ? realRoot.trim() : '';
  if (canonical === '') throw moduleMapError('invalid_project', 'canonical project realRoot is required', 400);
  return createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 16);
}

/**
 * Storage isolation key: derived strictly from canonical realRoot + instructionHash.
 * Branch, HEAD, and SVN revision are intentionally excluded.
 */
export function storageKeyFor(realRoot, rawInstruction = '') {
  const normalizedInstruction = normalizeInstruction(rawInstruction);
  const instHash = instructionHash(normalizedInstruction);
  const rootHash = projectRootHash(realRoot);
  return {
    rootHash,
    instructionHash: instHash,
    normalizedInstruction,
    mapId: instHash,
    compositeKey: `${rootHash}/${instHash}`,
  };
}


/** Stable fingerprint of a baseline's path/content map; used for CAS and draft resume checks. */
export function baselineFingerprint(baseline) {
  const files = baseline && typeof baseline === 'object' && baseline.files && typeof baseline.files === 'object'
    ? baseline.files
    : {};
  const rows = Object.keys(files).sort().map((path) => {
    const item = files[path] ?? {};
    return `${path}\0${String(item.sha256 ?? '')}\0${String(item.size ?? '')}`;
  });
  return createHash('sha256').update(rows.join('\n'), 'utf8').digest('hex');
}

/**
 * Basic instruction safety check before persisting or sending to a model.
 * Covers common cloud, source-control, chat, package-registry and provider token shapes in
 * addition to secret-looking key/value pairs. This is a conservative pre-persistence fence,
 * not a substitute for file-content redaction.
 */
const TOKEN_SHAPE_RE = /\b(?:sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{30,}|glpat-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|npm_[A-Za-z0-9]{36,}|AIza[0-9A-Za-z_-]{35}|ya29\.[0-9A-Za-z_-]{20,})\b/i;
const INSTRUCTION_SECRET_RE = /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key|client[_-]?secret)\s*[:=]\s*\S{4,})/i;

export function checkInstructionSafety(rawInstruction) {
  const normalized = normalizeInstruction(rawInstruction);
  if (normalized.length > 4000) {
    return { ok: false, code: 'invalid_instruction', message: 'instruction exceeds 4000 characters', normalized };
  }
  if (TOKEN_SHAPE_RE.test(normalized) || INSTRUCTION_SECRET_RE.test(normalized) || /\bBearer\s+\S+|:\/\/[^\s/]+@|(?:token|password|secret|api[_-]?key)['"]?\s*[:=]\s*\S+/i.test(normalized)) {
    return {
      ok: false,
      code: 'instruction_contains_secret',
      message: 'instruction appears to contain credentials or secrets; remove them before continuing',
      normalized,
    };
  }
  return { ok: true, normalized };
}

/** Validate one evidence record against the module-map contract. */
export function validateEvidence(item) {
  const errors = [];
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    return ['evidence must be an object'];
  }
  if (typeof item.id !== 'string' || item.id.trim() === '') errors.push('evidence.id must be a non-empty string');
  if (typeof item.appRoot !== 'string') errors.push('evidence.appRoot must be a string');
  if (typeof item.file !== 'string' || item.file.trim() === '') errors.push('evidence.file must be a non-empty string');
  if (!EVIDENCE_ROLE_SET.has(item.role)) errors.push(`evidence.role invalid: ${String(item.role)}`);
  if (!EVIDENCE_STATUS_SET.has(item.status)) errors.push(`evidence.status invalid: ${String(item.status)}`);
  if (item.line !== undefined && (!Number.isInteger(item.line) || item.line < 1)) {
    errors.push('evidence.line must be a positive integer when provided');
  }
  if (item.symbol !== undefined && typeof item.symbol !== 'string') {
    errors.push('evidence.symbol must be a string when provided');
  }
  if (item.route !== undefined && typeof item.route !== 'string') {
    errors.push('evidence.route must be a string when provided');
  }
  if (item.registered !== undefined && typeof item.registered !== 'string') {
    errors.push('evidence.registered must be a string when provided');
  }
  return errors;
}

/** Validate one tree node against the module-map contract. */
export function validateNode(node) {
  const errors = [];
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return ['node must be an object'];
  }
  if (typeof node.id !== 'string' || node.id.trim() === '') errors.push('node.id must be a non-empty string');
  if (node.parentId !== null && node.parentId !== undefined && typeof node.parentId !== 'string') {
    errors.push('node.parentId must be null or string');
  }
  if (!NODE_KIND_SET.has(node.kind)) errors.push(`node.kind invalid: ${String(node.kind)}`);
  if (typeof node.name !== 'string' || node.name.trim() === '') errors.push('node.name must be a non-empty string');
  if (typeof node.summary !== 'string') errors.push('node.summary must be a string');
  if (node.tags !== undefined) {
    if (!Array.isArray(node.tags) || node.tags.some((tag) => !NODE_TAG_SET.has(tag))) {
      errors.push('node.tags must only contain allowed NODE_TAGS');
    }
  }
  if (node.alsoUsedIn !== undefined && (!Array.isArray(node.alsoUsedIn) || node.alsoUsedIn.some((id) => typeof id !== 'string'))) {
    errors.push('node.alsoUsedIn must be an array of node IDs');
  }
  if (node.apiRefs !== undefined && (!Array.isArray(node.apiRefs) || node.apiRefs.some((id) => typeof id !== 'string'))) {
    errors.push('node.apiRefs must be an array of API group IDs');
  }
  if (!Array.isArray(node.evidenceIds) || node.evidenceIds.some((id) => typeof id !== 'string')) {
    errors.push('node.evidenceIds must be an array of evidence IDs');
  }
  return errors;
}

/**
 * Validate a complete published snapshot (map metadata + nodes + evidence + baseline).
 * Enforces structural invariants: unique node IDs, acyclic parentId links, at most one
 * `api_summary` node, valid evidence references, and format version compatibility.
 */
export function validateMapSnapshot(snapshot) {
  const errors = [];
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return { valid: false, errors: ['snapshot must be an object'] };
  }
  if (snapshot.formatVersion !== MODULE_MAP_FORMAT_VERSION) {
    errors.push(`unsupported formatVersion: ${String(snapshot.formatVersion)}`);
  }
  if (!Number.isInteger(snapshot.rulesVersion) || snapshot.rulesVersion < 1
      || snapshot.rulesVersion > MODULE_MAP_RULES_VERSION) {
    errors.push('unsupported rulesVersion');
  }
  if (typeof snapshot.realRoot !== 'string' || snapshot.realRoot.trim() === '') {
    errors.push('realRoot must be a non-empty string');
  }
  if (!MAP_ID_RE.test(snapshot.mapId) || snapshot.mapId !== instructionHash(snapshot.instruction)) {
    errors.push('mapId must match the normalized instruction');
  }
  if (typeof snapshot.instruction !== 'string' || !checkInstructionSafety(snapshot.instruction).ok) {
    errors.push('instruction must be a string');
  }
  if (!Number.isInteger(snapshot.version) || snapshot.version < 1) {
    errors.push('version must be a positive integer');
  }
  if (typeof snapshot.generatedAt !== 'string' || snapshot.generatedAt.trim() === '') {
    errors.push('generatedAt must be an ISO timestamp string');
  }

  const evidenceMap = new Map();
  if (!Array.isArray(snapshot.evidence)) {
    errors.push('evidence must be an array');
  } else {
    for (const ev of snapshot.evidence) {
      const evErrors = validateEvidence(ev);
      if (evErrors.length > 0) {
        errors.push(...evErrors);
      } else if (evidenceMap.has(ev.id)) {
        errors.push(`duplicate evidence.id: ${ev.id}`);
      } else {
        evidenceMap.set(ev.id, ev);
      }
    }
  }

  const nodeMap = new Map();
  let apiSummaryCount = 0;
  if (!Array.isArray(snapshot.nodes)) {
    errors.push('nodes must be an array');
  } else {
    for (const node of snapshot.nodes) {
      const nodeErrors = validateNode(node);
      if (nodeErrors.length > 0) {
        errors.push(...nodeErrors);
        continue;
      }
      if (nodeMap.has(node.id)) {
        errors.push(`duplicate node.id: ${node.id}`);
        continue;
      }
      if (node.kind === 'api_summary') apiSummaryCount += 1;
      nodeMap.set(node.id, node);
    }
  }

  if (apiSummaryCount > 1) {
    errors.push(`at most one api_summary node is allowed, found ${apiSummaryCount}`);
  }

  for (const node of nodeMap.values()) {
    if (node.parentId !== null && node.parentId !== undefined && !nodeMap.has(node.parentId)) {
      errors.push(`node ${node.id} references missing parentId ${node.parentId}`);
    }
    const parent = node.parentId == null ? null : nodeMap.get(node.parentId);
    if (node.kind === 'api_summary') {
      if (node.parentId !== null && node.parentId !== undefined) {
        errors.push(`api_summary node ${node.id} must be top-level`);
      }
    } else if (node.kind === 'module') {
      if (parent && (parent.kind !== 'module' || parent.parentId != null)) {
        errors.push(`module node ${node.id} exceeds the supported three-level hierarchy`);
      }
    } else if (!parent || parent.kind !== 'module') {
      errors.push(`leaf node ${node.id} must belong to a module`);
    }
    for (const evId of node.evidenceIds) {
      if (!evidenceMap.has(evId)) {
        errors.push(`node ${node.id} references missing evidenceId ${evId}`);
      }
    }
    for (const otherId of node.alsoUsedIn ?? []) {
      if (!nodeMap.has(otherId)) {
        errors.push(`node ${node.id} alsoUsedIn references missing node ${otherId}`);
      }
    }
    for (const id of node.apiRefs ?? []) {
      if (nodeMap.get(id)?.kind !== 'api_summary') errors.push('invalid API reference');
    }
    // Cycle detection along parentId chain.
    const seen = new Set([node.id]);
    let cursor = node.parentId;
    while (cursor !== null && cursor !== undefined) {
      if (seen.has(cursor)) {
        errors.push(`cycle detected in parentId chain involving ${node.id}`);
        break;
      }
      seen.add(cursor);
      cursor = nodeMap.get(cursor)?.parentId ?? null;
    }
  }

  if (!snapshot.baseline || typeof snapshot.baseline !== 'object' || Array.isArray(snapshot.baseline)) {
    errors.push('baseline must be an object');
  } else if (!SCAN_STATE_SET.has(snapshot.baseline.scanState)) {
    errors.push(`baseline.scanState invalid: ${String(snapshot.baseline.scanState)}`);
  } else {
    const files = snapshot.baseline.files;
    if (!files || typeof files !== 'object' || Array.isArray(files)) errors.push('invalid baseline file table');
    else {
      for (const [path, info] of Object.entries(files)) {
        if (!path || path.startsWith('/') || /[\\\0]|^[A-Za-z]:/.test(path) || path.split('/').includes('..')
            || !/^[a-f0-9]{64}$/.test(info?.sha256)) errors.push('invalid file fingerprint');
      }
      for (const e of evidenceMap.values()) {
        if (!Object.hasOwn(files, e.file)) errors.push('evidence file outside baseline');
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

function uniqueBy(items, keyOf, limit = 8) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const key = keyOf(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}

const SEARCH_TERM_MAX_COUNT = 24;
const SEARCH_TERM_MAX_CHARS = 120;
const SEARCH_TERM_TOTAL_CHARS = 720;
const SEARCH_CONTROL_RE = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g;
const SECRET_FILE_RE = new RegExp([
  String.raw`(^|/)\.env[^/]*(?:/|$)`,
  String.raw`(^|/)(?:secrets?|credentials?|\.ssh|\.aws|\.gnupg|\.npmrc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519))(?:[./]|$)`,
  String.raw`\.(?:pem|key|p12|jks|pfx|keystore)$`,
  String.raw`(?:^|/)(?:prod|production)\.[^/]+$`,
  String.raw`[-_.](?:prod|production)\.`,
].join('|'), 'i');

export function isSecretFile(path) {
  return TOKEN_SHAPE_RE.test(path) || SECRET_FILE_RE.test(String(path ?? '').replaceAll('\\', '/'));
}

const PRIVATE_KEY_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
const TOKEN_VALUES_RE = new RegExp(TOKEN_SHAPE_RE, 'gi');
// An escaped quote is part of the value. A captured prefix may end mid-literal.
const QUOTED_SECRET_RE = /((?:passw(?:or)?d|passphrase|secret|token|api[-_.]?key|access[-_.]?key|private[-_.]?key|credential)[\w.-]{0,40}["']?\s*[:=]\s*)(["'`])(?:\\[^\r\n]|(?!\2)[^\\\r\n])*(?:\2|\\?$)/gim;
const CONFIG_SECRET_RE = /^(\s*-?\s*["']?[\w.-]{0,60}(?:passw(?:or)?d|passphrase|secret|token|api[-_.]?key|access[-_.]?key|private[-_.]?key|credential)[\w.-]{0,40}["']?\s*[:=]\s*)\S.*$/gim;
const XML_SECRET_RE = /(<[\w.-]{0,60}(?:passw(?:or)?d|passphrase|secret|token|api[-_.]?key|access[-_.]?key|private[-_.]?key|credential)[\w.-]{0,40}>)[^<]*/gi;
const URL_PASSWORD_RE = /([a-z][a-z0-9+.-]*:\/\/[^\s:/@'"]+:)[^\s@/'"]+@/gi;
const BEARER_TOKEN_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const LONG_STRING_LITERAL_RE = /(["'`])([^"'`\n]{160,})\1/g;

/**
 * Blank credential-shaped values before project text is shown to a model or persisted in
 * diagnostic context. This single implementation is shared by flow excerpts and module-map
 * scanning/chat so a file cannot leak through one path merely because it uses another caller.
 */
export function redactSecrets(text) {
  return String(text)
    .replace(PRIVATE_KEY_RE, value => value.replace(/[^\r\n]+/g, '***'))
    .replace(QUOTED_SECRET_RE, '$1"***"')
    .replace(BEARER_TOKEN_RE, 'Bearer ***')
    .replace(LONG_STRING_LITERAL_RE, '$1***$1')
    .replace(URL_PASSWORD_RE, '$1***@')
    .replace(TOKEN_VALUES_RE, '***')
    .replace(CONFIG_SECRET_RE, '$1***')
    .replace(XML_SECRET_RE, '$1***');
}

function cleanSearchTerm(value) {
  if (typeof value !== 'string') return '';
  const text = value.replace(SEARCH_CONTROL_RE, ' ').replace(/\s+/g, ' ').trim();
  if (text === '' || text.includes('://') || !checkInstructionSafety(text).ok) return '';
  return text.slice(0, SEARCH_TERM_MAX_CHARS);
}

function fileSearchTerm(file) {
  if (typeof file !== 'string' || file.trim() === '' || /[\\\0]/.test(file) || file.startsWith('/') || /^[A-Za-z]:/.test(file)) return '';
  const parts = file.split('/');
  if (parts.includes('..') || isSecretFile(file)) return '';
  return cleanSearchTerm(parts.filter(Boolean).pop());
}

function publicApiPath(path) {
  if (typeof path !== 'string') return '';
  const clean = path.split(/[?#]/, 1)[0];
  if (!clean.startsWith('/') || clean.startsWith('//') || clean.includes('://') || !checkInstructionSafety(clean).ok) return '';
  return clean.replace(SEARCH_CONTROL_RE, ' ');
}

// Search terms are deliberately shallow: the client already aggregates page facts and
// descendant labels, so duplicating descendant evidence here would multiply the wire payload.
function compactSearchTerms(node, evidenceById) {
  const terms = [];
  const seen = new Set();
  let totalChars = 0;
  const add = term => {
    if (term === '') return;
    const key = term.toLowerCase();
    if (seen.has(key) || terms.length >= SEARCH_TERM_MAX_COUNT || totalChars + term.length > SEARCH_TERM_TOTAL_CHARS) return;
    seen.add(key);
    terms.push(term);
    totalChars += term.length;
  };
  for (const evidenceId of Array.isArray(node.evidenceIds) ? node.evidenceIds : []) {
    if (terms.length >= SEARCH_TERM_MAX_COUNT || totalChars >= SEARCH_TERM_TOTAL_CHARS) break;
    const item = evidenceById.get(evidenceId);
    if (!item || typeof item !== 'object') continue;
    const fileTerm = fileSearchTerm(item.file);
    if (fileTerm === '') continue;
    add(fileTerm);
    add(cleanSearchTerm(item.symbol));
    for (const endpoint of Array.isArray(item.apiEndpoints) ? item.apiEndpoints : []) {
      add(publicApiPath(endpoint?.path).slice(0, SEARCH_TERM_MAX_CHARS));
    }
  }
  return terms;
}

function uiFactsForEvidence(evidence, legacy) {
  const facts = Array.isArray(evidence?.uiEntries)
    ? evidence.uiEntries.filter(item => item && typeof item === 'object')
    : [];
  const hasPageFact = facts.some(item => item.kind === 'page');
  if (legacy && evidence?.role === 'page_entry' && !hasPageFact && /\.(?:[jt]sx|vue|svelte|html?|astro)$/i.test(evidence.file)
    && !/(?:^|\/)(?:components?\/|(?:electron-)?main\.)/i.test(evidence.file)) {
    facts.push({
      kind: 'page',
      ...(typeof evidence.symbol === 'string' ? { name: evidence.symbol, symbol: evidence.symbol } : {}),
      ...(typeof evidence.route === 'string' ? { route: evidence.route } : {}),
      ...(Number.isInteger(evidence.line) ? { line: evidence.line } : {}),
      realEntry: true,
      evidence: 'legacy_role',
    });
  }
  return facts;
}

function collectNodeEvidence(snapshot, nodeId, nodeById, evidenceById, children) {
  const nodes = [];
  const queue = [nodeId];
  const seen = new Set();
  while (queue.length) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    nodes.push(nodeById.get(id));
    queue.push(...(children.get(id) ?? []));
  }
  const byIdentity = new Map();
  for (const node of nodes) {
    for (const evidenceId of node?.evidenceIds ?? []) {
      const evidence = evidenceById.get(evidenceId);
      if (!evidence) continue;
      const key = [evidence.file, evidence.role, evidence.line ?? 0, evidence.symbol ?? '', evidence.service ?? ''].join('\0');
      if (!byIdentity.has(key)) byIdentity.set(key, evidence);
    }
  }
  return [...byIdentity.values()];
}

// The preview RPC names a file, not a route. An explicit file choice is safe
// only if that file identifies one static page across the entire map.
function previewFiles(snapshot) {
  const choices = new Map();
  if (snapshot.rulesVersion !== MODULE_MAP_RULES_VERSION) return choices;
  const pending = new Set((snapshot.coverage?.uncovered ?? []).map(entry => entry.path));
  // A static entry can also live under a feature or outside the assigned
  // tree. It is only a candidate until Page Preview verifies the app and route.
  function record(file, page, item) {
    if (page?.kind !== 'page' || typeof file !== 'string' || isSecretFile(file)) return;
    const key = JSON.stringify([page.name, page.route]);
    const hash = snapshot.baseline?.files?.[file]?.sha256;
    const previous = choices.get(file);
    if ((choices.has(file) && previous?.key !== key) || page.dynamicParams?.length || /[:*]/.test(page.route ?? '')) {
      choices.set(file, null);
      return;
    }
    const choice = previous ?? { key };
    if (page.evidence === 'static' && !pending.has(file) && /^[a-f0-9]{64}$/.test(hash)
      && (!item || (!item.legacyRole && item.verification?.fileExists))) {
      choice.candidate = { file, sha256: hash };
      if (item?.role === 'page_entry' && item.status === 'located') choice.target = choice.candidate;
    }
    choices.set(file, choice);
  }
  for (const item of snapshot.evidence ?? []) {
    for (const page of Array.isArray(item.uiEntries) ? item.uiEntries : []) record(item.file, page, item);
  }
  for (const page of snapshot.coverage?.unassignedPages ?? []) record(page.file, page);
  return choices;
}

function withCatalogTarget(page, choices) {
  const candidate = page.evidence === 'static' && choices.get(page.file)?.candidate;
  return candidate ? { ...page, catalogTarget: candidate } : page;
}

function aggregateNodeInsights(snapshot, node, nodeById, evidenceById, children, choices) {
  const evidence = collectNodeEvidence(snapshot, node.id, nodeById, evidenceById, children);
  const files = snapshot?.baseline?.files && typeof snapshot.baseline.files === 'object' ? snapshot.baseline.files : {};
  const uiFacts = [];
  const apiFacts = [];
  const domains = new Map();
  const services = new Set();
  let implementationFiles = 0;
  for (const item of evidence) {
    const facts = uiFactsForEvidence(item, snapshot.rulesVersion < MODULE_MAP_RULES_VERSION || item.legacyRole).map(fact => ({
      ...fact,
      file: item.file,
      status: item.status,
      verified: fact.evidence === 'static' && item.status === 'located' && item.verification?.fileExists === true,
      lineVerified: ['line', 'symbol', 'symbol_line'].includes(item.verification?.evidenceLevel),
      ...(files[item.file]?.sha256 ? { sha256: files[item.file].sha256 } : {}),
    }));
    uiFacts.push(...facts);
    if (Array.isArray(item.apiEndpoints) && !isSecretFile(item.file)) {
      for (const endpoint of item.apiEndpoints) {
        const path = publicApiPath(endpoint?.path);
        if (path) apiFacts.push({ ...endpoint, path, file: item.file });
      }
    }
    if (item.serviceImplementation) implementationFiles += 1;
    if (item.domain) domains.set(item.domain, true);
    if (item.service) services.add(item.service);
  }
  const uniqueUi = uniqueBy(uiFacts, item => [item.file, item.kind, item.name ?? '', item.route ?? '', item.line ?? 0].join('\0'), Infinity);
  const countKind = kind => uniqueBy(uniqueUi.filter(item => item.kind === kind), item => [item.file, item.name ?? '', item.route ?? ''].join('\0'), Infinity).length;
  const pageFacts = uniqueBy(uniqueUi.filter(item => item.kind === 'page'), item => [item.file, item.name ?? '', item.route ?? ''].join('\0'), Infinity);
  const entryFacts = uniqueBy(uniqueUi.filter(item => item.realEntry === true || item.kind === 'page' || item.kind === 'embedded_ui'), item => [item.file, item.kind, item.name ?? '', item.route ?? ''].join('\0'), Infinity);
  const candidateOf = item => ({
    file: item.file,
    ...(item.name ? { name: item.name } : {}),
    ...(item.route ? { route: item.route } : {}),
    ...(Number.isInteger(item.line) ? { line: item.line } : {}),
    ...(item.sha256 ? { sha256: item.sha256 } : {}),
    verified: item.verified === true,
    lineVerified: item.lineVerified === true,
    ...(item.lazy ? { lazy: true } : {}),
    ...(item.conditional ? { conditional: true } : {}),
  });
  const directCandidates = entryFacts.filter(item => item.kind === 'page' && !(Array.isArray(item.dynamicParams) && item.dynamicParams.length));
  const dynamicCandidates = entryFacts.filter(item => item.kind === 'page' && Array.isArray(item.dynamicParams) && item.dynamicParams.length);
  const previewCandidates = uniqueBy(directCandidates, item => `${item.file}\0${item.route ?? ''}`, 5).map(candidateOf);
  const dynamicRouteCandidates = uniqueBy(dynamicCandidates, item => `${item.file}\0${item.route ?? ''}`, 5).map(item => ({
    ...candidateOf(item),
    dynamicParams: item.dynamicParams,
  }));
  const previewState = previewCandidates.some(item => item.verified)
    ? 'candidates'
    : dynamicRouteCandidates.length
      ? 'dynamic_params'
      : previewCandidates.length
        ? 'unverified'
        : 'none';
  const hasFrontend = uniqueUi.some(item => ['page', 'embedded_ui', 'panel', 'dialog', 'component', 'app_bootstrap'].includes(item.kind));
  const ui = hasFrontend ? {
    hasFrontend: true,
    pageCount: pageFacts.length,
    ...(pageFacts.length ? { pages: pageFacts.map(({sha256, ...page}) => {
      const target = page.verified && node.kind === 'page' && choices.get(page.file)?.target;
      return target ? { ...page, previewTarget: target } : withCatalogTarget(page, choices);
    }) } : {}),
    embedded: uniqueUi.filter(x => x.kind === "embedded_ui").map(({sha256, ...item}) => item),
    embeddedCount: countKind('embedded_ui'),
    panelCount: countKind('panel'),
    dialogCount: countKind('dialog'),
    componentCount: countKind('component'),
    mainProcessCount: countKind('main_process') + countKind('app_bootstrap') + countKind('service'),
    needsVerificationCount: uniqueUi.filter(item => item.verified !== true).length,
    previewState,
    ...(previewCandidates.length ? { previewCandidates } : {}),
    ...(dynamicRouteCandidates.length ? { dynamicRouteCandidates } : {}),
  } : null;
  const endpoints = uniqueBy(apiFacts, item => [item.file, item.method, item.path, item.line ?? 0].join('\0'), Infinity);
  const apiEvidenceCount = evidence.filter(item => item.role === 'api').length;
  const api = endpoints.length || apiEvidenceCount || implementationFiles ? {
    endpointCount: endpoints.length,
    ...(evidence.some(item => item.apiEndpoints?.length >= MAX_API_ENDPOINTS_PER_FILE) ? { endpointCountLimited: true } : {}),
    evidenceCount: apiEvidenceCount,
    implementationCount: Math.max(implementationFiles, endpoints.length ? new Set(endpoints.map(item => item.file)).size : 0),
    domains: [...domains.keys()].slice(0, 6),
    services: [...services].slice(0, 6),
    ...(endpoints.length ? { endpoints: endpoints.slice(0, 6).map(item => ({
      method: item.method, path: item.path, file: item.file, line: item.line, framework: item.framework,
    })) } : {}),
  } : null;
  return { ui, api, fileCount: new Set(evidence.map(item => item.file)).size };
}

function mapIndexes(snapshot) {
  const choices = previewFiles(snapshot);
  const evidenceById = new Map((Array.isArray(snapshot.evidence) ? snapshot.evidence : [])
    .map((item) => [item.id, item]));
  const nodeById = new Map((Array.isArray(snapshot.nodes) ? snapshot.nodes : [])
    .map((item) => [item.id, item]));
  const children = new Map();
  for (const node of Array.isArray(snapshot.nodes) ? snapshot.nodes : []) {
    const parent = node.parentId ?? null;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(node.id);
  }
  return { nodeById, evidenceById, children, choices };
}

// Use the exact same page ordering as the client, projecting only the selected branch.
export function nodeUi(snapshot, node) {
  const { nodeById, evidenceById, children, choices } = mapIndexes(snapshot);
  return aggregateNodeInsights(snapshot, node, nodeById, evidenceById, children, choices).ui;
}

/**
 * Project a full on-disk snapshot into the compact wire payload returned to the Client.
 * Omits baseline file fingerprints and full evidence lists so responses stay small;
 * node file details are fetched on demand via `/modules/node-files`.
 */
export function toCompactTree(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const { nodeById, evidenceById, children, choices } = mapIndexes(snapshot);
  const nodes = Array.isArray(snapshot.nodes)
    ? snapshot.nodes.map((node) => {
      const insights = aggregateNodeInsights(snapshot, node, nodeById, evidenceById, children, choices);
      const page = insights.ui?.pages?.length === 1 ? insights.ui.pages[0] : null;
      const hasTarget = node.previewTarget && page?.previewTarget
        && page.file === node.previewTarget.file && page.previewTarget.sha256 === node.previewTarget.sha256;
      return {
        id: node.id,
        parentId: node.parentId ?? null,
        kind: node.kind,
        name: node.name,
        summary: node.summary ?? '',
        tags: Array.isArray(node.tags) ? [...node.tags] : [],
        alsoUsedIn: Array.isArray(node.alsoUsedIn) ? [...node.alsoUsedIn] : [],
        apiRefs: Array.isArray(node.apiRefs) ? [...node.apiRefs] : [],
        evidenceCount: Array.isArray(node.evidenceIds) ? node.evidenceIds.length : 0,
        fileCount: insights.fileCount,
        needsVerification: Boolean(node.needsVerification),
        searchTerms: compactSearchTerms(node, evidenceById),
        ...(node.kind === 'page' && hasTarget ? { previewTarget: node.previewTarget } : {}),
        ...(insights.ui ? { ui: insights.ui } : {}),
        ...(insights.api ? { api: insights.api } : {}),
      };
    })
    : [];
  return {
    formatVersion: snapshot.formatVersion,
    rulesVersion: snapshot.rulesVersion,
    needsUpgrade: snapshot.rulesVersion < MODULE_MAP_RULES_VERSION || snapshot.evidence?.some(e => e.legacyRole) === true,
    mapId: snapshot.mapId,
    realRoot: snapshot.realRoot,
    repoIdentity: snapshot.repoIdentity ?? null,
    instruction: snapshot.instruction ?? '',
    version: snapshot.version,
    generatedAt: snapshot.generatedAt,
    canUndo: Boolean(snapshot.canUndo),
    ...(snapshot.lastRun && Number.isSafeInteger(snapshot.lastRun.requests) && Number.isSafeInteger(snapshot.lastRun.inputChars)
      ? { lastRun: { requests: snapshot.lastRun.requests, inputChars: snapshot.lastRun.inputChars,
        ...(Number.isSafeInteger(snapshot.lastRun.totalTokens) ? { totalTokens: snapshot.lastRun.totalTokens } : {}) } } : {}),
    coverage: snapshot.coverage ? {
      ...snapshot.coverage,
      ...(snapshot.coverage.unassignedPages ? {
        unassignedPages: snapshot.coverage.unassignedPages.map(page => withCatalogTarget(page, choices)),
      } : {}),
    } : { apps: [], excluded: [], uncovered: [], scanState: snapshot.baseline?.scanState ?? 'complete' },
    totalFileCount: new Set((Array.isArray(snapshot.evidence) ? snapshot.evidence : []).map(item => item.file).filter(Boolean)).size,
    nodes,
  };
}
