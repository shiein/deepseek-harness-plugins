/*
 * React 挂载辅助（方案 §6.3；R5-7）。使用项目自己的 react/react-dom；
 * 先由 setup.createContext 提供 wrap（Provider 链），最后渲染真实目标。
 * 纯 JS/ES2018 ESM，无 import 副作用。
 */
import * as React from 'react'
import * as ReactDOM from 'react-dom'
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'

export { React, ReactDOM, createElement }

export function nextTick() { return Promise.resolve() }

export function createPreviewApp() {
  var attempted = false
  var disposed = false
  var root
  function unmount() {
    if (root && !disposed) { disposed = true; root.unmount() }
  }
  return {
    mount: function (el, Component, options) {
      if (attempted) throw new Error('[dsh-page-preview] React root was already mounted')
      attempted = true
      root = createRoot(el)
      return new Promise(function (resolve, reject) {
        var signal = options.signal
        function abort() { reject(new Error('[dsh-page-preview] React mount aborted')) }
        if (signal) signal.addEventListener('abort', abort, { once: true })
        function CommittedTarget() {
          React.useLayoutEffect(function () {
            if (signal) signal.removeEventListener('abort', abort)
            resolve({ unmount: unmount })
          }, [])
          return createElement(Component, options.props)
        }
        class Boundary extends React.Component {
          static getDerivedStateFromError() { return { failed: true } }
          componentDidCatch(error) {
            if (signal) signal.removeEventListener('abort', abort)
            reject(error)
          }
          render() { return this.state && this.state.failed ? null : this.props.children }
        }
        function Wrapped() {
          var child = createElement(CommittedTarget)
          var wrap = options.wrap
          if (!wrap) return child
          if (typeof wrap !== 'function' || (wrap.prototype && wrap.prototype.isReactComponent)
            || /^[A-Z]/.test(wrap.displayName || wrap.name)) return createElement(wrap, null, child)
          // 保留 setup-contract 的 wrap(child) 回调，放在 React 渲染及错误边界内调用。
          return wrap(child)
        }
        root.render(createElement(Boundary, null, createElement(Wrapped)))
      })
    },
    unmount: unmount,
  }
}
