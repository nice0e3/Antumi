import { acknowledgeChatDeliveries, deliverChatMessage, reconcileChatSendAttempt, useChatDeliveries } from './chat-deliveries'
import { acknowledgeInitialMessage, reconcileInitialSendAttempt, useInitialMessages } from './initial-messages'
import { chatPageCursor, olderChatParams, prependChatPage, receiveChatItems, useChat, watchChatParams } from './chat-state'
import { DECLINED, useCore, withProjectTrust } from './core-store'
import { t } from './i18n'

export function sendChatDelivery(id: string, ref: string, prepareSend: (stopped: boolean) => Promise<boolean>): Promise<void> {
  return deliverChatMessage(id, ref, async (message, submitting) => {
    const connected = useCore.getState().rpc
    if (!connected) throw new Error(t('coreStore.notConnectedToAntumiCore'))
    if (!connected.features.includes('deferred-conversation-start')) throw new Error(t('ChatDelivery.requiresNewerCore'))
    const stopped = !useCore.getState().conversations[id]?.sessionId
    if (!await prepareSend(stopped)) throw new Error(useCore.getState().error ?? t('ChatDelivery.notSent'))
    const { rpc, conversations } = useCore.getState()
    if (!rpc) throw new Error(t('coreStore.notConnectedToAntumiCore'))
    if (!rpc.features.includes('deferred-conversation-start')) throw new Error(t('ChatDelivery.requiresNewerCore'))
    const conversation = conversations[id]
    const working = conversation?.chat && !conversation.chat.betweenTurns && (conversation.chat.turn === 'running' || conversation.chat.turn === 'awaiting')
    await withProjectTrust(rpc, (connection) => {
      submitting()
      return connection.call('conversations.send', {
        id, ref, text: message.text,
        ...(connection.features.includes('chat-send-attempt') ? { deliveryAttempt: message.attempt } : {}),
        ...(message.images.length ? { images: message.images.map((image) => image.id) } : {}),
        ...(connection.features.includes('chat-references') ? { references: message.references } : {}),
        ...(message.steer ? { steer: true } : working && connection.features.includes('chat-options') ? { queue: true } : {})
      })
    }).catch((error: unknown) => {
      if (error === DECLINED) throw new Error(t('ChatDelivery.notSent'))
      throw error
    })
  })
}

// A missing ref in the history is not evidence that an in-flight request failed.
export async function synchronizeChatDelivery(id: string, ref: string): Promise<void> {
  const { rpc } = useCore.getState()
  if (!rpc) return
  const ordinary = useChatDeliveries.getState()[id]?.find((message) => message.ref === ref)
  const initial = useInitialMessages.getState()[id]
  const attempt = ordinary?.attempt ?? (initial?.ref === ref ? initial.attempt : undefined)
  const delivery = attempt && rpc.features.includes('chat-send-attempt') ? { ref, attempt } : undefined
  // As limited as the page shown: items it does not hold would join it at the end, out of order.
  const watched = await rpc.call('conversations.watchChat', { ...watchChatParams(rpc, id), ...(delivery ? { delivery } : {}) })
  if (useCore.getState().rpc !== rpc) return
  const { deliveryStatus } = watched
  if (delivery && deliveryStatus && deliveryStatus !== 'uncertain') {
    receiveChatItems(id, watched.items)
    reconcileChatSendAttempt(id, ref, delivery.attempt, deliveryStatus)
    reconcileInitialSendAttempt(id, ref, delivery.attempt, deliveryStatus)
    return
  }
  // Older backends can prove acceptance but history alone cannot prove which send failed.
  let page = watched
  let from: string | undefined
  while (useCore.getState().rpc === rpc) {
    if (from === undefined) receiveChatItems(id, page.items)
    else if (useChat.getState()[id]?.before === from) prependChatPage(id, page)
    acknowledgeChatDeliveries(id, page.items)
    acknowledgeInitialMessage(id, page.items)
    const accepted = page.items.some((item) =>
      (item.kind === 'user' && item.id === `u:${ref}` && item.delivery === 'submitted') ||
      (item.kind === 'state' && item.queue.some((entry) => entry.ref === ref)))
    const cursor = chatPageCursor(page)
    if (accepted || !cursor) return
    from = cursor
    page = await rpc.call('conversations.chatItems', { id, ...olderChatParams(from) })
    if (chatPageCursor(page) === from) return
  }
}
