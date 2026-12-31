/** §7.2 本地预览只在自有 worker 物化临时响应。显式场景和项目处理器优先。 */
import { identityPath as account, simulatedUser } from '../shared/offline.ts'
import type { OfflineProfile, Variant } from '../shared/offline.ts'
import type { HttpFixture, ScenarioConfig } from '../shared/config/schema.ts'
import { collectFixtureSources, type FixtureCache } from './fixture-sources.ts'
import { matchHttpPath } from './http-matcher.ts'
import type { ProjectHandler } from './handlers.ts'

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const risky = /^(?:__proto__|constructor|prototype|password|authorization|cookie|secret|.*token|api[_-]?key)$/i


function changeList(value: unknown, mode: Variant['sample'], depth = 0): unknown {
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
  for (const key of ['data', 'list', 'items', 'rows', 'records', 'results']) {
    if (!(key in value)) continue
    const next = changeList(value[key], mode, depth + 1)
    updated[key] = next
    if (Array.isArray(next) && typeof updated.total === 'number') updated.total = next.length
  }
  return updated
}

function vary(fixture: HttpFixture, mode: Variant['sample']): HttpFixture {
  const { response } = fixture
  if (fixture.method.toUpperCase() !== 'GET' || account.test(fixture.path)) return fixture
  if (mode === 'error') return { ...fixture, envelope: false, response: { status: 503,
    body: { message: 'Offline preview · simulated failure' } } }
  if (mode === 'loading') return { ...fixture, response: { ...response, delay: 8000 } }
  if (response.body === undefined || response.status !== 200) return fixture
  let body: unknown = response.body
  if (mode === 'empty' || mode === 'many') body = changeList(body, mode)
  if (mode === 'long') {
    body = JSON.parse(JSON.stringify(body, (key, value: unknown) =>
      typeof value === 'string' && /^(name|title|description|label|text|remark)$/i.test(key)
        ? value + ' · 预览长文本'.repeat(10) : value))
  }
  return { ...fixture, response: { ...response, body } }
}

export async function offlineScene(root: string, profile: OfflineProfile | undefined,
  base: ScenarioConfig | undefined, projectMock: boolean, cache: FixtureCache = new Map()):
  Promise<ScenarioConfig | undefined> {
  if (!profile) return base
  const scene = base ?? {}
  const http = [...(scene.http ?? [])]
  const paths = new Set(scene.businessPaths ?? [])
  const mode = profile.variant.sample
  if (!projectMock && !scene.handlers && profile.reads.length) {
    const sources = await collectFixtureSources(root, { strict: true, cache })
    for (const path of profile.reads) {
      if (http.some(item => !item.origin && item.method.toUpperCase() === 'GET'
        && matchHttpPath(item.path, path))) continue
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
      let json: string
      try { json = JSON.stringify(body, (key, val: unknown) => risky.test(key) ? undefined : val) }
      catch { continue }
      if (!json || json.length > 256 * 1024 || json === '{}') continue
      const wrapWithEnvelope = source === undefined && account.test(path) && !profile.managed
      paths.add(path)
      http.push({ path, method: 'GET', provenance, ...(wrapWithEnvelope ? {} : { envelope: false as const }),
        response: { status: 200, body: JSON.parse(json), headers: { 'X-DSH-Preview-Mock': 'temporary' } } })
    }
  }
  return { ...scene, businessPaths: [...paths], http: http.map(item => vary(item, mode)) }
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
