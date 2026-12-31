/**
 * §7.2、§7.4 单次预览的内存数据。严格限定为 JSON props、可选 envelope 和本地 HTTP，无文件、程序或请求头。
 */
import { z } from 'zod'
import type { HttpFixture } from '../shared/config/schema.ts'
import { applyEnvelope, validateEnvelope } from '../shared/envelope.ts'
import { containsPlaceholder } from '../shared/fixture-draft.ts'
import { fingerprintJson } from '../shared/fingerprint.ts'
import { TEMPORARY_LIMIT } from '../shared/offline.ts'
import type { ScenarioUpdate } from '../shared/scenario-update.ts'
import { matchHttpPath } from '../scenario/http-matcher.ts'

const PATH_SEGMENT = String.raw`(?:[\w.-]+|:[A-Za-z_][A-Za-z0-9_]*)`
const FIRST_SEGMENT = String.raw`(?:[\w-]+|:[A-Za-z_][A-Za-z0-9_]*)`
const TEMP_PATH = new RegExp(`^\\/${FIRST_SEGMENT}(?:\\/${PATH_SEGMENT})*$`)
const NO_BODY_STATUS = new Set([204, 205, 304])

const temporaryMethod = z.string()
  .transform(value => value.toUpperCase())
  .pipe(z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']))

const temporaryQuery = z.record(z.string().min(1).max(64), z.string().max(256))
  .refine(query => Object.keys(query).length <= 16)

const temporarySchema = z.strictObject({
  props: z.record(z.string().regex(/^[a-zA-Z][\w-]{0,63}$/), z.json()).optional(),
  envelope: z.strictObject({ template: z.json() }).optional(),
  http: z.array(z.strictObject({
    method: temporaryMethod.optional(),
    path: z.string().max(200).regex(TEMP_PATH),
    query: temporaryQuery.optional(),
    status: z.int().min(200).max(599).optional(),
    envelope: z.literal(false).optional(),
    body: z.json().optional(),
  })).max(32).optional(),
})

function pathsOverlap(a: string, b: string): boolean {
  const left = a.split('/')
  const right = b.split('/')
  if (left.length !== right.length) return false
  return left.every((segment, index) => {
    const other = right[index]!
    if (segment.startsWith(':') || other.startsWith(':')) return true
    try { return decodeURIComponent(segment) === decodeURIComponent(other) }
    catch { return segment === other }
  })
}

function businessPattern(path: string): string {
  return path.split('/').map(segment => segment.startsWith(':') ? '*' : segment).join('/')
}

export function applyTemporary(update: ScenarioUpdate, text: string): boolean {
  if (text.length > TEMPORARY_LIMIT) return false
  let value: unknown
  try {
    value = JSON.parse(text, (key, item: unknown) => {
      if (/^(?:__proto__|constructor|prototype|.*innerhtml|ref|srcdoc)$/i.test(key) || /^on[A-Z]/.test(key)
        || /(?:token|secret|password|authorization|cookie|api[_-]?key)/i.test(key)) throw Error('Unsafe field')
      return item
    })
  } catch { return false }
  const parsed = temporarySchema.safeParse(value)
  if (!parsed.success || containsPlaceholder(parsed.data)) return false
  const { props, envelope, http = [] } = parsed.data
  if (envelope !== undefined && validateEnvelope(envelope).length > 0) return false
  const scene = update.scenario
  if (!props && !http.length) return true
  const configured = scene.http ?? []
  const added: HttpFixture[] = []
  const paths = new Set(scene.businessPaths ?? [])
  for (const item of http) {
    const method = item.method ?? 'GET'
    const { path, body } = item
    const status = item.status ?? 200
    if (path.startsWith('/__') || path.split('/').some(seg => seg === '.' || seg === '..')) return false
    try { matchHttpPath(path, '/') } catch { return false }
    if (NO_BODY_STATUS.has(status) ? body !== undefined : body === undefined) return false
    const query = item.query && Object.keys(item.query).length ? item.query : undefined
    if (configured.some(f => !f.origin && f.method.toUpperCase() === method && pathsOverlap(f.path, path))) {
      return false
    }
    const dup = added.some(prev => prev.method === method && pathsOverlap(prev.path, path)
      && (!prev.query || !query || fingerprintJson(prev.query) === fingerprintJson(query)))
    if (dup) return false
    let fixture: HttpFixture = {
      path, method,
      ...(query === undefined ? {} : { query }),
      ...(item.envelope === false ? { envelope: false } : {}),
      provenance: 'Temporary preview JSON',
      response: {
        status,
        ...(body === undefined ? {} : { body }),
        headers: { 'X-DSH-Preview-Mock': 'temporary' },
      },
    }
    if (envelope !== undefined) {
      try { fixture = applyEnvelope(fixture, envelope) } catch { return false }
    }
    added.push({ ...fixture, envelope: false })
    paths.add(businessPattern(path))
  }
  if (props) scene.props = { ...props, ...scene.props }
  if (added.length) {
    scene.http = [...configured, ...added]
    scene.businessPaths = [...paths]
  }
  update.fingerprint = fingerprintJson({ original: update.fingerprint, temporary: parsed.data })
  return true
}
