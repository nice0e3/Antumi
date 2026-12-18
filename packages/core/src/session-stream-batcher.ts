export type SessionStreamChunk = { sessionId: string; data: string; offset: number }

type Pending = {
  offset: number
  parts: string[]
  length: number
  timer: ReturnType<typeof setTimeout> | null
}

// Coalesces rapid bursts of PTY output into fewer WebSocket frames while forwarding the first
// chunk after idle immediately so interactive typing stays zero-latency.
export class SessionStreamBatcher {
  private readonly pending = new Map<string, Pending>()
  private readonly lastSent = new Map<string, number>()

  constructor(
    private readonly emit: (chunk: SessionStreamChunk) => void,
    private readonly windowMs = 8,
    private readonly maxChars = 32 * 1024,
    private readonly now: () => number = Date.now
  ) {}

  push(chunk: SessionStreamChunk): void {
    const { sessionId, data, offset } = chunk
    if (data.length === 0) return
    const current = this.pending.get(sessionId)
    const timestamp = this.now()

    if (!current) {
      const previous = this.lastSent.get(sessionId)
      if (previous === undefined || timestamp - previous >= this.windowMs || data.length >= this.maxChars) {
        this.lastSent.set(sessionId, timestamp)
        this.emit(chunk)
        return
      }
      const entry: Pending = { offset, parts: [data], length: data.length, timer: null }
      this.pending.set(sessionId, entry)
      const delay = Math.max(1, this.windowMs - (timestamp - previous))
      entry.timer = setTimeout(() => this.flush(sessionId), delay)
      entry.timer.unref?.()
      return
    }

    if (offset !== current.offset + current.length) {
      this.flush(sessionId)
      this.push(chunk)
      return
    }

    current.parts.push(data)
    current.length += data.length
    if (current.length >= this.maxChars) {
      this.flush(sessionId)
    }
  }

  flush(sessionId: string): void {
    const entry = this.pending.get(sessionId)
    if (!entry) return
    if (entry.timer) clearTimeout(entry.timer)
    this.pending.delete(sessionId)
    this.lastSent.set(sessionId, this.now())
    const data = entry.parts.length === 1 ? entry.parts[0]! : entry.parts.join('')
    this.emit({ sessionId, data, offset: entry.offset })
  }

  forget(sessionId: string): void {
    this.flush(sessionId)
    this.lastSent.delete(sessionId)
  }

  clear(): void {
    for (const entry of this.pending.values()) {
      if (entry.timer) clearTimeout(entry.timer)
    }
    this.pending.clear()
    this.lastSent.clear()
  }
}
