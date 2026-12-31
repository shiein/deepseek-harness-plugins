/**
 * 只读读取项目 tsconfig.json / tsconfig.app.json / jsconfig.json 中的 compilerOptions.paths（方案 §5.2、§6.9）。
 * 绝不执行项目代码，只读 appRoot 内文件；供离线推理、路由表、入口重放与模块图共用。
 */
import ts from 'typescript'
import type { WatchInput } from './plan-inputs.ts'
import { realpath } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { isWithinRoot, resolveProjectPath } from './config/paths.ts'
import { readProjectText } from './profile.ts'

export interface TsPathEntry {
  find: string
  replacement: string
}

export interface DeclaredTsPaths {
  baseUrl: string
  paths: Record<string, string[]>
  /** 可直接并入静态别名表的简单前缀条目（如 `@/*` -> `src/*` 映射为 find:`@`, replacement:abs）。 */
  aliases: TsPathEntry[]
  /** 实际读取的 tsconfig/jsconfig 文件绝对路径（供 stat 缓存失效校验）。 */
  files: string[]
}

const CANDIDATES = ['tsconfig.json', 'tsconfig.app.json', 'jsconfig.json'] as const

async function readTsConfig(appRoot: string, relFile: string, depth: number, visited: Set<string>,
  watch?: WatchInput): Promise<{
  pathsRoot?: string
  baseUrl?: string
  paths?: Record<string, string[]>
  references?: string[]
} | undefined> {
  if (depth > 2) return undefined
  if (watch) await watch(resolve(appRoot, relFile))
  let file: string
  try { file = await resolveProjectPath(appRoot, relFile) } catch { return undefined }
  const source = await readProjectText(file, appRoot).catch(() => undefined)
  if (source === undefined) return undefined
  visited.add(file)
  const parsed = ts.parseConfigFileTextToJson(file, source)
  if (parsed.error || !parsed.config || typeof parsed.config !== 'object') return undefined
  const raw = parsed.config as {
    extends?: unknown
    compilerOptions?: Record<string, unknown>
    references?: unknown
  }
  let mergedPaths: Record<string, string[]> | undefined
  let baseUrl: string | undefined
  let pathsRoot: string | undefined
  if (typeof raw.extends === 'string' && raw.extends.startsWith('.')) {
    const ext = raw.extends.endsWith('.json') ? raw.extends : raw.extends + '.json'
    const parentRel = relative(appRoot, resolve(dirname(file), ext)).split(sep).join('/')
    if (!parentRel.startsWith('..') && !isAbsolute(parentRel)) {
      const parent = await readTsConfig(appRoot, parentRel, depth + 1, visited, watch)
      if (parent?.paths) mergedPaths = { ...parent.paths }
      pathsRoot = parent?.pathsRoot
      if (parent?.baseUrl) baseUrl = parent.baseUrl
    }
  }
  const { options } = ts.convertCompilerOptionsFromJson(raw.compilerOptions ?? {}, dirname(file), file)
  if (options.baseUrl) baseUrl = options.baseUrl
  if (options.paths) {
    // 子配置显式声明 paths 时覆盖继承表；未声明 baseUrl 时相对 paths 所在文件。
    pathsRoot = dirname(file)
    mergedPaths = {}
    for (const [pattern, targets] of Object.entries(options.paths)) {
      if (Array.isArray(targets) && targets.every(item => typeof item === 'string')) {
        mergedPaths[pattern] = targets
      }
    }
  }
  const references: string[] = []
  if (Array.isArray(raw.references)) {
    for (const ref of raw.references) {
      if (ref && typeof ref === 'object' && 'path' in ref && typeof ref.path === 'string') {
        const refPath = ref.path.endsWith('.json') ? ref.path : ref.path + '/tsconfig.json'
        const rel = relative(appRoot, resolve(dirname(file), refPath)).split(sep).join('/')
        if (!rel.startsWith('..') && !isAbsolute(rel)) references.push(rel)
      }
    }
  }
  return {
    ...(pathsRoot === undefined ? {} : { pathsRoot }),
    ...(baseUrl === undefined ? {} : { baseUrl }),
    ...(mergedPaths === undefined ? {} : { paths: mergedPaths }),
    ...(references.length ? { references } : {}),
  }
}

/** 提取确定性的前缀别名（单 `*` 且仅单个指向应用内的替换目标），避免多候选歧义。 */
function toPrefixAliases(appRoot: string, baseUrl: string, paths: Record<string, string[]>): TsPathEntry[] {
  const aliases: TsPathEntry[] = []
  const seen = new Set<string>()
  for (const [pattern, bindings] of Object.entries(paths)) {
    if (bindings.length !== 1) continue
    const target = bindings[0]!
    if (/\.d\.[cm]?ts$/i.test(target)) continue
    if (pattern.endsWith('/*') && target.endsWith('/*')
      && pattern.indexOf('*') === pattern.length - 1 && target.indexOf('*') === target.length - 1) {
      const find = pattern.slice(0, -2)
      if (!find || find.includes('*') || seen.has(find)) continue
      const resolved = resolve(baseUrl, target.slice(0, -2))
      if (!isWithinRoot(appRoot, resolved)) continue
      seen.add(find)
      aliases.push({ find, replacement: resolved })
    } else if (!pattern.includes('*') && !target.includes('*') && !seen.has(pattern)) {
      const resolved = resolve(baseUrl, target)
      if (!isWithinRoot(appRoot, resolved)) continue
      seen.add(pattern)
      aliases.push({ find: pattern, replacement: resolved })
    }
  }
  return aliases
}

export async function readDeclaredTsPaths(appRoot: string, watch?: WatchInput):
  Promise<DeclaredTsPaths | undefined> {
  appRoot = await realpath(appRoot).catch(() => appRoot)
  const visited = new Set<string>()
  const rootCfg = await readTsConfig(appRoot, 'tsconfig.json', 0, visited, watch)
  const candidates = [
    ...(rootCfg?.paths ? [rootCfg] : []),
    ...(await Promise.all((rootCfg?.references ?? [])
      .filter(ref => !/node|vitest|test/i.test(ref))
      .slice(0, 4)
      .map(ref => readTsConfig(appRoot, ref, 1, visited, watch)))),
  ]
  if (!candidates.some(item => item?.paths)) {
    for (const name of CANDIDATES.slice(1)) {
      const fallback = await readTsConfig(appRoot, name, 0, visited, watch)
      if (fallback?.paths) { candidates.push(fallback); break }
    }
  }
  const hit = candidates.find(item => item?.paths && Object.keys(item.paths).length > 0)
  if (!hit?.paths) return undefined
  const baseUrl = hit.baseUrl ?? hit.pathsRoot ?? appRoot
  return { baseUrl, paths: hit.paths, aliases: toPrefixAliases(appRoot, baseUrl, hit.paths), files: [...visited] }
}

/** 按 tsconfig paths 解析单条说明符到应用内候选绝对路径（不含扩展名探测）。 */
export function resolveTsPathCandidates(appRoot: string, declared: DeclaredTsPaths, specifier: string): string[] {
  const out = new Set<string>()
  for (const [pattern, bindings] of Object.entries(declared.paths)) {
    const [prefix, suffix, extra] = pattern.split('*')
    if (prefix === undefined || extra !== undefined) continue
    const matches = suffix === undefined
      ? specifier === prefix
      : specifier.startsWith(prefix) && specifier.endsWith(suffix)
        && specifier.length >= prefix.length + suffix.length
    if (!matches) continue
    const wildcard = suffix === undefined ? '' : specifier.slice(prefix.length, specifier.length - suffix.length)
    for (const binding of bindings) {
      const abs = resolve(declared.baseUrl, binding.replace('*', () => wildcard))
      if (isWithinRoot(appRoot, abs)) out.add(abs)
    }
  }
  return [...out]
}
