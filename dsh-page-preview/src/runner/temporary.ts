/**
 * §7.2、§7.4 单次预览的内存数据。严格限定为 JSON props 和本地 GET，无文件、程序或请求头。
 */
import { z } from 'zod'
import { fingerprintJson } from '../shared/fingerprint.ts'
import type { ScenarioUpdate } from '../shared/scenario-update.ts'
import { matchHttpPath } from '../scenario/http-matcher.ts'

const temporarySchema = z.strictObject({
  props: z.record(z.string().regex(/^[a-zA-Z][\w-]{0,63}$/), z.json()).optional(),
  http: z.array(z.strictObject({
    path: z.string().max(200).regex(/^\/[\w-]+(?:\/[\w.-]+)*$/),
    body: z.json(),
  })).max(32).optional(),
})

export function applyTemporary(update: ScenarioUpdate, text: string): boolean {
  if (text.length > 32768) return false
  let value: unknown
  try {
    value = JSON.parse(text, (key, item: unknown) => {
      if (/^(?:__proto__|constructor|prototype|.*innerhtml|ref|srcdoc)$/i.test(key) || /^on[A-Z]/.test(key)
        || /(?:token|secret|password|authorization|cookie|api[_-]?key)/i.test(key)) throw Error('Unsafe field')
      return item
    })
  } catch { return false }
  const parsed = temporarySchema.safeParse(value)
  if (!parsed.success) return false
  const { props, http = [] } = parsed.data
  const scene = update.scenario
  if (!props && !http.length) return true
  const entries = [...(scene.http ?? [])]
  const paths = new Set(scene.businessPaths ?? [])
  for (const { path, body } of http) {
    if (path.startsWith('/__') || path.includes('..') || path.includes('/./') || path.endsWith('/.')
      || entries.some(f => !f.origin && f.method.toUpperCase() === 'GET' && matchHttpPath(f.path, path))) {
      return false
    }
    paths.add(path)
    entries.push({ path, method: 'GET', envelope: false, provenance: 'Temporary preview JSON',
      response: { status: 200, body, headers: { 'X-DSH-Preview-Mock': 'temporary' } } })
  }
  if (props) scene.props = { ...props, ...scene.props }
  if (http.length) {
    scene.http = entries
    scene.businessPaths = [...paths]
  }
  update.fingerprint = fingerprintJson({ original: update.fingerprint, temporary: parsed.data })
  return true
}
