import { afterEach, describe, expect, it, vi } from 'vitest'
import { initialAgentCliStatus } from './agent-cli'
import { RpcError, connectRpc, createRpcClient } from './client'
import { PROTOCOL_VERSION, rpcSchemas } from './rpc'

describe('createRpcClient', () => {
  it('resolves results and rejects errors by request id', async () => {
    const sent: string[] = []
    const client = createRpcClient((frame) => sent.push(frame))

    const ok = client.call('tasks.delete', { id: 'a' })
    const failed = client.call('tasks.get', { id: 'b' })
    const [first, second] = sent.map((frame) => JSON.parse(frame))

    client.receive(
      JSON.stringify({
        jsonrpc: '2.0',
        id: second.id,
        error: { code: -32000, message: 'nope', data: { reason: 'task-not-found' } }
      })
    )
    client.receive(JSON.stringify({ jsonrpc: '2.0', id: first.id, result: { ok: true } }))

    await expect(ok).resolves.toEqual({ ok: true })
    await expect(failed).rejects.toMatchObject({ reason: 'task-not-found' })
    await expect(failed).rejects.toBeInstanceOf(RpcError)
  })

  it('keeps what a refusal says beyond its reason', async () => {
    const sent: string[] = []
    const client = createRpcClient((frame) => sent.push(frame))
    const failed = client.call('tasks.get', { id: 'b' })
    client.receive(JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(sent[0] ?? '{}').id, error: { code: -32000, message: 'nope', data: { reason: 'plugin-access-widened', payload: { version: '1.1.0' } } } }))
    await expect(failed).rejects.toMatchObject({ reason: 'plugin-access-widened', payload: { version: '1.1.0' } })
  })

  it('ignores notifications it does not know about', () => {
    const client = createRpcClient(() => {})
    const seen: string[] = []
    client.on('tasks.deleted', ({ id }) => seen.push(id))

    client.receive(JSON.stringify({ jsonrpc: '2.0', method: 'future.thing', params: {} }))
    client.receive(JSON.stringify({ jsonrpc: '2.0', method: 'tasks.deleted', params: { id: 'x' } }))

    expect(seen).toEqual(['x'])
  })

  it('loads known agents from a newer core in both environment results and notifications', async () => {
    const sent: string[] = []
    const client = createRpcClient((frame) => sent.push(frame))
    const check = { tool: 'codex', status: 'ok', version: '1.0.0', path: '/bin/codex', signedIn: true }
    const environment = {
      checks: [check, { ...check, tool: 'future-agent' }],
      cliInstallations: [{ agent: 'future-agent', command: 'install future', shell: 'bash' }],
      searchPath: [], checkedAt: 0
    }
    const result = client.call('system.environment', {})
    const request = JSON.parse(sent[0]!)
    client.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: environment }))
    const expected = { ...environment, checks: [check], cliInstallations: [] }
    await expect(result).resolves.toEqual(expected)
    const seen: unknown[] = []
    client.on('system.environmentChanged', ({ environment }) => seen.push(environment))
    client.receive(JSON.stringify({ jsonrpc: '2.0', method: 'system.environmentChanged', params: { environment } }))
    expect(seen).toEqual([expected])
  })

  it('keeps known CLI statuses in order when a newer core reports more agents', () => {
    const codex = initialAgentCliStatus('codex')
    const claude = initialAgentCliStatus('claude')
    const future = { ...codex, agent: 'future-agent' }
    const result = rpcSchemas['system.agentCliStatus'].result
    expect(result.parse([codex, future, claude])).toEqual([codex, claude])
    expect(result.parse([future])).toEqual([])
  })

  it('ignores CLI changes for unknown agents and delivers known ones', () => {
    const client = createRpcClient(() => {})
    const seen: unknown[] = []
    client.on('system.agentCliChanged', ({ status }) => seen.push(status))
    const change = (status: unknown) => client.receive(JSON.stringify({ jsonrpc: '2.0', method: 'system.agentCliChanged', params: { status } }))
    const codex = initialAgentCliStatus('codex')
    change({ ...codex, agent: 'future-agent' })
    change(codex)
    expect(seen).toEqual([codex])
    expect(() => change({ ...codex, phase: 'invalid' })).toThrow()
  })

  it('rejects malformed CLI statuses for known or missing agent kinds', () => {
    const result = rpcSchemas['system.agentCliStatus'].result
    const codex = initialAgentCliStatus('codex')
    for (const invalid of [{ ...codex, phase: 'invalid' }, { ...codex, agent: 7 }, {}]) {
      expect(result.safeParse([codex, invalid]).success).toBe(false)
    }
  })
})

// Just enough of a WebSocket for connectRpc: frames sent are kept, the test plays the core.
class FakeSocket {
  static opened: FakeSocket[] = []
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  readonly sent: string[] = []
  readonly close = vi.fn()
  constructor() { FakeSocket.opened.push(this) }
  send(frame: string): void { this.sent.push(frame) }
}

describe('connectRpc', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
    FakeSocket.opened = []
  })

  it.each([false, true])('closes a silent connection within the deadline (opened: %s)', async (opened) => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', FakeSocket)
    const connecting = connectRpc('ws://127.0.0.1:1/')
    const socket = FakeSocket.opened[0]!
    if (opened) socket.onopen?.()
    const failure = expect(connecting).rejects.toThrow(opened ? 'system.hello timed out' : 'Antumi core connection timed out')
    await vi.advanceTimersByTimeAsync(15_000)
    await failure
    expect(socket.close).toHaveBeenCalledOnce()
  })

  // A client that connected to a core an update then replaced went on calling over the closed
  // socket during its start-up, and waited on an answer that could never come.
  it('fails calls made after the connection closed instead of waiting for ever', async () => {
    vi.stubGlobal('WebSocket', FakeSocket)
    const connecting = connectRpc('ws://127.0.0.1:1/')
    const socket = FakeSocket.opened[0]!
    socket.onopen?.()
    const hello = JSON.parse(socket.sent[0]!)
    socket.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', id: hello.id, result: { protocolVersion: PROTOCOL_VERSION, serverVersion: 'test' } }) })
    const rpc = await connecting

    const inFlight = rpc.call('tasks.list', {})
    socket.onclose?.()
    await expect(inFlight).rejects.toThrow('connection closed')
    await expect(rpc.call('tasks.list', {})).rejects.toThrow('connection closed')
    expect(socket.sent).toHaveLength(2)
  })
})
