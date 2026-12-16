/**
 * §10 离线尺寸对比页。一个真实文档接受热更新，左侧按需固定当前布局和文字。
 * 快照不克隆业务节点、脚本、表单、链接或资源，只在外层页面内存中保留。
 */
export function displayPage(pagePath: string): string {
  const src = pagePath.replace(/["&<>]/g, ch => '&#' + ch.charCodeAt(0) + ';')
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Page Preview · 尺寸与对比</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#eef1f6;color:#253248;font:14px system-ui}
header{position:sticky;left:0;top:0;z-index:1;background:white;padding:12px 16px;border-bottom:1px solid #d5dbe6}
nav,main{display:flex;gap:10px}nav{flex-wrap:wrap;align-items:center}
button,select{background:white;color:inherit;font:inherit;border:1px solid #bec9d8;border-radius:6px;padding:5px 10px}
button{cursor:pointer}button:disabled{opacity:.5}small{display:block;margin-top:8px;color:#526580}
main{padding:16px;width:max-content;margin:auto;gap:16px}
iframe,#copy{display:block;border:0;margin-top:8px;background:white;box-shadow:0 1px 6px #14255620}
#copy{overflow:auto;contain:strict;isolation:isolate}
</style>
<header><nav><strong>页面预览</strong>
<select id="size" aria-label="视口宽度">
<option value="390">手机 · 390</option><option value="768">平板 · 768</option>
<option value="1440">桌面 · 1440</option></select>
<button id="freeze">固定当前画面</button><button id="clear" disabled>清除对比</button>
</nav><small id="note" role="status">修改前固定当前布局和文字，右侧随页面更新。快照不含图片、表单值或交互。</small></header>
<main><section id="before" hidden>修改前 · 布局和文字<div id="copy" inert></div></section>
<section>当前页面<iframe title="当前页面" width="390" height="844" src="${src}"></iframe></section></main>
<script>
var frame = document.querySelector('iframe')
var box = document.getElementById('copy')
var surface = box.attachShadow({mode:'closed'})
var before = document.getElementById('before')
var clearButton = document.getElementById('clear')
var note = document.getElementById('note')
document.getElementById('size').onchange = function () {
  frame.width = this.value
  frame.height = {'390':844,'768':1024,'1440':900}[this.value]
}
clearButton.onclick = function () {
  surface.textContent = ''
  before.hidden = true
  this.disabled = true
  note.textContent = '已清除快照。'
}
document.getElementById('freeze').onclick = function () {
  var count = 0
  var length = 0
  var properties = ('display box-sizing width height padding margin border border-radius background-color ' +
    'color font line-height text-align white-space text-decoration word-break flex flex-flow align-items ' +
    'justify-content gap grid-template-columns grid-template-rows grid-area overflow opacity visibility ' +
    'position top left right bottom z-index transform box-shadow vertical-align').split(' ')
  function snapshot(node, depth) {
    if (++count > 3000 || depth > 80) throw Error('limit')
    if (node.nodeType === 3) {
      length += node.length
      if (length > 100000) throw Error('limit')
      return document.createTextNode(node.data)
    }
    if (node.nodeType !== 1 || node.isContentEditable ||
      /^(script|style|noscript|template|input|textarea|select|iframe|object|embed)$/i.test(node.tagName)) return
    var style = frame.contentWindow.getComputedStyle(node)
    if (style.display === 'none') return
    var copy = document.createElement(node.tagName === 'BR' ? 'br' : 'div')
    properties.forEach(function (key) {
      var value = style.getPropertyValue(key)
      if (!/url\\s*\\(/i.test(value)) copy.style.setProperty(key, value)
    })
    for (var child = node.firstChild; child; child = child.nextSibling) {
      var next = snapshot(child, depth + 1)
      if (next) copy.appendChild(next)
    }
    return copy
  }
  try {
    var root = frame.contentDocument.body
    if (!root || !root.children.length) throw Error('loading')
    var baseline = snapshot(root, 0)
    if (!baseline) throw Error('hidden')
    surface.textContent = ''
    surface.appendChild(baseline)
    box.style.width = frame.width + 'px'
    box.style.height = frame.height + 'px'
    before.hidden = false
    box.scrollTop = frame.contentWindow.scrollY
    clearButton.disabled = false
    note.textContent = '已固定 ' + frame.width + 'px 布局和文字。快照仅用于近似对比，刷新外层页面即清除。'
  } catch (error) {
    note.textContent = '无法固定。请确认页面已加载且可访问，节点不超过 3000，文字不超过 10 万字符。'
  }
}
</script></html>`
}
