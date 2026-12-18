import type { RpcConnection } from '@antumi/protocol'
import type { Terminal } from '@xterm/xterm'
import { t } from '../i18n'
import { quietReplay } from './terminal-replay'

const ignore = () => {}
type Output = { offset: number; data: string }

// Cold attach only needs enough tail to fill xterm's scrollback (1000 lines by default); pulling
// the daemon's entire 512 KB buffer parses thousands of lines that are evicted immediately.
export const COLD_ATTACH_MAX_CHARS = 128 * 1024
// Splits large replays into slices so xterm's WriteBuffer can yield every 12 ms instead of
// blocking the renderer thread on one monolithic string.
export const WRITE_CHUNK_CHARS = 32 * 1024
const LINE_ALIGN_SEARCH = 2048

export type TerminalSessionState = {
  // Highest output offset already handed to this terminal, or null before its first attach.
  cursor: number | null
  // Prevents appending duplicate exit banners when a finished tab is re-attached from the pool.
  exitNoticed: boolean
}

export type FrameScheduler = {
  schedule(callback: () => void): number
  cancel(id: number): void
}

const defaultScheduler: FrameScheduler = {
  schedule: (callback) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(callback) : Number(setTimeout(callback, 16))),
  cancel: (id) => {
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id)
    else clearTimeout(id)
  }
}

export function createTerminalSessionState(): TerminalSessionState {
  return { cursor: null, exitNoticed: false }
}

// Bounds a truncated cold/gap snapshot and skips any leading partial line or escape fragment.
export function trimTruncatedSnapshot(data: string, offset: number, maxChars = COLD_ATTACH_MAX_CHARS): Output {
  let trimmed = data
  let start = offset
  if (trimmed.length > maxChars) {
    const drop = trimmed.length - maxChars
    trimmed = trimmed.slice(drop)
    start += drop
  }
  if (start > 0 && trimmed.length > 0) {
    const newline = trimmed.indexOf('\n')
    if (newline >= 0 && newline < LINE_ALIGN_SEARCH && newline + 1 < trimmed.length) {
      trimmed = trimmed.slice(newline + 1)
      start += newline + 1
    }
  }
  return { offset: start, data: trimmed }
}

export function writeChunked(term: Pick<Terminal, 'write'>, data: string, chunkSize = WRITE_CHUNK_CHARS): void {
  if (data.length === 0) return
  if (data.length <= chunkSize) {
    term.write(data)
    return
  }
  for (let at = 0; at < data.length; at += chunkSize) {
    term.write(data.slice(at, at + chunkSize))
  }
}

// Keeps the attach snapshot and live events deduplicated by offset, and coalesces rapid live bursts
// to one write per animation frame while keeping the first chunk after idle immediate.
function createOutputPipeline(term: Pick<Terminal, 'write' | 'reset'>, state: TerminalSessionState, scheduler: FrameScheduler, replayed: () => void) {
  let attached = false
  const queued: Output[] = []
  let frameId: number | null = null
  let pendingLive: string[] = []

  const flushLive = () => {
    if (frameId !== null) {
      scheduler.cancel(frameId)
      frameId = null
    }
    if (pendingLive.length === 0) return
    const combined = pendingLive.length === 1 ? pendingLive[0]! : pendingLive.join('')
    pendingLive = []
    writeChunked(term, combined)
  }

  const writeLive = (chunk: string) => {
    if (chunk.length === 0) return
    if (frameId === null) {
      writeChunked(term, chunk)
      // Hold a one-frame coalescing window so burst chunks arriving right behind this one batch.
      frameId = scheduler.schedule(() => {
        frameId = null
        if (pendingLive.length > 0) {
          const combined = pendingLive.length === 1 ? pendingLive[0]! : pendingLive.join('')
          pendingLive = []
          writeChunked(term, combined)
        }
      })
      return
    }
    pendingLive.push(chunk)
  }

  const writeAt = ({ offset, data }: Output, coalesce: boolean) => {
    const cursor = state.cursor ?? 0
    const skip = state.cursor === null ? 0 : Math.max(0, cursor - offset)
    if (skip >= data.length) {
      if (state.cursor === null) state.cursor = offset + data.length
      return
    }
    const piece = skip > 0 ? data.slice(skip) : data
    state.cursor = offset + data.length
    if (coalesce) writeLive(piece)
    else writeChunked(term, piece)
  }

  return {
    data: (event: Output) => {
      if (attached) writeAt(event, true)
      else queued.push(event)
    },
    attach: (snapshot: Output) => {
      const hasGap = state.cursor !== null && snapshot.offset > state.cursor
      if (state.cursor === null || hasGap) {
        if (hasGap) term.reset()
        const trimmed = trimTruncatedSnapshot(snapshot.data, snapshot.offset)
        state.cursor = trimmed.offset
        if (trimmed.data.length > 0) {
          writeChunked(term, trimmed.data)
          state.cursor = trimmed.offset + trimmed.data.length
        }
      } else {
        writeAt(snapshot, false)
      }
      replayed()
      if (queued.length > 0) {
        queued.sort((a, b) => a.offset - b.offset).forEach((event) => writeAt(event, false))
        queued.length = 0
      }
      attached = true
    },
    flush: flushLive
  }
}

export function attachTerminalSession({ rpc, term, sessionId, sendSize, state = createTerminalSessionState(), scheduler = defaultScheduler }: {
  rpc: RpcConnection
  term: Pick<Terminal, 'parser' | 'write' | 'reset'>
  sessionId: string
  sendSize: () => void
  state?: TerminalSessionState
  scheduler?: FrameScheduler
}) {
  let disposed = false
  const replay = quietReplay(term)
  const output = createOutputPipeline(term, state, scheduler, replay.replayed)
  const stopData = rpc.on('sessions.data', (event) => {
    if (event.sessionId === sessionId && !disposed) output.data(event)
  })
  const stopExit = rpc.on('sessions.exit', (event) => {
    if (event.sessionId !== sessionId || disposed) return
    output.flush()
    if (!state.exitNoticed) {
      state.exitNoticed = true
      term.write(t('SessionTerminal.2mProcessExitedCode0m', { value1: event.exitCode }))
    }
  })
  const params = state.cursor !== null
    ? { sessionId, fromOffset: state.cursor, maxChars: COLD_ATTACH_MAX_CHARS }
    : { sessionId, maxChars: COLD_ATTACH_MAX_CHARS }
  void rpc.call('sessions.attach', params).then(({ buffer, bufferStart, exited }) => {
    if (disposed) return
    output.attach({ offset: bufferStart, data: buffer })
    if (exited) {
      if (!state.exitNoticed) {
        state.exitNoticed = true
        term.write(t('SessionTerminal.2mSessionEnded0m'))
      }
    } else {
      sendSize()
    }
  }).catch((error: unknown) => {
    if (disposed) return
    term.write(t('SessionTerminal.cannotConnectToSession', { value1: error instanceof Error ? error.message : String(error) }))
  })
  return () => {
    disposed = true
    output.flush()
    replay.dispose()
    stopData()
    stopExit()
    void rpc.call('sessions.detach', { sessionId }).catch(ignore)
  }
}
