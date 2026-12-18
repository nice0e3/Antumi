import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRpcClient, RpcRequest, type RpcConnection } from '@antumi/protocol'
import { useCore } from './core-store'
import { briefError, performStart, startReportText, useStartReportOffer } from './start-report'

const id = '11111111-1111-4111-8111-111111111111'
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

function connect(features: RpcConnection['features'] = ['chat-start-report']) {
  const requests: ReturnType<typeof RpcRequest.parse>[] = []
  const client = createRpcClient((frame) => requests.push(RpcRequest.parse(JSON.parse(frame))))
  const rpc: RpcConnection = { ...client, features, close() {}, closed: Promise.resolve() }
  const reply = (result: unknown) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: requests.at(-1)?.id, result }))
  const refuse = (reason: string, message: string) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: requests.at(-1)?.id, error: { code: -32000, message, data: { reason } } }))
  useCore.setState({ rpc, error: null })
  return { rpc, requests, reply, refuse }
}

beforeEach(() => {
  vi.stubGlobal('window', {})
  useCore.setState(useCore.getInitialState(), true)
  useStartReportOffer.setState(null, true)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('a failed start\'s report', () => {
  it('is offered with the error shown when core holds one', async () => {
    const { requests, reply, refuse } = connect()
    const starting = performStart(() => id, (rpc) => rpc.call('conversations.continue', { id }))
    await settle()
    refuse('chat-start-timeout', 'the agent did not start in time')
    expect(await starting).toBeNull()
    await settle()
    expect(requests.at(-1)).toMatchObject({ method: 'conversations.startReport', params: { id } })
    reply({ text: 'report' })
    await settle()
    const error = useCore.getState().error ?? ''
    expect(useStartReportOffer.getState()).toEqual({ conversationId: id, error })
  })

  it('is not offered when core holds none, nor asked of an older core', async () => {
    const { requests, reply, refuse } = connect()
    const starting = performStart(() => id, (rpc) => rpc.call('conversations.continue', { id }))
    await settle()
    refuse('agent-capacity', 'full')
    await starting
    await settle()
    reply(null)
    await settle()
    expect(useStartReportOffer.getState()).toBeNull()

    const older = connect([])
    const again = performStart(() => id, (rpc) => rpc.call('conversations.continue', { id }))
    await settle()
    older.refuse('chat-start-failed', 'exited')
    await again
    await settle()
    expect(older.requests.map((request) => request.method)).toEqual(['conversations.continue'])
    expect(requests).toHaveLength(2)
  })

  it('copies core\'s report under the desktop\'s version, or the error shown alone', async () => {
    const { reply } = connect()
    const text = startReportText(id, '首条消息未发送：Agent 太久没有完成启动')
    await settle()
    reply({ text: 'Antumi chat start report\nReason: chat-start-timeout\n' })
    const copied = await text
    expect(copied).toMatch(/^Desktop: .* · Language: /)
    expect(copied).toContain('Reason: chat-start-timeout')
    // The report holds the error already.
    expect(copied).not.toContain('首条消息未发送')

    connect([])
    const alone = await startReportText(id, 'Agent 启动失败')
    expect(alone).toMatch(/^Antumi: /)
    expect(alone).toContain('Agent 启动失败')
    expect(alone).not.toContain('chat start report')
  })
})

describe('briefError', () => {
  it('keeps a long error\'s summary and its last line', () => {
    const shown = 'Agent 没能以聊天界面启动：        method="POST", url=token_uri\n  File "requests.py", line 280\n    raise new_exc\ngoogle.auth.exceptions.TransportError: Read timed out.\n'
    expect(briefError(shown)).toBe('Agent 没能以聊天界面启动：google.auth.exceptions.TransportError: Read timed out.')
  })

  it('leaves an error of one line as it is', () => {
    expect(briefError('Agent 太久没有完成启动')).toBe('Agent 太久没有完成启动')
  })
})
