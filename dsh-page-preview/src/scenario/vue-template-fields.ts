/**
 * Vue SFC `<template>` 的只读确定性字段线索提取（方案 §7.2、R6-2 扩展）。
 * 用于离线预览时为无 TS 类型的 Vue 组件补充模板层读取的响应字段（`v-for`、数据绑定容器的
 * `node-key`/`row-key`/`:props`/`:field-names`/列 `prop`、作用域插槽及模板直读属性）。
 *
 * 约束：
 * - 100% UI 组件库中立（AGENTS.md §5 第 8 条），不按组件库或标签名分支；
 * - 仅静态解析 HTML 与表达式字面量，不编译模板、不执行项目代码；
 * - 节点数、字节数和字段数有界；只进 fixtureDraft.contexts，不直接作为响应体。
 */

import { parseFragment } from 'parse5'
import ts from 'typescript'

export interface VueTemplateIndex {
  /** 变量名 → 作为列表/树数据源时在模板中读取的条目字段（如 id、label、children、cameraName）。 */
  itemFields: Map<string, Set<string>>
  /** 变量名 → 在模板中直接读取的属性链（如 userInfo.nickName → 'nickName'）。 */
  directFields: Map<string, Set<string>>
  /** 变量名 → 模板 :props="ident" / :field-names="ident" 引用的脚本对象名。 */
  propsRefs: Map<string, Set<string>>
}

const MAX_TEMPLATE_BYTES = 128 * 1024
const MAX_NODES = 2000
const MAX_PER_VAR = 24
const IDENT = /^[A-Za-z_$][\w$]*$/
const CHAIN = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/
const V_FOR = new RegExp(
  String.raw`^\s*(?:\(\s*([A-Za-z_$][\w$]*)(?:\s*,[^)]*)?\)|([A-Za-z_$][\w$]*))`
  + String.raw`\s+(?:in|of)\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*$`,
)
const DATA_BIND_ATTRS = new Set([
  ':data', 'v-bind:data', ':data-source', 'v-bind:data-source', ':datasource', 'v-bind:datasource',
  ':tree-data', 'v-bind:tree-data', ':options', 'v-bind:options', ':list', 'v-bind:list', ':items', 'v-bind:items',
])
const KEY_ATTRS = new Set(['node-key', 'row-key', 'item-key', 'value-key', 'label-key'])
const PROPS_BIND_ATTRS = new Set([
  ':props', 'v-bind:props', ':field-names', 'v-bind:field-names',
  ':default-props', 'v-bind:default-props', ':option-props', 'v-bind:option-props',
])
const COLUMN_FIELD_ATTRS = new Set(['prop', 'data-index', 'field'])
const SLOT_ITEM_KEYS = new Set(['row', 'data', 'item', 'record'])
const SKIP_GLOBALS = new Set([
  'Math', 'JSON', 'Object', 'Array', 'Number', 'String', 'Boolean', 'Date', 'Intl', 'Reflect',
  'window', 'document', 'console', 'event', '$event', '$emit', '$slots', '$attrs', '$route', '$router',
])
const SKIP_FIELDS = new Set(['length', 'toString', 'valueOf', 'constructor', 'prototype', '__proto__'])

interface HtmlAttr { name: string; value: string }
interface HtmlNode {
  nodeName?: string
  tagName?: string
  value?: string
  attrs?: HtmlAttr[]
  childNodes?: HtmlNode[]
  content?: { childNodes?: HtmlNode[] }
}

interface WalkScope {
  /** 当前子树内通过 v-for 或作用域插槽绑定的条目别名 → 数据源变量名。 */
  aliases: Map<string, string>
  /** 当前最内层数据绑定容器的数据源变量名（用于列属性与作用域插槽归属）。 */
  containerSource?: string
}

const addBounded = (map: Map<string, Set<string>>, key: string, value: string): void => {
  const bucket = map.get(key) ?? new Set<string>()
  if (bucket.size >= MAX_PER_VAR) return
  bucket.add(value)
  map.set(key, bucket)
}

function childrenOf(node: HtmlNode): HtmlNode[] {
  const list: HtmlNode[] = []
  if (Array.isArray(node.childNodes)) list.push(...node.childNodes)
  if (node.content && Array.isArray(node.content.childNodes)) list.push(...node.content.childNodes)
  return list
}

function expressionAttrs(attrs: readonly HtmlAttr[]): string[] {
  const out: string[] = []
  for (const attr of attrs) {
    const name = attr.name
    if (name === 'v-for' || name.startsWith('#') || name.startsWith('v-slot')) continue
    if (name.startsWith(':') || name.startsWith('v-bind:') || name.startsWith('v-if')
      || name.startsWith('v-else-if') || name.startsWith('v-show') || name.startsWith('v-model')
      || name.startsWith('v-text') || name.startsWith('@') || name.startsWith('v-on:')) {
      out.push(attr.value)
    }
  }
  return out
}

function extractExpressions(text: string): string[] {
  const out: string[] = []
  let from = 0
  while (from < text.length) {
    const start = text.indexOf('{{', from)
    if (start < 0) break
    const end = text.indexOf('}}', start + 2)
    if (end < 0) break
    out.push(text.slice(start + 2, end))
    from = end + 2
  }
  return out
}

/** 提取表达式中 `root.a.b` / `root?.a?.b` 形式的只读属性链（排除方法调用）。 */
function scanMemberChains(expr: string, visit: (root: string, chain: string) => void): void {
  const re = /(?<![.\w$])([A-Za-z_$][\w$]*)((?:(?:\?\.|\.)[A-Za-z_$][\w$]*)+)(?!\s*\()/g
  for (const match of expr.matchAll(re)) {
    const root = match[1]
    const raw = match[2]
    if (!root || !raw) continue
    const chain = raw.replace(/\?\./g, '.').replace(/^\./, '')
    const parts = chain.split('.')
    if (parts.some(part => SKIP_FIELDS.has(part))) continue
    visit(root, chain)
  }
}

/** 解析字面量对象表达式中的字符串值（如 `{ label: 'deptName', children: 'children' }`）。 */
export function literalObjectStringValues(expr: string): string[] {
  const trimmed = expr.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return []
  const source = ts.createSourceFile('props.js', '(' + trimmed + ')', ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
  const stmt = source.statements[0]
  if (!stmt || !ts.isExpressionStatement(stmt)) return []
  let inner: ts.Expression = stmt.expression
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression
  if (!ts.isObjectLiteralExpression(inner)) return []
  return objectLiteralStringValues(inner)
}

export function objectLiteralStringValues(obj: ts.ObjectLiteralExpression): string[] {
  const out: string[] = []
  for (const prop of obj.properties) {
    if (!ts.isPropertyAssignment(prop)) continue
    if (ts.isStringLiteralLike(prop.initializer) && IDENT.test(prop.initializer.text)) {
      out.push(prop.initializer.text)
    }
  }
  return out
}

/** 从 `#default="{ row, data: item }"` 提取代表数据条目的本地插槽别名。 */
function parseSlotItemAliases(value: string): string[] {
  const trimmed = value.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return []
  const out: string[] = []
  for (const part of trimmed.slice(1, -1).split(',')) {
    const cleaned = part.split('=', 1)[0]?.trim()
    if (!cleaned) continue
    const [left, right] = cleaned.split(':').map(item => item.trim())
    const key = left ?? ''
    const local = right || key
    if (SLOT_ITEM_KEYS.has(key) && IDENT.test(local)) out.push(local)
  }
  return out
}

/** 构建单个 Vue `<template>` 的只读字段索引；有界、无副作用、组件库中立。 */
export function indexVueTemplate(templateSource: string): VueTemplateIndex {
  const itemFields = new Map<string, Set<string>>()
  const directFields = new Map<string, Set<string>>()
  const propsRefs = new Map<string, Set<string>>()
  if (!templateSource || templateSource.length > MAX_TEMPLATE_BYTES) {
    return { itemFields, directFields, propsRefs }
  }
  const fragment = parseFragment(templateSource) as unknown as HtmlNode
  const stack: Array<{ node: HtmlNode; scope: WalkScope }> = [{ node: fragment, scope: { aliases: new Map() } }]
  let visited = 0

  while (stack.length && visited < MAX_NODES) {
    const { node, scope } = stack.pop()!
    visited += 1
    if (node.nodeName === '#text' && typeof node.value === 'string') {
      for (const expr of extractExpressions(node.value)) {
        scanMemberChains(expr, (root, chain) => {
          const aliased = scope.aliases.get(root)
          if (aliased !== undefined) addBounded(itemFields, aliased, chain)
          else if (!SKIP_GLOBALS.has(root)) addBounded(directFields, root, chain)
        })
      }
      continue
    }

    let nextAliases = scope.aliases
    let containerSource = scope.containerSource
    const attrs = node.attrs ?? []

    if (attrs.length) {
      const copyAliases = () => {
        if (nextAliases === scope.aliases) nextAliases = new Map(scope.aliases)
        return nextAliases
      }
      // 数据绑定容器：记录数据源、key 属性与 :props/:field-names 映射。
      let localSource: string | undefined
      for (const attr of attrs) {
        if (DATA_BIND_ATTRS.has(attr.name)) {
          const value = attr.value.trim()
          if (CHAIN.test(value)) {
            localSource = value
            containerSource = value
            break
          }
        }
      }
      if (localSource !== undefined) {
        for (const attr of attrs) {
          if (KEY_ATTRS.has(attr.name) && IDENT.test(attr.value.trim())) {
            addBounded(itemFields, localSource, attr.value.trim())
          } else if (PROPS_BIND_ATTRS.has(attr.name)) {
            const raw = attr.value.trim()
            if (IDENT.test(raw)) addBounded(propsRefs, localSource, raw)
            else for (const field of literalObjectStringValues(raw)) addBounded(itemFields, localSource, field)
          }
        }
      }
      // 数据容器内的列定义（prop / data-index / field）与作用域插槽。
      if (containerSource !== undefined) {
        for (const attr of attrs) {
          if (COLUMN_FIELD_ATTRS.has(attr.name) && CHAIN.test(attr.value.trim())) {
            addBounded(itemFields, containerSource, attr.value.trim())
          } else if (attr.name.startsWith('#') || attr.name.startsWith('v-slot')) {
            for (const alias of parseSlotItemAliases(attr.value)) {
              copyAliases().set(alias, containerSource)
            }
          }
        }
      }
      // v-for 作用域绑定。
      const vFor = attrs.find(attr => attr.name === 'v-for')
      if (vFor) {
        const match = V_FOR.exec(vFor.value)
        const alias = match?.[1] ?? match?.[2]
        const source = match?.[3]
        if (alias && source) {
          const dot = source.indexOf('.')
          const root = dot < 0 ? source : source.slice(0, dot)
          const resolved = nextAliases.get(root)
          if (resolved !== undefined && dot > 0) addBounded(itemFields, resolved, source.slice(dot + 1))
          copyAliases().set(alias, resolved === undefined ? source : resolved)
        }
      }
      // 扫描本节点上的表达式属性。
      for (const expr of expressionAttrs(attrs)) {
        scanMemberChains(expr, (root, chain) => {
          const aliased = nextAliases.get(root)
          if (aliased !== undefined) addBounded(itemFields, aliased, chain)
          else if (!SKIP_GLOBALS.has(root)) addBounded(directFields, root, chain)
        })
      }
    }

    const nextScope: WalkScope = {
      aliases: nextAliases,
      ...(containerSource === undefined ? {} : { containerSource }),
    }
    const children = childrenOf(node)
    for (let index = children.length - 1; index >= 0; index--) {
      stack.push({ node: children[index]!, scope: nextScope })
    }
  }

  return { itemFields, directFields, propsRefs }
}
