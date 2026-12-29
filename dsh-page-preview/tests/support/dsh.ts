/** DSH 0.4 测试宿主（方案 §4.1）。会话使用官方内存数据服务，工具走原生注册表。 */
import type { Context } from '@deepseek-ai/cordis'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import { SessionStore } from '@deepseek-ai/dsh-session-store'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tool-registry-native'

export function installTools(ctx: Context) {
  new SystemPrompt(ctx, SystemPrompt.Config({}))
  const tools = new ToolRuntime(ctx)
  tools.setRoot(new NativeToolRegistry())
  return tools
}

export function installSessions(ctx: Context) {
  new MemorySessionDataService(ctx)
  return new SessionStore(ctx)
}

export function liveSession(ctx: Context, id: string, cwd?: string) {
  return createLiveSession(ctx, { id: SessionId(id), ...(cwd === undefined ? {} : { meta: { cwd } }) })
}
