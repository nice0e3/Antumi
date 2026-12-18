import { DECLINED, withProjectTrust } from './core-store'
import { t } from './i18n'
import { create } from 'zustand'
import { z } from 'zod'
import { ChatReference, ChatImage, RPC_ERROR, RpcError, type ChatItem, type RpcConnection } from '@antumi/protocol'
import { reasonText } from './labels'
import { hasStartReport } from './start-report'

const InitialMessage = z.object({
  ref: z.string().uuid(),
  text: z.string(),
  images: z.array(ChatImage),
  references: z.array(ChatReference).optional(),
  at: z.number(),
  phase: z.enum(['starting', 'sending', 'failed']),
  error: z.string().nullable(),
  uncertain: z.boolean().optional(),
  released: z.boolean().optional(),
  // The start failed while launching the agent, and core holds a report of it.
  startReport: z.boolean().optional(),
  attempt: z.string().uuid().optional()
})
export type InitialMessage = z.infer<typeof InitialMessage>
const Messages = z.record(z.string(), InitialMessage)
const STORAGE_KEY = 'antumi.initial-messages'

// A reload during the send leaves delivery uncertain until its ref can be checked.
export function restoredInitialMessages(raw: string | null): Record<string, InitialMessage> {
  try {
    const parsed = Messages.safeParse(JSON.parse(raw ?? '{}'))
    if (!parsed.success) return {}
    return Object.fromEntries(Object.entries(parsed.data).map(([id, message]) => [id, {
      ...message, phase: 'failed' as const, uncertain: message.uncertain === true || message.phase === 'sending', error: message.error ?? t('initialMessages.sendIsUnfinishedTryAgain')
    }]))
  } catch { return {} }
}

function load(): Record<string, InitialMessage> {
  try { return restoredInitialMessages(localStorage.getItem(STORAGE_KEY)) } catch { return {} }
}

export const useInitialMessages = create<Record<string, InitialMessage>>()(load)
useInitialMessages.subscribe((messages) => {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(messages)) } catch { /* Keep the in-memory copy. */ }
})

export function keepInitialMessage(id: string, text: string, images: readonly ChatImage[], references?: ChatReference[]): void {
  useInitialMessages.setState({ [id]: { ref: crypto.randomUUID(), text, images: [...images], at: Date.now(), ...(references?.length ? { references } : {}), phase: 'starting', error: null } })
}

function discard(id: string): void {
  useInitialMessages.setState((messages) => {
    const { [id]: _removed, ...rest } = messages
    return rest
  }, true)
}

export function acknowledgeInitialMessage(id: string, items: readonly ChatItem[]): void {
  const message = useInitialMessages.getState()[id]
  if (!message) return
  const user = items.findLast((item) => item.kind === 'user' && item.id === `u:${message.ref}`)
  if (user?.kind !== 'user') return
  if (user.delivery === 'submitted') discard(id)
}

export function reconcileInitialSendAttempt(id: string, ref: string, attempt: string, status: 'submitted' | 'undelivered' | 'queued'): void {
  const message = useInitialMessages.getState()[id]
  if (!message || message.ref !== ref || message.phase !== 'failed' || message.attempt !== attempt) return
  if (status === 'undelivered') useInitialMessages.setState({ [id]: { ...message, uncertain: false, error: t('ChatDelivery.notSent') } })
  else discard(id)
}

export function releaseInitialMessage(id: string, ref: string): void {
  const message = useInitialMessages.getState()[id]
  if (message?.ref === ref && message.phase === 'failed') {
    useInitialMessages.setState({ [id]: { ...message, released: true } })
  }
}

export function discardFailedInitialMessage(id: string, ref: string): void {
  const message = useInitialMessages.getState()[id]
  if (message?.ref === ref && message.phase === 'failed' && !message.uncertain) discard(id)
}

export function forgetInitialMessage(id: string, ref: string): void {
  const message = useInitialMessages.getState()[id]
  if (message?.ref === ref && message.phase === 'failed') discard(id)
}

// Delivery belongs to the message, so leaving its page cannot start it again.
const deliveries = new Map<string, Promise<void>>()
export function sendInitialMessage(id: string, rpc: RpcConnection): Promise<void> {
  const pending = deliveries.get(id)
  if (pending) return pending
  const message = useInitialMessages.getState()[id]
  if (!message || message.uncertain) return Promise.resolve()
  let submitted = false
  useInitialMessages.setState({ [id]: { ...message, phase: 'starting', error: null, startReport: false } })
  const delivery = (async () => {
    try {
      await withProjectTrust(rpc, () => rpc.call('conversations.continue', { id }), rpc.features.includes('deferred-workspace') ? () => rpc.call('conversations.continue', { id, skipProjectSetup: true }) : undefined)
      if (!useInitialMessages.getState()[id]) return
      const attempt = crypto.randomUUID()
      useInitialMessages.setState({ [id]: { ...message, phase: 'sending', error: null, attempt } })
      submitted = true
      await rpc.call('conversations.send', {
        id, text: message.text, images: message.images.map((image) => image.id), ref: message.ref,
        ...(rpc.features.includes('chat-send-attempt') ? { deliveryAttempt: attempt } : {}),
        ...(rpc.features.includes('chat-references') ? { references: message.references } : {})
      })
      discard(id)
    } catch (error) {
      const current = useInitialMessages.getState()[id]
      if (!current) return
      const detail = error === DECLINED ? t('initialMessages.sendIsUnfinishedTryAgain') : error instanceof RpcError && error.reason ? reasonText(error.reason, error.message) : error instanceof Error ? error.message : String(error)
      const uncertain = submitted && (!(error instanceof RpcError) || error.code === RPC_ERROR.internal || error.reason === 'delivery-uncertain')
      useInitialMessages.setState({ [id]: { ...current, phase: 'failed', error: detail, uncertain } })
      if (!submitted && error !== DECLINED && await hasStartReport(rpc, id)) {
        const failed = useInitialMessages.getState()[id]
        if (failed?.ref === current.ref && failed.phase === 'failed') useInitialMessages.setState({ [id]: { ...failed, startReport: true } })
      }
    }
  })().finally(() => deliveries.delete(id))
  deliveries.set(id, delivery)
  return delivery
}
