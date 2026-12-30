import { deriveEventMessage, type SessionEvent, type SessionMessageProjection } from '@deepseek-ai/dsh-session'
import type { HandoffRecord } from '../../persistence/handoff.ts'
import { deliveryPrompt } from '../../contract/handoff.ts'
import { redactSecretText } from '../../contract/redaction.ts'
import { handoffSurface, switchText } from '../tools/handoff-history-page.ts'

const DEFAULT_BYTES = 8192
const MAX_BYTES = 32768
const MAX_MESSAGES = 64

/** Only quoted, projected text. The picker owns this draft, never the original conversation. */
export function handoffExcerpt(
  events: readonly SessionEvent[],
  throughSeq: number,
  projections: readonly SessionMessageProjection[],
  locale: 'zh' | 'en',
  budget?: number,
  afterDelivery?: number,
  deliveredInput?: string,
) {
  const { nodes, visible, projectedMessages } = handoffSurface(events, throughSeq, projections, true)
  const items = nodes.flatMap((seq) => {
    if (afterDelivery !== undefined && seq <= afterDelivery) return []
    const event = events[seq]!
    if (!visible.has(seq) || (event.type !== 'user/message' && event.type !== 'assistant/message')) return []
    const msg = deriveEventMessage(event, projectedMessages)
    if (!msg || msg.role !== (event.type === 'user/message' ? 'user' : 'assistant')) return []
    const text = (
      switchText(event) ?? msg.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n')
    ).trim()
    return text ? [{ role: msg.role, text }] : []
  })
  // The original typed text belongs to the new turn. Never quote its protocol envelope.
  if (afterDelivery !== undefined && deliveredInput?.trim())
    items.unshift({ role: 'user', text: deliveredInput.trim() })
  const firstUser = items.findIndex((m) => m.role === 'user')
  // The first answer in B may be the only new message. Its input is A's
  // delivery envelope and must never be copied back to A.
  const first = afterDelivery === undefined ? firstUser : items.length ? 0 : -1
  if (first < 0) return
  const priority = new Set([
    items.findLastIndex((m) => m.role === 'user'),
    first,
    items.findLastIndex((m) => m.role === 'assistant'),
  ])
  // The document is encoded as one JSON string. Count escaped fragments,
  // including the escaped paragraph break, and serialize the whole draft once.
  const selected = new Map<number, string>()
  const limit = Math.min(MAX_BYTES, budget ?? DEFAULT_BYTES)
  const base = Buffer.byteLength(deliveryPrompt({ locale, document: '', instruction: '', allowHistory: false }))
  let used = base
  function* candidates() {
    yield* priority
    for (let i = items.length - 1; i >= 0; i--) if (!priority.has(i)) yield i
  }
  let clipped = false
  for (const i of candidates()) {
    if (i < 0) continue
    if (selected.size >= MAX_MESSAGES || used + 64 >= limit) break
    const item = items[i]!
    const label =
      locale === 'zh' ? (item.role === 'user' ? '用户' : '助手') : item.role === 'user' ? 'User' : 'Assistant'
    // Escape historical slash commands even for CLIs scanning inside a prompt.
    const text = redactSecretText(item.text).replace(/(^|\s)\/(?=\S)/gu, '$1/\u2060')
    const room = priority.has(i) ? Math.floor((limit - base) / Math.min(3, items.length)) : limit - used - 4
    const prefix = label + ' · ' + (i + 1) + '\n'
    const size = (value: string) => Buffer.byteLength(JSON.stringify(prefix + value)) - 2 + (selected.size ? 4 : 0)
    const fits = (value: string) => size(value) <= Math.min(room, limit - used)
    const add = (value: string) => {
      used += size(value)
      selected.set(i, prefix + value)
    }
    if (text.length <= limit && fits(text)) {
      add(text)
      continue
    }
    if (!priority.has(i)) break
    // Bound allocation even if a single completed response occupies many MB.
    const left = Array.from(text.slice(0, limit).toWellFormed())
    const right = Array.from(text.slice(-limit).toWellFormed())
    let lo = 0,
      hi = Math.min(left.length, right.length, Math.floor(left.length / 2))
    const cut = (n: number) => left.slice(0, n).join('') + ' … ' + right.slice(-n).join('')
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (fits(cut(mid))) lo = mid
      else hi = mid - 1
    }
    if (lo === 0) return
    add(cut(lo))
    clipped = true
  }
  if (!selected.has(first) || (firstUser >= 0 && !selected.has(items.findLastIndex((m) => m.role === 'user')))) return
  const document = Array.from(selected)
    .sort(([a], [b]) => a - b)
    .map(([, v]) => v)
    .join('\n\n')
  return { document, included: selected.size, omitted: items.length - selected.size, clipped }
}

/** Newest to oldest, excluding the target's own checkpoint. Each leg is
 * included at most once. Never embed a preceding delivery prompt. */
export function prependDeltas(
  local: NonNullable<ReturnType<typeof handoffExcerpt>>,
  preceding: readonly HandoffRecord[],
  locale: 'zh' | 'en',
  budget?: number,
) {
  const limit = Math.min(MAX_BYTES, budget ?? DEFAULT_BYTES)
  const result = { ...local }
  let gap = false
  for (const previous of preceding) {
    result.omitted += previous.localPart?.omitted ?? (previous.localPart ? 0 : previous.excerpt!.omitted)
    const count = previous.localPart?.included ?? previous.excerpt!.included
    const text = previous.document.slice(previous.localPart?.start ?? 0)
    const document = text + '\n\n' + result.document
    if (
      gap ||
      result.included + count > MAX_MESSAGES ||
      Buffer.byteLength(deliveryPrompt({ locale, document, instruction: '', allowHistory: false })) > limit
    ) {
      gap = true
      result.omitted += count
      continue
    }
    result.included += count
    result.document = document
    result.clipped ||= previous.localPart?.clipped ?? previous.excerpt!.clipped
  }
  return result
}
