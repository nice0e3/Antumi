import { describe, expect, it } from 'vitest'
import { OfflineAlerts, type NoticeRequest } from './offline-alerts'

const GRACE = 60_000
const A = 'computer-a'
const B = 'computer-b'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function flush() {
  return new Promise<void>((resolve) => setImmediate(resolve))
}

// A show() whose answer the test releases when the real system would have, after any reconnects or
// switches that happen meanwhile.
function harness() {
  const attempts: { notice: NoticeRequest; resolve: (shown: boolean) => void }[] = []
  const cancelled: { computer: string; token: string }[] = []
  let now = 0
  const alerts = new OfflineAlerts({
    graceMs: GRACE,
    now: () => now,
    token: () => String(attempts.length + 1),
    show: (notice) => {
      const answer = deferred<boolean>()
      attempts.push({ notice, resolve: answer.resolve })
      return answer.promise.then((shown) => shown ? notice.token : null)
    },
    cancel: (computer, token) => cancelled.push({ computer, token })
  })
  return {
    alerts, attempts, cancelled,
    at(at: number) { now = at },
    advance(by: number) { now += by }
  }
}

function watcher(recovery = false) {
  const h = harness()
  h.alerts.configure(A, true, recovery, 0)
  h.alerts.connected(A, 0)
  return h
}

describe('computer offline notices on the phone', () => {
  it('stays quiet when the link is back before the grace', () => {
    const h = watcher()
    h.alerts.disconnected(A, 10_000, 5_000)
    expect(h.alerts.nextCheckIn(A, 20_000)).toBe(GRACE - 10_000)
    h.alerts.connected(A, 30_000)
    expect(h.alerts.nextCheckIn(A, 30_000)).toBeNull()
    expect(h.alerts.check(A, 100_000)).toBe(false)
    expect(h.attempts).toEqual([])
  })

  it('sends one notice for an outage and none again for the same one', async () => {
    const h = watcher()
    h.alerts.disconnected(A, 10_000, 5_000)
    expect(h.alerts.check(A, 10_000 + GRACE - 1)).toBe(false)
    expect(h.alerts.check(A, 10_000 + GRACE)).toBe(true)
    h.attempts[0]!.resolve(true)
    await flush()
    expect(h.alerts.check(A, 10_000 + GRACE + 60_000)).toBe(false)
    h.alerts.disconnected(A, 10_000 + GRACE + 60_000)
    expect(h.alerts.check(A, 10_000 + 2 * GRACE + 60_000)).toBe(false)
    expect(h.attempts.map(({ notice }) => [notice.kind, notice.kind === 'offline' && notice.lastOnlineAt]))
      .toEqual([['offline', 0]])
  })

  it('sends a recovery only when asked and only after the notice was shown', async () => {
    const quiet = watcher(true)
    quiet.alerts.connected(A, 0)
    expect(quiet.attempts).toEqual([])

    const h = watcher(true)
    h.alerts.disconnected(A, 10_000, 5_000)
    h.alerts.check(A, 10_000 + GRACE)
    h.attempts[0]!.resolve(true)
    await flush()
    h.alerts.connected(A, 10_000 + GRACE + 1_000)
    expect(h.attempts[1]?.notice.kind).toBe('recovery')

    const off = watcher(false)
    off.alerts.disconnected(A, 10_000, 5_000)
    off.alerts.check(A, 10_000 + GRACE)
    off.attempts[0]!.resolve(true)
    await flush()
    off.alerts.connected(A, 10_000 + GRACE + 1_000)
    expect(off.attempts).toHaveLength(1)
    // Without recovery asked, the outage card is taken away on reconnecting.
    expect(off.cancelled).toEqual([{ computer: A, token: expect.any(String) }])
  })

  it('does not recover from an outage whose notice the system refused after the phone reconnected', async () => {
    const h = watcher(true)
    h.alerts.disconnected(A, 10_000, 5_000)
    h.alerts.check(A, 10_000 + GRACE)
    // The computer authenticates while the system is still deciding.
    h.alerts.connected(A, 10_000 + GRACE + 1_000)
    h.attempts[0]!.resolve(false)
    await flush()
    expect(h.attempts).toHaveLength(1)
  })

  it('recovers a notice the system accepted only after the phone reconnected', async () => {
    const h = watcher(true)
    h.alerts.disconnected(A, 10_000, 5_000)
    h.alerts.check(A, 10_000 + GRACE)
    h.alerts.connected(A, 10_000 + GRACE + 1_000)
    h.attempts[0]!.resolve(true)
    await flush()
    expect(h.attempts.map(({ notice }) => notice.kind)).toEqual(['offline', 'recovery'])
  })

  it('takes a late accepted card down instead of recovering when recovery was turned off', async () => {
    const h = watcher(true)
    h.alerts.disconnected(A, 10_000, 5_000)
    h.alerts.check(A, 10_000 + GRACE)
    h.alerts.connected(A, 10_000 + GRACE + 1_000)
    h.alerts.configure(A, true, false)
    h.attempts[0]!.resolve(true)
    await flush()
    expect(h.attempts).toHaveLength(1)
    expect(h.cancelled).toEqual([{ computer: A, token: expect.any(String) }])
  })

  it('records an accepted notice against the pairing it belongs to while another is on screen', async () => {
    const h = watcher(true)
    h.alerts.disconnected(A, 10_000, 5_000)
    h.alerts.check(A, 10_000 + GRACE)
    // The user switches to B before the system answers for A.
    h.alerts.suspend(A)
    h.alerts.configure(B, false, false)
    h.attempts[0]!.resolve(true)
    await flush()
    // Back on A, still unreachable: the same segment was already told of.
    h.alerts.configure(A, true, true)
    h.alerts.disconnected(A, 20_000, 5_000)
    expect(h.alerts.nextCheckIn(A, 20_000)).toBeNull()
    expect(h.attempts).toHaveLength(1)
  })

  it('does not let an old refused answer wipe the countdown a newer drop started', async () => {
    const h = watcher()
    h.alerts.disconnected(A, 10_000, 5_000)
    h.alerts.check(A, 10_000 + GRACE)
    h.alerts.connected(A, 20_000)
    h.alerts.disconnected(A, 30_000)
    h.attempts[0]!.resolve(false)
    await flush()
    expect(h.alerts.nextCheckIn(A, 30_000)).toBe(GRACE)
    expect(h.alerts.check(A, 30_000 + GRACE)).toBe(true)
    expect(h.attempts).toHaveLength(2)
  })

  it('does not let an old accepted answer count as the next outage, and removes its own card', async () => {
    const h = watcher(true)
    h.alerts.disconnected(A, 10_000, 5_000)
    h.alerts.check(A, 10_000 + GRACE)
    const first = h.attempts[0]!.notice.token
    h.alerts.connected(A, 20_000)
    h.alerts.disconnected(A, 30_000)
    h.attempts[0]!.resolve(true)
    await flush()
    // It was not this segment's notice: no marker, and its own card is taken down.
    expect(h.cancelled).toContainEqual({ computer: A, token: first })
    expect(h.alerts.nextCheckIn(A, 30_000)).toBe(GRACE)
  })

  it('believes none of an attempt asked for before notices were turned off', async () => {
    const h = watcher()
    h.alerts.disconnected(A, 10_000, 5_000)
    h.alerts.check(A, 10_000 + GRACE)
    const token = h.attempts[0]!.notice.token
    h.alerts.configure(A, false, false)
    h.attempts[0]!.resolve(true)
    await flush()
    expect(h.cancelled).toContainEqual({ computer: A, token })
    expect(h.alerts.nextCheckIn(A, 10_000 + GRACE)).toBeNull()
  })

  it('leaves a valid recovery card alone after a short drop shows no new outage', async () => {
    const h = watcher(true)
    h.alerts.disconnected(A, 10_000, 5_000)
    h.alerts.check(A, 10_000 + GRACE)
    h.attempts[0]!.resolve(true)
    await flush()
    h.alerts.connected(A, 10_000 + GRACE + 1_000)
    h.alerts.disconnected(A, 10_000 + GRACE + 2_000, 5_000)
    h.alerts.connected(A, 10_000 + GRACE + 3_000)
    h.attempts[1]!.resolve(true)
    await flush()
    expect(h.cancelled).toEqual([])
    expect(h.attempts).toHaveLength(2)
  })

  it('pauses while the phone has no network, then waits a fresh grace after it returns', () => {
    const h = watcher()
    h.alerts.disconnected(A, 10_000, 5_000)
    h.alerts.networkChanged(false)
    expect(h.alerts.nextCheckIn(A, 100_000)).toBeNull()
    expect(h.alerts.check(A, 100_000)).toBe(false)

    h.alerts.networkChanged(true)
    expect(h.alerts.nextCheckIn(A, 120_000)).toBeNull()
    h.alerts.disconnected(A, 120_000)
    expect(h.alerts.nextCheckIn(A, 120_000)).toBe(GRACE)
    expect(h.alerts.check(A, 120_000 + GRACE - 1)).toBe(false)
    expect(h.alerts.check(A, 120_000 + GRACE)).toBe(true)
  })

  it('does nothing when turned off, and does not repeat a notice across a restart', () => {
    const h = harness()
    h.alerts.configure(A, false, false, 0)
    h.alerts.disconnected(A, 1_000, 0)
    expect(h.alerts.check(A, 1_000 + GRACE)).toBe(false)

    h.alerts.configure(A, true, false, 0)
    h.alerts.restore(A, 'earlier-card')
    h.alerts.disconnected(A, 1_000, 4_000)
    expect(h.alerts.check(A, 1_000 + GRACE)).toBe(false)
    expect(h.attempts).toEqual([])
  })

  it('starts a fresh grace when the user turns notices on while offline', () => {
    const h = harness()
    h.alerts.configure(A, false, false, 0)
    h.alerts.disconnected(A, 1_000, 0)
    h.alerts.configure(A, true, false, 50_000)
    expect(h.alerts.nextCheckIn(A, 50_000)).toBe(GRACE)
    expect(h.alerts.check(A, 50_000 + GRACE)).toBe(true)
  })

  it('suspends and resets without a notice', () => {
    const h = watcher()
    h.alerts.disconnected(A, 10_000, 5_000)
    h.alerts.suspend(A)
    expect(h.alerts.nextCheckIn(A, 100_000)).toBeNull()
    h.alerts.discard(A)
    expect(h.alerts.check(A, 200_000)).toBe(false)
    expect(h.attempts).toEqual([])
  })

  it('judges the next computer afresh after switching', () => {
    const h = watcher()
    h.alerts.disconnected(A, 10_000, 5_000)
    h.alerts.suspend(A)
    h.alerts.configure(B, true, true, 20_000)
    h.alerts.disconnected(B, 20_000, 5_000)
    expect(h.alerts.nextCheckIn(B, 20_000)).toBe(GRACE)
    expect(h.alerts.check(B, 20_000 + GRACE)).toBe(true)
    expect(h.attempts.map(({ notice }) => notice.computer)).toEqual([B])
  })

  it('keeps a refused system notice owed, with a fresh grace next time', async () => {
    const h = watcher()
    h.alerts.disconnected(A, 10_000, 5_000)
    expect(h.alerts.check(A, 10_000 + GRACE)).toBe(true)
    // The system refused it (permission off, channel closed): not shown, so not reported.
    h.attempts[0]!.resolve(false)
    await flush()
    expect(h.alerts.nextCheckIn(A, 10_000 + GRACE + 1)).toBeNull()
    h.alerts.disconnected(A, 10_000 + GRACE + 1, 5_000)
    expect(h.alerts.nextCheckIn(A, 10_000 + GRACE + 1)).toBe(GRACE)
    expect(h.alerts.check(A, 10_000 + 2 * GRACE + 1)).toBe(true)
    expect(h.attempts).toHaveLength(2)
  })
})
