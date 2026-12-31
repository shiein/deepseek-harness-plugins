/** §5、§6.2 从具体目标的 AST 声明、静态调用与直接导入的局部 API 模块收集预览线索。不执行项目代码。 */
import ts from 'typescript'
import { fingerprintJson } from '../../shared/fingerprint.ts'
import { realpath } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { readProjectText } from '../../shared/profile.ts'
import { isWithinRoot, resolveProjectPath } from '../../shared/config/paths.ts'
import { parseVueSfc } from '../../shared/vue-sfc.ts'
import { readDeclaredTsPaths, resolveTsPathCandidates } from '../../shared/tsconfig-paths.ts'
import type { DeclaredTsPaths } from '../../shared/tsconfig-paths.ts'
import type { OfflineProfile } from '../../shared/offline.ts'
import type { PreviewPlan } from '../../shared/contracts.ts'
import type { ProjectConfig } from '../../shared/config/schema.ts'

const unique = (values: string[], limit = 64) => [...new Set(values)].slice(0, limit)
const pick = (text: string, re: RegExp) => Array.from(text.matchAll(re), hit => hit[1]!)
const literals = (text: string) => pick(text, /['"]([\w.:*-]{1,64})['"]/g)
const SECRET_PATH = /(?:^\/__dsh_preview|token|secret|password|api[_-]?key|authorization)/i
const DENIED_OBJECTS = new Set(['localStorage', 'sessionStorage', 'JSON', 'console', 'Math', 'Intl', 'Reflect'])
const NAV_RECEIVERS = new Set(['router', 'route', 'history', 'location', 'navigator', 'window', 'document'])
const NAV_METHODS = new Set(['push', 'replace', 'navigate', 'go', 'back', 'forward', 'assign', 'reload', 'open'])
const SCRIPT_EXTS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '/index.ts', '/index.tsx', '/index.js', '/index.jsx']
const MAX_API_FILES = 8
const MAX_API_BYTES = 64 * 1024

function scriptKindOf(file: string, lang = ''): ts.ScriptKind {
  if (lang === 'tsx' || /\.tsx$/i.test(file)) return ts.ScriptKind.TSX
  if (lang === 'ts' || /\.[cm]?ts$/i.test(file)) return ts.ScriptKind.TS
  return ts.ScriptKind.JSX
}

export interface ParsedScript {
  tree: ts.SourceFile
  /** 仅 Vue SFC `<script setup>` 块为 true；普通 `<script>` 与非 `.vue` 文件均为 false。 */
  setup: boolean
}

export function parseScriptBlocks(file: string, text: string, parents = false): ParsedScript[] {
  const opts: ts.CreateSourceFileOptions = {
    languageVersion: ts.ScriptTarget.Latest, jsDocParsingMode: ts.JSDocParsingMode.ParseNone,
  }
  if (!/\.vue$/i.test(file)) {
    return [{ tree: ts.createSourceFile(file, text, opts, parents, scriptKindOf(file)), setup: false }]
  }
  let scripts
  try { scripts = parseVueSfc(text).scripts } catch { return [] }
  const inline = scripts.filter(block => block.src === undefined)
  if (!inline.length && !/<(?:template|script|style)\b/i.test(text)) {
    return [{ tree: ts.createSourceFile(file + '.ts', text, opts, false, ts.ScriptKind.TS), setup: false }]
  }
  return inline.map((block, index) => ({
    tree: ts.createSourceFile(file + '#' + index, block.source, opts, parents, scriptKindOf(file, block.lang)),
    setup: block.setup,
  }))
}

export function parseScripts(file: string, text: string, parents = false): ts.SourceFile[] {
  return parseScriptBlocks(file, text, parents).map(block => block.tree)
}

export function walkAst(root: ts.Node, visit: (node: ts.Node) => void): void {
  const stack: ts.Node[] = [root]
  while (stack.length) {
    const node = stack.pop()!
    visit(node)
    const children: ts.Node[] = []
    ts.forEachChild(node, child => { children.push(child) })
    for (let index = children.length - 1; index >= 0; index--) stack.push(children[index]!)
  }
}

function keyName(name: ts.PropertyName | undefined): string | undefined {
  if (!name) return undefined
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text
  return undefined
}

export function cleanReadPath(raw: string): string | undefined {
  const path = raw.split(/[?#]/, 1)[0] ?? ''
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('..')
    || path.length > 190 || SECRET_PATH.test(path)) return undefined
  return /^\/[\w./-]+$/.test(path) ? path : undefined
}

function deniedRequestCall(call: ts.CallExpression): boolean {
  const callee = call.expression
  if (ts.isIdentifier(callee)) return callee.text === 'require' || callee.text === 'navigate'
  if (!ts.isPropertyAccessExpression(callee)) return false
  const parts: string[] = []
  let cur: ts.Expression = callee
  while (ts.isPropertyAccessExpression(cur)) { parts.unshift(cur.name.text); cur = cur.expression }
  if (ts.isIdentifier(cur)) parts.unshift(cur.text)
  if (parts.length > 1 && DENIED_OBJECTS.has(parts[0]!)) return true
  const method = parts[parts.length - 1] ?? ''
  return NAV_METHODS.has(method) && parts.slice(0, -1).some(part => NAV_RECEIVERS.has(part.replace(/^\$+/, '')))
}

function objectStringProp(obj: ts.ObjectLiteralExpression, name: string): string | undefined {
  for (const prop of obj.properties) {
    if (!ts.isPropertyAssignment(prop) || keyName(prop.name) !== name) continue
    if (ts.isStringLiteralLike(prop.initializer)) return prop.initializer.text
  }
  return undefined
}

/** 从 AST 子树提取静态本地 GET 路径：fetch('/x')、.get('/x')、call({ url: '/x', method?: 'get' })。 */
function extractReadsFromNode(root: ts.Node): string[] {
  const found: string[] = []
  const record = (raw: string | undefined) => {
    if (raw === undefined) return
    const path = cleanReadPath(raw)
    if (path !== undefined) found.push(path)
  }
  walkAst(root, node => {
    if (!ts.isCallExpression(node) || deniedRequestCall(node)) return
    const callee = node.expression
    const first = node.arguments[0]
    if (ts.isIdentifier(callee) && callee.text === 'fetch' && first && ts.isStringLiteralLike(first)) {
      const init = node.arguments[1]
      const method = init && ts.isObjectLiteralExpression(init) ? objectStringProp(init, 'method') : undefined
      if (method === undefined || method.toUpperCase() === 'GET') record(first.text)
      return
    }
    if (ts.isPropertyAccessExpression(callee) && callee.name.text.toLowerCase() === 'get'
      && first && ts.isStringLiteralLike(first)) {
      record(first.text)
      return
    }
    if (first && ts.isObjectLiteralExpression(first)) {
      const url = objectStringProp(first, 'url')
      const method = objectStringProp(first, 'method')
      if (url !== undefined && (method === undefined || method.toUpperCase() === 'GET')) record(url)
    }
  })
  return found
}

function collectTypeMembers(tree: ts.SourceFile): Map<string, string[]> {
  const map = new Map<string, string[]>()
  const namesOf = (members: ts.NodeArray<ts.TypeElement>): string[] => {
    const out: string[] = []
    for (const member of members) {
      if ((ts.isPropertySignature(member) || ts.isMethodSignature(member)) && keyName(member.name)) {
        out.push(keyName(member.name)!)
      }
    }
    return out
  }
  for (const stmt of tree.statements) {
    if (ts.isInterfaceDeclaration(stmt)) map.set(stmt.name.text, namesOf(stmt.members))
    else if (ts.isTypeAliasDeclaration(stmt) && ts.isTypeLiteralNode(stmt.type)) {
      map.set(stmt.name.text, namesOf(stmt.type.members))
    }
  }
  return map
}

function typePropNames(typeNode: ts.TypeNode, map: Map<string, string[]>, seen = new Set<string>()): string[] {
  if (ts.isTypeLiteralNode(typeNode)) {
    return typeNode.members.flatMap(member =>
      (ts.isPropertySignature(member) || ts.isMethodSignature(member)) && keyName(member.name)
        ? [keyName(member.name)!] : [])
  }
  if (ts.isTypeReferenceNode(typeNode) && ts.isIdentifier(typeNode.typeName)) {
    const name = typeNode.typeName.text
    if (seen.has(name)) return []
    seen.add(name)
    return map.get(name) ?? []
  }
  if (ts.isIntersectionTypeNode(typeNode)) {
    return typeNode.types.flatMap(item => typePropNames(item, map, seen))
  }
  return []
}

function bindingNames(param: ts.ParameterDeclaration | undefined): string[] {
  if (!param || !ts.isObjectBindingPattern(param.name)) return []
  const out: string[] = []
  for (const element of param.name.elements) {
    if (element.dotDotDotToken) continue
    const name = element.propertyName ? keyName(element.propertyName)
      : ts.isIdentifier(element.name) ? element.name.text : undefined
    if (name) out.push(name)
  }
  return out
}

function objectKeyNames(obj: ts.ObjectLiteralExpression): string[] {
  const out: string[] = []
  for (const prop of obj.properties) {
    if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop) || ts.isMethodDeclaration(prop)) {
      const name = keyName(prop.name)
      if (name) out.push(name)
    }
  }
  return out
}

function extractPropsFromAst(trees: readonly ts.SourceFile[], vue: boolean): string[] {
  const props: string[] = []
  for (const tree of trees) {
    const types = collectTypeMembers(tree)
    if (!vue) {
      for (const [name, members] of types) if (/Props$/.test(name)) props.push(...members)
    }
    walkAst(tree, node => {
      if (vue) {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
          if (node.expression.text === 'defineProps') {
            const first = node.arguments[0]
            if (first && ts.isObjectLiteralExpression(first)) props.push(...objectKeyNames(first))
            else if (first && ts.isArrayLiteralExpression(first)) {
              for (const el of first.elements) if (ts.isStringLiteralLike(el)) props.push(el.text)
            }
            const typeArg = node.typeArguments?.[0]
            if (typeArg) props.push(...typePropNames(typeArg, types))
          } else if (node.expression.text === 'defineModel') {
            const first = node.arguments[0]
            props.push(first && ts.isStringLiteralLike(first) ? first.text : 'modelValue')
          }
        }
        if (ts.isPropertyAssignment(node) && keyName(node.name) === 'props') {
          if (ts.isObjectLiteralExpression(node.initializer)) props.push(...objectKeyNames(node.initializer))
          else if (ts.isArrayLiteralExpression(node.initializer)) {
            for (const el of node.initializer.elements) if (ts.isStringLiteralLike(el)) props.push(el.text)
          }
        }
        return
      }
      if (ts.isFunctionDeclaration(node) && node.name && /^[A-Z]/.test(node.name.text)) {
        props.push(...bindingNames(node.parameters[0]))
      } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && /^[A-Z]/.test(node.name.text)
        && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) {
        props.push(...bindingNames(node.initializer.parameters[0]))
      }
    })
  }
  return props.filter(name => /^\w{1,60}$/.test(name))
}

export function inferProfile(text: string, file: string, managed: boolean): OfflineProfile {
  const vue = file.endsWith('.vue')
  const trees = parseScripts(file, text)
  const props = unique(extractPropsFromAst(trees, vue))
  const directives = vue ? unique(pick(text, /\bv-(permission|hasPermi|role|hasRole)\s*=/g)) : []
  const args = (re: RegExp) => unique(pick(text, re).flatMap(literals))
  const bindings = (names: string) => args(new RegExp(
    '(?:' + names + ')' + String.raw`\s*(\[[^\]]{1,600}\]|['"][\w.:*-]+['"])`, 'g'))
  const permissions = bindings(String.raw`v-(?:permission|hasPermi)\s*=\s*["']`
    + String.raw`|(?:hasPermission|hasPermi|permissions\.includes)\s*\(`)
  const roles = bindings(String.raw`v-(?:role|hasRole)\s*=\s*["']|(?:hasRole|roles\.includes)\s*\(`)
  const reads = unique(trees.flatMap(extractReadsFromNode), 32)
  const login = /\b(?:isLoggedIn|requireAuth|currentUser|getUserInfo|useAuth|useUserStore)\b|\/login\b/.test(text)
  const overlay = /(?:dialog|drawer|modal|popup)/i.test(file.split('/').pop() ?? '')
  const reveal = overlay && props.some(key => ['open', 'visible', 'modelValue'].includes(key))
  return { props, permissions, roles, directives, reads, overlay: reveal, login, managed,
    variant: { access: 'all', sample: 'normal', reveal } }
}

interface ImportedApiRef {
  specifier: string
  names: Set<string>
  wildcard: boolean
}

function collectLocalImports(trees: readonly ts.SourceFile[]): ImportedApiRef[] {
  const refs = new Map<string, ImportedApiRef>()
  const usedIds = new Set<string>()
  for (const tree of trees) {
    for (const stmt of tree.statements) {
      if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteralLike(stmt.moduleSpecifier)
        || stmt.importClause?.isTypeOnly) continue
      const specifier = stmt.moduleSpecifier.text
      const clause = stmt.importClause
      if (!clause) continue
      const entry = refs.get(specifier) ?? { specifier, names: new Set(), wildcard: false }
      const bindings: Array<{ local: string; imported: string }> = []
      if (clause.name) bindings.push({ local: clause.name.text, imported: 'default' })
      const named = clause.namedBindings
      if (named && ts.isNamespaceImport(named)) bindings.push({ local: named.name.text, imported: '*' })
      if (named && ts.isNamedImports(named)) {
        for (const el of named.elements) {
          if (!el.isTypeOnly) bindings.push({ local: el.name.text, imported: el.propertyName?.text ?? el.name.text })
        }
      }
      if (!bindings.length) continue
      if (!usedIds.size) {
        walkAst(tree, node => {
          if (ts.isCallExpression(node)) {
            if (ts.isIdentifier(node.expression)) usedIds.add(node.expression.text)
            else if (ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression)) {
              usedIds.add(node.expression.expression.text)
            }
          }
        })
      }
      for (const binding of bindings) {
        if (!usedIds.has(binding.local)) continue
        if (binding.imported === '*') entry.wildcard = true
        else entry.names.add(binding.imported)
      }
      if (entry.wildcard || entry.names.size) refs.set(specifier, entry)
    }
  }
  return [...refs.values()]
}

export async function resolveImportedModule(appRoot: string, fromFile: string, specifier: string,
  tsPaths: DeclaredTsPaths | undefined, assist = false): Promise<{ file: string; source: string } | undefined> {
  const bases: string[] = []
  if (specifier.startsWith('.')) bases.push(resolve(dirname(fromFile), specifier))
  else if (tsPaths) bases.push(...resolveTsPathCandidates(appRoot, tsPaths, specifier))
  if (assist && !bases.length && /^\/?@\//.test(specifier)) {
    bases.push(resolve(appRoot, 'src', specifier.replace(/^\/?@\//, '')))
  }
  if (assist) bases.push(...bases.filter(p => p.endsWith('.js')).map(p => p.slice(0, -3) + '.ts'))
  for (const base of bases) {
    for (const ext of SCRIPT_EXTS) {
      const candidate = base + ext
      if (!isAbsolute(candidate) || !isWithinRoot(appRoot, candidate)) continue
      const rel = relative(appRoot, candidate)
      if (!rel || rel.startsWith('..')) continue
      const safe = await resolveProjectPath(appRoot, rel).catch(() => undefined)
      if (safe === undefined) continue
      const source = await readProjectText(safe, appRoot).catch(() => undefined)
      if (source !== undefined && source.length <= MAX_API_BYTES) return { file: safe, source }
    }
  }
  return undefined
}

function readsFromExportedBindings(file: string, source: string, ref: ImportedApiRef): string[] {
  const trees = parseScripts(file, source)
  const out: string[] = []
  for (const tree of trees) {
    if (ref.wildcard) { out.push(...extractReadsFromNode(tree)); continue }
    const declarations = new Map<string, ts.Node>()
    for (const stmt of tree.statements) {
      if (ts.isFunctionDeclaration(stmt) && stmt.name) declarations.set(stmt.name.text, stmt)
      else if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && decl.initializer) declarations.set(decl.name.text, decl.initializer)
        }
      }
      const mods = ts.canHaveModifiers(stmt) ? ts.getModifiers(stmt) : undefined
      const exported = mods?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) ?? false
      const isDefault = mods?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword) ?? false
      if (exported && isDefault && ref.names.has('default')) out.push(...extractReadsFromNode(stmt))
      else if (ts.isExportAssignment(stmt) && !stmt.isExportEquals && ref.names.has('default')) {
        out.push(...extractReadsFromNode(stmt.expression))
      } else if (exported && ts.isFunctionDeclaration(stmt) && stmt.name && ref.names.has(stmt.name.text)) {
        out.push(...extractReadsFromNode(stmt))
      } else if (exported && ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && ref.names.has(decl.name.text) && decl.initializer) {
            out.push(...extractReadsFromNode(decl.initializer))
          }
        }
      } else if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier
        && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          const exportedName = el.name.text
          const localName = el.propertyName?.text ?? exportedName
          if (ref.names.has(exportedName) && declarations.has(localName)) {
            out.push(...extractReadsFromNode(declarations.get(localName)!))
          }
        }
      }
    }
  }
  return out
}

export async function offlineProfile(root: string, project: ProjectConfig, plan: PreviewPlan, assist = false) {
  root = await realpath(root)
  const targetSelector = plan.selector
  const selector = targetSelector.kind === 'registered'
    ? project.targets?.find(item => item.id === targetSelector.id)?.selector : targetSelector
  const file = selector?.kind === 'file' ? selector.path : ''
  const target = file && await resolveProjectPath(root, file, project.runtime.dependencyRoots)
  const text = target && await readProjectText(target, root)
  const profile = inferProfile(text ?? '', file, !!project.roles || !!project.runtime.setup)
  if (assist && target && text && plan.adapter.id === 'vue-vite' && plan.toolchain.vue?.startsWith('3.')) {
    const { inferRecipes } = await import('./recipes.ts')
    const recipes = profile.managed || plan.scenario ? []
      : await inferRecipes(root, target, text, plan.generatedSetup?.entry)
    const dynamicReads: string[] = []
    if (!profile.managed && !plan.scenario) {
      for (const tree of parseScripts(file, text)) walkAst(tree, node => {
        if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)
          || node.expression.text !== 'fetch' || node.arguments.length !== 1) return
        const arg = node.arguments[0]!
        if (!ts.isTemplateExpression(arg) || arg.templateSpans.length !== 1
          || arg.templateSpans[0]?.literal.text !== '') return
        const prefix = arg.head.text
        if (prefix.length <= 160 && cleanReadPath(prefix) && /^\/(?:[\w-]+\/)+$/.test(prefix)) dynamicReads.push(prefix)
      })
    }
    profile.assist = { version: 1, recipes, dynamicReads: unique(dynamicReads, 8) }
    if (recipes.some(r => r.kind === 'bootstrap' || r.kind === 'identity')) profile.login = true
  }
  if (!target || !text || profile.reads.length >= 32) return profile
  const imports = collectLocalImports(parseScripts(file, text))
  if (!imports.length) return profile
  const tsPaths = imports.some(item => !item.specifier.startsWith('.'))
    ? await readDeclaredTsPaths(root) : undefined
  const reads = [...profile.reads]
  let scanned = 0
  for (const ref of imports) {
    if (scanned >= MAX_API_FILES || reads.length >= 32) break
    const resolved = await resolveImportedModule(root, target, ref.specifier, tsPaths)
    if (!resolved) continue
    scanned += 1
    reads.push(...readsFromExportedBindings(resolved.file, resolved.source, ref))
  }
  return { ...profile, reads: unique(reads, 32) }
}

export async function currentAssist(root: string, project: ProjectConfig, plan: PreviewPlan) {
  if (!plan.offline?.assist) return true
  const checked = await offlineProfile(root, project, plan, true)
  return fingerprintJson(checked.assist ?? null) === fingerprintJson(plan.offline.assist)
}
