// The session supplies link events and asks when to check again. Android owns the durable
// delivery record; these states only track this run's grace periods and outstanding answers.

export type NoticeRequest =
  | { kind: 'offline'; computer: string; token: string; lastOnlineAt: number }
  | { kind: 'recovery'; computer: string; token: string; offlineToken: string }

export type OfflineAlertsOptions = {
  graceMs?: number
  now?: () => number
  token: () => string
  show: (notice: NoticeRequest) => Promise<string | null>
  cancel: (computer: string, token: string) => void
}

export const OFFLINE_GRACE_MS = 90_000

type PairState = {
  enabled: boolean
  recovery: boolean
  listening: boolean
  lastOnlineAt: number | null
  unreachableAt: number | null
  outage: boolean
  reported: string | null
  posting: { token: string; reconnected: boolean } | null
  recovering: string | null
}

export class OfflineAlerts {
  readonly graceMs: number
  private readonly now: () => number
  private readonly pairs = new Map<string, PairState>()
  private network = true

  constructor(private readonly options: OfflineAlertsOptions) {
    this.graceMs = options.graceMs ?? OFFLINE_GRACE_MS
    this.now = options.now ?? (() => Date.now())
  }

  configure(computer: string, enabled: boolean, recovery: boolean, at = this.now()): void {
    const pair = this.state(computer)
    const wasEnabled = pair.enabled
    pair.enabled = enabled
    pair.recovery = enabled && recovery
    pair.listening = true
    if (!enabled) {
      pair.unreachableAt = null
      pair.reported = null
      pair.posting = null
    } else if (!wasEnabled && pair.outage && this.network) {
      // Turning notices on during a known outage starts a new grace.
      pair.unreachableAt = at
    }
    if (!pair.recovery) pair.recovering = null
  }

  restore(computer: string, token: string): void {
    const pair = this.pairs.get(computer)
    if (pair?.enabled) pair.reported = token
  }

  suspend(computer: string): void {
    const pair = this.pairs.get(computer)
    if (!pair) return
    pair.listening = false
    pair.unreachableAt = null
  }

  discard(computer: string): void {
    this.pairs.delete(computer)
  }

  connected(computer: string, at = this.now(), nativeDelivery?: Promise<string | null>): void {
    const pair = this.state(computer)
    pair.listening = true
    pair.outage = false
    pair.unreachableAt = null
    pair.lastOnlineAt = at
    if (pair.posting) pair.posting.reconnected = true
    const reported = pair.reported
    pair.reported = null
    if (reported !== null) this.recover(computer, pair, reported)
    else if (!pair.posting && nativeDelivery) void nativeDelivery.then((token) => {
      if (token && this.pairs.get(computer) === pair && !pair.outage && pair.lastOnlineAt === at) this.recover(computer, pair, token)
    })
  }

  disconnected(computer: string, at = this.now(), lastOnlineAt: number | null = null): void {
    const pair = this.state(computer)
    pair.listening = true
    pair.outage = true
    pair.lastOnlineAt ??= lastOnlineAt
    // A real new drop invalidates the old outage's outstanding answer. An already requested
    // recovery remains valid even if the new drop happens before its result reaches JS.
    if (pair.posting?.reconnected) pair.posting = null
    if (pair.enabled && this.network && !pair.reported && !pair.posting) pair.unreachableAt ??= at
  }

  touched(computer: string, at = this.now()): void {
    const pair = this.pairs.get(computer)
    if (pair) pair.lastOnlineAt = at
  }

  networkChanged(available: boolean): void {
    this.network = available
    // After the phone's network comes back, a failed reconnection or probe starts the grace.
    if (!available) for (const pair of this.pairs.values()) pair.unreachableAt = null
  }

  nextCheckIn(computer: string, at = this.now()): number | null {
    const pair = this.pairs.get(computer)
    if (!pair?.listening || !pair.enabled || !this.network || pair.reported || pair.posting || pair.unreachableAt === null) return null
    return Math.max(0, pair.unreachableAt + this.graceMs - at)
  }

  check(computer: string, at = this.now()): boolean {
    const pair = this.pairs.get(computer)
    if (!pair || this.nextCheckIn(computer, at) !== 0 || pair.unreachableAt === null) return false
    const token = this.options.token()
    pair.posting = { token, reconnected: false }
    void this.options.show({ kind: 'offline', computer, token, lastOnlineAt: pair.lastOnlineAt ?? pair.unreachableAt })
      .catch(() => null)
      .then((shown) => {
        const current = this.pairs.get(computer)
        if (!current || current.posting?.token !== token) {
          if (shown) this.options.cancel(computer, shown)
          return
        }
        const { reconnected } = current.posting
        current.posting = null
        if (!shown) current.unreachableAt = null
        else if (reconnected) this.recover(computer, current, shown)
        else current.reported = shown
      })
    return true
  }

  private recover(computer: string, pair: PairState, offlineToken: string): void {
    if (!pair.recovery) {
      this.options.cancel(computer, offlineToken)
      return
    }
    const token = this.options.token()
    pair.recovering = token
    void this.options.show({ kind: 'recovery', computer, token, offlineToken })
      .catch(() => null)
      .then((shown) => {
        const current = this.pairs.get(computer)
        if (current?.recovering === token) current.recovering = null
        else if (shown) this.options.cancel(computer, shown)
        if (!shown) this.options.cancel(computer, offlineToken)
      })
  }

  private state(computer: string): PairState {
    const known = this.pairs.get(computer)
    if (known) return known
    const created: PairState = {
      enabled: false, recovery: false, listening: false, lastOnlineAt: null, unreachableAt: null,
      outage: false, reported: null, posting: null, recovering: null
    }
    this.pairs.set(computer, created)
    return created
  }
}
