/**
 * Client Module（方案 §4.3、§10）。可选 GUI 能力。
 *
 * Phase 0：dev/bridge 已在锁定 SDK 上验证 Remote stream → Client 开页/刷新/关闭；
 * 动态 $mount 后须用 ctx.inject 声明 remote 命名空间。见 docs/phase0-verification.md。
 * P1-10：注册 page-preview 页型，body 消费 Host PanelService 的同会话快照流；
 * 面板只展示 status/stop 本就可见的投影，停止走同一 owner 路径，不建第二份事实源。
 * 2026-11-03：屏幕上会话的新预览自动在 Browser 页签打开（auto-open.ts）。
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-gateway/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-browser/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import remoteInfo from './protocol.ts'
import { PreviewPanel } from './panel.ts'
import { createPanelController, shareFollow } from './view-model.ts'
import { startAutoOpen } from './auto-open.ts'

export const inject = ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs', 'remote']

const namespace = 'pagePreview'
const dictionaries: Record<string, Record<string, string>> = {
  zh: {
    routeRequired: '请输入完整的本地路由，将 :id 等占位符替换成实际值。',
    catalog: '页面目录', search: '搜索标题、路由、文件', rescan: '重新扫描', partial: '扫描达到上限，仅显示部分候选',
    noPages: '没有匹配的页面', mode: '预览范围', file: '仅组件', route: '按路由', layout: '包含父布局',
    'scenario.offline': '离线模拟',
    all: '全部权限', viewer: '只读', none: '无权限', overlay: '显示弹窗 / 抽屉', display: '尺寸与对比',
    sample_original: '撤回模拟数据',
    sample_normal: '默认数据', sample_empty: '空列表', sample_many: '100 条', sample_long: '长文本',
    sample_error: '请求失败', sample_loading: '延迟 8 秒', sample_interactive: '可增删改', sample_schema: '结构样例',
    resetMock: '重置数据', offlineNote: '仅模拟。优先使用项目示例，结构样例需手动选择。未匹配请求会失败。',
    loginNote: ' 检测到登录依赖，项目 Store 和路由守卫需 setup 适配。',
    interactiveNote: ' 仅支持含唯一 id 的本地数组，刷新或切换后丢弃写入。',
    role: '模拟角色', data: '数据场景', path: '填写完整路由，替换 :id 等参数', more: '显示更多',
    pin: '本次面板置顶', recent: '最近', noData: '仅角色', complete: '完整场景',
    simulation: '仅模拟前端权限，切换会重载页面', switchFailed: '切换未生效，仍使用原场景',
    legacyRole: '当前场景自带身份，请先切到独立数据场景或从目录重开。',

    title: '页面预览',
    'guide.title': '页面预览',
    'guide.description': '查看当前会话的预览状态、地址与诊断，或停止预览',
    loading: '正在连接预览状态…',
    empty: '当前会话没有预览',
    stop: '停止',
    retryStop: '重试清理',
    refresh: '刷新',
    switchScenario: '切换场景…',
    reconnecting: '连接中断，正在重连',
    openInBrowser: '在 Browser 中打开',
    openSuggestion: '打开预览',
    diagnostics: '诊断',
    suggestions: '本轮建议',
    suggestionsOmitted: '条候选未显示',
    unmatched: '未命中请求',
    unmatchedHint: '可请 AI 查看 status detail，离线预览可用 refresh temporary 补临时 GET 样例。',
    copyUrl: '复制地址',
    copied: '已复制',
    dismiss: '关闭',
    working: '处理中…',
    'state.preparing': '准备中',
    'state.starting': '启动中',
    'state.reachable': '服务已响应',
    'state.ready': '就绪',
    'state.degraded': '部分可用',
    'state.updating': '更新中',
    'state.failed': '失败',
    'state.stopping': '停止中',
    'state.stopped': '已停止',
    'state.cleanup_failed': '清理未完成',
    'freshness.current': '已是最新',
    'freshness.stale': '未同步最新改动',
    'freshness.unverified': '新鲜度未确认',
    'stage.resolve': '正在定位页面', 'stage.choose': '请选择要预览的页面',
    'stage.plan': '正在检查页面依赖', 'stage.approval': '等待执行授权',
    'stage.start': '正在准备离线预览', 'stage.observe': '正在确认正文',
    candidatesTitle: '找到多个匹配页面',
    chooseCandidate: '预览此页',
    'presentation.visible': '已观察到正文', 'presentation.partial': '仅部分内容',
    'presentation.pending': '等待正文', 'presentation.blocked': '正文受阻', 'presentation.unknown': '正文未确认',
    'mount.observed': '页面已挂载',
    'mount.failed': '页面挂载失败',
    'scenario.none': '未选择 Mock 场景',
    'scenario.active': 'Mock 场景',
    'verification.pending': '断言验证中',
    'verification.passed': '断言已通过',
    'verification.failed': '断言验证失败',
  },
  en: {
    routeRequired: 'Enter a local route with concrete values for parameters such as :id.',
    catalog: 'Page directory', search: 'Title, route or file', rescan: 'Rescan', partial: 'Partial index · scan limit',
    noPages: 'No matching pages', mode: 'Preview mode', file: 'Component only', route: 'Route', layout: 'Parent layout',
    'scenario.offline': 'Offline simulation',
    all: 'All permissions', viewer: 'Read only', none: 'No permissions', overlay: 'Show overlay',
    display: 'Resize and compare', sample_normal: 'Default', sample_empty: 'Empty list', sample_many: '100 rows',
    sample_long: 'Long text', sample_error: 'Error', sample_loading: 'Delay 8s', sample_interactive: 'Editable',
    sample_original: 'Remove simulated data',
    sample_schema: 'Schema sample', resetMock: 'Reset data',
    offlineNote: 'Simulation using project examples first. Schema samples are opt-in. Unmatched requests fail.',
    loginNote: ' Auth detected. Stores and guards need project setup.',
    interactiveNote: ' Local arrays with unique ids only. Reloading or switching drops edits.',
    role: 'Simulated role', data: 'Data scene', path: 'Enter a concrete route including parameters', more: 'Show more',
    pin: 'Pin in this panel', recent: 'Recent', noData: 'Role only', complete: 'Full scene',
    simulation: 'Simulated UI permissions only. Switching reloads the page.', switchFailed: 'Scene was not applied',
    legacyRole: 'This scene owns its identity. Select a data scene or reopen from the directory.',

    title: 'Page Preview',
    'guide.title': 'Page Preview',
    'guide.description': 'Show preview state, URL and diagnostics for this session, or stop a preview',
    loading: 'Connecting preview state…',
    empty: 'No previews in this session',
    stop: 'Stop',
    retryStop: 'Retry cleanup',
    refresh: 'Refresh',
    switchScenario: 'Switch scenario…',
    reconnecting: 'Connection lost, reconnecting',
    openInBrowser: 'Open in Browser',
    openSuggestion: 'Open preview',
    diagnostics: 'Diagnostics',
    suggestions: 'Suggestions',
    suggestionsOmitted: 'more candidates not shown',
    unmatched: 'Unmatched requests',
    unmatchedHint: 'Ask AI to inspect status detail and supply missing offline GET samples with refresh temporary.',
    copyUrl: 'Copy URL',
    copied: 'Copied',
    dismiss: 'Dismiss',
    working: 'Working…',
    'state.preparing': 'Preparing',
    'state.starting': 'Starting',
    'state.reachable': 'Service reachable',
    'state.ready': 'Ready',
    'state.degraded': 'Degraded',
    'state.updating': 'Updating',
    'state.failed': 'Failed',
    'state.stopping': 'Stopping',
    'state.stopped': 'Stopped',
    'state.cleanup_failed': 'Cleanup incomplete',
    'freshness.current': 'Up to date',
    'freshness.stale': 'Behind latest edits',
    'freshness.unverified': 'Freshness unverified',
    'stage.resolve': 'Locating page', 'stage.choose': 'Choose a page to preview',
    'stage.plan': 'Checking dependencies', 'stage.approval': 'Awaiting approval',
    'stage.start': 'Preparing preview', 'stage.observe': 'Checking content',
    candidatesTitle: 'Multiple matching pages',
    chooseCandidate: 'Preview',
    'presentation.visible': 'Content observed', 'presentation.partial': 'Partial content',
    'presentation.pending': 'Pending', 'presentation.blocked': 'Blocked', 'presentation.unknown': 'Unconfirmed',
    'mount.observed': 'Page mounted',
    'mount.failed': 'Page mount failed',
    'scenario.none': 'No Mock scenario selected',
    'scenario.active': 'Mock scenario',
    'verification.pending': 'Verifying assertions',
    'verification.passed': 'Assertions passed',
    'verification.failed': 'Assertion verification failed',
  },
}

export async function apply(ctx: Context): Promise<void> {
  const t = ctx.locale.bind(namespace)
  await ctx.remote.$mount(remoteInfo)
  ctx.effect(() => ctx.locale.register(namespace, dictionaries), 'page-preview.copy')
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: 'dsh-page-preview',
    kind: 'page-preview',
    keepMounted: true,
    title: () => t('title'),
    guide: [{
      id: 'page-preview.panel',
      order: 50,
      title: () => t('guide.title'),
      description: () => t('guide.description'),
    }],
  }), 'page-preview.type')
  // Phase 0 实测约束（docs/phase0-verification.md）：动态 $mount 后必须 ctx.inject 声明具体 Remote 命名空间，
  // 否则 Cordis 拒绝访问 ctx.remote.pagePreview。跟随只依赖侧栏会话 ID。
  ctx.inject(['remote.pagePreview'], scope => {
    const remote = scope.remote.pagePreview
    const v2 = typeof remote.followV2 === 'function'
    if (!v2) scope.logger.error('Preview progress unavailable. Host supports only pagePreview/follow.')
    const follow = shareFollow({ follow: (id, signal) => v2 ? remote.followV2(id, signal) : remote.follow(id, signal) })
    // Web profiles can omit the desktop Browser tab. Reveal the preview panel
    // there and let the user open the loopback document in a top-level tab.
    function present(url: string, automatic: boolean) {
      if (scope.sidebarRightTabs.get('browser')) {
        scope.sidebarRight.openTab('browser', { params: { url } })
        return
      }
      if (automatic) {
        scope.sidebarRight.openTab('page-preview')
        return
      }
      const local = new URL(url)
      if (local.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(local.hostname)
        || local.username || local.password || !local.port) throw new Error('Expected a local preview URL')
      const browser = globalThis as { open?: (href: string, target: string, features: string) => unknown }
      if (!browser.open) throw new Error('Browser window unavailable')
      browser.open(local.href, '_blank', 'noopener,noreferrer')
    }
    // 屏幕上会话新开的预览自动在 DSH Browser 页签展示（浏览器加载后回传挂载证据，open 据此等待）。
    scope.effect(() => startAutoOpen({
      mounted: scope.sidebarRight.mounted,
      follow,
      open: url => present(url, true),
      report: error => scope.logger.error('page-preview auto-open stream failed: ' + String(error)),
    }), 'page-preview.auto-open')
    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
      name: 'sidebar.right.pane.tab',
      key: 'dsh-page-preview',
      locale: namespace,
      inject: (sessionId: string) => createPanelController(scope.remote.pagePreview, sessionId,
        url => present(url, false), follow),
    }, PreviewPanel)), 'page-preview.panel')
  })
}
