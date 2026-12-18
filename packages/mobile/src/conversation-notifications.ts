export type ConversationNoticeTarget = { computer: string; pairedAt: number; conversation: string; task?: never; quota?: never }
export type TaskReviewTarget = { computer: string; pairedAt: number; task: string; pushed: boolean; conversation?: never; quota?: never }
export type NotificationTarget = ConversationNoticeTarget | TaskReviewTarget | { computer: string; pairedAt: number; quota: string; pushed: boolean; task?: never; conversation?: never }
type Pairing = { key: string; pairedAt: number; paused?: string | undefined }

export function samePairing(target: Pick<NotificationTarget, 'computer' | 'pairedAt'>, computer: Pairing | undefined): boolean {
  return computer?.key === target.computer && computer.pairedAt === target.pairedAt && !computer.paused
}

type RouteCheck = 'ready' | 'drop' | 'wait'
export async function routeNotification(
  target: NotificationTarget,
  eligible: () => RouteCheck,
  lookup: (target: NotificationTarget) => Promise<boolean>
): Promise<RouteCheck> {
  const before = eligible()
  if (before !== 'ready') return before
  const found = await lookup(target)
  const after = eligible()
  return after === 'ready' && !found ? 'drop' : after
}

// A live frame received during a list request takes priority over that request's snapshot.
export class LiveListUpdates<T extends { id: string }> {
  hasSnapshot = false
  private current = new Map<string, T>()
  private revision = 0
  private latest = new Map<string, { at: number; value: T | null }>()

  changed(value: T): T | undefined {
    const before = this.current.get(value.id)
    this.current.set(value.id, value)
    this.latest.set(value.id, { at: ++this.revision, value })
    return before
  }

  deleted(id: string): void {
    this.current.delete(id)
    this.latest.set(id, { at: ++this.revision, value: null })
  }

  get(id: string): T | undefined {
    return this.current.get(id)
  }

  isDeleted(id: string): boolean {
    return this.latest.get(id)?.value === null
  }

  snapshot(): (list: T[]) => Record<string, T> {
    const requested = this.revision
    return (list) => {
      this.hasSnapshot = true
      const merged = Object.fromEntries(list.map((value) => [value.id, value]))
      for (const [id, change] of this.latest) {
        if (change.at <= requested) continue
        if (change.value) merged[id] = change.value
        else delete merged[id]
      }
      this.current = new Map(Object.entries(merged))
      return merged
    }
  }
}