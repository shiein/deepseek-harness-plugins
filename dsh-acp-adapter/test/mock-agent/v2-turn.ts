// Synthetic wire peer. Deliberately acknowledge insertion before asking the
// Client for permission. No command is ever executed by this fixture.
import { createInterface } from 'node:readline'
import { appendFileSync } from 'node:fs'
const log = process.argv[3]
if (!log) throw new Error('missing test log')
const send = (body: object) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...body }) + '\n')
const update = (update: object) => send({ method: 'session/update', params: { sessionId: 'root', update } })
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line)
  appendFileSync(log, JSON.stringify({ method: method ?? 'permission-result' }) + '\n')
  if (method === 'initialize')
    send({ id, result: { protocolVersion: 2, info: { name: 'test', version: '1' }, capabilities: { session: {} } } })
  else if (method === 'session/new') send({ id, result: { sessionId: 'root' } })
  else if (method === 'session/prompt') {
    send({ id, result: { messageId: 'm' } })
    update({ sessionUpdate: 'state_update', state: 'running' })
    update({ sessionUpdate: 'user_message', messageId: 'm', content: params.prompt })
    update({ sessionUpdate: 'state_update', state: 'requires_action' })
    send({
      method: 'session/request_permission',
      id: 'ask',
      params: {
        sessionId: 'root',
        title: 'Example',
        subject: { type: 'command', command: 'example', cwd: process.cwd() },
        options: [{ optionId: 'decline', kind: 'reject_once', name: 'Decline' }],
      },
    })
  } else if (id === 'ask' && result?.outcome?.outcome === 'selected' && result.outcome.optionId === 'decline') {
    update({ sessionUpdate: 'state_update', state: 'running' })
    update({ sessionUpdate: 'agent_message_chunk', messageId: 'answer', content: { type: 'text', text: 'Declined' } })
    update({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' })
  } else if (method === 'session/close') send({ id, result: {} })
  else throw new Error('unexpected fixture request or permission response')
}
