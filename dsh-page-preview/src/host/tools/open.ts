/**
 * page_preview_open（方案 §4.2）。
 *
 * 语义要点：
 * - 有界等待：等待窗口内拿到启动结果就返回；否则返回当前 state（preparing/starting）与 previewId。
 * - 同一会话重复 open 同一目标时，优先返回或更新现有预览；需要重启时在诊断中说明。
 * - requirements 只能按授权放宽，'auto' 不得隐式放宽。
 *
 * 受理后等待窗口为 2 秒（状态仍取 Runner）；独立 Runner 初始化/请求另有明确截止时间。
 * Phase 0 已验证协作取消；原生产品中的耗时/截止时间仍须在安装验收时核对。
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { DiagnosticCode } from '../../shared/errors.ts'
import { renderOpen, renderResult, toJson } from '../output.ts'
import type { ReviewOptions } from '../page-review.ts'
import type { SessionRegistry } from '../session-registry.ts'
import { targetParameterSchema } from './target-schema.ts'

export function openTool(registry: SessionRegistry, ctx: Context) {
  // 只约束实际进入模型请求的命令轮次，普通工具调用继续使用原有项目策略。
  const reviews = new WeakMap<Session, ReviewOptions>()
  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start' || event.type === 'turn/end') reviews.delete(session)
    if (event.type === 'user/message' && event.data.source.kind === 'dsh-page-review-analysis') {
      reviews.set(session, event.data.source.options)
    }
  })
  return defineTool({
    name: 'page_preview_open',
    description: registry.r7
      ? 'Preview a real local page offline. Pass intent (page title) or target once. '
        + 'No project commands, login, backend, screenshots, writes or status polling. Report presentation.'
      : 'Open or reuse a preview of a real page in the project. Returns state and capability gaps. ' +
      'For UI edits use offline: true to avoid starting the project or attaching to a service. ' +
      'For file targets, use a workspace-relative path without projectId (e.g. web/src/views/x/index.vue), ' +
      'or an application-relative path with projectId (e.g. src/views/x/index.vue). ' +
      'Use the discovered or configured projectId; do not guess it. Pass a page or component file ' +
      '(.vue/.tsx/.jsx), or a declared project route: {"kind": "route", "path": "/users/1"} (optionally with ' +
      'params/query and "layout": true to render the parent layout chain; the project must configure ' +
      'runtime.setup with a navigate binding). story/URL targets need configuration. ' +
      'Follow each diagnostic hint literally (config fields, setup module, user approval). ' +
      'When the user has this session on screen, the preview opens automatically in the DSH sidebar Browser; ' +
      'For a plain preview, set waitFor: "mount" to return after browser feedback while assertions continue. ' +
      'Report the sidebar and the observed mount status. When offline: true without a configured scenario ' +
      'observes unmatched requests (or missing page data), inspect page_preview_status with detail: true once, ' +
      'supply synthetic in-memory temporary JSON via page_preview_refresh (supports props, optional envelope, and ' +
      'local GET/POST/PUT/PATCH/DELETE entries; never edits project files), and recheck once. Otherwise do not ' +
      'poll, take screenshots, write fixtures or add assertions. ' +
      'Otherwise give the user the URL; never launch a separate browser. ' +
      'Report preparing/starting as in progress. For an explicit verification request, use page_preview_status ' +
      'with detail:true for the full plan and diagnostics.',
    parameters: {
      ...(registry.r7 ? { intent: { type: 'string' as const, description: 'Page title or target.' } } : {}),
      projectId: { type: 'string', description: 'Application id. Required when several apps match.' },
      target: targetParameterSchema(),
      scope: { type: 'string', enum: ['page', 'component', 'shell'] },
      offline: { type: 'boolean', description: 'Require static or isolated rendering and mock-only networking.' },
      strategy: { type: 'string', enum: registry.r7
        ? ['auto', 'static', 'isolated'] : ['auto', 'static', 'isolated', 'project', 'attach'] },
      scenario: { type: 'string' },
      waitFor: {
        type: 'string', enum: ['mount', 'assertions'],
        description: 'Choose mount for a quick preview or assertions to wait for configured verification (default).',
      },
      viewport: {
        type: 'object',
        additionalProperties: false,
        properties: {
          width: { type: 'integer', required: true },
          height: { type: 'integer', required: true },
        },
      },
      requirements: {
        type: 'array',
        items: { type: 'string', enum: ['isolated-target', 'mock-only'] },
      },
      ...(registry.r7 ? {} : { writeSetupTo: {
        type: 'string' as const,
        description:
          'Write a generated setup draft into the project at this new path relative to the application root, ' +
          'e.g. preview/setup.js. The user confirms the write in the DSH approval dialog; existing files are ' +
          'never overwritten and the draft never auto-executes.',
      } }),
    },
    output: {
      schema: { type: 'json' },
      render: (_args, value) => registry.r7 ? renderOpen(value) : renderResult(value),
    },
    async execute(args, exec) {
      const { offline, intent, ...request } = args
      const invalid = (message: string) => toJson({ status: 'error', diagnostics: [{
        code: DiagnosticCode.configInvalid, phase: 'resolve', message,
      }] })
      if (registry.r7 && offline === false) return invalid('R7 requires offline preview')
      if (intent !== undefined) {
        if (!registry.r7 || !exec.agent || request.target || !intent.trim() || intent.length > 256
          || /[\r\n\0:]|(?:^|\s)--/.test(intent)) return invalid('Use one R7 page title or target')
      }
      const review = exec.agent && reviews.get(exec.agent.session)
      if (review) {
        const conflict = (['projectId', 'scenario', 'waitFor'] as const).some(key =>
          review[key] !== undefined && request[key] !== undefined && review[key] !== request[key])
        const unsafeStrategy = request.strategy === 'project' || request.strategy === 'attach'
        if (intent || conflict || offline === false || unsafeStrategy || request.writeSetupTo !== undefined) {
          return toJson({ status: 'error', diagnostics: [{
            code: DiagnosticCode.configInvalid, phase: 'resolve',
            message: 'Preview arguments conflict with the active /page-review command.',
            hint: 'Retry page_preview_open with the requested project, scenario and waitFor, ' +
              'offline:true and no writes.',
          }] })
        }
        return toJson(await registry.open({ ...request, ...review }, exec, true))
      }
      return toJson(await registry.open(intent ? { ...request, intent } : request, exec, offline === true))
    },
  })
}
