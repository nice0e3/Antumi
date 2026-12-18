// A few calls of one plugin at a time, the rest waiting in order. A waiting call with a key gives
// way to a newer one with the same key (a search typed further), which makes the older one moot.
export class PluginCallSlots {
  private running = 0
  private readonly waiting: Array<{ key: string | null; start(): void; refuse(error: Error): void }> = []

  constructor(private readonly limit: number, private readonly maxWaiting = 8) {}

  get idle(): boolean { return this.running === 0 && this.waiting.length === 0 }

  // Resolves with the release once the call may run; refused when replaced, when too many wait,
  // or when signal ends the wait.
  acquire(key: string | null, signal: AbortSignal): Promise<() => void> {
    if (signal.aborted) return Promise.reject(new Error('插件调用超时'))
    if (this.running < this.limit) {
      this.running += 1
      return Promise.resolve(this.release())
    }
    if (key !== null) {
      const replaced = this.waiting.findIndex((entry) => entry.key === key)
      if (replaced >= 0) this.waiting.splice(replaced, 1)[0]!.refuse(new Error('已被更新的请求取代'))
    }
    if (this.waiting.length >= this.maxWaiting) return Promise.reject(new Error('插件同时处理的请求太多，请稍后重试'))
    return new Promise((resolve, reject) => {
      const entry = {
        key,
        start: () => { signal.removeEventListener('abort', abort); resolve(this.release()) },
        refuse: (error: Error) => { signal.removeEventListener('abort', abort); reject(error) }
      }
      const abort = () => {
        const at = this.waiting.indexOf(entry)
        if (at >= 0) this.waiting.splice(at, 1)
        reject(new Error('插件调用超时'))
      }
      signal.addEventListener('abort', abort, { once: true })
      this.waiting.push(entry)
    })
  }

  private release(): () => void {
    let released = false
    return () => {
      if (released) return
      released = true
      const next = this.waiting.shift()
      if (next) next.start()
      else this.running -= 1
    }
  }
}
