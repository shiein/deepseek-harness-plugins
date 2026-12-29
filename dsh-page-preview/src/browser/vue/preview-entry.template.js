/*
 * 隔离入口模板（方案 §6.3、§6.9）。适配器填充 JSON/模块占位；仅编排，不直接静态导入业务代码。
 * 网络准备必须先于框架、setup 和目标模块加载；没有 Mock 就绪信号时不能执行要求 Mock 的计划。
 */
import { startVuePreview } from '__LIFECYCLE_MODULE__'

__VITE_HOT_HOOK__

var lifetime = new AbortController()
window.addEventListener('pagehide', function () { lifetime.abort() }, { once: true })
async function main() {
  var bridge = window.__DSH_PREVIEW__
  if (!bridge) throw new Error('[dsh-page-preview] bootstrap bridge is missing')
  var controller = await startVuePreview({
    major: __VUE_MAJOR__,
    signal: lifetime.signal,
    el: document.getElementById(__MOUNT_ID__),
    scenario: __SCENARIO_JSON__,
    navigation: __NAVIGATION_JSON__,
    target: __TARGET_JSON__,
    props: __PROPS_JSON__,
    exportName: __EXPORT_NAME__,
    beforeImport: async function () {
      if (__REQUIRE_MOCK__ && !bridge.mockReady) throw new Error('[dsh-page-preview] Mock readiness is missing')
      await bridge.mockReady
      __STYLE_IMPORTS__
    },
    loadRuntime: function () { return __RUNTIME_IMPORT__ },
    loadSetup: __SETUP_LOADER__,
    loadTarget: function () { return __TARGET_IMPORT__ },
    onMounted: function (detail) { bridge.mounted(JSON.stringify(detail)) },
  })
  window.addEventListener('pagehide', function () {
    controller.stop().catch(function (error) { console.error(error) })
  }, { once: true })
}
main().catch(function (error) {
  if (lifetime.signal.aborted) return
  if (!window.__DSH_PREVIEW__) { console.error(error); return }
  window.__DSH_PREVIEW__.mountFailed(error)
})
