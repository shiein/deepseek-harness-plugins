import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session/types'
import { expect, it } from 'vitest'
import { automaticHandoffInputDefinition } from '../../../src/client/ui/handoff-input-definition.ts'

function input(source: UserMessage['source']): SessionEvent<'user/message'> {
  return {
    type: 'user/message',
    seq: SessionSeq(1),
    time: 1,
    surfaceOp: 'append',
    data: createUserMessage({ source, content: [{ type: 'text', text: 'read_handoff_history' }] }),
  }
}

it.each(['summary', 'delivery'] as const)('claims only the automatic %s input in Chat', (part) => {
  const source = { kind: 'acp-handoff', part, operationId: 'transfer-id', launchIdentity: null } as const
  const current = input({ ...source, automatic: true })
  const classify = automaticHandoffInputDefinition.match['user/message']
  expect(classify(current)).toEqual({
    id: current.data.id,
    role: 'start',
    exclusive: true,
  })
  expect(automaticHandoffInputDefinition.buildViewNode({ start: { event: current } } as never)).toBeNull()
  expect(classify(input(source))).toBeNull()
  expect(classify(input({ kind: 'user' }))).toBeNull()
})

it('projects inline switchInput as a visible user node and preserves switchNotice on source', () => {
  const switchNotice = {
    fromProvider: 'acp-codex',
    fromModel: 'gpt-5',
    toProvider: 'acp-antigravity',
    toModel: 'claude-sonnet',
    truncated: true as const,
  }
  const withNotice = input({
    kind: 'acp-handoff',
    part: 'delivery',
    operationId: 'op-1',
    automatic: true,
    switchInput: 'Continue with Antigravity',
    switchNotice,
    launchIdentity: 'private-launch',
    launchScope: { workspaceId: 'private-project', cwd: '/private/worktree' },
    principal: { kind: 'owner' },
  })
  const nodeWithNotice = automaticHandoffInputDefinition.buildViewNode({
    key: 'k1',
    id: 'id1',
    start: { event: withNotice },
  } as never)
  expect(nodeWithNotice?.kind).toBe('user')
  expect(nodeWithNotice?.data.content).toEqual([{ type: 'text', text: 'Continue with Antigravity' }])
  expect(nodeWithNotice?.data.source).toEqual({ kind: 'acp-handoff', switchNotice })
  expect(withNotice.data.source).toMatchObject({ launchIdentity: 'private-launch' })

  const legacyWithoutNotice = input({
    kind: 'acp-handoff',
    part: 'delivery',
    operationId: 'op-2',
    automatic: true,
    switchInput: 'Legacy inline prompt',
    launchIdentity: null,
  })
  const nodeWithoutNotice = automaticHandoffInputDefinition.buildViewNode({
    key: 'k2',
    id: 'id2',
    start: { event: legacyWithoutNotice },
  } as never)
  expect(nodeWithoutNotice?.data.source).toEqual({ kind: 'user' })
})
