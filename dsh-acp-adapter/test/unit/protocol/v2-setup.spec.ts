import * as v2 from '@agentclientprotocol/sdk/experimental/v2'
import { expect, it, onTestFinished, vi } from 'vitest'
import { SessionRoutes } from '../../../src/protocol/v2/routes.ts'
import { snapshot, type SetupSnapshot } from '../../../src/protocol/v2/setup.ts'

const info = { name: 'test', version: '1' }
const resume = { kind: 'resume', sessionId: 'root', replay: true } as const
function frame(update: v2.SessionUpdate, sessionId = 'root'): v2.UpdateSessionNotification {
  return { sessionId, update }
}
const marker = frame({ sessionUpdate: 'replay_complete' })
const childMarker = frame({ sessionUpdate: 'replay_complete' }, 'child')
const current = frame({ sessionUpdate: 'state_update', state: 'running' })
const announce = frame({ sessionUpdate: 'subagent_update', sessionId: 'child' })
const text = frame(
  { sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text: 'example' } },
  'child',
)

async function fixture(
  frames: v2.UpdateSessionNotification[],
  capabilities: v2.AgentCapabilities = { session: {} },
  fail = false,
) {
  const client = v2.client()
  const routes = new SessionRoutes(client, () => true, process.cwd())
  const requests: unknown[] = []
  const agent = v2
    .agent()
    .onRequest('initialize', () => ({ protocolVersion: 2, info, capabilities }))
    .onRequest('session/new', async ({ params, client }) => {
      requests.push(params)
      for (const frame of frames) await client.notify('session/update', frame)
      return { sessionId: 'root' }
    })
    .onRequest('session/resume', async ({ params, client }) => {
      requests.push(params)
      for (const frame of frames) await client.notify('session/update', frame)
      if (fail) throw new Error('resume failed')
      return {}
    })
  const c = client.connect(agent)
  onTestFinished(() => c.close())
  await c.agent.request('initialize', { protocolVersion: 2, info, capabilities: {} })
  const restore = vi.fn((_snapshot: SetupSnapshot) => {})
  const update = vi.fn()
  const choose = vi.fn(async () => 'yes')
  const owner = { allowed: vi.fn(() => true), signal: new AbortController().signal, update, choose }
  return { owner, routes, restore, update, choose, requests }
}
it('preserves early state on session/new without assuming idle', async () => {
  const { routes, restore, owner, requests } = await fixture([current])
  await routes.start({ kind: 'new' }, owner, restore)
  expect(restore).toHaveBeenCalledWith({ sessionId: 'root', history: [], current: [current] })
  await expect(routes.start(resume, owner, restore)).rejects.toThrow()
  expect(requests).toHaveLength(1)
})
it.each([true, false])('recovers current activity after empty replay=%s', async (replay) => {
  const { routes, restore, owner, requests } = await fixture(replay ? [marker, current] : [current])
  await routes.start({ ...resume, replay }, owner, restore)
  expect(requests).toEqual([
    { cwd: process.cwd(), sessionId: 'root', ...(replay ? { replayFrom: { type: 'start' } } : {}) },
  ])
  expect(restore).toHaveBeenCalledWith({ sessionId: 'root', history: [], current: [current] })
})
it('restores interleaved parent and child history without live callbacks or historical approval', async () => {
  const { routes, restore, owner, choose, update } = await fixture([announce, marker, text, childMarker, current])
  await routes.start(resume, owner, restore)
  expect(restore).toHaveBeenCalledWith({ sessionId: 'root', history: [announce, text], current: [current] })
  expect(choose).not.toHaveBeenCalled()
  expect(update).not.toHaveBeenCalled()
  routes.receive(text)
  expect(update).toHaveBeenCalledExactlyOnceWith(text)
})
it.each([
  { frames: [marker, current], fail: true },
  { frames: [current] },
  { frames: [marker, marker, current] },
  { frames: [marker] },
  { frames: [announce, marker, current] },
  { frames: [childMarker, marker, current] },
  { frames: [marker, current], replay: false },
  { frames: [current, marker] },
  { frames: [text, marker, current] },
])('rejects a failed or inconsistent resume %# with no partial restore', async ({ frames, fail, replay = true }) => {
  const { routes, restore, owner, update } = await fixture(frames, undefined, fail)
  await expect(routes.start({ ...resume, replay }, owner, restore)).rejects.toThrow()
  expect(restore).not.toHaveBeenCalled()
  routes.receive(current)
  expect(update).not.toHaveBeenCalled()
})
it('validates one pass over 12,000 interleaved replay chunks', () => {
  const history = Array.from({ length: 12000 }, (_, i) => ({ ...text, sessionId: i % 2 ? 'root' : 'child' }))
  const view = snapshot('root', resume, [announce, ...history, childMarker, marker, current])
  expect(view.history).toHaveLength(12001)
  expect(view.history.at(-1)).toBe(history.at(-1))
  expect(view.current).toEqual([current])
})
const stdio = { type: 'stdio', name: 'host', command: process.execPath } as const
it.each([
  { capabilities: {}, servers: [] },
  { capabilities: { session: {} }, servers: [stdio] },
  { capabilities: { session: { mcp: { stdio: {} } } }, servers: [stdio, stdio] },
  { capabilities: { session: { mcp: { stdio: {} } } }, servers: [{ ...stdio, command: './relative' }] },
])('blocks unsupported sessions or invalid MCP before dispatch %#', async ({ capabilities, servers }) => {
  const { routes, owner, requests, restore } = await fixture([], capabilities)
  await expect(routes.start({ kind: 'new' }, owner, restore, () => servers)).rejects.toThrow()
  expect(requests).toHaveLength(0)
})
it('only sends approved MCP to a capable Agent', async () => {
  const { routes, owner, requests, restore } = await fixture([], { session: { mcp: { stdio: {} } } })
  await routes.start({ kind: 'new' }, owner, restore, () => [stdio])
  expect(requests).toMatchObject([{ mcpServers: [stdio] }])
})

it('rechecks the grant after preparing MCP and before releasing any configuration', async () => {
  const { routes, owner, requests, restore } = await fixture([], { session: { mcp: { stdio: {} } } })
  await expect(
    routes.start(resume, owner, restore, () => {
      owner.allowed.mockReturnValue(false)
      return [stdio]
    }),
  ).rejects.toMatchObject({ kind: 'aborted' })
  expect(requests).toHaveLength(0)
})
