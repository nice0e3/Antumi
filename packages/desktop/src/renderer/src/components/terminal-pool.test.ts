import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRpcClient, type RpcConnection } from '@antumi/protocol'

const mocks = vi.hoisted(() => ({
  instances: [] as Array<{
    sessionId: string | null
    cols: number
    rows: number
    viewportY: number
    baseY: number
    fitCalls: number
    scrollToBottomCalls: number
    scrollToLineCalls: number[]
    refreshCalls: number
    disposed: boolean
    webglActive: boolean
    webglDisposes: number
  }>,
  webglAttachCount: 0
}))

vi.mock('./terminal-surface', () => ({
  createTerminalInstance: (sessionId: string | null) => {
    const state = {
      sessionId,
      cols: 80,
      rows: 24,
      viewportY: 0,
      baseY: 50,
      fitCalls: 0,
      scrollToBottomCalls: 0,
      scrollToLineCalls: [] as number[],
      refreshCalls: 0,
      disposed: false,
      webglActive: false,
      webglDisposes: 0
    }
    mocks.instances.push(state)
    const term = {
      get cols() { return state.cols },
      get rows() { return state.rows },
      buffer: { active: { get viewportY() { return state.viewportY }, get baseY() { return state.baseY } } },
      open: (host: { __state?: typeof state }) => { host.__state = state },
      scrollToBottom: () => { state.scrollToBottomCalls++; state.viewportY = state.baseY },
      scrollToLine: (line: number) => { state.scrollToLineCalls.push(line); state.viewportY = line },
      refresh: () => { state.refreshCalls++ },
      dispose: () => { state.disposed = true }
    }
    const fit = {
      fit: () => { state.fitCalls++ }
    }
    return { term, fit }
  },
  attachWebglRenderer: (term: { open: unknown }) => {
    mocks.webglAttachCount++
    const state = mocks.instances.find((item) => !item.disposed && !item.webglActive) ?? mocks.instances.at(-1)!
    state.webglActive = true
    void term
    return {
      active: () => state.webglActive,
      dispose: () => {
        if (!state.webglActive) return
        state.webglActive = false
        state.webglDisposes++
      }
    }
  },
  followTerminalAppearance: () => () => {},
  registerShownTerminal: () => {},
  unregisterShownTerminal: () => {}
}))

import { useCore } from '../core-store'
import { acquirePooledTerminal, disposeAllPooledTerminals, pooledTerminalCount } from './terminal-pool'

type FakeElement = {
  className: string
  clientWidth: number
  clientHeight: number
  children: FakeElement[]
  parent: FakeElement | null
  replaceChildren: (...nodes: (Node | string)[]) => void
  remove: () => void
}

const fakeElements = new WeakSet<object>()
function isFakeElement(node: unknown): node is FakeElement {
  return typeof node === 'object' && node !== null && fakeElements.has(node)
}

function makeElement(width = 600, height = 400): FakeElement {
  const el: FakeElement = {
    className: '',
    clientWidth: width,
    clientHeight: height,
    children: [],
    parent: null,
    replaceChildren: (...nodes) => {
      el.children.forEach((child) => { child.parent = null })
      const children: FakeElement[] = []
      for (const node of nodes) {
        if (isFakeElement(node)) {
          node.parent = el
          node.clientWidth = el.clientWidth
          node.clientHeight = el.clientHeight
          children.push(node)
        }
      }
      el.children = children
    },
    remove: () => {
      if (!el.parent) return
      el.parent.children = el.parent.children.filter((child) => child !== el)
      el.parent = null
    }
  }
  fakeElements.add(el)
  return el
}

function fakeRpc() {
  const sent: Array<{ id: number; method: string; params: Record<string, unknown> }> = []
  const client = createRpcClient((frame) => sent.push(JSON.parse(frame)))
  const rpc: RpcConnection = { ...client, features: [], close: () => {}, closed: new Promise(() => {}) }
  return { rpc, sent }
}

describe('terminal-pool', () => {
  beforeEach(() => {
    mocks.instances.length = 0
    mocks.webglAttachCount = 0
    useCore.setState(useCore.getInitialState(), true)
    vi.stubGlobal('document', { createElement: () => makeElement(0, 0) })
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => Number(setTimeout(cb, 0)))
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  })

  afterEach(() => {
    disposeAllPooledTerminals()
    vi.unstubAllGlobals()
  })

  it('reuses warm terminals across release and re-acquire, preserving scroll and skipping redundant fit', () => {
    const { rpc } = fakeRpc()
    const slot1 = makeElement(600, 400)
    const first = acquirePooledTerminal(rpc, 'sess-1', slot1)
    expect(first.reused).toBe(false)
    expect(mocks.instances).toHaveLength(1)
    expect(mocks.instances[0]!.fitCalls).toBe(1)

    // User scrolled up to line 12 before hiding the panel.
    mocks.instances[0]!.viewportY = 12
    first.sessionState.cursor = 4096
    first.release()
    expect(mocks.instances[0]!.disposed).toBe(false)
    expect(pooledTerminalCount()).toBe(1)

    // Reopening into the same dimensions reuses the exact instance, restores line 12, and skips fit.
    const slot2 = makeElement(600, 400)
    const second = acquirePooledTerminal(rpc, 'sess-1', slot2)
    expect(second.reused).toBe(true)
    expect(second.sessionState.cursor).toBe(4096)
    expect(mocks.instances).toHaveLength(1)
    expect(mocks.instances[0]!.fitCalls).toBe(1)
    expect(mocks.instances[0]!.scrollToLineCalls).toEqual([12])
    expect(mocks.instances[0]!.refreshCalls).toBe(1)
    second.release()
  })

  it('disposes evicted terminals immediately when inactive and defers disposal until release when active', () => {
    const { rpc } = fakeRpc()
    const t1 = { id: '00000001-0000-4000-8000-000000000001', sessionId: 'sess-1', cwd: '/a', title: 'a', createdAt: 0 }
    const t2 = { id: '00000001-0000-4000-8000-000000000002', sessionId: 'sess-2', cwd: '/b', title: 'b', createdAt: 1 }
    useCore.setState({ rpc, terminals: [t1, t2] })

    const a1 = acquirePooledTerminal(rpc, 'sess-1', makeElement())
    a1.release()
    const a2 = acquirePooledTerminal(rpc, 'sess-2', makeElement())
    expect(pooledTerminalCount()).toBe(2)

    // Closing both terminals drops the inactive one immediately and disposes the active one on release.
    useCore.setState({ terminals: [] })
    expect(mocks.instances[0]!.disposed).toBe(true)
    expect(mocks.instances[1]!.disposed).toBe(false)
    a2.release()
    expect(mocks.instances[1]!.disposed).toBe(true)
    expect(pooledTerminalCount()).toBe(0)
  })

  it('caps active WebGL contexts on inactive tabs and clears pool on RPC reconnect', () => {
    const { rpc: rpc1 } = fakeRpc()
    for (let i = 0; i < 6; i++) {
      const acquired = acquirePooledTerminal(rpc1, `sess-${i}`, makeElement())
      acquired.release()
    }
    const activeWebgl = mocks.instances.filter((item) => item.webglActive).length
    expect(activeWebgl).toBeLessThanOrEqual(4)
    expect(pooledTerminalCount()).toBe(6)

    const { rpc: rpc2 } = fakeRpc()
    useCore.setState({ rpc: rpc2 })
    expect(pooledTerminalCount()).toBe(0)
    expect(mocks.instances.every((item) => item.disposed)).toBe(true)
  })

  it('keeps the terminal on screen through an RPC reconnect until it is released', () => {
    const { rpc: rpc1 } = fakeRpc()
    useCore.setState({ rpc: rpc1 })
    const shown = acquirePooledTerminal(rpc1, 'sess-1', makeElement())

    const { rpc: rpc2 } = fakeRpc()
    useCore.setState({ rpc: rpc2 })
    expect(mocks.instances[0]!.disposed).toBe(false)
    shown.release()
    expect(mocks.instances[0]!.disposed).toBe(true)

    const again = acquirePooledTerminal(rpc2, 'sess-1', makeElement())
    expect(again.reused).toBe(false)
    again.release()
  })
})
