import type { ConversationNodeDefinitionInput } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '../../contract/handoff.ts'

/** Hide the adapter's automatic model instructions from Chat. Their original events remain available in Trajectory. */
export const automaticHandoffInputDefinition = {
  kind: 'acp-automatic-handoff-input',
  target: 'chat',
  match: {
    'user/message'(event) {
      if (event.type !== 'user/message' || event.surfaceOp !== 'append') return null
      const source = event.data.source
      if (source.kind !== 'acp-handoff' || source.automatic !== true || typeof source.operationId !== 'string')
        return null
      return source.part === 'summary' || source.part === 'delivery'
        ? { id: String(event.data.id), role: 'start', exclusive: true }
        : null
    },
  },
  start: () => null,
  update: () => null,
  buildViewNode: (context) => {
    const event = context.start?.event
    if (event?.type !== 'user/message') return null
    const { source, id } = event.data
    if (source.kind !== 'acp-handoff' || source.part !== 'delivery' || !source.switchInput) return null
    return {
      key: context.key,
      kind: 'user',
      id: context.id,
      target: 'chat',
      anchorSeq: event.seq,
      location: context.start?.location ?? { kind: 'unresolved' },
      visibility: 'visible',
      groupTree: 'exchange',
      data: {
        kind: 'user',
        messageId: id,
        seq: event.seq,
        time: event.time,
        // Chat decorations need only the divider. Keep launch identity,
        // directory, principal and delivery bookkeeping on the original event.
        source: source.switchNotice ? { kind: source.kind, switchNotice: source.switchNotice } : { kind: 'user' },
        content: [{ type: 'text', text: source.switchInput }],
      },
    }
  },
} satisfies ConversationNodeDefinitionInput<null>
