// A call a hidden page makes waits until it is shown, but not past the SDK's own 60 s timeout:
// sent after the page gave up on it, a write would land with nobody told.
export const HOLD_MS = 50_000
// A page left in the background keeps no more waiting than this: each call may carry megabytes,
// and all of them would reach core at once when it is shown.
export const MAX_HELD_CALLS = 16

// The calls a hidden page made, oldest first. hold answers which calls are turned away now: those
// that waited too long, and the new one when as many still wait. release: which go now and which
// waited too long.
export class HeldCalls<T> {
  private held: Array<{ call: T; at: number }> = []

  get size(): number { return this.held.length }

  hold(call: T, now: number): T[] {
    const refused = this.held.filter((entry) => now - entry.at >= HOLD_MS).map((entry) => entry.call)
    this.held = this.held.filter((entry) => now - entry.at < HOLD_MS)
    if (this.held.length >= MAX_HELD_CALLS) return [...refused, call]
    this.held.push({ call, at: now })
    return refused
  }

  release(now: number): { send: T[]; expired: T[] } {
    const send: T[] = []
    const expired: T[] = []
    for (const { call, at } of this.held.splice(0)) (now - at < HOLD_MS ? send : expired).push(call)
    return { send, expired }
  }
}
