/** §4.3、§10 模块地图入口。只接受工作区内的确定文件，借用正式轮次进行审批，无意图分析。 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { posix, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { CommandInvocation } from '@deepseek-ai/dsh-commands'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type { MappedPage, MappedReply, PanelSuggestionOpen } from '../client/protocol.ts'
import { mappedPageSchema } from '../shared/panel-requests.ts'
import { resolveProjectPath } from '../shared/config/paths.ts'
import { resolvePreviewCaller } from './caller.ts'
import type { SessionRegistry } from './session-registry.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'dsh-mapped-page': { kind: 'dsh-mapped-page' }
  }
}

type Agent = CommandInvocation['agent']
interface Pending {
  agent: Agent
  request: MappedPage
  signal: AbortSignal
  finish(result: MappedReply): void
  reject(error: unknown): void
}
const reply = (status: MappedReply['status']): MappedReply => ({ status, diagnostics: [] })

async function targetFor(registry: SessionRegistry, session: Session, request: MappedPage, signal: AbortSignal)
  : Promise<PanelSuggestionOpen | MappedReply> {
  const caller = await resolvePreviewCaller(session)
  const { file, expectedRealRoot: root } = request
  if (caller.workspaceRoot !== root) return reply('root_mismatch')
  if (/[\\:\0]/.test(file) || file.split('/').some(part => !part || part === '.' || part === '..')) {
    return reply('not_found')
  }
  const catalog = await registry.catalog(caller)
  const matches = catalog.apps.flatMap(app => {
    const pages = app.pages.filter(p => !p.layout && posix.join(app.root, p.file) === file)
    if (!pages.length) return []
    return [{ app, pages }]
  })
  if (!matches.length) return reply('not_found')
  const match = matches[0]!
  // 多个路由指向同一组件时，不能替用户选路由或编造动态参数。
  const routes = match.pages.filter(p => p.route)
  if (matches.length !== 1 || routes.length > 1 || routes.some(p => /[:*]/.test(p.route!))) {
    return reply('needs_selection')
  }
  const path = await resolveProjectPath(root, file)
  if (resolve(root, file) !== path) return reply('stale_page')
  const info = await stat(path)
  if (!info.isFile() || info.size > 32 * 1024 * 1024) return reply('stale_page')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk)
  if (hash.digest('hex') !== request.sha256) return reply('stale_page')
  return {
    projectId: match.app.id, catalog: true,
    target: JSON.stringify({ kind: 'file', path: match.pages[0]!.file }),
  }
}

export function mappedPageOpener(ctx: Context, registry: SessionRegistry)
  : (session: Session, request: MappedPage, signal?: AbortSignal) => Promise<MappedReply> {
  const pending = new Map<string, Pending>()
  // Consume preview-only turns before context providers can turn an empty
  // decision into an LLM request. Mixed turns still run the normal chain.
  // Install at submission time, after the Host's own prepended reminder hooks.
  const intercept = (id: string) => ctx.on('agent/pre-step', async ({ agent, messages, signal }, next) => {
    if (!messages.some(message => message.id === id)) return next()
    const commands = messages.filter(m => m.source.kind === 'dsh-mapped-page')
    if (!commands.length) return next()
    for (const message of commands) {
      const task = pending.get(message.id)
      if (!task || task.agent !== agent) continue
      pending.delete(message.id)
      try {
        const cancel = AbortSignal.any([signal, task.signal])
        cancel.throwIfAborted()
        const target = await targetFor(registry, agent.session, task.request, cancel)
        if ('status' in target) { task.finish(target); continue }
        cancel.throwIfAborted()
        if (!registry.hasFollower(agent.session.id)) { task.finish(reply('panel_unavailable')); continue }
        // 仅允许切换同会话的模块地图预览，保留手动预览、其他会话及正在启动的 R7 请求。
        task.finish(await registry.panelOpen(agent.session, target, agent, cancel, 'mapped'))
      } catch (error) { task.reject(error) }
    }
    if (messages.length === commands.length) return { kind: 'enter', messages: [] }
    const result = await next()
    if (result.kind === 'reject') return result
    return { ...result, messages: result.messages.filter(m => m.source.kind !== 'dsh-mapped-page') }
  }, { prepend: true })

  return async (session: Session, request: MappedPage, signal = new AbortController().signal): Promise<MappedReply> => {
    signal.throwIfAborted()
    if (!mappedPageSchema.safeParse(request).success) return reply('error')
    const caller = await resolvePreviewCaller(session)
    if (caller.workspaceRoot !== request.expectedRealRoot) return reply('root_mismatch')
    const agents = ctx.get('agents') as { get(id: Session['id']): Agent | undefined } | undefined
    const agent = agents?.get(session.id)
    if (!agent || agent.session !== session) return reply('unsupported')
    if (agent.status !== 'idle') return reply('session_busy')
    for (let i = 0; i < 50 && !registry.hasFollower(session.id); i++) await delay(100, undefined, { signal })
    if (!registry.hasFollower(session.id)) return reply('panel_unavailable')
    if (agent.status !== 'idle' || agents?.get(session.id) !== agent) return reply('session_busy')
    signal.throwIfAborted()
    const message = createUserMessage({ source: { kind: 'dsh-mapped-page' }, content: [] })
    return new Promise<MappedReply>((finish, reject) => {
      const abort = () => {
        if (!pending.delete(message.id)) return
        try { agent.inbox.remove(message.id) }
        catch (error) { reject(error); return }
        reject(signal.reason)
      }
      signal.addEventListener('abort', abort, { once: true })
      pending.set(message.id, { agent, request, signal, finish, reject })
      const off = intercept(message.id)
      try { agent.followup(message) }
      catch (error) {
        off()
        pending.delete(message.id)
        signal.removeEventListener('abort', abort)
        reject(error)
        return
      }
      void agent.whenIdle().then(() => {
        if (pending.delete(message.id)) finish(reply('session_busy'))
      }, error => { pending.delete(message.id); reject(error) })
        .finally(() => { off(); signal.removeEventListener('abort', abort) })
    })
  }
}
