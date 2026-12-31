/*
 * Vue 3 挂载辅助（方案 §6.3、§6.9）。使用项目 Vue；先创建 app 供 setup 安装插件，最后挂载真实目标。
 * rootOptions 作为根组件的 mixin，在首次 mount 前填入；render 始终由目标与可选 Provider 构成。
 * 用 Suspense 承接含顶层 await 的异步 <script setup>，并桥接 errorCaptured/errorHandler 防止白屏误报。
 * 纯 JS/ES2018 ESM，无 import 副作用；真实验证记录见 docs/vue-browser-lifecycle.md。
 */
import { createApp, h, nextTick, Suspense } from 'vue'
export { nextTick }

function reportRuntimeError(error) {
  var bridge = typeof window === 'undefined' ? null : window.__DSH_PREVIEW__
  if (!bridge || typeof bridge.report !== 'function') return
  bridge.report({
    kind: 'runtime-error',
    message: String(error && error.message ? error.message : error),
    stack: error && typeof error.stack === 'string' ? error.stack : undefined,
  })
}

export function createPreviewApp() {
  var Target
  var props
  var wrap
  var rootOptions = {}
  var attempted = false
  var disposed = false
  var pending = false
  var settled = false
  var resolveMount
  var rejectMount
  var cleanupSignal

  function failMount(error) {
    if (settled) { reportRuntimeError(error); return }
    settled = true
    if (cleanupSignal) cleanupSignal()
    if (rejectMount) rejectMount(error)
  }

  function finishMount() {
    if (settled || pending) return
    settled = true
    if (cleanupSignal) cleanupSignal()
    if (resolveMount) resolveMount({ unmount: unmount })
  }

  var app = createApp({
    mixins: [rootOptions],
    errorCaptured: function (error) {
      failMount(error)
      return false
    },
    render: function () {
      var child = h(Target, props)
      var tree = wrap ? h(wrap, null, { default: function () { return child } }) : child
      if (!Suspense) return tree
      return h(Suspense, {
        onPending: function () { pending = true },
        // Suspense 先 resolve，再执行挂载钩子。等待本轮钩子结束后才能确认成功。
        onResolve: function () { pending = false; nextTick().then(finishMount, failMount) },
      }, { default: function () { return tree } })
    },
  })

  function unmount() {
    if (cleanupSignal) cleanupSignal()
    if (attempted && !disposed) { app.unmount(); disposed = true }
  }

  return {
    app: app,
    mount: function (el, component, options) {
      if (attempted) throw new Error('[dsh-page-preview] Vue app was already mounted')
      Target = component
      props = options.props
      wrap = options.wrap
      Object.assign(rootOptions, options.rootOptions)
      attempted = true
      var prevHandler = app.config.errorHandler
      app.config.errorHandler = function (error, instance, info) {
        failMount(error)
        if (typeof prevHandler === 'function') prevHandler(error, instance, info)
      }
      return new Promise(function (resolve, reject) {
        resolveMount = resolve
        rejectMount = reject
        var signal = options.signal
        if (signal) {
          var onAbort = function () {
            var abortErr = new Error('[dsh-page-preview] Vue mount aborted')
            abortErr.name = 'AbortError'
            failMount(abortErr)
          }
          signal.addEventListener('abort', onAbort, { once: true })
          cleanupSignal = function () {
            signal.removeEventListener('abort', onAbort)
            cleanupSignal = null
          }
        }
        try { app.mount(el) } catch (error) { failMount(error); return }
        if (!Suspense) nextTick().then(finishMount, failMount)
      })
    },
    unmount: unmount,
  }
}
