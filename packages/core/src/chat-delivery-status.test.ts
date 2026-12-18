import { describe, expect, it } from 'vitest'
import { canRestoreChatQueueEntry, chatDeliveryStatus, chatSendAttempt } from './chat-delivery-status'
import type { ChatRecord } from './chat-driver'

describe('chat delivery status', () => {
  it('allows a clearly rejected attempt to become confirmed after retry', () => {
    const records: ChatRecord[] = [
      { dir: 'out', at: 1, frame: {}, ref: 'retry' },
      { dir: 'undelivered', at: 2, ref: 'retry' },
      { dir: 'out', at: 3, frame: {}, ref: 'retry' },
      { dir: 'receipt', at: 4, ref: 'retry' }
    ]
    expect(chatDeliveryStatus(records.slice(0, 2), 'retry')).toBe('undelivered')
    expect(chatDeliveryStatus(records.slice(0, 3), 'retry')).toBe('uncertain')
    expect(chatDeliveryStatus(records, 'retry')).toBe('submitted')
  })

  it('keeps a confirmation despite a late failure marker until a new attempt begins', () => {
    const records: ChatRecord[] = [
      { dir: 'out', at: 1, frame: {}, ref: 'once' },
      { dir: 'receipt', at: 2, ref: 'once' },
      { dir: 'undelivered', at: 3, ref: 'once' },
      { dir: 'out', at: 4, frame: {}, ref: 'once' },
      { dir: 'undelivered', at: 5, ref: 'other' }
    ]
    expect(chatDeliveryStatus(records.slice(0, 3), 'once')).toBe('submitted')
    expect(chatDeliveryStatus(records, 'once')).toBe('uncertain')
    expect(chatDeliveryStatus(records, 'other')).toBe('undelivered')
    expect(chatDeliveryStatus(records, 'missing')).toBeNull()
  })

  it('reads a message the agent handed back to the queue as queued until it is sent again', () => {
    const ref = 'steered'
    const attempt = 'attempt'
    const out = { dir: 'out', at: 1, ref, deliveryAttempt: attempt, frame: {} } as const
    const requeued = { dir: 'undelivered', at: 2, ref, requeued: true } as const
    const dropped = { dir: 'undelivered', at: 2, ref } as const
    expect(chatDeliveryStatus([out], ref)).toBe('uncertain')
    expect(canRestoreChatQueueEntry([out], ref)).toBe(false)
    expect(chatDeliveryStatus([out, requeued], ref)).toBe('undelivered')
    expect(canRestoreChatQueueEntry([out, requeued], ref)).toBe(true)
    expect(chatSendAttempt([out, requeued], ref, attempt)).toBe('queued')
    expect(canRestoreChatQueueEntry([out, dropped], ref)).toBe(false)
    expect(chatSendAttempt([out, dropped], ref, attempt)).toBe('undelivered')
    const again = { ...out, at: 3 }
    expect(canRestoreChatQueueEntry([out, requeued, again], ref)).toBe(false)
    expect(chatSendAttempt([out, requeued, again, { dir: 'receipt', at: 4, ref }], ref, attempt)).toBe('submitted')
  })
})
