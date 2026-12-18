import { describe, expect, it, vi } from 'vitest'
import { createRpcClient, type RpcConnection } from '@antumi/protocol'
import {
  attachTerminalSession,
  COLD_ATTACH_MAX_CHARS,
  createTerminalSessionState,
  trimTruncatedSnapshot,
  WRITE_CHUNK_CHARS
} from './terminal-session'

function createFakeRpc() {
  const sent: Array<{ id: number; method: string; params: Record<string, unknown> }> = []
  const client = createRpcClient((frame) => sent.push(JSON.parse(frame)))
  const rpc: RpcConnection = { ...client, features: [], close: () => {}, closed: new Promise(() => {}) }
  const reply = (id: number, result: unknown) => {
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result }))
  }
  const notify = (method: string, params: unknown) => {
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', method, params }))
  }
  return { rpc, sent, reply, notify }
}

function createManualScheduler() {
  let nextId = 1
  const pending = new Map<number, () => void>()
  return {
    scheduler: {
      schedule: (callback: () => void) => {
        const id = nextId++
        pending.set(id, callback)
        return id
      },
      cancel: (id: number) => {
        pending.delete(id)
      }
    },
    flushAll: () => {
      const callbacks = [...pending.values()]
      pending.clear()
      callbacks.forEach((callback) => callback())
    }
  }
}

describe('trimTruncatedSnapshot', () => {
  it('bounds oversized cold snapshots and aligns past partial leading lines', () => {
    const raw = 'old-prefix\nline-1\nline-2\n'
    expect(trimTruncatedSnapshot(raw, 0, 14)).toEqual({ offset: 18, data: 'line-2\n' })
    expect(trimTruncatedSnapshot('line-1\nline-2\n', 0, 100)).toEqual({ offset: 0, data: 'line-1\nline-2\n' })
    expect(trimTruncatedSnapshot('fragment\nfull-line\n', 500, 100)).toEqual({ offset: 509, data: 'full-line\n' })
  })
})

function fakeParser() {
  const disposable = { dispose: () => {} }
  return {
    registerCsiHandler: () => disposable,
    registerDcsHandler: () => disposable,
    registerEscHandler: () => disposable,
    registerOscHandler: () => disposable
  }
}

describe('attachTerminalSession', () => {
  it('chunks large cold snapshots, resumes incrementally from cursor, and resets on buffer gaps', async () => {
    const { rpc, sent, reply, notify } = createFakeRpc()
    const writes: string[] = []
    const reset = vi.fn()
    const sendSize = vi.fn()
    const term = {
      parser: fakeParser(),
      write: (data: string, cb?: () => void) => {
        if (data.length > 0) writes.push(data)
        cb?.()
      },
      reset
    }
    const state = createTerminalSessionState()
    const { scheduler, flushAll } = createManualScheduler()

    // 1. Cold attach requests maxChars and chunks payloads larger than WRITE_CHUNK_CHARS.
    const stop1 = attachTerminalSession({ rpc, term, sessionId: 's1', sendSize, state, scheduler })
    expect(sent[0]).toMatchObject({ method: 'sessions.attach', params: { sessionId: 's1', maxChars: COLD_ATTACH_MAX_CHARS } })
    const big = `${'a'.repeat(WRITE_CHUNK_CHARS)}${'b'.repeat(WRITE_CHUNK_CHARS)}tail`
    reply(sent[0]!.id, { buffer: big, bufferStart: 0, endOffset: big.length, exited: false })
    await Promise.resolve()
    await Promise.resolve()
    expect(writes).toEqual(['a'.repeat(WRITE_CHUNK_CHARS), 'b'.repeat(WRITE_CHUNK_CHARS), 'tail'])
    expect(state.cursor).toBe(big.length)
    expect(sendSize).toHaveBeenCalledTimes(1)

    // 2. Live data writes first chunk immediately and coalesces bursts until the next frame.
    writes.length = 0
    notify('sessions.data', { sessionId: 's1', offset: big.length, data: '1' })
    notify('sessions.data', { sessionId: 's1', offset: big.length + 1, data: '2' })
    notify('sessions.data', { sessionId: 's1', offset: big.length + 2, data: '3' })
    expect(writes).toEqual(['1'])
    flushAll()
    expect(writes).toEqual(['1', '23'])

    // Pending coalesced chunks are flushed into term before detach so cursor and buffer never drift.
    writes.length = 0
    notify('sessions.data', { sessionId: 's1', offset: big.length + 3, data: '4' })
    notify('sessions.data', { sessionId: 's1', offset: big.length + 4, data: '5' })
    stop1()
    expect(writes).toEqual(['4', '5'])
    expect(state.cursor).toBe(big.length + 5)

    // 3. Warm resume passes fromOffset and appends only the unseen delta without resetting.
    writes.length = 0
    const stop2 = attachTerminalSession({ rpc, term, sessionId: 's1', sendSize, state, scheduler })
    const attach2 = sent.findLast((item) => item.method === 'sessions.attach')!
    expect(attach2.params).toEqual({ sessionId: 's1', fromOffset: big.length + 5, maxChars: COLD_ATTACH_MAX_CHARS })
    reply(attach2.id, { buffer: 'delta', bufferStart: big.length + 5, endOffset: big.length + 10, exited: false })
    await Promise.resolve()
    await Promise.resolve()
    expect(reset).not.toHaveBeenCalled()
    expect(writes).toEqual(['delta'])
    expect(state.cursor).toBe(big.length + 10)
    stop2()

    // 4. Re-attaching after a buffer gap resets the terminal and writes the aligned fresh tail.
    writes.length = 0
    const stop3 = attachTerminalSession({ rpc, term, sessionId: 's1', sendSize, state, scheduler })
    const attach3 = sent.findLast((item) => item.method === 'sessions.attach')!
    reply(attach3.id, { buffer: 'partial\nfresh-line\n', bufferStart: big.length + 500_000, endOffset: big.length + 500_019, exited: false })
    await Promise.resolve()
    await Promise.resolve()
    expect(reset).toHaveBeenCalledTimes(1)
    expect(writes).toEqual(['fresh-line\n'])
    expect(state.cursor).toBe(big.length + 500_019)
    stop3()
  })

  it('does not repeat exit banners when an already-exited pooled terminal is re-attached', async () => {
    const { rpc, sent, reply } = createFakeRpc()
    const writes: string[] = []
    const term = {
      parser: fakeParser(),
      write: (data: string, cb?: () => void) => {
        if (data.length > 0) writes.push(data)
        cb?.()
      },
      reset: vi.fn()
    }
    const state = createTerminalSessionState()

    const stop1 = attachTerminalSession({ rpc, term, sessionId: 's2', sendSize: vi.fn(), state })
    reply(sent[0]!.id, { buffer: 'done\n', bufferStart: 0, endOffset: 5, exited: true })
    await Promise.resolve()
    await Promise.resolve()
    expect(writes).toHaveLength(2)
    stop1()

    writes.length = 0
    const stop2 = attachTerminalSession({ rpc, term, sessionId: 's2', sendSize: vi.fn(), state })
    const attach2 = sent.findLast((item) => item.method === 'sessions.attach')!
    reply(attach2.id, { buffer: '', bufferStart: 5, endOffset: 5, exited: true })
    await Promise.resolve()
    await Promise.resolve()
    expect(writes).toEqual([])
    stop2()
  })
})
