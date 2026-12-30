import { isAbsolute } from 'node:path'
import {
  assertSupportedMcpServers,
  type ClientConnection,
  type McpServer,
  type UpdateSessionNotification,
} from '@agentclientprotocol/sdk/experimental/v2'
import { AcpClientError } from '../v1/errors.ts'

export type Setup = { kind: 'new' } | { kind: 'resume'; sessionId: string; replay: boolean }
export interface SetupSnapshot {
  sessionId: string
  history: UpdateSessionNotification[]
  current: UpdateSessionNotification[]
}

export async function setupSession(
  connection: ClientConnection,
  cwd: string,
  setup: Setup,
  signal: AbortSignal,
  authorize: () => boolean,
  approvedMcp: () => McpServer[],
) {
  const { response } = await connection.initialized
  const session = response.capabilities?.session
  if (!session) throw new AcpClientError('protocol-error', 'Agent does not advertise ACP v2 sessions')
  if (!isAbsolute(cwd)) throw new AcpClientError('protocol-error', 'Absolute ACP working directory required')
  if (signal.aborted || !authorize()) throw new AcpClientError('aborted', 'ACP session setup no longer authorized')
  const mcpServers = structuredClone(approvedMcp())
  assertSupportedMcpServers(mcpServers, session.mcp)
  for (const server of mcpServers) {
    if (server.type === 'stdio' && (typeof server.command !== 'string' || !isAbsolute(server.command)))
      throw new AcpClientError('protocol-error', 'MCP command is not absolute on this host')
  }
  if (signal.aborted || !authorize()) throw new AcpClientError('aborted', 'ACP session setup no longer authorized')
  const params = { cwd, ...(mcpServers.length ? { mcpServers } : {}) }
  const options = { cancellationSignal: signal, stopWaitingOnCancel: true }
  if (setup.kind === 'new') return connection.agent.request('session/new', params, options)
  const { sessionId, replay } = setup
  const result = await connection.agent.request(
    'session/resume',
    {
      ...params,
      sessionId,
      ...(replay ? { replayFrom: { type: 'start' as const } } : {}),
    },
    options,
  )
  return { ...result, sessionId }
}

function malformed(): never {
  throw new AcpClientError('protocol-error', 'Incomplete or inconsistent ACP session setup')
}

/** Validate the whole snapshot before exposing anything. Each child's marker
 * applies to that child only. No historical message invokes a live handler. */
export function snapshot(root: string, setup: Setup, frames: UpdateSessionNotification[]) {
  const replay = setup.kind === 'resume' && setup.replay
  const parents = new Map<string, string | undefined>([[root, undefined]])
  const finished = new Set<string>()
  const history: UpdateSessionNotification[] = []
  const current: UpdateSessionNotification[] = []
  let synchronized = false
  for (const frame of frames) {
    const { sessionId, update } = frame
    if (!parents.has(sessionId)) malformed()
    if (update.sessionUpdate === 'replay_complete') {
      if (!replay || finished.has(sessionId)) malformed()
      finished.add(sessionId)
      continue
    }
    if (update.sessionUpdate === 'subagent_update') {
      const child = update.sessionId
      if (typeof child !== 'string' || !child || (parents.has(child) && parents.get(child) !== sessionId)) malformed()
      parents.set(child, sessionId)
    }
    if (replay && !finished.has(sessionId)) {
      history.push(frame)
      continue
    }
    if (sessionId === root && update.sessionUpdate === 'state_update') synchronized = true
    current.push(frame)
  }
  if ((replay && finished.size !== parents.size) || (setup.kind === 'resume' && !synchronized)) malformed()
  return { parents, history, current, sessionId: root }
}
