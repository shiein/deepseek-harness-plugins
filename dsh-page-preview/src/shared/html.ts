/** HTML 只读结构（方案 §5.2、§6.8、§11）；使用解析树定位真实元素，保留原文，不执行脚本或序列化业务文档。 */
import { parse } from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'

export interface HtmlReference {
  kind: 'script' | 'style' | 'asset' | 'frame'
  value: string
  module?: boolean
  preload?: true
}
export interface HtmlSource {
  references: HtmlReference[]
  inlineScripts: Array<{ source: string; module: boolean }>
  base?: string
  metaCsp: boolean
}

function* elements(node: DefaultTreeAdapterTypes.Node): Generator<DefaultTreeAdapterTypes.Element> {
  if ('tagName' in node) yield node
  if ('childNodes' in node) for (const child of node.childNodes) yield* elements(child)
  // template.content 不在活动文档中，不把其中的 script 当作立即执行的入口。
}

export function parseHtmlSource(source: string): HtmlSource {
  const result: HtmlSource = { references: [], inlineScripts: [], metaCsp: false }
  for (const element of elements(parse(source))) {
    const attrs = Object.fromEntries(element.attrs.map(value => [value.name, value.value]))
    if (element.tagName === 'base' && attrs.href !== undefined && result.base === undefined) result.base = attrs.href
    if (element.tagName === 'meta' && attrs['http-equiv']?.toLowerCase() === 'content-security-policy') result.metaCsp = true
    if (element.tagName === 'script') {
      const type = (attrs.type ?? '').trim().toLowerCase()
      if (type && !['module', 'text/javascript', 'application/javascript'].includes(type)) continue
      if (attrs.src) result.references.push({ kind: 'script', value: attrs.src, module: type === 'module' })
      else result.inlineScripts.push({ source: element.childNodes.map(node => 'value' in node ? node.value : '').join(''), module: type === 'module' })
    }
    if (element.tagName === 'link' && attrs.href) {
      const rel = (attrs.rel ?? '').toLowerCase().split(/\s+/)
      if (rel.includes('stylesheet')) result.references.push({ kind: 'style', value: attrs.href })
      else if (rel.includes('modulepreload')) result.references.push({ kind: 'script', value: attrs.href, module: true, preload: true })
      else if (rel.includes('icon')) result.references.push({ kind: 'asset', value: attrs.href })
    }
    if (['img', 'source', 'audio', 'video'].includes(element.tagName) && attrs.src) result.references.push({ kind: 'asset', value: attrs.src })
    if (element.tagName === 'iframe' && attrs.src) result.references.push({ kind: 'frame', value: attrs.src })
  }
  return result
}

/** 不把注释、属性值、脚本文本中的 <head> 当作入口；无显式 head 时仍保留 doctype 位置。 */
export function bootstrapInsertionPoint(source: string): number {
  // 常规文档的开头仅含可选 doctype、html 与 head，复杂标记交给完整解析器。
  const prefix = /^\s*(?:<!doctype\s+html\s*>\s*)?(?:<html\s*>\s*)?<head\s*>/i.exec(source)
  if (prefix) return prefix[0].length
  const document = parse(source, { sourceCodeLocationInfo: true })
  let html: number | undefined
  for (const node of elements(document)) {
    const end = node.sourceCodeLocation?.startTag?.endOffset
    if (node.tagName === 'head' && end !== undefined) return end
    if (node.tagName === 'html') html = end
  }
  if (html !== undefined) return html
  const doctype = document.childNodes.find(node => node.nodeName === '#documentType')
  return doctype?.sourceCodeLocation?.endOffset ?? 0
}

/**
 * 预览文档沿用项目入口 HTML 的外壳（§0.3 第 10 条）：<html>/<body> 的静态属性（class、lang、dir、data-* 等，
 * 跳过 on* 事件属性与含模板占位符的值）、挂载容器（如 #app/#root）、内联 <style>、同源本地 stylesheet
 * 与内联经典脚本（polyfill 等，按原顺序）。不复制外链 CDN 资源与模块入口。
 */
export interface DocumentShell {
  htmlAttributes: string
  bodyAttributes: string
  inlineScripts: string[]
  styles: Array<{ media: string } & ({ href: string } | { code: string })>
  mountContainer?: { tag: 'div' | 'main' | 'section'; attributes: string }
}

const CONTAINER_TAGS = new Set(['div', 'main', 'section'])
const SAFE_ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
const escapeAttr = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

function localStylesheetHref(raw: string): string | undefined {
  const href = raw.trim()
  if (!href || /<%|\{\{|[\x00-\x1f\\]/.test(href)) return undefined
  if (/^(?:\/\/|[?#]|[a-z][a-z0-9+.-]*:)/i.test(href)) return undefined
  const path = href.split(/[?#]/, 1)[0] ?? ''
  if (/(?:^|\/)(?:\.|%2e){2}(?:\/|$)|%2f|%5c/i.test(path)) return undefined
  // 预览文档位于自有子目录，项目入口中的相对 URL 须以应用根为基准。
  const url = new URL(href, 'http://preview.invalid/')
  if (url.pathname.startsWith('//')) return undefined
  return url.pathname + url.search + url.hash
}

export function documentShell(source: string): DocumentShell {
  let links = 0
  const shell: DocumentShell = {
    htmlAttributes: '', bodyAttributes: '', inlineScripts: [], styles: [],
  }
  const attributes = (element: DefaultTreeAdapterTypes.Element) => element.attrs
    .filter(attr => /^[a-z][a-z0-9-]*$/i.test(attr.name) && !/^on/i.test(attr.name) && !/<%|\{\{/.test(attr.value))
    .map(attr => ' ' + attr.name + '="' + escapeAttr(attr.value) + '"').join('')
  let bodyNode: DefaultTreeAdapterTypes.Element | undefined
  for (const element of elements(parse(source))) {
    if (element.tagName === 'html') shell.htmlAttributes = attributes(element)
    if (element.tagName === 'body') { shell.bodyAttributes = attributes(element); bodyNode = element }
    const media = element.attrs.find(attr => attr.name === 'media')?.value ?? ''
    if (element.tagName === 'style') {
      const text = element.childNodes.map(node => 'value' in node ? node.value : '').join('')
      if (text.trim() && !/<%/.test(text)) shell.styles.push({ media, code: text.replace(/<\/style/gi, '<\\/style') })
    }
    if (element.tagName === 'link') {
      const attrs = Object.fromEntries(element.attrs.map(value => [value.name, value.value]))
      const rel = (attrs.rel ?? '').toLowerCase().split(/\s+/)
      const href = attrs.href === undefined ? undefined : localStylesheetHref(attrs.href)
      if (rel.includes('stylesheet') && !rel.includes('alternate') && attrs.disabled === undefined
        && href !== undefined && links < 16) {
        shell.styles.push({ media, href })
        links++
      }
    }
    if (element.tagName === 'script') {
      const attrs = Object.fromEntries(element.attrs.map(value => [value.name, value.value]))
      const type = (attrs.type ?? '').trim().toLowerCase()
      if (attrs.src !== undefined || type && !['text/javascript', 'application/javascript'].includes(type)) continue
      const text = element.childNodes.map(node => 'value' in node ? node.value : '').join('')
      if (text.trim() && !/<%/.test(text)) shell.inlineScripts.push(text.replace(/<\/script/gi, '<\\/script'))
    }
  }
  if (bodyNode) {
    const containers = bodyNode.childNodes.filter((node): node is DefaultTreeAdapterTypes.Element =>
      'tagName' in node && CONTAINER_TAGS.has(node.tagName))
      .map(el => ({ el, id: el.attrs.find(a => a.name === 'id')?.value }))
      .filter(item => item.id !== undefined && SAFE_ID.test(item.id) && item.id !== '__dsh_preview_root')
    const picked = containers.find(item => item.id === 'app' || item.id === 'root')
      ?? (containers.length === 1 ? containers[0] : undefined)
    if (picked) {
      shell.mountContainer = {
        tag: picked.el.tagName as 'div' | 'main' | 'section',
        attributes: attributes(picked.el),
      }
    }
  }
  return shell
}

export function renderShellHead(shell: DocumentShell | undefined): string {
  if (!shell) return ''
  return shell.styles.map(style => {
    const media = style.media ? ' media="' + escapeAttr(style.media) + '"' : ''
    return 'href' in style
      ? '<link rel="stylesheet" href="' + escapeAttr(style.href) + '"' + media + '>'
      : '<style' + media + '>' + style.code + '</style>'
  }).join('')
    + shell.inlineScripts.map(code => '<script>' + code + '</script>').join('')
}

export function renderShellMount(shell: DocumentShell | undefined): string {
  if (!shell?.mountContainer) return '<div id="__dsh_preview_root"></div>'
  const { tag, attributes } = shell.mountContainer
  return '<' + tag + attributes + '><div id="__dsh_preview_root" style="display:contents"></div></' + tag + '>'
}
