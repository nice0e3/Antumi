import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRpcClient, type Conversation, type RpcConnection } from '@antumi/protocol'
import { useCore } from './core-store'
import { forceInterruptedTurn, interruptFromComposer, interruptFeedback } from './composer-interrupt'

const id = '11111111-1111-4111-8111-111111111111'
const running: Conversation = {
  id, agent: 'codex', title: 'Example', titleLocked: false, projectPaths: [], workspacePath: '/project',
  managedWorkspace: false, createdAt: 0, updatedAt: 0, sessionId: 'session',
  chat: { turn: 'running', interruptTurnKey: 'one' }
}
const idle = { ...running, chat: { turn: 'idle' as const } }
const next = { ...running, chat: { turn: 'running' as const, interruptTurnKey: 'two' } }
const install = (c: Conversation) => useCore.setState({ conversations: { [id]: c } })
let sent: { id: number; method: string; params: unknown }[]
let rpc: RpcConnection
function answer(n: number, result: unknown) { rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[n]!.id, result })) }
function fail(n: number, message: string) { rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[n]!.id, error: { code: -32000, message } })) }

beforeEach(() => {
  vi.useFakeTimers()
  sent = []
  rpc = { ...createRpcClient(raw => sent.push(JSON.parse(raw))), close() {}, closed: new Promise(() => {}), features: ['chat-interrupt-recovery'] }
  useCore.setState({ rpc, conversations: { [id]: running }, error: null })
})
afterEach(() => { useCore.setState({ rpc: null, conversations: {} }); vi.useRealTimers() })

describe('composer interrupt recovery', () => {
  it('waits for authoritative completion, not the write receipt, without resending even after the timeout', async () => {
    const request = interruptFromComposer(running)
    void interruptFromComposer(running)
    expect(interruptFeedback(running)?.phase).toBe('waiting')
    answer(0, { ok: true }); await request
    vi.advanceTimersByTime(4999)
    expect(interruptFeedback(running)?.phase).toBe('waiting')
    await forceInterruptedTurn(running)
    vi.advanceTimersByTime(1)
    expect(interruptFeedback(running)?.phase).toBe('offered')
    await interruptFromComposer(running) // Esc can never select force stop
    expect(sent.map(x => x.method)).toEqual(['conversations.interrupt'])
    expect(sent[0]!.params).toEqual({ id, sessionId: 'session', interruptTurnKey: 'one' })
    install(idle)
    expect(interruptFeedback(running)).toBeNull()
  })

  it('only escalates on explicit selection, even when the ordinary interrupt RPC is still pending', async () => {
    const request = interruptFromComposer(running)
    vi.advanceTimersByTime(5000)
    const stop = forceInterruptedTurn(running)
    void forceInterruptedTurn(running)
    expect(interruptFeedback(running)?.phase).toBe('stopping')
    expect(sent.map(x => x.method)).toEqual(['conversations.interrupt', 'conversations.stopInterruptedTurn'])
    expect(sent[1]!.params).toEqual(sent[0]!.params)
    fail(0, 'late write error'); await request
    expect(interruptFeedback(running)?.phase).toBe('stopping')
    fail(1, 'daemon did not confirm exit'); await stop
    expect(interruptFeedback(running)).toMatchObject({ phase: 'offered', error: '强制停止失败：daemon did not confirm exit' })
    expect(useCore.getState().conversations[id]?.chat?.turn).toBe('running')
    const retry = forceInterruptedTurn(running)
    install(idle); answer(2, idle); await retry
    expect(interruptFeedback(running)).toBeNull()
  })

  it.each([idle, next, { ...running, sessionId: 'replacement' }])('disarms stale timers, clicks and replies when the target changes', async replacement => {
    const request = interruptFromComposer(running)
    install(replacement)
    vi.advanceTimersByTime(6000)
    await forceInterruptedTurn(running)
    await interruptFromComposer(running)
    fail(0, 'obsolete'); await request
    expect(interruptFeedback(running)).toBeNull()
    expect(sent).toHaveLength(1)
    expect(useCore.getState().error).not.toBe('obsolete')
  })

  it('disarms after reconnect and never offers an unguarded process stop on an older core', async () => {
    const request = interruptFromComposer(running)
    useCore.setState({ rpc: {...rpc, features: []} })
    answer(0, {ok:true}); await request
    const plain = interruptFromComposer(running)
    answer(1, {ok:true}); await plain
    vi.advanceTimersByTime(6000)
    await forceInterruptedTurn(running)
    expect(interruptFeedback(running)).toBeNull()
    expect(sent[1]?.params).toEqual({id})
    expect(sent).toHaveLength(2)
  })

  it.each([
    { ...running, starting: true },
    { ...running, chat: { turn: 'running' as const } }
  ])('keeps startup cancellation and agents without a turn key on the existing interrupt path', async conversation => {
    install(conversation)
    const request = interruptFromComposer(conversation)
    answer(0, { ok: true }); await request
    vi.advanceTimersByTime(6000)
    expect(interruptFeedback(conversation)).toBeNull()
    expect(sent.map(({ method, params }) => [method, params])).toEqual([['conversations.interrupt', { id }]])
  })

  it('shows an interrupt rejection without losing recovery if the same unresponsive turn continues', async () => {
    const first = interruptFromComposer(running)
    fail(0, 'turn not acknowledged'); await first
    expect(interruptFeedback(running)).toMatchObject({ phase: 'waiting', error: '中断请求失败：turn not acknowledged' })
    await forceInterruptedTurn(running)
    expect(sent).toHaveLength(1)
    vi.advanceTimersByTime(5000)
    expect(interruptFeedback(running)).toMatchObject({ phase: 'offered', error: '中断请求失败：turn not acknowledged' })
    const stop = forceInterruptedTurn(running)
    expect(sent[1]?.method).toBe('conversations.stopInterruptedTurn')
    install(idle)
    answer(1, idle); await stop
  })

  it('retains the force-stop error and retry if a superseded interrupt also rejects', async () => {
    const first = interruptFromComposer(running)
    vi.advanceTimersByTime(5000)
    const stop = forceInterruptedTurn(running)
    fail(1, 'still running'); await stop
    fail(0, 'stale interrupt'); await first
    expect(interruptFeedback(running)).toMatchObject({ phase: 'offered', error: '强制停止失败：still running' })
  })

  it.each(['idle', 'next-turn', 'other-process', 'other-connection'])('reports a rejected process stop only while its process is still the same: %s', async change => {
    const first = interruptFromComposer(running)
    answer(0, { ok: true }); await first
    vi.advanceTimersByTime(5000)
    const stop = forceInterruptedTurn(running)
    if (change === 'other-connection') useCore.setState({ rpc: { ...rpc } })
    else install(change === 'other-process' ? { ...running, sessionId: 'replacement' } : change === 'idle' ? idle : next)
    fail(1, 'daemon refused'); await stop
    expect(interruptFeedback(running)).toBeNull()
    expect(interruptFeedback(next)).toBeNull()
    const sameProcess = change === 'idle' || change === 'next-turn'
    expect(useCore.getState().error).toBe(sameProcess ? '强制停止失败：daemon refused' : null)
  })
})
