import { BridgeAdminError, type BridgeAdmission, type BridgeUsage } from './bridge-admission'

// What the bridge carries, metered (docs/MOBILE.md): a token bucket per computer (all its phones,
// both ways) and one for the whole bridge, each computer's use this period, and the whole bridge's
// against its monthly cap. A computer over its monthly allowance is slowed, never cut off; a bridge
// at 90% of its cap drains, taking no new phones until the next period. Rates are bytes per second;
// 0 means no limit.

// 1 Mbps for an invited computer when the owner sets nothing; an open bridge stays as fast as
// it always was.
export const TOKEN_MODE_RATE = 125_000
export const SLOW_RATE = 12_500
export const DRAIN_AT = 0.9
const SAVE_MS = 60_000

// Allows `rate` a second with a second's worth of burst. A message is never split: one larger than
// what is left runs the bucket into debt, and the sender waits until it is paid back.
export class TokenBucket {
  private level: number

  constructor(private rate: number, private at: number) {
    this.level = rate
  }

  setRate(rate: number): void {
    this.rate = rate
    this.level = Math.min(this.level, rate)
  }

  // Charges `bytes` at time `now` and says how many milliseconds the sender should wait.
  take(bytes: number, now: number): number {
    this.level = Math.min(this.rate, this.level + ((now - this.at) * this.rate) / 1000)
    this.at = now
    this.level -= bytes
    return this.level < 0 ? Math.ceil((-this.level * 1000) / this.rate) : 0
  }
}

// When this period began and ends: on `resetDay` (1–28) of each month, at 00:00 UTC.
export function bridgePeriod(now: number, resetDay: number): { since: number; until: number } {
  const date = new Date(now)
  const year = date.getUTCFullYear()
  const month = date.getUTCMonth() - (date.getUTCDate() < resetDay ? 1 : 0)
  return { since: Date.UTC(year, month, resetDay), until: Date.UTC(year, month + 1, resetDay) }
}

// Phones through the bridge at once unless its owner says otherwise: each holds two sockets, so
// this keeps a small server's memory and file descriptors bounded.
export const PHONES_AT_ONCE = 2048

function amount(value: unknown, name: string): number | null {
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new BridgeAdminError('invalid', `${name} is a whole number of bytes, 0 for no limit`)
  return value
}

export type MeterOptions = {
  admission: BridgeAdmission
  now: () => number
  // The bridge has just reached 90% of its cap this period.
  onDrain?: (draining: boolean) => void
}

export class BridgeMeter {
  private readonly buckets = new Map<string, TokenBucket>()
  private global: TokenBucket | null = null
  private drainedSince: number | null = null
  private saver: NodeJS.Timeout | null = null

  constructor(private readonly options: MeterOptions) {}

  private get admission(): BridgeAdmission {
    return this.options.admission
  }

  period(): { since: number; until: number } {
    return bridgePeriod(this.options.now(), this.admission.config.cap?.resetDay ?? 1)
  }

  // This period's use, starting afresh when a period has passed since it was counted.
  private current(usage: BridgeUsage | undefined): BridgeUsage {
    const { since } = this.period()
    return usage && usage.since === since ? usage : { since, bytes: 0 }
  }

  usage(id: string): BridgeUsage {
    return this.current(this.admission.records.get(id)?.usage)
  }

  bridgeUsage(): BridgeUsage {
    return this.current(this.admission.usage)
  }

  defaults(): { rate: number; monthly: number; slowRate: number } {
    const { limits } = this.admission.config
    return {
      rate: limits?.rate ?? (this.admission.mode === 'token' ? TOKEN_MODE_RATE : 0),
      monthly: limits?.monthly ?? 0,
      slowRate: limits?.slowRate ?? SLOW_RATE
    }
  }

  // The rate a computer gets now, and whether that is the slow rate past its monthly allowance.
  rate(id: string): { rate: number; slowed: boolean } {
    const defaults = this.defaults()
    const limit = this.admission.records.get(id)?.limit
    const rate = limit?.rate ?? defaults.rate
    const monthly = limit?.monthly ?? defaults.monthly
    if (!monthly || this.usage(id).bytes < monthly) return { rate, slowed: false }
    return { rate: rate ? Math.min(rate, defaults.slowRate) : defaults.slowRate, slowed: true }
  }

  draining(): boolean {
    const cap = this.admission.config.cap?.monthly ?? 0
    return cap > 0 && this.bridgeUsage().bytes >= cap * DRAIN_AT
  }

  // Counts `bytes` carried for computer `id` and says how long its sender should wait, in ms.
  charge(id: string, bytes: number): number {
    const now = this.options.now()
    const record = this.admission.records.get(id)
    if (record) record.usage = { since: this.usage(id).since, bytes: this.usage(id).bytes + bytes }
    const total = this.bridgeUsage()
    this.admission.usage = { since: total.since, bytes: total.bytes + bytes }
    this.changed()
    this.check()
    const { rate } = this.rate(id)
    let wait = 0
    if (rate) {
      const bucket = this.buckets.get(id) ?? new TokenBucket(rate, now)
      this.buckets.set(id, bucket)
      bucket.setRate(rate)
      wait = bucket.take(bytes, now)
    } else {
      this.buckets.delete(id)
    }
    const globalRate = this.admission.config.cap?.rate ?? 0
    if (globalRate) {
      this.global = this.global ?? new TokenBucket(globalRate, now)
      this.global.setRate(globalRate)
      wait = Math.max(wait, this.global.take(bytes, now))
    } else {
      this.global = null
    }
    return wait
  }

  // Tells the bridge once a period when it starts draining, and once when that ends: the owner
  // raised the cap, or the period turned and something asked again.
  check(): void {
    if (!this.draining()) {
      if (this.drainedSince === null) return
      this.drainedSince = null
      this.options.onDrain?.(false)
      return
    }
    const { since } = this.period()
    if (this.drainedSince === since) return
    this.drainedSince = since
    this.options.onDrain?.(true)
  }

  forget(id: string): void {
    this.buckets.delete(id)
  }

  setLimit(id: string, change: { rate?: unknown; monthly?: unknown }): void {
    const record = this.admission.records.get(id)
    if (!record) throw new BridgeAdminError('not-found', `no computer "${id}"`)
    const limit = { ...record.limit }
    if (change.rate !== undefined) assign(limit, 'rate', amount(change.rate, 'rate'))
    if (change.monthly !== undefined) assign(limit, 'monthly', amount(change.monthly, 'monthly'))
    if (Object.keys(limit).length) record.limit = limit
    else delete record.limit
    this.admission.save('computers')
  }

  setDefaults(change: { rate?: unknown; monthly?: unknown; slowRate?: unknown }): void {
    const limits = { ...this.admission.config.limits }
    if (change.rate !== undefined) assign(limits, 'rate', amount(change.rate, 'rate'))
    if (change.monthly !== undefined) assign(limits, 'monthly', amount(change.monthly, 'monthly'))
    if (change.slowRate !== undefined) {
      const slow = amount(change.slowRate, 'slowRate')
      if (slow === 0) throw new BridgeAdminError('invalid', 'the slow rate must be more than 0')
      assign(limits, 'slowRate', slow)
    }
    this.admission.config.limits = limits
    this.admission.save('config')
  }

  // 0 for no limit.
  phonesAtOnce(): number {
    return this.admission.config.cap?.phones ?? PHONES_AT_ONCE
  }

  setCap(change: { monthly?: unknown; resetDay?: unknown; rate?: unknown; phones?: unknown }): void {
    const cap = { ...this.admission.config.cap }
    if (change.monthly !== undefined) assign(cap, 'monthly', amount(change.monthly, 'monthly'))
    if (change.rate !== undefined) assign(cap, 'rate', amount(change.rate, 'rate'))
    if (change.phones !== undefined) {
      if (change.phones !== null && (typeof change.phones !== 'number' || !Number.isSafeInteger(change.phones) || change.phones < 0)) {
        throw new BridgeAdminError('invalid', 'phones is a whole number, 0 for no limit')
      }
      assign(cap, 'phones', change.phones)
    }
    if (change.resetDay !== undefined) {
      const day = change.resetDay
      if (typeof day !== 'number' || !Number.isInteger(day) || day < 1 || day > 28) throw new BridgeAdminError('invalid', 'the reset day is 1 to 28')
      cap.resetDay = day
    }
    this.admission.config.cap = cap
    this.admission.save('config')
    this.check()
  }

  // Use is written at most once a minute, and only when it changed.
  private changed(): void {
    if (this.saver) return
    this.saver = setTimeout(() => this.flush(), SAVE_MS)
    this.saver.unref()
  }

  flush(): void {
    if (!this.saver) return
    clearTimeout(this.saver)
    this.saver = null
    this.admission.save('computers')
    this.admission.save('usage')
  }
}

function assign<K extends string>(target: Partial<Record<K, number>>, key: K, value: number | null): void {
  if (value === null) delete target[key]
  else target[key] = value
}
