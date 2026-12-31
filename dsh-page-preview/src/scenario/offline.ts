/** §7.2 本地预览只在自有 worker 物化临时响应。显式场景和项目处理器优先。 */
import { identityPath as account, simulatedUser } from '../shared/offline.ts'
import type { OfflineProfile, Recipe, Variant } from '../shared/offline.ts'
import type { HttpFixture, ScenarioConfig } from '../shared/config/schema.ts'
import { collectFixtureSources, type FixtureCache } from './fixture-sources.ts'
import { matchHttpPath } from './http-matcher.ts'
import type { ProjectHandler } from './handlers.ts'

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
// 仅当前 worker 内生成的只读请求。项目 fixture 不能通过伪造来源字符串取消写入警告。
const syntheticReads = new WeakMap<HttpFixture, Recipe>()

export function syntheticRead(fixture: HttpFixture) { return syntheticReads.has(fixture) }

export function acceptsBody(fixture: HttpFixture, body: unknown) {
  const recipe = syntheticReads.get(fixture)
  if (recipe?.method !== 'POST') return true
  if (!recipe.bodyKeys || (body !== undefined && !record(body))) return false
  if (record(body) && Object.values(body).some(value => !['string', 'number', 'boolean'].includes(typeof value))) {
    return false
  }
  const keys = Object.keys(body ?? {}).sort()
  return keys.length === recipe.bodyKeys.length && keys.every((key, i) => key === recipe.bodyKeys?.[i])
}
const risky = /^(?:__proto__|constructor|prototype|password|authorization|cookie|secret|.*token|api[_-]?key)$/i

function changeList(value: unknown, mode: Variant['sample'], depth = 0, payload?: string): unknown {
  if (depth > 3) return value
  if (Array.isArray(value)) {
    if (mode === 'empty') return []
    if (mode === 'many' && value.length && JSON.stringify(value[0]).length < 8192) {
      return Array.from({ length: 100 }, (_, index) => {
        const row: unknown = value[0]
        if (!record(row)) return row
        const id = typeof row.id === 'number' ? index + 1 : 'sample-' + (index + 1)
        return 'id' in row ? { ...row, id } : { ...row }
      })
    }
    return value
  }
  if (!record(value)) return value
  const updated = { ...value }
  for (const key of payload ? new Set([...LIST_KEYS, payload]) : LIST_KEYS) {
    if (!(key in value)) continue
    const next = changeList(value[key], mode, depth + 1)
    updated[key] = next
    if (Array.isArray(next) && typeof updated.total === 'number') updated.total = next.length
  }
  return updated
}

function vary(fixture: HttpFixture, mode: Variant['sample'], syntheticList = false, payload?: string): HttpFixture {
  const { response } = fixture
  if (!syntheticList && (fixture.method.toUpperCase() !== 'GET' || account.test(fixture.path))) return fixture
  if (mode === 'error') return { ...fixture, envelope: false, response: { status: 503,
    body: { message: 'Offline preview · simulated failure' } } }
  if (mode === 'loading') return { ...fixture, response: { ...response, delay: 8000 } }
  if (response.body === undefined || response.status !== 200) return fixture
  let body: unknown = response.body
  if (mode === 'empty' || mode === 'many') body = changeList(body, mode, 0, payload)
  if (mode === 'long') {
    body = JSON.parse(JSON.stringify(body, (key, value: unknown) =>
      typeof value === 'string' && /^(name|title|description|label|text|remark)$/i.test(key)
        ? value + ' · 预览长文本'.repeat(10) : value))
  }
  return { ...fixture, response: { ...response, body } }
}

function safeExample(body: unknown, limit: number) {
  try {
    const json = JSON.stringify(body, (key, value: unknown) => risky.test(key) ? undefined : value)
    if (json && json !== '{}' && Buffer.byteLength(json) <= limit) return json
  } catch { /* 循环 YAML 等无法安全物化，调用方保留未命中。 */ }
  return undefined
}

function materialize(profile: OfflineProfile, recipe: Recipe) {
  const { fields, listKey, wrapper, kind } = recipe
  let body: unknown = {}
  if (kind === 'identity') {
    const user = simulatedUser(profile)
    if (profile.variant.access === 'all' && !user.roles.length) user.roles.push('preview')
    body = Object.fromEntries(Object.entries(user).filter(([name]) => fields.includes(name)))
  } else if (kind === 'list') {
    const rows = Array.from({ length: 5 }, (_, index) => Object.fromEntries(fields.map(name =>
      [name, /^(?:id|amount|price|count|total|quantity)$/i.test(name) ? index + 1 : '示例 ' + (index + 1)])))
    body = listKey ? { [listKey]: rows, total: rows.length } : rows
  }
  return wrapper ? { [wrapper.key]: wrapper.success, [wrapper.payload]: body } : body
}

// 仅收缩本次构造的列表副本，不修改项目示例。按 UTF-8 字节计量，至少保留一行。
function fitList(fixture: HttpFixture, recipe: Recipe, limit: number) {
  const { body } = fixture.response
  const data = recipe.wrapper && record(body) ? body[recipe.wrapper.payload] : body
  const rows = recipe.listKey && record(data) ? data[recipe.listKey] : data
  if (!Array.isArray(rows)) return
  let size = Buffer.byteLength(JSON.stringify(body))
  while (rows.length > 1 && size > limit) {
    rows.length = Math.max(1, Math.floor(rows.length * limit / size))
    if (record(data) && typeof data.total === 'number') data.total = rows.length
    fixture.response.headers = { 'X-DSH-Preview-Mock': 'reduced' }
    size = Buffer.byteLength(JSON.stringify(body))
  }
}

// 一次性补齐模板 GET 的最后一段。仅读已装入本代 worker 的项目示例，命中后固定到完整路径。
type LateRead = (path: string) => HttpFixture | undefined
const lateReads = new WeakMap<ScenarioConfig, LateRead>()
export function lateReadFor(scene: ScenarioConfig) { return lateReads.get(scene) }

export async function offlineScene(root: string, profile: OfflineProfile | undefined,
  base: ScenarioConfig | undefined, projectMock: boolean, cache: FixtureCache = new Map(),
  configured = base !== undefined):
  Promise<ScenarioConfig | undefined> {
  if (!profile || profile.variant.sample === 'original') return base
  const scene = base ?? {}
  const http = [...(scene.http ?? [])]
  const paths = new Set(scene.businessPaths ?? [])
  const mode = profile.variant.sample
  const recipes = profile.managed || configured ? [] : profile.assist?.recipes ?? []
  const inferred: HttpFixture[] = []
  let budget = 64 * 1024
  const prefixes = configured ? [] : profile.assist?.dynamicReads ?? []
  let late: LateRead | undefined
  if (!projectMock && !scene.handlers && (profile.reads.length || recipes.length || prefixes.length)) {
    const sources = await collectFixtureSources(root, { strict: true, cache })
    if (prefixes.length && !profile.managed && mode === 'normal') {
      let fixed: HttpFixture | undefined
      late = path => {
        if (fixed) return fixed.path === path ? fixed : undefined
        if (!prefixes.some(p => path.startsWith(p) && /^[\w-]{1,48}$/.test(path.slice(p.length)))) return
        const source = sources.resolve({ method: 'GET', path })
        if (!source || !('body' in source)) return
        const json = safeExample(source.body, Math.min(16384, budget))
        if (!json) return
        fixed = { path, method: 'GET', provenance: source.provenance, envelope: false,
          response: { status: 200, body: JSON.parse(json), headers: { 'X-DSH-Preview-Mock': 'project-example' } } }
        return fixed
      }
    }
    for (const recipe of recipes) {
      const { method, path, kind } = recipe
      if (http.some(item => !item.origin && item.method.toUpperCase() === method
        && matchHttpPath(item.path, path))) continue
      if (sources.conflicts({ method, path })) continue
      const source = sources.resolve({ method, path })
      const example = source && 'body' in source ? source : undefined
      if (example && method === 'GET') continue
      let body: unknown = materialize(profile, recipe)
      if (example) {
        const json = safeExample(example.body, 16384)
        if (!json) continue
        body = JSON.parse(json)
      }
      const fixture: HttpFixture = { method, path, provenance: example?.provenance ?? 'Offline simulation · ' + kind,
        envelope: false, response: { status: 200, body, headers: { 'X-DSH-Preview-Mock': 'temporary' } } }
      const answer = kind === 'list' ? vary(fixture, mode, true, recipe.wrapper?.payload) : fixture
      if (kind === 'list' && (mode === 'many' || mode === 'long')) fitList(answer, recipe, Math.min(16384, budget))
      const bytes = Buffer.byteLength(JSON.stringify(answer.response.body))
      if (bytes > 16384 || bytes > budget) continue
      budget -= bytes
      paths.add(path)
      syntheticReads.set(answer, recipe)
      inferred.push(answer)
    }
    const gets = recipes.filter(r => r.method === 'GET').map(r => r.path)
    for (const path of new Set([...profile.reads, ...gets])) {
      if (inferred.some(item => item.method === 'GET' && item.path === path)) continue
      if (http.some(item => !item.origin && item.method.toUpperCase() === 'GET'
        && matchHttpPath(item.path, path))) continue
      if (profile.assist && sources.conflicts({ method: 'GET', path })) continue
      const source = sources.resolve({ method: 'GET', path })
      let body: unknown
      let provenance: string
      if (source && 'body' in source) {
        body = source.body
        provenance = source.provenance
      } else if (account.test(path) && !profile.managed) {
        body = simulatedUser(profile)
        provenance = 'Preview identity'
      } else if (mode === 'schema' && source && 'shapeHint' in source) {
        body = source.shapeHint.shape
        provenance = source.shapeHint.provenance
      } else continue
      // YAML 别名可成环。不能安全物化时保留未命中，禁止用空响应替代。
      const json = safeExample(body, 256 * 1024)
      if (!json) continue
      const wrapWithEnvelope = source === undefined && account.test(path) && !profile.managed
      paths.add(path)
      http.push({ path, method: 'GET', provenance, ...(wrapWithEnvelope ? {} : { envelope: false as const }),
        response: { status: 200, body: JSON.parse(json), headers: { 'X-DSH-Preview-Mock': 'temporary' } } })
    }
  }
  const result = { ...scene, businessPaths: [...paths], http: [...http.map(item => vary(item, mode)), ...inferred] }
  if (late) lateReads.set(result, late)
  return result
}

const LIST_KEYS = ['data', 'list', 'items', 'rows', 'records', 'results'] as const

function findInteractiveRows(body: unknown, depth = 0)
  : { rows: Record<string, unknown>[]; owner?: Record<string, unknown> } | undefined {
  if (depth > 2) return undefined
  if (Array.isArray(body)) {
    const valid = body.length <= 500
      && body.every(row => record(row) && ['string', 'number'].includes(typeof row.id))
      && new Set(body.map(row => String((row as Record<string, unknown>).id))).size === body.length
    return valid ? { rows: body as Record<string, unknown>[] } : undefined
  }
  if (!record(body)) return undefined
  const hits: Array<{ rows: Record<string, unknown>[]; owner: Record<string, unknown> }> = []
  for (const key of LIST_KEYS) {
    if (!(key in body)) continue
    const found = findInteractiveRows(body[key], depth + 1)
    if (found) hits.push({ rows: found.rows, owner: found.owner ?? body })
  }
  return hits.length === 1 ? hits[0] : undefined
}

/** 只对可唯一定位的本地 GET 数组（含唯一包装列表）启用写操作，状态随场景实例销毁。 */
export function interactiveLists(fixtures: readonly HttpFixture[], origin: string) {
  const handlers: ProjectHandler[] = []
  const paths: string[] = []
  for (const item of fixtures) {
    if (item.origin || item.method.toUpperCase() !== 'GET' || item.response.status !== 200
      || !/^\/[\w/-]+$/.test(item.path) || account.test(item.path)
      || item.query || item.body !== undefined) continue
    const located = findInteractiveRows(item.response.body)
    if (!located) continue
    const { rows, owner } = located
    const syncTotal = () => { if (owner && typeof owner.total === 'number') owner.total = rows.length }
    const base = item.path
    paths.push(base + '/*')
    let seq = 0
    handlers.push(request => {
      if (request.origin !== origin) return
      const { path, method, body } = request
      if (fixtures.some(f => f.method.toUpperCase() === method && matchHttpPath(f.path, path))) return
      if (path === base && method === 'POST' && record(body)) {
        if (rows.length >= 500 || JSON.stringify(body).length > 16384) return { status: 413 }
        while (rows.some(row => String(row.id) === 'preview-' + seq)) seq++
        const row = { ...body, id: body.id ?? 'preview-' + seq++ }
        if (!['string', 'number'].includes(typeof row.id)) return { status: 400 }
        if (rows.some(value => String(value.id) === String(row.id))) return { status: 409 }
        rows.push(row)
        syncTotal()
        return { status: 201, body: row }
      }
      if (!path.startsWith(base + '/') || !['GET', 'DELETE', 'PUT', 'PATCH'].includes(method)) return
      const id = path.slice(base.length + 1)
      if (!id || id.includes('/')) return
      const index = rows.findIndex(row => String(row.id) === id)
      if (index < 0) return { status: 404 }
      if (method === 'DELETE') { rows.splice(index, 1); syncTotal(); return { status: 204 } }
      if (method === 'GET') return { status: 200, body: rows[index] }
      if ((method === 'PATCH' || method === 'PUT') && record(body)) {
        const row = { ...(method === 'PATCH' ? rows[index] : {}), ...body, id: rows[index]!.id }
        if (JSON.stringify(row).length > 16384) return { status: 413 }
        rows[index] = row
        return { status: 200, body: row }
      }
    })
  }
  return { handlers, paths }
}
