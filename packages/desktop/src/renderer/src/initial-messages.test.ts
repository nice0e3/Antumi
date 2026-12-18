import { useProjectTrust } from './project-trust'
import { beforeEach, describe, expect, it } from 'vitest'
import { createRpcClient, RpcRequest, type ChatImage, type ChatReference, type Conversation, type RpcConnection } from '@antumi/protocol'
import { acknowledgeInitialMessage, keepInitialMessage, reconcileInitialSendAttempt, releaseInitialMessage, restoredInitialMessages, sendInitialMessage, useInitialMessages } from './initial-messages'

const id = 'd964b86b-6a8c-4e23-9b79-dff4fdb4a3ad'
const image: ChatImage = { id: `${'a'.repeat(64)}.png`, width: 4, height: 3 }
const conversation: Conversation = { id, title: 'New', titleLocked: false, agent: 'cursor', workspacePath: '/workspace', projectPaths: [], managedWorkspace: true, sessionId: 'session', createdAt: 0, updatedAt: 0 }
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

function connection(features: RpcConnection['features'] = ['deferred-conversation-start']) {
  const sent: Array<ReturnType<typeof RpcRequest.parse>> = []
  const client = createRpcClient((frame) => sent.push(RpcRequest.parse(JSON.parse(frame))))
  const rpc: RpcConnection = { ...client, close() {}, closed: Promise.resolve(), features }
  const reply = (index: number, result: unknown) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[index]?.id, result }))
  const fail = (index: number) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[index]?.id, error: { code: -32000, message: 'startup failed' } }))
  return { rpc, sent, reply, fail }
}

beforeEach(() => useInitialMessages.setState({}, true))

describe('initial message delivery', () => {
  it('offers skipping setup on the open chat and sends its first message after readiness', async () => {
    const { rpc, sent, reply } = connection(['deferred-workspace'])
    keepInitialMessage(id, 'start here', [])
    const delivery = sendInitialMessage(id, rpc)
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, error: {
      code: -32000, message: '/repo', data: { reason: 'project-config-untrusted' }
    } }))
    await settle()
    expect(sent[1]).toMatchObject({ method: 'projects.config', params: { path: '/repo' } })
    reply(1, { path: '/repo', hash: 'h', trusted: false, config: { setup: 'install' } })
    await settle()
    expect(useProjectTrust.getState().asking?.canSkip).toBe(true)
    expect(useInitialMessages.getState()[id]?.phase).toBe('starting')
    useProjectTrust.getState().asking?.answer('skip')
    await settle()
    expect(sent[2]).toMatchObject({ method: 'conversations.continue', params: { id, skipProjectSetup: true } })
    expect(sent.some((request) => request.method === 'projects.trustConfig')).toBe(false)
    reply(2, conversation)
    await settle()
    expect(sent[3]).toMatchObject({ method: 'conversations.send', params: { text: 'start here' } })
    reply(3, { ok: true })
    await delivery
    expect(useInitialMessages.getState()[id]).toBeUndefined()
  })

  it('offers the report of a start that failed while launching, when core holds one', async () => {
    const { rpc, sent, reply } = connection(['deferred-conversation-start', 'chat-start-report'])
    keepInitialMessage(id, 'start here', [])
    const delivery = sendInitialMessage(id, rpc)
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, error: { code: -32000, message: 'Access token expired', data: { reason: 'chat-start-failed' } } }))
    await settle()
    expect(sent[1]).toMatchObject({ method: 'conversations.startReport', params: { id } })
    reply(1, { text: 'report' })
    await delivery
    expect(useInitialMessages.getState()[id]).toMatchObject({ phase: 'failed', startReport: true })

    // A refusal before launching leaves no report, so nothing is offered.
    const again = sendInitialMessage(id, rpc)
    expect(useInitialMessages.getState()[id]?.startReport).toBe(false)
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[2]?.id, error: { code: -32000, message: 'busy', data: { reason: 'agent-capacity' } } }))
    await settle()
    reply(3, null)
    await again
    expect(useInitialMessages.getState()[id]).toMatchObject({ phase: 'failed', startReport: false })
  })

  it('asks an older core for no report', async () => {
    const { rpc, sent, fail } = connection()
    keepInitialMessage(id, 'start here', [])
    const delivery = sendInitialMessage(id, rpc)
    fail(0)
    await delivery
    expect(sent.map((frame) => frame.method)).toEqual(['conversations.continue'])
    expect(useInitialMessages.getState()[id]?.startReport).toBeFalsy()
  })

  it('restores reference targets after a reload and delivers them separately from the native prompt', async () => {
    const { rpc, sent, reply } = connection(['deferred-conversation-start', 'chat-references'])
    const references: ChatReference[] = [{ start: 0, end: 6, target: { kind: 'file', path: '/workspace/src/a.ts', relative: 'src/a.ts' } }]
    keepInitialMessage(id, 'a.ts 文件', [], references)
    const restored = restoredInitialMessages(JSON.stringify(useInitialMessages.getState()))
    expect(restored[id]?.references).toEqual(references)
    useInitialMessages.setState(restored, true)
    const delivery = sendInitialMessage(id, rpc)
    reply(0, conversation)
    await settle()
    expect(sent[1]).toMatchObject({ params: { text: 'a.ts 文件', references } })
    reply(1, { ok: true })
    await delivery
  })

  it('shows the message while startup waits and sends its images only after readiness', async () => {
    const { rpc, sent, reply } = connection()
    keepInitialMessage(id, 'look at this', [image])
    const ref = useInitialMessages.getState()[id]?.ref
    const delivery = sendInitialMessage(id, rpc)
    expect(useInitialMessages.getState()[id]).toMatchObject({ text: 'look at this', images: [image], phase: 'starting' })
    expect(sent.map((frame) => frame.method)).toEqual(['conversations.continue'])
    expect(sendInitialMessage(id, rpc)).toBe(delivery)
    expect(sent).toHaveLength(1)
    reply(0, conversation)
    await settle()
    expect(sent[1]).toMatchObject({ method: 'conversations.send', params: { id, text: 'look at this', images: [image.id], ref } })
    expect(useInitialMessages.getState()[id]?.phase).toBe('sending')
    reply(1, { ok: true })
    await delivery
    expect(useInitialMessages.getState()[id]).toBeUndefined()
  })

  it('keeps the text and images when startup fails and reuses the ref on retry', async () => {
    const { rpc, sent, reply, fail } = connection()
    keepInitialMessage(id, '', [image])
    const ref = useInitialMessages.getState()[id]?.ref
    const first = sendInitialMessage(id, rpc)
    fail(0)
    await first
    expect(sent).toHaveLength(1)
    expect(useInitialMessages.getState()[id]).toMatchObject({ phase: 'failed', error: 'startup failed', text: '', images: [image], ref })
    const retry = sendInitialMessage(id, rpc)
    reply(1, conversation)
    await settle()
    expect(sent[2]).toMatchObject({ params: { text: '', images: [image.id], ref } })
    reply(2, { ok: true })
    await retry
    expect(useInitialMessages.getState()[id]).toBeUndefined()
  })

  it('shows the blocking conversation from a branch switch refusal before submitting the first message', async () => {
    const { rpc, sent } = connection(['deferred-workspace'])
    keepInitialMessage(id, 'start here', [image])
    const delivery = sendInitialMessage(id, rpc)
    const detail = '目标分支「main」。会话「Review deployment plan」正在使用项目「magi」，等待计划审批。请回到该会话处理，等它空闲后重试。'
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, error: {
      code: -32000, message: detail, data: { reason: 'branch-switch-busy' }
    } }))
    await delivery
    expect(sent.map((frame) => frame.method)).toEqual(['conversations.continue'])
    expect(useInitialMessages.getState()[id]).toMatchObject({
      phase: 'failed', uncertain: false, error: `切换分支失败：${detail}`, text: 'start here', images: [image]
    })
  })

  it('retains a stable ref if the send reply is lost', async () => {
    const { rpc, sent, reply, fail } = connection()
    keepInitialMessage(id, 'once', [])
    const first = sendInitialMessage(id, rpc)
    reply(0, conversation)
    await settle()
    fail(1)
    await first
    const retry = sendInitialMessage(id, rpc)
    reply(2, conversation)
    await settle()
    expect(sent[3]?.params).toEqual(sent[1]?.params)
    reply(3, { ok: true })
    await retry
  })

  it('recognizes a submitted receipt even if its RPC reply is lost', async () => {
    const { rpc, reply } = connection()
    keepInitialMessage(id, 'once', [])
    const message = useInitialMessages.getState()[id]
    if (!message) throw new Error('missing pending message')
    const first = sendInitialMessage(id, rpc)
    reply(0, conversation)
    await settle()
    const entry = { kind: 'user', id: `u:${message.ref}`, stageId: 'stage', revision: 0, at: 0, text: 'once', images: [] } as const
    acknowledgeInitialMessage(id, [{ ...entry, images: [] }])
    expect(useInitialMessages.getState()[id]?.phase).toBe('sending')
    acknowledgeInitialMessage(id, [{ ...entry, images: [], delivery: 'submitted' }])
    rpc.failAll(new Error('connection closed'))
    await first
    expect(useInitialMessages.getState()[id]).toBeUndefined()
  })

  it('requires reconciliation after a reload during the retry of a known failure', async () => {
    const { rpc, sent, reply, fail } = connection()
    keepInitialMessage(id, 'once', [image])
    const first = sendInitialMessage(id, rpc)
    fail(0)
    await first
    const retry = sendInitialMessage(id, rpc)
    reply(1, conversation)
    await settle()
    expect(sent[2]?.method).toBe('conversations.send')
    const restored = restoredInitialMessages(JSON.stringify(useInitialMessages.getState()))
    reply(2, { ok: true })
    await retry
    expect(restored[id]).toMatchObject({ phase: 'failed', uncertain: true, images: [image] })
  })

  it('does not reuse a prior undelivered receipt for a new attempt after reload', async () => {
    const { rpc, reply } = connection()
    keepInitialMessage(id, 'keep the same ref', [image])
    const message = useInitialMessages.getState()[id]!
    const receipt = { kind: 'user' as const, stageId: 'old', id: `u:${message.ref}`, revision: 0, at: 0, text: message.text, images: [image], delivery: 'undelivered' as const }
    const firstAttempt = crypto.randomUUID()
    useInitialMessages.setState({ [id]: { ...message, attempt: firstAttempt, phase: 'failed', uncertain: true } })
    reconcileInitialSendAttempt(id, message.ref, firstAttempt, 'undelivered')
    expect(useInitialMessages.getState()[id]?.uncertain).toBe(false)
    const retry = sendInitialMessage(id, rpc)
    reply(0, conversation)
    await settle()
    rpc.failAll(new Error('connection closed'))
    await retry
    useInitialMessages.setState(restoredInitialMessages(JSON.stringify(useInitialMessages.getState())), true)
    acknowledgeInitialMessage(id, [receipt])
    expect(useInitialMessages.getState()[id]?.uncertain).toBe(true)
    releaseInitialMessage(id, message.ref)
    expect(useInitialMessages.getState()[id]).toMatchObject({ ref: message.ref, text: message.text, images: [image], released: true })
    acknowledgeInitialMessage(id, [receipt, { ...receipt, stageId: 'new' }])
    const current = useInitialMessages.getState()[id]!
    expect(current.uncertain).toBe(true)
    reconcileInitialSendAttempt(id, current.ref, firstAttempt, 'undelivered')
    expect(useInitialMessages.getState()[id]?.uncertain).toBe(true)
    reconcileInitialSendAttempt(id, current.ref, current.attempt!, 'undelivered')
    expect(useInitialMessages.getState()[id]?.uncertain).toBe(false)
  })

  it('restores interrupted delivery for manual retry, including images', () => {
    keepInitialMessage(id, 'still here', [image])
    const saved = useInitialMessages.getState()
    const restored = restoredInitialMessages(JSON.stringify(saved))
    expect(restored[id]).toMatchObject({ text: 'still here', images: [image], ref: saved[id]?.ref, phase: 'failed' })
    expect(restoredInitialMessages('{')).toEqual({})
    expect(restoredInitialMessages(JSON.stringify({ [id]: { text: 'incomplete' } }))).toEqual({})
  })
})
