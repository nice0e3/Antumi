import type { RpcConnection } from '@antumi/protocol'
import type { FitAddon } from '@xterm/addon-fit'
import type { Terminal } from '@xterm/xterm'
import { useCore } from '../core-store'
import { createTerminalSessionState, type TerminalSessionState } from './terminal-session'
import {
  attachWebglRenderer,
  createTerminalInstance,
  followTerminalAppearance,
  registerShownTerminal,
  unregisterShownTerminal,
  type WebglHandle
} from './terminal-surface'

// Keeps recently used terminals warm across panel hides and tab switches so reopening is instant.
const MAX_POOLED_TERMINALS = 12
// Chromium caps WebGL contexts per page (~8-16); keep GPU contexts only on the hottest tabs and
// drop back to DOM on older inactive tabs until they become visible again.
const MAX_WEBGL_CONTEXTS = 4
const RESIZE_DEBOUNCE_MS = 48

type SavedScroll = {
  viewportY: number
  atBottom: boolean
}

export type PooledTerminal = {
  readonly sessionId: string
  readonly rpc: RpcConnection
  readonly host: HTMLDivElement
  readonly term: Terminal
  readonly fit: FitAddon
  readonly sessionState: TerminalSessionState
  webgl: WebglHandle
  stopAppearance: () => void
  onActiveLayoutChange: (() => void) | null
  active: boolean
  evicted: boolean
  lastUsedSeq: number
  lastWidth: number
  lastHeight: number
  lastSentCols: number
  lastSentRows: number
  needsRefit: boolean
  savedScroll: SavedScroll
}

export type AcquiredTerminal = {
  readonly host: HTMLDivElement
  readonly term: Terminal
  readonly sessionState: TerminalSessionState
  readonly reused: boolean
  sendSize(force?: boolean): void
  release(): void
}

const pool = new Map<string, PooledTerminal>()
let poolRpc: RpcConnection | null = null
let useSeq = 0
let stopStoreWatcher: (() => void) | null = null

function disposeEntry(entry: PooledTerminal): void {
  if (pool.get(entry.sessionId) === entry) pool.delete(entry.sessionId)
  entry.onActiveLayoutChange = null
  entry.stopAppearance()
  entry.webgl.dispose()
  unregisterShownTerminal(entry.sessionId, entry.term)
  entry.host.remove()
  entry.term.dispose()
}

function inactiveByOldest(): PooledTerminal[] {
  return [...pool.values()]
    .filter((entry) => !entry.active)
    .sort((a, b) => a.lastUsedSeq - b.lastUsedSeq)
}

function trimWebglContexts(): void {
  let activeContexts = 0
  for (const entry of pool.values()) {
    if (entry.webgl.active()) activeContexts++
  }
  if (activeContexts <= MAX_WEBGL_CONTEXTS) return
  for (const entry of inactiveByOldest()) {
    if (activeContexts <= MAX_WEBGL_CONTEXTS) break
    if (entry.webgl.active()) {
      entry.webgl.dispose()
      activeContexts--
    }
  }
}

function trimPoolSize(): void {
  if (pool.size <= MAX_POOLED_TERMINALS) return
  for (const entry of inactiveByOldest()) {
    if (pool.size <= MAX_POOLED_TERMINALS) break
    disposeEntry(entry)
  }
}

function ensureStoreWatcher(): void {
  if (stopStoreWatcher) return
  stopStoreWatcher = useCore.subscribe((next, previous) => {
    if (next.rpc !== previous.rpc && next.rpc !== poolRpc) {
      retireAll()
      poolRpc = next.rpc
      return
    }
    if (next.terminals !== previous.terminals && pool.size > 0) {
      const live = new Set(next.terminals.map((terminal) => terminal.sessionId))
      for (const entry of [...pool.values()]) {
        if (live.has(entry.sessionId)) continue
        if (entry.active) entry.evicted = true
        else disposeEntry(entry)
      }
    }
  })
}

// A terminal still on screen goes when it is released: disposing it now would leave its
// SessionTerminal cleaning up a dead xterm.
function retireAll(): void {
  for (const entry of [...pool.values()]) {
    if (entry.active) entry.evicted = true
    else disposeEntry(entry)
  }
}

export function disposeAllPooledTerminals(): void {
  for (const entry of [...pool.values()]) {
    disposeEntry(entry)
  }
  poolRpc = null
}

export function pooledTerminalCount(): number {
  return pool.size
}

export function acquirePooledTerminal(rpc: RpcConnection, sessionId: string, slot: Pick<HTMLElement, 'replaceChildren'>): AcquiredTerminal {
  ensureStoreWatcher()
  if (poolRpc !== rpc) {
    retireAll()
    poolRpc = rpc
  }

  const existing = pool.get(sessionId)
  const reused = existing !== undefined && existing.rpc === rpc
  let current: PooledTerminal

  if (existing && existing.rpc === rpc) {
    current = existing
    current.evicted = false
    current.active = true
    current.lastUsedSeq = ++useSeq
    slot.replaceChildren(current.host)
    if (!current.webgl.active()) {
      current.webgl = attachWebglRenderer(current.term)
      trimWebglContexts()
    }
  } else {
    if (existing) disposeEntry(existing)
    const host = document.createElement('div')
    host.className = 'terminal'
    slot.replaceChildren(host)
    const { term, fit } = createTerminalInstance(sessionId)
    term.open(host)
    const webgl = attachWebglRenderer(term)
    const created: PooledTerminal = {
      sessionId,
      rpc,
      host,
      term,
      fit,
      sessionState: createTerminalSessionState(),
      webgl,
      stopAppearance: () => {},
      onActiveLayoutChange: null,
      active: true,
      evicted: false,
      lastUsedSeq: ++useSeq,
      lastWidth: 0,
      lastHeight: 0,
      lastSentCols: 0,
      lastSentRows: 0,
      needsRefit: true,
      savedScroll: { viewportY: 0, atBottom: true }
    }
    created.stopAppearance = followTerminalAppearance({
      term,
      onRendererChange: () => {
        created.webgl.dispose()
        if (created.active) {
          created.webgl = attachWebglRenderer(term)
          trimWebglContexts()
        }
      },
      onLayoutChange: () => {
        created.needsRefit = true
        created.onActiveLayoutChange?.()
      }
    })
    pool.set(sessionId, created)
    current = created
    trimWebglContexts()
    trimPoolSize()
  }

  registerShownTerminal(sessionId, current.term)

  const sendSize = (force = false) => {
    const { cols, rows } = current.term
    if (cols <= 0 || rows <= 0) return
    if (!force && cols === current.lastSentCols && rows === current.lastSentRows) return
    current.lastSentCols = cols
    current.lastSentRows = rows
    void rpc.call('sessions.resize', { sessionId, cols, rows }).catch(() => {})
  }

  const fitIfNeeded = (): boolean => {
    const width = current.host.clientWidth
    const height = current.host.clientHeight
    if (width <= 0 || height <= 0) return false
    if (!current.needsRefit && width === current.lastWidth && height === current.lastHeight) return false
    current.lastWidth = width
    current.lastHeight = height
    current.needsRefit = false
    current.fit.fit()
    return true
  }

  const resizedOnAcquire = fitIfNeeded()
  if (reused) {
    // Removing a scrollable element from the DOM resets scrollTop to 0; restore xterm's viewport.
    if (current.savedScroll.atBottom) current.term.scrollToBottom()
    else current.term.scrollToLine(current.savedScroll.viewportY)
    current.term.refresh(0, Math.max(0, current.term.rows - 1))
  }
  if (resizedOnAcquire) sendSize(true)

  const syncSizeAfterAttach = () => {
    if (!resizedOnAcquire) sendSize(true)
  }

  let resizeFrame: number | null = null
  let resizeTimer: ReturnType<typeof setTimeout> | undefined
  let released = false

  const scheduleFit = (immediateSend: boolean) => {
    if (released || resizeFrame !== null) return
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = null
      if (released) return
      if (!fitIfNeeded()) return
      if (immediateSend) {
        clearTimeout(resizeTimer)
        sendSize()
      } else {
        clearTimeout(resizeTimer)
        resizeTimer = setTimeout(() => { if (!released) sendSize() }, RESIZE_DEBOUNCE_MS)
      }
    })
  }

  current.onActiveLayoutChange = () => scheduleFit(true)
  const observer = new ResizeObserver(() => scheduleFit(false))
  observer.observe(current.host)

  return {
    host: current.host,
    term: current.term,
    sessionState: current.sessionState,
    reused,
    sendSize: syncSizeAfterAttach,
    release: () => {
      if (released) return
      released = true
      if (resizeFrame !== null) cancelAnimationFrame(resizeFrame)
      clearTimeout(resizeTimer)
      observer.disconnect()
      current.onActiveLayoutChange = null
      const buffer = current.term.buffer.active
      current.savedScroll = {
        viewportY: buffer.viewportY,
        atBottom: buffer.viewportY >= buffer.baseY
      }
      unregisterShownTerminal(sessionId, current.term)
      current.host.remove()
      current.active = false
      current.lastUsedSeq = ++useSeq
      if (current.evicted) {
        disposeEntry(current)
      } else {
        trimWebglContexts()
        trimPoolSize()
      }
    }
  }
}
