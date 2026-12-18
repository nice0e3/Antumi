// The most recent output of a session, bounded. Chunks stay separate until a snapshot joins them,
// so each write costs its own length rather than the whole buffer's.
export class OutputBuffer {
  private chunks: string[] = []
  private head = 0
  private size = 0
  // Characters written over the session's life; offsets count from the first one.
  private total = 0

  constructor(private readonly limit: number) {}

  get endOffset(): number {
    return this.total
  }

  append(data: string): number {
    const offset = this.total
    if (data.length === 0) return offset
    this.chunks.push(data)
    this.size += data.length
    this.total += data.length
    while (this.size > this.limit) {
      const first = this.chunks[this.head]!
      const excess = this.size - this.limit
      if (first.length <= excess) {
        this.head++
        this.size -= first.length
      } else {
        this.chunks[this.head] = first.slice(excess)
        this.size -= excess
      }
    }
    if (this.head > 64 && this.head * 2 >= this.chunks.length) {
      this.chunks = this.chunks.slice(this.head)
      this.head = 0
    }
    return offset
  }

  snapshot(options?: { fromOffset?: number; maxChars?: number }): { buffer: string; bufferStart: number; endOffset: number } {
    const retainedStart = this.total - this.size
    let start = options?.fromOffset === undefined
      ? retainedStart
      : Math.max(retainedStart, Math.min(options.fromOffset, this.total))
    if (options?.maxChars !== undefined) {
      start = Math.max(start, this.total - options.maxChars)
    }
    const needed = this.total - start
    if (needed <= 0) {
      return { buffer: '', bufferStart: this.total, endOffset: this.total }
    }
    if (needed >= this.size) {
      const active = this.head === 0 ? this.chunks : this.chunks.slice(this.head)
      const buffer = active.join('')
      this.chunks = buffer ? [buffer] : []
      this.head = 0
      return { buffer, bufferStart: this.total - buffer.length, endOffset: this.total }
    }
    // Walk backwards so incremental or tail snapshots never join older chunks they will discard.
    const parts: string[] = []
    let remaining = needed
    for (let i = this.chunks.length - 1; i >= this.head && remaining > 0; i--) {
      const chunk = this.chunks[i]!
      if (chunk.length <= remaining) {
        parts.push(chunk)
        remaining -= chunk.length
      } else {
        parts.push(chunk.slice(chunk.length - remaining))
        remaining = 0
      }
    }
    parts.reverse()
    const buffer = parts.join('')
    return { buffer, bufferStart: this.total - buffer.length, endOffset: this.total }
  }
}
