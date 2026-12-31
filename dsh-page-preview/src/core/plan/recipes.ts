/** R7-2 只读两跳具名导入。入口和目标必须有实际调用，接口、请求层和消费形状必须相符。 */
import ts from 'typescript'
import { resolveProjectPath } from '../../shared/config/paths.ts'
import { readProjectText } from '../../shared/profile.ts'
import { readDeclaredTsPaths, resolveTsPathCandidates } from '../../shared/tsconfig-paths.ts'
import { recipeSchema, type Recipe } from '../../shared/offline.ts'
import { cleanReadPath, parseScripts, resolveImportedModule, walkAst } from './offline.ts'

type Module = { file: string; tree: ts.SourceFile }
const denied = /delete|remove|update|create|save|submit|logout|reset|upload|publish|mutate|rpc|graphql|write/i
const changes =
  /cancel|pay|refund|approve|reject|close|revoke|clear|sync|archive|import|export|send|trigger|exec|dispatch/i
const storage = /\b(?:localStorage|sessionStorage|indexedDB|cookie|credentials|authorization|setToken)\b/i
const read = /^(?:get|query|search|fetch|list|load|read|find)/i

function imports(tree: ts.SourceFile) {
  const names = new Map<string, { specifier: string; name: string }>()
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
function transport(tree: ts.SourceFile, name: string) {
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

// 只接受顶层执行或由入口直接调用的初始化器。事件处理函数与 RPC 操作码不属于预览读取。
function duringStartup(call: ts.CallExpression, tree: ts.SourceFile, startup: boolean) {
  for (let n: ts.Node = call; n.parent; n = n.parent) {
    if (!ts.isFunctionLike(n)) continue
    if (!ts.isFunctionDeclaration(n) || n.parent !== tree || !n.name) return false
    const name = n.name.text
    return startup && tree.statements.some(s => ts.isExpressionStatement(s) && ts.isCallExpression(s.expression)
      && s.expression.expression.getText() === name && !s.expression.arguments.length)
  }
  return true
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

function consumption(call: ts.CallExpression, source: string) {
  source = /<template\b[^>]*>([\s\S]*)<\/template>/i.exec(source)?.[1] ?? ''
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
  walkAst(scope, node => {
    if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return
    const right = node.right
    const key = ts.isPropertyAccessExpression(right) && right.expression.getText() === data ? right.name.text : ''
    if (!key && right.getText() !== data) return
    if (['name', 'roles', 'permissions', 'id'].includes(key)) fields.add(key)
    if (key && !/^(list|records|rows|items|results)$/.test(key)) return
    const target = node.left.getText().replace(/\.value$/, '')
    if (!/^\w+$/.test(target)) return
    const pattern = 'v-for=["\\\']\\s*\\(?(\\w+)(?:\\s*,\\s*\\w+\\))?\\s+in\\s+' + target + '\\s*["\\\']'
    const binding = new RegExp(pattern).exec(source)
    if (binding) {
      const member = new RegExp('\\b' + binding[1] + '\\.(\\w+)', 'g')
      for (const match of source.matchAll(member)) fields.add(match[1]!)
    } else if (new RegExp(':data=["\\\']' + target + '["\\\']').test(source)) {
      for (const match of source.matchAll(/<[^<>]*column\b[^<>]*\bprop=["'](\w+)["']/g)) fields.add(match[1]!)
    } else return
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
    for (const tree of parseScripts(from, text, true)) {
      if (storage.test(tree.text)) return false
      const bindings = imports(tree)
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
        const http = binding && mod && transport(mod.tree, binding.name)
        if (!http) continue
        const key = http.method + ':' + path.text
        const bodyKeys = http.method === 'POST' ? postKeys(call, request, fn) : undefined
        if (http.method === 'POST' && (!bodyKeys || !duringStartup(call, tree, startup)
          || changes.test(ref.name) || changes.test(path.text))) {
          result.set(key, null)
          continue
        }
        const shape = startup
          ? ts.isAwaitExpression(call.parent) && ts.isExpressionStatement(call.parent.parent)
            && /(?:login|auth|session|identity)/i.test(ref.name) ? { kind: 'bootstrap', fields: [] } : undefined
          : consumption(call, text)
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
