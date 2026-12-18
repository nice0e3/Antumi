import { MAX_PLUGIN_EVENT_BATCH, PLUGIN_EVENT_DATA, PluginEvent } from '@antumi/protocol'

export const MAX_QUEUED_PER_PLUGIN = 100
export const BREAKER_LIMIT = 5

// What waits for a plugin's next process: an event, or a schedule that came due. key says what a
// later item replaces: the same event name about the same object, or the same schedule.
export type QueueItem = { kind: 'event'; key: string; event: PluginEvent } | { kind: 'schedule'; key: string; id: string }

// Two events of one key waiting together become one. A status change keeps where the task was
// first and where it is now; any other later event says all there is to say. null: the two
// cancel out (a task that went on and came back), so nothing is worth delivering.
export function mergeEvents(earlier: PluginEvent, later: PluginEvent): PluginEvent | null {
  if (later.name !== 'task.statusChanged' || earlier.name !== later.name) return later
  const first = PLUGIN_EVENT_DATA['task.statusChanged'].safeParse(earlier.data)
  const last = PLUGIN_EVENT_DATA['task.statusChanged'].safeParse(later.data)
  if (!first.success || !last.success) return later
  return first.data.before === last.data.after ? null : { ...later, data: { taskId: last.data.taskId, before: first.data.before, after: last.data.after } }
}

// One per plugin. Not saved anywhere: a core restart drops what waits, as events are not promised.
export class PluginEventQueue {
  private items: QueueItem[] = []

  get size(): number { return this.items.length }
  clear(): void { this.items = [] }

  // How many of the oldest were dropped to stay within the cap.
  push(item: QueueItem): number {
    const at = this.items.findIndex((queued) => queued.key === item.key)
    if (at >= 0) {
      const queued = this.items[at]!
      if (queued.kind === 'event' && item.kind === 'event') {
        // It keeps its place in line: what came between is not reordered around it.
        const merged = mergeEvents(queued.event, item.event)
        if (merged) this.items[at] = { ...item, event: merged }
        else this.items.splice(at, 1)
      }
      return 0
    }
    this.items.push(item)
    const over = Math.max(0, this.items.length - MAX_QUEUED_PER_PLUGIN)
    if (over > 0) this.items.splice(0, over)
    return over
  }

  // What one process takes next: a schedule alone, or the events up to the next schedule, at most a batch.
  take(): QueueItem[] {
    const first = this.items[0]
    if (!first) return []
    if (first.kind === 'schedule') return this.items.splice(0, 1)
    let count = 0
    while (count < MAX_PLUGIN_EVENT_BATCH && this.items[count]?.kind === 'event') count += 1
    return this.items.splice(0, count)
  }
}

// Consecutive failed calls pause a plugin's delivery until the user resumes it or it changes.
export class EventBreaker {
  private failures = 0
  private stopped: { error: string; at: number } | null = null

  get paused(): { error: string; at: number } | null { return this.stopped }
  success(): void { this.failures = 0 }
  reset(): void { this.failures = 0; this.stopped = null }

  // True when this failure is the one that pauses it.
  failure(error: string, at: number): boolean {
    this.failures += 1
    if (this.stopped || this.failures < BREAKER_LIMIT) return false
    this.stopped = { error: error.slice(0, 500), at }
    return true
  }
}
