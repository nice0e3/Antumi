import type { ChatRecord } from './chat-driver'

// An absent receipt is uncertain, including logs written before receipts were kept.
export function chatDeliveryStatus(records: readonly ChatRecord[], ref: string): 'submitted' | 'uncertain' | 'undelivered' | null {
  return deliveryEvidence(records, ref).status
}

function deliveryEvidence(records: readonly ChatRecord[], ref: string) {
  let status: ReturnType<typeof chatDeliveryStatus> = null
  let requeued = false
  for (const record of records) {
    if (record.dir === 'out' && record.ref === ref) {
      status = 'uncertain'
      requeued = false
    } else if (record.dir === 'receipt' && record.ref === ref) status = 'submitted'
    // A late error cannot undo this attempt's confirmation. A later out starts a new attempt.
    else if (record.dir === 'undelivered' && record.ref === ref && status !== 'submitted') {
      status = 'undelivered'
      requeued = record.requeued === true
    }
  }
  return { status, requeued }
}

// A queue entry another stage may take over: never sent, or sent and handed back by the agent.
export function canRestoreChatQueueEntry(records: readonly ChatRecord[], ref: string): boolean {
  const { status, requeued } = deliveryEvidence(records, ref)
  return status === null || requeued
}

export function chatSendAttempt(records: readonly ChatRecord[], ref: string, attempt: string): ReturnType<typeof chatDeliveryStatus> | 'queued' {
  const start = records.findLastIndex((record) => (record.dir === 'out' || (record.dir === 'queue' && record.deliveryAttempt !== undefined)) && record.ref === ref)
  const record = records[start]
  if (!record) return null
  if ((record.dir !== 'out' && record.dir !== 'queue') || record.deliveryAttempt !== attempt) return 'uncertain'
  // A queued send was accepted even if the queue subsequently moved or was withdrawn.
  if (record.dir === 'queue') return 'queued'
  const { status, requeued } = deliveryEvidence(records.slice(start), ref)
  return requeued ? 'queued' : status
}
