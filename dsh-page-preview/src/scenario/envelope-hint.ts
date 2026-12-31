/**
 * 响应包装线索的只读识别（R6-1d，`docs/r6-plan.md` §3 R6-1；方案 §7.2）。
 * 在源码中找"拦截器按成功码分支"的证据——同一接收者上 `X.code !== N` 失败分支与 `X.data`
 * 读取——据实给出 fixtureDraft.envelopeHint 的模板建议。只是建议，绝不自动写入场景；
 * 证据不全（只有 code 判断、没有 data 读取，或反之）就不给，不猜默认模板。
 *
 * 识别是确定性的行级匹配：只认 `<receiver>.code !== <整数>` 的失败分支写法与
 * `<receiver>.code === 0|200` 的成功码写法；`<receiver>` 是完整属性链（如 `res.data`、`body`），
 * data/msg/message 字段必须有同一接收者的真实引用。不推断变量命名，不做数据流分析。
 * 有界：扫描文件数与累计字节有上限，触顶即停；不读 .env*，不进 node_modules/dist 等排除目录
 * （scanProjectFiles 与 readProjectText 的既有边界）。片段可选经共享 redactor 脱敏后转发。
 */

import { projectRelative } from '../shared/config/paths.ts'
import { readProjectText } from '../shared/profile.ts'
import { scanProjectFiles } from '../shared/project-files.ts'
import type { EnvelopeHint } from '../shared/fixture-draft.ts'
import { ENVELOPE_DATA_TOKEN } from '../shared/envelope.ts'

/** 识别上限：文件数与累计源码字节；触顶即停（识别是建议性，不阻断 status）。 */
const HINT_MAX_FILES = 800
const HINT_MAX_BYTES = 512 * 1024
/** 单文件超过该字节数跳过：请求层模块不会这么大。 */
const HINT_MAX_FILE_BYTES = 96 * 1024
const HINT_SOURCE = /\.(?:[cm]?[jt]sx?|vue)$/
/** 证据片段上限（字符），转发给 Agent 前再经 redactor 限长。 */
const SNIPPET_LIMIT = 160

/**
 * `receiver.code !== <int>` 或 `receiver.code === 0|200`；receiver 为完整属性链，支持 code/errno/errcode。
 * `!==` 视作失败分支（字面量即成功码）；`===` 只认 0/200 两种惯例成功码，避免把
 * 失败码比较（如 `=== 500`）误当成功码。
 */
const CODE_CHECK = new RegExp(
  String.raw`\b([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\.(code|errno|errcode)`
  + String.raw`\s*(!==|===)\s*(?:"(\d+)"|'(\d+)'|(\d+))\b`, 'g',
)
const CODE_ALIAS = new RegExp(
  String.raw`\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*`
  + String.raw`([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\.(code|errno|errcode)\b`, 'g',
)
const DESTRUCTURED = new RegExp(
  String.raw`\b(?:const|let|var)\s*\{([^}]{1,200})\}\s*=\s*`
  + String.raw`([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\b`, 'g',
)
const REQUEST_FILE_HINT = /(?:request|http|axios|fetch|api|service|client|interceptor)/i

export interface EnvelopeHintOptions {
  /** 已配置的文件数/字节上限覆盖（测试用）。 */
  files?: number
  bytes?: number
  /** 复用调用方已扫描的文件清单，避免重复遍历目录。 */
  scannedFiles?: readonly string[]
  /** 片段脱敏（共享 redactor 的 text）；缺省时只截断。 */
  redact?: (text: string, limit?: number) => string
}

function envelopePriority(relPath: string): number {
  if (REQUEST_FILE_HINT.test(relPath)) return 0
  return relPath.endsWith('.vue') ? 2 : 1
}

/**
 * 只读扫描 appRoot 下源码，返回包装线索建议；无证据或触顶前无命中返回 undefined。
 * 优先扫描请求/拦截器相关文件，同优先级按文件名排序，结果确定且与目录枚举顺序无关。
 */
export async function collectEnvelopeHint(appRoot: string,
  options: EnvelopeHintOptions = {}): Promise<EnvelopeHint | undefined> {
  const maxFiles = options.files ?? HINT_MAX_FILES
  const rawFiles = options.scannedFiles ?? (await scanProjectFiles(appRoot, maxFiles)).files
  const ordered = rawFiles.filter(file => HINT_SOURCE.test(file)).sort((a, b) => {
    const relA = projectRelative(appRoot, a)
    const relB = projectRelative(appRoot, b)
    return envelopePriority(relA) - envelopePriority(relB) || relA.localeCompare(relB)
  }).slice(0, maxFiles)
  let bytes = 0
  for (const file of ordered) {
    const text = await readProjectText(file, appRoot).catch(() => undefined)
    if (text === undefined || text.length > HINT_MAX_FILE_BYTES) continue
    bytes += text.length
    if (bytes > (options.bytes ?? HINT_MAX_BYTES)) break
    const hint = detectInFile(projectRelative(appRoot, file), text, options)
    if (hint !== undefined) return hint
  }
  return undefined
}

const escapeRe = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function findLocalCodeCheck(
  text: string, localVar: string, from: number,
): { code: number | string; index: number } | undefined {
  const re = new RegExp(
    String.raw`\b` + escapeRe(localVar) + String.raw`\s*(!==|===)\s*(?:"(\d+)"|'(\d+)'|(\d+))\b`, 'g',
  )
  re.lastIndex = from
  for (const match of text.matchAll(re)) {
    const [, operator, dq, sq, num] = match
    const literal = num ?? dq ?? sq
    if (operator === undefined || literal === undefined) continue
    if (operator === '===' && literal !== '0' && literal !== '200') continue
    return { code: num !== undefined ? Number(num) : literal, index: match.index }
  }
  return undefined
}

function parseBindingKeys(raw: string): { codeKey?: string; codeLocal?: string; data: boolean; msg?: string } {
  let codeKey: string | undefined
  let codeLocal: string | undefined
  let data = false
  let msg: string | undefined
  for (const part of raw.split(',')) {
    const cleaned = part.split('=', 1)[0]?.trim()
    if (!cleaned) continue
    const [left, right] = cleaned.split(':').map(item => item.trim())
    const key = left ?? ''
    const local = right || key
    if (!/^[A-Za-z_$][\w$]*$/.test(key) || !/^[A-Za-z_$][\w$]*$/.test(local)) continue
    if ((key === 'code' || key === 'errno' || key === 'errcode') && codeKey === undefined) {
      codeKey = key
      codeLocal = local
    } else if (key === 'data') data = true
    else if ((key === 'msg' || key === 'message') && msg === undefined) msg = key
  }
  return {
    ...(codeKey === undefined ? {} : { codeKey }),
    ...(codeLocal === undefined ? {} : { codeLocal }),
    data,
    ...(msg === undefined ? {} : { msg }),
  }
}

/** 单文件内的确定性识别：同一 receiver 上 code/errno/errcode 判断 + data 读取（或 msg+返回体）成立才给建议。 */
function detectInFile(file: string, text: string, options: EnvelopeHintOptions): EnvelopeHint | undefined {
  const lines = text.split('\n')
  const lineAt = (index: number) => text.slice(0, index).split('\n').length
  const snippet = (line: number) => {
    const raw = (lines[line - 1] ?? '').trim().slice(0, SNIPPET_LIMIT)
    return options.redact ? options.redact(raw, SNIPPET_LIMIT) : raw
  }
  const evidence: EnvelopeHint['evidence'] = []
  let code: number | string | undefined
  let codeKey = 'code'
  let receiver: string | undefined
  let data: string | undefined
  let message: string | undefined

  for (const match of text.matchAll(CODE_CHECK)) {
    const [, owner, matchedKey, operator, dq, sq, num] = match
    if (owner === undefined || matchedKey === undefined || operator === undefined) continue
    const literal = num ?? dq ?? sq
    if (literal === undefined) continue
    // === 只认 0/200 惯例成功码；!== 接受任意整数字面量（失败分支写法）。
    if (operator === '===' && literal !== '0' && literal !== '200') continue
    const line = lineAt(match.index)
    evidence.push({ file, line, snippet: snippet(line) })
    code = num !== undefined ? Number(num) : literal
    codeKey = matchedKey
    receiver = owner
    if (evidence.length >= 2) break
  }

  if (receiver === undefined) {
    for (const match of text.matchAll(CODE_ALIAS)) {
      const [, localVar, owner, matchedKey] = match
      if (!localVar || !owner || !matchedKey) continue
      const checked = findLocalCodeCheck(text, localVar, match.index + match[0].length)
      if (!checked) continue
      const aliasLine = lineAt(match.index)
      const checkLine = lineAt(checked.index)
      evidence.push({ file, line: aliasLine, snippet: snippet(aliasLine) })
      if (checkLine !== aliasLine) evidence.push({ file, line: checkLine, snippet: snippet(checkLine) })
      code = checked.code
      codeKey = matchedKey
      receiver = owner
      break
    }
  }

  if (receiver === undefined) {
    for (const match of text.matchAll(DESTRUCTURED)) {
      const [, keysRaw, owner] = match
      if (!keysRaw || !owner) continue
      const parsed = parseBindingKeys(keysRaw)
      if (!parsed.codeKey || !parsed.codeLocal) continue
      const checked = findLocalCodeCheck(text, parsed.codeLocal, match.index + match[0].length)
      if (!checked) continue
      const bindLine = lineAt(match.index)
      const checkLine = lineAt(checked.index)
      evidence.push({ file, line: bindLine, snippet: snippet(bindLine) })
      if (checkLine !== bindLine) evidence.push({ file, line: checkLine, snippet: snippet(checkLine) })
      code = checked.code
      codeKey = parsed.codeKey
      receiver = owner
      if (parsed.data) data = 'data'
      if (parsed.msg) message = parsed.msg
      break
    }
  }

  if (receiver === undefined || code === undefined) return undefined
  const escaped = escapeRe(receiver)
  const field = new RegExp(String.raw`\b` + escaped + String.raw`\.(data|msg|message)\b`, 'g')
  for (const match of text.matchAll(field)) {
    const line = lineAt(match.index)
    if (match[1] === 'data' && data === undefined) {
      data = 'data'
      evidence.push({ file, line, snippet: snippet(line) })
    } else if (match[1] !== 'data' && message === undefined) {
      message = match[1]
      evidence.push({ file, line, snippet: snippet(line) })
    }
    if (evidence.length >= 4) break
  }
  if (data === undefined && message !== undefined) {
    const returned = new RegExp(
      String.raw`\breturn\s+(?:Promise\.resolve\s*\(\s*)?` + escaped + String.raw`(?:\s*\))?(?:\s*[;,\n}]|$)`,
    ).exec(text)
    if (returned) {
      data = 'data'
      const line = lineAt(returned.index)
      if (evidence.length < 4) evidence.push({ file, line, snippet: snippet(line) })
    }
  }
  if (data === undefined) return undefined
  const template: Record<string, unknown> = { [codeKey]: code }
  if (message !== undefined) template[message] = 'ok'
  template.data = ENVELOPE_DATA_TOKEN
  return { template, evidence }
}
