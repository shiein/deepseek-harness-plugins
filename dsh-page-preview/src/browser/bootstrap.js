/*
 * 受控响应层注入的 bootstrap（方案 §6.8）。以内联 <script> 注入到文档最前，早于任何业务脚本。
 *
 * 约束（见 AGENTS.md）：
 *  - 普通 JavaScript（ES2017），经典脚本 + IIFE；不 import 任何模块，不依赖 TS
 *  - 只做观测与上报，不修改业务逻辑；跨源 fetch/XHR 导回自有 Mock 层，角色模式附带文档序号
 *  - 上报走同源回传通道 /__dsh_preview/report，带会话 nonce
 *
 * Runner 注入前把 __DSH_PREVIEW_CONFIG__ 占位替换为 JSON：{ previewId, nonce, assertions, pageTextLimit }
 */
;(function () {
  'use strict'
  var config = /*__DSH_PREVIEW_CONFIG__*/ null
  if (!config) return
  var endpoint = '/__dsh_preview/report'

  // 跨源业务请求导回自有 Mock 层（方案 §0.3 第 10 条）：fetch/XHR 发往其他 origin 的 http(s) 地址改写为
  // 同源 /__dsh_preview/remote/<origin>/<path>，由响应层按 fixture 的 origin 匹配，未命中明确失败并带原 origin；
  // 绝不转发真实后端。同源请求与非 http(s) 地址不变。
  var remotePrefix = '/__dsh_preview/remote/'
  function remoteUrl(raw) {
    try {
      var url = new URL(raw, location.href)
      if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.origin === location.origin) return undefined
      return location.origin + remotePrefix + encodeURIComponent(url.origin) + url.pathname + url.search
    } catch (e) {
      return undefined
    }
  }
  // 旧文档直到重载之前仍可能发起请求。只给面向自有 HTTP 层的请求添加标记。
  function tagRequest(raw) {
    if (!config.roleMode || typeof raw !== 'string') return false
    try {
      var url = new URL(raw, location.href)
      return url.origin === location.origin && /^https?:$/.test(url.protocol) &&
        (url.pathname.indexOf('/__dsh_preview/') !== 0 || url.pathname.indexOf(remotePrefix) === 0)
    } catch (e) { return false }
  }
  var assist = config.offline && config.offline.assist
  var originalPage = location.href
  var wrongRoute = false
  var failedRead = false
  var seqHeader = 'X-DSH-Preview-Seq'
  if (typeof window.fetch === 'function') {
    var nativeFetch = window.fetch
    window.fetch = function (input, init) {
      var raw = typeof input === 'string' ? input : input && (input.url || input.href)
      var rewritten = typeof raw === 'string' ? remoteUrl(raw) : undefined
      if (tagRequest(rewritten || raw)) {
        var headers = new Headers(init && init.headers !== undefined ? init.headers : input.headers)
        headers.set(seqHeader, String(config.seq))
        init = Object.assign({}, init, { headers: headers })
      }
      if (rewritten === undefined) {
        var response = nativeFetch.call(this, input, init)
        if (assist && tagRequest(raw)) response.then(function (reply) {
          if (!reply.ok) { failedRead = true; queueText() }
        }, function () { failedRead = true; queueText() })
        return response
      }
      if (typeof Request === 'function' && input instanceof Request) {
        return nativeFetch.call(this, new Request(rewritten, input), init)
      }
      return nativeFetch.call(this, rewritten, init)
    }
  }
  if (typeof XMLHttpRequest === 'function' && XMLHttpRequest.prototype && XMLHttpRequest.prototype.open) {
    var nativeOpen = XMLHttpRequest.prototype.open
    XMLHttpRequest.prototype.open = function () {
      var args = Array.prototype.slice.call(arguments)
      var rewritten = args[1] !== undefined && args[1] !== null ? remoteUrl(String(args[1])) : undefined
      if (rewritten !== undefined) args[1] = rewritten
      var opened = nativeOpen.apply(this, args)
      if (tagRequest(String(args[1]))) this.setRequestHeader(seqHeader, String(config.seq))
      return opened
    }
  }

  // Service Worker 边界（R5-1e）：只有检出项目 MSW（config.serviceWorker）才放行注册——
  // SW 命中请求在文档内被拦截、插件层不可见，未启用时隐藏 API 使 service-worker 通道的
  // block 声明成立；项目代码调用注册会以可见的 TypeError 失败，而非静默放行。
  if (!config.serviceWorker && typeof navigator === 'object' && 'serviceWorker' in navigator) {
    try {
      Object.defineProperty(navigator, 'serviceWorker', {
        configurable: true, enumerable: true,
        get: function () { return undefined },
      })
    } catch (e) {
      // defineProperty 失败时保持原 API；如实依赖运行环境，不假装已拦截。
    }
  }

  function report(payload) {
    try {
      var body = JSON.stringify({ nonce: config.nonce, previewId: config.previewId, seq: config.seq, report: payload })
      if (navigator.sendBeacon && navigator.sendBeacon(endpoint, body)) return
      if (nativeFetch) nativeFetch.call(window, endpoint, { method: 'POST', body: body, keepalive: true })
        .catch(function () { /* 上报不可用时 Runner 保持 unverified */ })
    } catch (e) {
      // 上报失败不得影响页面；Runner 侧以“未收到”判定 unverified
    }
  }

  window.addEventListener('error', function (event) {
    report({ kind: 'runtime-error', message: String(event.message), stack: event.error && event.error.stack, source: event.filename })
  })
  window.addEventListener('unhandledrejection', function (event) {
    var reason = event.reason
    report({ kind: 'unhandled-rejection', message: String(reason && reason.message ? reason.message : reason), stack: reason && reason.stack })
  })
  document.addEventListener('securitypolicyviolation', function (event) {
    report({ kind: 'csp-violation', blockedURI: event.blockedURI, directive: event.violatedDirective })
  })
  document.addEventListener('DOMContentLoaded', function () {
    // __DSH_BUILD__ 由响应层按当前编译版本注入；缺失时省略字段（无构建宿主的文档不带版本证据）。
    var payload = { kind: 'document-loaded', url: location.href }
    if (typeof window.__DSH_BUILD__ === 'string') payload.build = window.__DSH_BUILD__
    report(payload)
    if (!config.isolated && !mounted) startObservation()
  })

  // R2-P0-2：同源构建长轮询。当前文档带 __DSH_BUILD__ 印章时启用——
  // since/seq 变化（新编译成功或手动 refresh）即 location.reload()；无变化由服务端挂起。
  var buildStamp = typeof window.__DSH_BUILD__ === 'string' ? window.__DSH_BUILD__ : undefined
  // fetch 缺失（旧环境/沙箱）如实不启用轮询——freshness 保持 unverified 而非崩溃。
  // 只有宿主声明了构建长轮询端点（__DSH_BUILD_POLL__）才启用；Vite 的 HMR 路径没有该端点。
  if (buildStamp !== undefined && window.__DSH_BUILD_POLL__ === true && nativeFetch) {
    var buildSeq = config.seq
    var pollTimer
    var hidden = false
    var pollController = typeof AbortController === 'function' ? new AbortController() : null
    function schedulePoll(delay) { if (!hidden) pollTimer = setTimeout(pollBuild, delay) }
    function pollBuild() {
      var query = '/__dsh_preview/build?nonce=' + encodeURIComponent(config.nonce)
      if (buildSeq !== undefined) query += '&since=' + encodeURIComponent(buildStamp) + '&seq=' + buildSeq
      if (hidden) return
      nativeFetch.call(window, query, pollController ? { signal: pollController.signal } : {}).then(function (res) {
        if (!res.ok) throw new Error('build poll ' + res.status)
        return res.json()
      }).then(function (data) {
        if (!data || typeof data.build !== 'string' || typeof data.seq !== 'number') { schedulePoll(2000); return }
        if (buildSeq !== undefined && (data.build !== buildStamp || data.seq !== buildSeq)) {
          location.reload(); return
        }
        buildSeq = data.seq
        schedulePoll(0)
      }).catch(function () { schedulePoll(2000) })
    }
    window.addEventListener('pagehide', function () {
      hidden = true
      if (pollController) pollController.abort()
      if (pollTimer) clearTimeout(pollTimer)
    })
    document.addEventListener('DOMContentLoaded', pollBuild, { once: true })
  }

  var mounted = false
  var assertions = config.assertions || []
  var assertionTimer
  var assertionQueued
  var assertionDeadline
  var previousAssertions
  function visible(element) {
    if (!element || !element.isConnected || !element.getClientRects().length) return false
    for (var current = element; current; current = current.parentElement) {
      var style = window.getComputedStyle(current)
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || Number(style.opacity) === 0) return false
    }
    return true
  }
  function checkAssertions() {
    if (!assertions.length) return
    var text
    var results = assertions.map(function (assertion) {
      if (assertion.kind === 'mount-signal') return mounted
      if (assertion.kind === 'text-present') {
        if (text === undefined) text = document.body ? document.body.innerText : ''
        return text.indexOf(assertion.text) !== -1
      }
      if (assertion.kind === 'selector-visible') {
        try { return Array.prototype.some.call(document.querySelectorAll(assertion.selector), visible) }
        catch (error) { return false }
      }
      return false
    })
    var serialized = JSON.stringify(results)
    if (serialized !== previousAssertions) {
      previousAssertions = serialized
      // 一次报告同一时刻的全部断言，Runner 不拼接不同时间的部分成功。
      report({ kind: 'assertions', url: location.href, results: results })
    }
    if (results.every(Boolean)) stopAssertions()
  }
  function stopAssertions() {
    if (assertionTimer) clearInterval(assertionTimer)
    if (assertionQueued) clearTimeout(assertionQueued)
    if (assertionDeadline) clearTimeout(assertionDeadline)
    assertionTimer = undefined
    assertionQueued = undefined
    assertionDeadline = undefined
  }
  function queueAssertionCheck() {
    if (!assertionTimer || assertionQueued) return
    assertionQueued = setTimeout(function () {
      assertionQueued = undefined
      checkAssertions()
    }, 16)
  }
  function startObservation() {
    if (assertions.length && !assertionTimer) {
      assertionTimer = setInterval(checkAssertions, 250)
      assertionDeadline = setTimeout(stopAssertions, config.targetDeadlineMs)
      window.addEventListener('pagehide', stopAssertions)
    }
    checkAssertions()
    observeText()
  }
  // 可见文本摘要（限长 config.pageTextLimit），供 page_preview_status 的文本验证信号；
  // 文本经回传通道边界脱敏后才进入工具输出。
  var textObserver
  var textTimer
  var previousText
  // P2-10：innerText 读取会强制重排。首帧与 mounted() 仍立即采集；DOM 变化合并为每
  // PAGE_TEXT_INTERVAL_MS 至多一次。attributeFilter 的 class/style/hidden/open 会改变可见文本
  // （弹窗、折叠），保留观察，只靠节流降低重排次数。
  var PAGE_TEXT_INTERVAL_MS = 1000
  var firstChange = true
  function queueText() {
    queueAssertionCheck()
    if (!textTimer) textTimer = setTimeout(sendText, firstChange ? 100 : PAGE_TEXT_INTERVAL_MS)
    firstChange = false
  }
  // 只观察当前挂载容器。正文可见性与挂载、项目断言相互独立。
  function presentation() {
    if (!assist || !mounted) return
    if (wrongRoute || location.href !== originalPage) return 'blocked'
    var root = document.getElementById('__dsh_preview_root')
    if (!root) return 'unknown'
    function any(selector, content) {
      return Array.prototype.some.call(root.querySelectorAll(selector), function (element) {
        if (!visible(element) ||
            element.closest('nav,aside,header,footer,[role=menu],[role=navigation],[aria-hidden="true"]')) return false
        var box = element.getBoundingClientRect()
        if (!box.width || !box.height || box.bottom <= 0 || box.top >= window.innerHeight ||
            box.right <= 0 || box.left >= window.innerWidth) return false
        return !content || !!element.innerText.trim()
      })
    }
    if (any('input[type=password],.error-page,.login-page')) return 'blocked'
    var rows = any('tbody td,article li,main li,[role=row] [role=cell]', true)
    var form = any('form label', true) && any('form input,form select,form textarea')
    var empty = any('.empty-state', true) && any('table,[role=grid],form')
    var core = rows || form || empty
    if (any('.load-error,[role=alert]', true)) return core ? 'partial' : 'blocked'
    if (any('[aria-busy=true],[role=progressbar],.skeleton,.loading')) return 'pending'
    if (failedRead) return core ? 'partial' : 'blocked'
    if (core) return 'visible'
    if (any('h1,h2,p,section,button', true)) return 'partial'
    return 'unknown'
  }
  var candidate
  var confirmed
  var revision = 0
  var fallbackTimer
  var settleTimer
  function checkPresentation() {
    var observed = presentation()
    if (observed === undefined) return
    if (observed === candidate) return confirmed || 'pending'
    candidate = observed
    confirmed = undefined
    var round = ++revision
    clearTimeout(fallbackTimer)
    clearTimeout(settleTimer)
    function settle(value) {
      if (round !== revision) return
      clearTimeout(fallbackTimer)
      confirmed = value
      sendText()
    }
    // 后台标签页暂停绘制时，不能把未经复核的正文报告为可见。
    fallbackTimer = setTimeout(function () { settle('unknown') }, 500)
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        if (revision !== round) return
        if (assist.count && (observed === 'partial' || observed === 'unknown')) {
          settleTimer = setTimeout(function () { settle(observed) }, 180)
        } else settle(observed)
      })
    })
    return 'pending'
  }
  if (assist) {
    window.addEventListener('hashchange', queueText)
    window.addEventListener('popstate', queueText)
    ;['pushState', 'replaceState'].forEach(function (name) {
      var original = window.history[name]
      window.history[name] = function () {
        var result = original.apply(this, arguments)
        queueText()
        return result
      }
    })
  }
  function sendText() {
    var timer = textTimer
    textTimer = undefined
    if (timer) clearTimeout(timer)
    if (!document.body) return
    var limit = config.pageTextLimit || 2048
    var departed = assist && (wrongRoute || location.href !== originalPage)
    var content = departed ? '' : document.body.innerText.trim()
    var text = content.slice(0, limit)
    var truncated = content.length > limit
    var state = checkPresentation()
    var signature = JSON.stringify([location.href, text, truncated, state])
    if (signature === previousText) return
    previousText = signature
    report({ kind: 'page-text', url: departed ? originalPage : location.href,
      text: text, truncated: truncated, presentation: state })
  }
  function observeText() {
    sendText()
    // 真实浏览器必有 MutationObserver；缺失时仍保留初次与挂载后的采集，不影响页面。
    if (document.body && !textObserver && typeof MutationObserver === 'function') {
      textObserver = new MutationObserver(queueText)
      var attrs = ['class', 'style', 'hidden', 'open']
      if (config.offline && config.offline.assist) attrs.push('aria-hidden', 'aria-busy', 'role', 'type')
      textObserver.observe(document.body, {
        subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: attrs,
      })
    }
  }
  window.addEventListener('pagehide', function () {
    revision += 1
    if (fallbackTimer) clearTimeout(fallbackTimer)
    if (settleTimer) clearTimeout(settleTimer)
    if (textObserver) textObserver.disconnect()
    if (textTimer) clearTimeout(textTimer)
    textTimer = undefined
  })
  // §7.1 只提供组件已声明的参数。项目自有绑定及显式 props 具有优先权。
  function offlineProps(props, app) {
    var profile = config.offline
    if (!profile || profile.variant.sample === 'original') return props
    var user = profile.user
    var variant = profile.variant
    var grants = user.permissions
    var roles = user.roles
    var values = profile.overlay ? { visible: variant.reveal, open: variant.reveal, modelValue: variant.reveal } : {}
    if (!profile.managed) {
      values.permissions = grants
      values.roles = roles
      values.isAdmin = variant.access === 'all' || roles.includes('admin')
      values.isLoggedIn = true
      values.readOnly = variant.access !== 'all'
      values.canEdit = variant.access === 'all'
      values.currentUser = user
      values.user = user
      if (app && app.directive) profile.directives.forEach(function (name) {
        if (app.directive(name)) return
        var allowed = /role/i.test(name) ? roles : grants
        var hidden = new WeakMap()
        function gate(el, binding) {
          var requested = Array.isArray(binding.value) ? binding.value : [binding.value]
          var visible = requested.some(function (key) { return allowed.includes(key) })
          if (!visible) {
            if (!hidden.has(el)) hidden.set(el, [el.style.display, el.style.getPropertyPriority('display')])
            el.style.setProperty('display', 'none', 'important')
          } else if (hidden.has(el)) {
            var previous = hidden.get(el)
            hidden.delete(el)
            el.style.setProperty('display', previous[0], previous[1])
          }
        }
        app.directive(name, { inserted: gate, update: gate, componentUpdated: gate, mounted: gate, updated: gate })
      })
    }
    var defaults = {}
    profile.props.forEach(function (key) {
      if (Object.prototype.hasOwnProperty.call(values, key)) defaults[key] = values[key]
    })
    return Object.assign(defaults, props)
  }
  window.__DSH_PREVIEW__ = {
    routeChanged: function (different) { wrongRoute = different; queueText() },
    offlineProps: offlineProps,
    // 预览入口模块上报已应用的 HMR 版本（module-updated）；未经 nonce 的项目脚本伪造不了通道。
    report: report,
    // mock-only 的业务数据控制在服务端自有响应层（方案 §0.3 方案 A）：本脚本只会由该层注入文档，
    // 文档到达浏览器时未命中即失败、fixture 应答、CSP connect-src 'self' 均已生效，因此就绪是既成事实。
    // 2026-11-03 实机：此前从未设置该信号，默认 mock-only 的 Vue 入口一律抛错、页面空白。
    mockReady: Promise.resolve('response-layer'),
    mounted: function (detail) {
      mounted = true
      report({ kind: 'target-mounted', detail: detail })
      startObservation()
    },
    mountFailed: function (error) {
      report({ kind: 'target-mount-failed', message: String(error && error.message ? error.message : error),
        stack: error && typeof error.stack === 'string' ? error.stack : undefined })
      console.error(error)
    },
  }
})()
