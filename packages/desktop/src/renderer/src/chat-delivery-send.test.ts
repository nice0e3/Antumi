import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createRpcClient, RpcRequest, type ChatItem, type Conversation, type RpcConnection } from '@antumi/protocol'
import { keepChatDelivery, restoredChatDeliveries, useChatDeliveries } from './chat-deliveries'
import { sendChatDelivery, synchronizeChatDelivery } from './chat-delivery-send'
import { useCore } from './core-store'

const id = '11111111-1111-4111-8111-111111111111'
const ref = '22222222-2222-4222-8222-222222222222'
const conversation: Conversation = { id, title: 'Chat', titleLocked: true, agent: 'claude', workspacePath: '/repo', projectPaths: [], managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0 }
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

function connect() {
  const requests: ReturnType<typeof RpcRequest.parse>[] = []
  const client = createRpcClient((frame) => requests.push(RpcRequest.parse(JSON.parse(frame))))
  const rpc: RpcConnection = { ...client, features: ['deferred-conversation-start', 'chat-references', 'chat-options'], close() {}, closed: Promise.resolve() }
  const reply = () => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: requests.at(-1)?.id, result: { ok: true } }))
  useCore.setState({ rpc, conversations: { [id]: conversation }, error: null })
  return { rpc, requests, reply }
}

beforeEach(() => {
  useChatDeliveries.setState({}, true)
  useCore.setState(useCore.getInitialState(), true)
  keepChatDelivery(id, { ref, text: '> 引用\n\n修复', images: [], references: [], stageId: 'pending', at: 1 })
})

describe('sending a chat delivery', () => {
  it('restores an interrupted send as uncertain, including a record from an older desktop', () => {
    const [message] = useChatDeliveries.getState()[id]!
    for (const submitting of [undefined, true, false]) {
      const saved = JSON.stringify({ [id]: [{ ...message, submitting }] })
      expect(restoredChatDeliveries(saved)[id]?.[0]).toMatchObject({ phase: 'failed', uncertain: submitting !== false })
    }
  })

  it('requires synchronization after losing the connection during the send', async () => {
    const { rpc, requests } = connect()
    const prepare = vi.fn(async () => true)
    const delivery = sendChatDelivery(id, ref, prepare)
    await settle()
    expect(requests).toHaveLength(1)
    rpc.failAll(new Error('connection closed'))
    await delivery
    expect(useChatDeliveries.getState()[id]?.[0]).toMatchObject({ phase: 'failed', uncertain: true })
    await sendChatDelivery(id, ref, prepare)
    expect(requests).toHaveLength(1)
  })

  it('waits for readiness while keeping the local message and sends its fixed reference', async () => {
    const { requests, reply } = connect()
    const ready = Promise.withResolvers<boolean>()
    const prepare = vi.fn(() => ready.promise)
    const delivery = sendChatDelivery(id, ref, prepare)
    await settle()
    expect(prepare).toHaveBeenCalledWith(false)
    expect(requests).toHaveLength(0)
    expect(useChatDeliveries.getState()[id]?.[0]?.phase).toBe('sending')
    ready.resolve(true)
    await settle()
    expect(requests[0]).toMatchObject({ method: 'conversations.send', params: { id, ref, text: '> 引用\n\n修复', references: [] } })
    reply()
    await delivery
    expect(useChatDeliveries.getState()[id]?.[0]?.phase).toBe('sent')
  })

  it('keeps preparation failures on the bubble without issuing a send', async () => {
    const { requests } = connect()
    useCore.setState({ error: '启动失败' })
    await sendChatDelivery(id, ref, async () => false)
    expect(requests).toHaveLength(0)
    expect(useChatDeliveries.getState()[id]?.[0]).toMatchObject({ phase: 'failed', error: '启动失败', text: '> 引用\n\n修复' })
  })

  it('queues a retry when another turn has started in the meantime', async () => {
    const { requests, reply } = connect()
    useCore.setState({ conversations: { [id]: { ...conversation, chat: { turn: 'running' } } } })
    const delivery = sendChatDelivery(id, ref, async () => true)
    await settle()
    expect(requests[0]).toMatchObject({ params: { ref, queue: true } })
    reply()
    await delivery
  })

  it('keeps an offline message for retry without trying to start an agent', async () => {
    const prepare = vi.fn(async () => true)
    await sendChatDelivery(id, ref, prepare)
    expect(prepare).not.toHaveBeenCalled()
    expect(useChatDeliveries.getState()[id]?.[0]?.phase).toBe('failed')
  })

  it('does not risk resending a retained message through a core without reference support', async () => {
    const { rpc, requests } = connect()
    useCore.setState({ rpc: { ...rpc, features: [] } })
    await sendChatDelivery(id, ref, async () => true)
    expect(requests).toHaveLength(0)
    expect(useChatDeliveries.getState()[id]?.[0]).toMatchObject({ phase: 'failed', error: '当前后台版本不支持安全重试，请更新后台' })
  })
})

const oldStage = 'faff48ac-9df4-4bbb-891b-dd10d5440b42'
const newStage = 'faff48ac-9df4-4bbb-891b-dd10d5440b43'
const text = 'same ref across attempts'
const old: ChatItem = { kind: 'user', id: `u:${ref}`, stageId: oldStage, revision: 2, at: 1, text, images: [], delivery: 'undelivered' }
const bare: ChatItem = { kind: 'user', id: `u:${ref}`, stageId: newStage, revision: 1, at: 2, text, images: [] }

it.each([
  ['mixed', 'uncertain'], ['old-page', 'uncertain'], ['legacy', 'uncertain'],
  ['old-page', 'undelivered'], ['old-page', 'submitted'], ['old-page', 'queued']
] as const)('reconciles the current send with %s history and %s evidence', async (mode, status) => {
  const active = mode !== 'legacy'
  const requests: Array<{ method: string; params: { delivery?: { ref: string; attempt: string }; deliveryAttempt?: string } }> = []
  const client = createRpcClient((frame) => {
    const request = JSON.parse(frame)
    requests.push(request)
    const reply = request.method === 'conversations.send'
      ? { error: { code: -32000, message: 'daemon lost its write reply', data: { reason: 'delivery-uncertain' } } }
      : { result: request.method === 'conversations.chatItems' ? { items: [old], before: null } : {
        ...(request.params.delivery ? { deliveryStatus: status } : {}),
        ...(mode === 'mixed' ? { items: [old, bare], before: null } : { items: [], before: oldStage })
      } }
    client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...reply }))
  })
  const rpc: RpcConnection = { ...client, features: ['deferred-conversation-start', ...(active ? ['chat-send-attempt' as const] : [])], close() {}, closed: Promise.resolve() }
  const prepare = vi.fn(async () => true)
  useCore.setState({ rpc })
  useChatDeliveries.setState({}, true)
  keepChatDelivery(id, { ref, text, stageId: oldStage, at: 1, images: [] })
  await sendChatDelivery(id, ref, prepare)
  useChatDeliveries.setState(restoredChatDeliveries(JSON.stringify(useChatDeliveries.getState())), true)
  await synchronizeChatDelivery(id, ref)
  const request = requests.find(({ method }) => method === 'conversations.watchChat')
  const sends = () => requests.filter(({ method }) => method === 'conversations.send')
  if (active) expect(request?.params.delivery).toEqual({ ref, attempt: sends()[0]?.params.deliveryAttempt })
  else expect(request?.params.delivery).toBeUndefined()
  const pending = useChatDeliveries.getState()[id]
  if (status === 'uncertain') {
    expect(pending).toMatchObject([{ ref, uncertain: true }])
    await sendChatDelivery(id, ref, prepare)
    expect(prepare).toHaveBeenCalledOnce()
  } else if (status === 'undelivered') expect(pending).toMatchObject([{ ref, uncertain: false }])
  else expect(pending).toEqual([])
  expect(sends()).toHaveLength(1)
})
