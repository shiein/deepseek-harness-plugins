/** R7-2 只读两跳具名导入。入口和目标必须有实际调用，接口、请求层和消费形状必须相符。 */
import ts from 'typescript'
import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5'
import { resolveProjectPath } from '../../shared/config/paths.ts'
import { readProjectText } from '../../shared/profile.ts'
import { readDeclaredTsPaths, resolveTsPathCandidates } from '../../shared/tsconfig-paths.ts'
import { recipeSchema, type Recipe } from '../../shared/offline.ts'
import { cleanReadPath, parseScriptBlocks, parseScripts, resolveImportedModule, walkAst } from './offline.ts'

export interface NamedImportBinding {
  specifier: string
  name: string
}

export interface InitCallContext {
  tree: ts.SourceFile
  /** 入口文件（如 main.ts）启动链扫描为 true，组件扫描为 false。 */
  startup: boolean
  /** 仅 Vue SFC `<script setup>` 块为 true。 */
  scriptSetup: boolean
  /** 当前脚本块的非类型具名导入表（本地名 → 来源模块与导出名）。 */
  bindings: ReadonlyMap<string, NamedImportBinding>
}

export type InitCallOrigin = 'top-level' | 'entry-startup' | 'vue-on-mounted'

type Module = { file: string; tree: ts.SourceFile }
const denied = /delete|remove|update|create|save|submit|logout|reset|upload|publish|mutate|rpc|graphql|write/i
const changes =
  /cancel|pay|refund|approve|reject|close|revoke|clear|sync|archive|import|export|send|trigger|exec|dispatch/i
const storage =
  /localStorage|sessionStorage|indexedDB|cookie|credentials?|authorization|token|password|secret|api[_-]?key/i
const mutation = /^(?:add|edit|modify|patch|insert|upsert|destroy|confirm|commit|post|login|grant|assign|bind)$/i
const read = /^(?:get|query|search|fetch|list|load|read|find)/i

function writeOperation(name: string) {
  return denied.test(name) || changes.test(name) || /sign[-_]?in/i.test(name)
    || name.replace(/([a-z])([A-Z])/g, '$1 $2').split(/[\W_]+/).some(word => mutation.test(word))
}

function imports(tree: ts.SourceFile): Map<string, NamedImportBinding> {
  const names = new Map<string, NamedImportBinding>()
  for (const stmt of tree.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue
    const bindings = stmt.importClause?.namedBindings
    if (!bindings || !ts.isNamedImports(bindings) || stmt.importClause?.isTypeOnly) continue
    for (const item of bindings.elements) {
      if (!item.isTypeOnly) names.set(item.name.text, {
        name: item.propertyName?.text ?? item.name.text, specifier: stmt.moduleSpecifier.text,
      })
    }
  }
  return names
}

function declaration(tree: ts.SourceFile, name: string) {
  return tree.statements.filter(ts.isFunctionDeclaration).find(fn => fn.name?.text === name && fn.body)
}

function returned(body?: ts.Block) {
  const result = body?.statements.filter(ts.isReturnStatement)
  return result?.length === 1 ? result[0]?.expression : undefined
}

// 仅识别同一函数内的失败抛错和拆包，不从仓库中其它拦截器借用成功码。
function transport(tree: ts.SourceFile, name: string, mounted: boolean) {
  const wrapper = declaration(tree, name)
  const call = returned(wrapper?.body)
  if (!wrapper?.body || storage.test(wrapper.body.getText()) || !call
    || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) return
  let method: Recipe['method'] = 'GET'
  const init = call.arguments[1]
  if (init) {
    if (!ts.isObjectLiteralExpression(init) || !init.properties.every(ts.isPropertyAssignment)) return
    const value = init.properties.filter(ts.isPropertyAssignment).find(p => p.name.getText() === 'method')?.initializer
    if (!value || !ts.isStringLiteral(value) || !['POST', 'GET'].includes(value.text)) return
    if (value.text === 'POST') {
      const payload = init.properties.filter(ts.isPropertyAssignment).find(p => p.name.getText() === 'body')
      if (!payload || !ts.isCallExpression(payload.initializer)
        || payload.initializer.expression.getText() !== 'JSON.stringify'
        || payload.initializer.arguments[0]?.getText() !== wrapper?.parameters[1]?.name.getText()
        || call.arguments[0]?.getText() !== wrapper?.parameters[0]?.name.getText()) return
      method = 'POST'
    }
  }
  const sender = declaration(tree, call.expression.text)
  const body = sender?.body
  const result = returned(body)
  if (!body || storage.test(body.getText())) return
  // 挂载读取只接受直接透传，拒绝在包装层改写请求或另行发起操作。
  if (mounted && ((method === 'POST' && wrapper.body.statements.length !== 1)
    || body.statements.some(stmt => !ts.isVariableStatement(stmt) && !ts.isIfStatement(stmt)
      && !ts.isReturnStatement(stmt)))) return
  if (!body.statements.some(stmt => ts.isVariableStatement(stmt) && stmt.declarationList.declarations.some(d => {
    const expr = d.initializer
    if (!expr || !ts.isAwaitExpression(expr) || !ts.isCallExpression(expr.expression)) return false
    const request = expr.expression
    return request.expression.getText() === 'fetch' && request.arguments.length === 2
      && request.arguments[0]?.getText() === sender?.parameters[0]?.name.getText()
      && request.arguments[1]?.getText() === sender?.parameters[1]?.name.getText()
  }))) return
  if (!result || !ts.isPropertyAccessExpression(result)) return
  const conditions = body.statements.filter(ts.isIfStatement)
  if (conditions.length !== 1) return
  const failure = conditions[0]!.thenStatement
  if (!ts.isThrowStatement(failure) && !(ts.isBlock(failure) && failure.statements.length === 1
    && ts.isThrowStatement(failure.statements[0]!))) return
  const check = conditions[0]!.expression
  if (!ts.isBinaryExpression(check) || check.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken
    || !ts.isPropertyAccessExpression(check.left) || !ts.isIdentifier(result.expression)
    || result.expression.text !== check.left.expression.getText()) return
  const success = ts.isNumericLiteral(check.right) ? Number(check.right.text)
    : check.right.kind === ts.SyntaxKind.TrueKeyword ? true : undefined
  if (success === undefined || check.left.name.text === result.name.text) return
  return { method, wrapper: { key: check.left.name.text, success, payload: result.name.text } }
}

function bindingHasName(name: ts.BindingName, target: string): boolean {
  if (ts.isIdentifier(name)) return name.text === target
  if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
    return name.elements.some(element => !ts.isOmittedExpression(element) && bindingHasName(element.name, target))
  }
  return false
}

function declaresLocalName(statement: ts.Statement, target: string): boolean {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.some(declaration => bindingHasName(declaration.name, target))
  }
  return (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement))
    && statement.name?.text === target
}

/** 静态保守检查局部遮蔽；只在调用词法祖先的块、函数参数和 catch 绑定中查找。 */
function isShadowedIdentifier(node: ts.Node, target: string, localOnly = false): boolean {
  for (let current = node; current.parent; current = current.parent) {
    const parent = current.parent
    if (localOnly && ts.isSourceFile(parent)) break
    if (ts.isFunctionLike(parent)) {
      if ((ts.isFunctionExpression(parent) || ts.isFunctionDeclaration(parent))
        && parent.name?.text === target) return true
      if (parent.parameters.some(parameter => bindingHasName(parameter.name, target))) return true
    }
    if (ts.isBlock(parent) || ts.isSourceFile(parent)) {
      if (parent.statements.some(statement => declaresLocalName(statement, target))) return true
    }
    if (ts.isCatchClause(parent) && parent.variableDeclaration
      && bindingHasName(parent.variableDeclaration.name, target)) return true
  }
  return false
}

/**
 * 判定调用是否位于 Vue 3 `<script setup>` 中直接导入自 `'vue'` 的 `onMounted` 初始化回调内。
 * 只接受顶层 `onMounted(fn)`，且 API 调用直接位于该回调的初始化语句或表达式主体；
 * 事件回调、其它嵌套函数、非 vue 包装和局部遮蔽都不算首屏初始化。
 */
export function isVueOnMountedInitCall(call: ts.CallExpression, context: InitCallContext): boolean {
  if (!context.scriptSetup || context.startup || !ts.isIdentifier(call.expression)) return false
  if (isShadowedIdentifier(call, call.expression.text)) return false
  let callback: ts.ArrowFunction | ts.FunctionExpression | undefined
  for (let node: ts.Node | undefined = call.parent; node; node = node.parent) {
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      callback = node
      break
    }
    if (ts.isFunctionLike(node) || node === context.tree) return false
  }
  if (!callback?.body || callback.asteriskToken || callback.parameters.length) return false
  const mounted = callback.parent
  if (!ts.isCallExpression(mounted) || mounted.arguments.length !== 1 || mounted.arguments[0] !== callback) return false
  if (!ts.isIdentifier(mounted.expression) || isShadowedIdentifier(mounted, mounted.expression.text)) return false
  const lifecycle = context.bindings.get(mounted.expression.text)
  if (lifecycle?.specifier !== 'vue' || lifecycle.name !== 'onMounted') return false
  if (!ts.isExpressionStatement(mounted.parent) || mounted.parent.parent !== context.tree) return false
  const parent = call.parent
  if (ts.isAwaitExpression(parent) && ts.isVariableDeclaration(parent.parent)) {
    const statement = parent.parent.parent.parent
    return ts.isVariableStatement(statement) && statement.parent === callback.body
  }
  if (!ts.isPropertyAccessExpression(parent) || parent.name.text !== 'then'
    || !ts.isCallExpression(parent.parent)) return false
  let chain = parent.parent
  const next = chain.parent
  if (ts.isPropertyAccessExpression(next) && next.name.text === 'catch'
    && ts.isCallExpression(next.parent)) chain = next.parent
  return chain === callback.body || (ts.isExpressionStatement(chain.parent) && chain.parent.parent === callback.body)
}

// 只接受顶层执行、入口直接调用初始化器，或 Vue 3 `<script setup>` 中 `onMounted` 初始化调用。
// 事件处理函数与 RPC 操作码不属于预览读取。
export function classifyInitCall(call: ts.CallExpression, context: InitCallContext): InitCallOrigin | undefined {
  if (isVueOnMountedInitCall(call, context)) return 'vue-on-mounted'
  for (let n: ts.Node = call; n.parent; n = n.parent) {
    if (!ts.isFunctionLike(n)) continue
    if (!ts.isFunctionDeclaration(n) || n.parent !== context.tree || !n.name) return undefined
    const name = n.name.text
    const invoked = context.startup && context.tree.statements.some(s =>
      ts.isExpressionStatement(s) && ts.isCallExpression(s.expression)
      && s.expression.expression.getText() === name && !s.expression.arguments.length)
    return invoked ? 'entry-startup' : undefined
  }
  return 'top-level'
}

function postKeys(call: ts.CallExpression, request: ts.CallExpression, fn: ts.FunctionDeclaration) {
  const arg = call.arguments[0]
  if (!arg || !request.arguments[1]) return
  if (call.arguments.length !== 1 || !arg || !ts.isObjectLiteralExpression(arg)
    || request.arguments.length !== 2 || request.arguments[1]?.getText() !== fn.parameters[0]?.name.getText()) return
  const keys: string[] = []
  for (const prop of arg.properties) {
    if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)
      || !(ts.isStringLiteral(prop.initializer) || ts.isNumericLiteral(prop.initializer))
      || !/^(?:user|username|page|size|pageSize|pageNo|limit|offset|keyword|search|filter|sort|status)$/i
        .test(prop.name.text)) return
    keys.push(prop.name.text)
  }
  return keys.length ? keys.sort() : undefined
}

function walkConsumptionScope(root: ts.Node, visit: (node: ts.Node) => void): void {
  const walk = (node: ts.Node): void => {
    visit(node)
    if (ts.isFunctionLike(node)) return
    node.forEachChild(walk)
  }
  walk(root)
}

/** 字段须在对应列表的渲染范围内使用，注释、事件属性和其他循环的同名变量都不作证据。 */
function templateLists(source: string) {
  const lists = new Map<string, Set<string>>()
  const fieldsFor = (name: string) => {
    if (!lists.has(name)) lists.set(name, new Set())
    return lists.get(name)!
  }
  type Loop = { member: RegExp; fields: Set<string> }
  function visit(node: DefaultTreeAdapterTypes.ChildNode, loop?: Loop, table?: string) {
    const collect = (expression: string) => {
      if (loop) for (const match of expression.matchAll(loop.member)) loop.fields.add(match[1]!)
    }
    if ('value' in node) {
      for (const match of node.value.matchAll(/\{\{([\s\S]*?)\}\}/g)) collect(match[1]!)
    }
    if (!('tagName' in node) || ['script', 'style'].includes(node.tagName)) return
    const attrs = Object.fromEntries(node.attrs.map(attr => [attr.name, attr.value.trim()]))
    if (attrs['v-for'] !== undefined) {
      const binding = /^\(?(\w+)(?:\s*,\s*\w+\))?\s+in\s+(\w+)$/.exec(attrs['v-for'])
      loop = binding ? { fields: fieldsFor(binding[2]!), member: new RegExp('\\b' + binding[1] + '\\.(\\w+)', 'g') }
        : undefined
    }
    for (const attr of node.attrs) {
      if (/^(?::|v-bind:|v-text$)/.test(attr.name)) collect(attr.value)
    }
    table = attrs[':data'] ?? attrs['v-bind:data'] ?? table
    if (table && node.tagName.endsWith('column') && attrs.prop) fieldsFor(table).add(attrs.prop)
    for (const child of ('content' in node ? node.content : node).childNodes) visit(child, loop, table)
  }
  for (const node of parseFragment(source).childNodes) {
    if ('content' in node && node.tagName === 'template') visit(node)
  }
  return lists
}

function consumption(call: ts.CallExpression, lists: Map<string, Set<string>>, mounted: boolean) {
  const parent = call.parent
  let data: string
  let scope: ts.Node
  if (ts.isPropertyAccessExpression(parent) && parent.name.text === 'then' && ts.isCallExpression(parent.parent)) {
    const cb = parent.parent.arguments[0]
    if (!cb || !ts.isArrowFunction(cb) || !cb.parameters[0] || !ts.isIdentifier(cb.parameters[0].name)) return
    data = cb.parameters[0].name.text
    scope = cb.body
  } else if (ts.isAwaitExpression(parent) && ts.isVariableDeclaration(parent.parent)
    && ts.isIdentifier(parent.parent.name)) {
    data = parent.parent.name.text
    scope = parent.parent.parent.parent.parent
  } else return
  const fields = new Set<string>()
  let listKey: string | undefined
  let list = false
  walkConsumptionScope(scope, node => {
    if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return
    if (mounted && node !== scope && !(ts.isExpressionStatement(node.parent) && node.parent.parent === scope)) return
    const right = node.right
    const key = ts.isPropertyAccessExpression(right) && right.expression.getText() === data ? right.name.text : ''
    if (!key && right.getText() !== data) return
    if (['name', 'roles', 'permissions', 'id'].includes(key)) fields.add(key)
    if (key && !/^(list|records|rows|items|results)$/.test(key)) return
    const target = node.left.getText().replace(/\.value$/, '')
    if (!/^\w+$/.test(target) || (mounted && isShadowedIdentifier(node, target, true))) return
    const members = lists.get(target)
    if (!members?.size) return
    for (const field of members) fields.add(field)
    listKey = key || undefined
    list = true
  })
  if (!fields.size || (!list && !fields.has('roles') && !fields.has('permissions'))) return
  return { kind: list ? 'list' : 'identity', fields: [...fields], listKey }
}

export async function inferRecipes(root: string, file: string, source: string, entry?: string) {
  const paths = await readDeclaredTsPaths(root)
  let bytes = Buffer.byteLength(source)
  const cache = new Map<string, Module | undefined>()
  const modules = new Map<string, Module>()
  // 每个装入的源码模块只计一次，包括没有被选为读取配方的写操作。
  const endpoints = new Map<string, number>()
  function countEndpoint(node: ts.Node) {
    if (!ts.isCallExpression(node)) return
    const arg = node.arguments[0]
    if (arg && ts.isStringLiteralLike(arg) && arg.text.startsWith('/')) {
      endpoints.set(arg.text, (endpoints.get(arg.text) ?? 0) + 1)
    }
  }
  async function load(from: string, specifier: string) {
    const key = from + '\0' + specifier
    if (cache.has(key)) return cache.get(key)
    if (bytes > 512 * 1024 || modules.size >= 16 || cache.size >= 32) return
    if (!/^(?:\.|\/?@\/)/.test(specifier) && !(paths && resolveTsPathCandidates(root, paths, specifier).length)) return
    const mod = await resolveImportedModule(root, from, specifier, paths, true)
    if (mod && modules.has(mod.file)) return modules.get(mod.file)
    if (mod) bytes += Buffer.byteLength(mod.source)
    if (bytes > 512 * 1024) return
    const tree = mod && parseScripts(mod.file, mod.source, true)[0]
    const value = mod && tree ? { tree, file: mod.file } : undefined
    if (value) {
      modules.set(value.file, value)
      walkAst(value.tree, countEndpoint)
    }
    cache.set(key, value)
    return value
  }
  const result = new Map<string, Recipe | null>()
  async function scan(from: string, text: string, startup: boolean) {
    let lists: ReturnType<typeof templateLists> | undefined
    for (const { tree, setup } of parseScriptBlocks(from, text, true)) {
      if (storage.test(tree.text)) return false
      const bindings = imports(tree)
      const initContext: InitCallContext = { tree, startup, scriptSetup: setup, bindings }
      const calls: ts.CallExpression[] = []
      walkAst(tree, n => {
        countEndpoint(n)
        if (calls.length < 64 && ts.isCallExpression(n) && ts.isIdentifier(n.expression)
          && bindings.has(n.expression.text)) calls.push(n)
      })
      for (const call of calls) {
        const ref = bindings.get(call.expression.getText())!
        const api = await load(from, ref.specifier)
        if (!api) continue
        const fn = declaration(api.tree, ref.name)
        if (!fn || storage.test(fn.getText())
          || !fn.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue
        const request = returned(fn.body)
        if (!request || !ts.isCallExpression(request) || !ts.isIdentifier(request.expression)) continue
        const path = request.arguments[0]
        if (!path || !ts.isStringLiteral(path) || cleanReadPath(path.text) !== path.text
          || denied.test(path.text)) continue
        if (!read.test(ref.name) || denied.test(ref.name) || !fn.body || fn.body.statements.length !== 1) continue
        const binding = imports(api.tree).get(request.expression.text)
        const mod = binding && await load(api.file, binding.specifier)
        const initOrigin = classifyInitCall(call, initContext)
        const mounted = initOrigin === 'vue-on-mounted'
        const http = binding && mod && transport(mod.tree, binding.name, mounted)
        if (!http) continue
        const key = http.method + ':' + path.text
        const bodyKeys = http.method === 'POST' ? postKeys(call, request, fn) : undefined
        const unsafePost = http.method === 'POST' && (!bodyKeys || changes.test(ref.name) || changes.test(path.text))
        if (!initOrigin || unsafePost
          || (mounted && [ref.name, call.expression.getText(), path.text].some(writeOperation))) {
          result.set(key, null)
          continue
        }
        const shape = startup
          ? ts.isAwaitExpression(call.parent) && ts.isExpressionStatement(call.parent.parent)
            && /(?:login|auth|session|identity)/i.test(ref.name) ? { kind: 'bootstrap', fields: [] } : undefined
          : consumption(call, lists ??= templateLists(text), mounted)
        if (mounted && (shape?.kind !== 'list'
          || (http.method === 'POST' && !bodyKeys?.some(key => /^(page|pageSize|pageNo|limit|offset)$/i.test(key))))) {
          result.set(key, null)
          continue
        }
        const parsed = recipeSchema.safeParse({ ...shape, ...http, bodyKeys, path: path.text })
        const previous = result.get(key)
        const same = previous === undefined || JSON.stringify(previous) === JSON.stringify(parsed.data)
        result.set(key, parsed.success && same
          ? parsed.data : null)
      }
    }
  }
  if (entry) {
    const path = await resolveProjectPath(root, entry)
    const text = await readProjectText(path, root)
    if (text) bytes += Buffer.byteLength(text)
    if (text && text.length <= 65536 && await scan(path, text, true) === false) return []
  }
  if (source.length <= 65536 && await scan(file, source, false) === false) return []
  return [...result.values()].filter(item => item !== null)
    .filter(item => item.method !== 'POST' || endpoints.get(item.path) === 1).slice(0, 16)
}
