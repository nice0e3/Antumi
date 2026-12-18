// Core runs at most two view calls for one plugin at a time and refuses the rest, so a screen
// that shows three of its views would see one fail for no fault of the plugin's. Calls past the
// limit wait here instead, in the order they came; one whose surface went away while it waited
// is dropped without being made.
export const VIEW_CALLS_PER_PLUGIN = 2

export class ViewGate {
  private readonly running = new Map<string, number>()
  private readonly waiting = new Map<string, Array<() => void>>()

  async run<T>(plugin: string, call: () => Promise<T>, dropped: () => boolean = () => false): Promise<T | null> {
    if ((this.running.get(plugin) ?? 0) >= VIEW_CALLS_PER_PLUGIN) await new Promise<void>((resolve) => { this.waiting.set(plugin, [...(this.waiting.get(plugin) ?? []), resolve]) })
    else this.running.set(plugin, (this.running.get(plugin) ?? 0) + 1)
    try {
      return dropped() ? null : await call()
    } finally {
      // The slot goes to the next in line, or is freed.
      const next = this.waiting.get(plugin)?.shift()
      if (next) next()
      else if ((this.running.get(plugin) ?? 1) <= 1) this.running.delete(plugin)
      else this.running.set(plugin, (this.running.get(plugin) ?? 1) - 1)
    }
  }
}

export const viewGate = new ViewGate()
