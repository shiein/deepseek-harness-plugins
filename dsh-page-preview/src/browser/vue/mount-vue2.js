/*
 * Vue 2.6 / 2.7 挂载辅助（方案 §6.3 第 5 步、§6.9）。由项目构建器编译，必须是普通 JS（ES2018，ESM）。
 * 'vue' 从项目依赖解析，不使用插件自带的 Vue。
 * 桥接 errorCaptured 与 Vue.config.errorHandler 避免渲染/setup 异常被吞后误报已挂载。
 */
import Vue from 'vue'
export { Vue }

export function nextTick() { return Vue.nextTick() }

function reportRuntimeError(error) {
  var bridge = typeof window === 'undefined' ? null : window.__DSH_PREVIEW__
  if (!bridge || typeof bridge.report !== 'function') return
  bridge.report({
    kind: 'runtime-error',
    message: String(error && error.message ? error.message : error),
    stack: error && typeof error.stack === 'string' ? error.stack : undefined,
  })
}

export function mountVue2(el, Target, options) {
  var props = (options && options.props) || {}
  var rootOptions = (options && options.rootOptions) || {}
  var wrap = options && options.wrap
  var mounting = true
  var mountError
  var prevHandler = Vue.config && Vue.config.errorHandler
  if (Vue.config) {
    Vue.config.errorHandler = function (error, vm, info) {
      if (mounting) mountError = mountError || error
      else reportRuntimeError(error)
      if (typeof prevHandler === 'function') prevHandler(error, vm, info)
    }
  }
  var userErrorCaptured = rootOptions.errorCaptured
  var vm
  try {
    vm = new Vue(
      Object.assign({}, rootOptions, {
        errorCaptured: function (error, component, info) {
          if (mounting) mountError = mountError || error
          else reportRuntimeError(error)
          if (typeof userErrorCaptured === 'function') return userErrorCaptured.call(this, error, component, info)
          return false
        },
        render: function (h) {
          var child = h(Target, { props: props })
          return wrap ? h(wrap, [child]) : child
        },
      }),
    ).$mount(el)
  } finally {
    mounting = false
  }
  var unmount = function () {
    if (Vue.config) Vue.config.errorHandler = prevHandler
    vm.$destroy()
    if (vm.$el && vm.$el.parentNode) vm.$el.parentNode.removeChild(vm.$el)
  }
  if (mountError) {
    unmount()
    throw mountError
  }
  return { unmount: unmount }
}
