import type { ModelProvider, ModelProviderPreset, ProviderPlanUsage } from '@antumi/protocol'
import { UsageFetchError } from '../usage-source'
import type { PlanUsageReader } from './plan-usage-reader'

const POLL_MS = 15 * 60_000
// Manual refreshes come in bursts, and the plan endpoints are rate-limited too.
const MIN_REFRESH_MS = 30_000

// A provider as the store has it, with its key (null without one) and an identity that changes when
// anything a reading depends on does: the key, the preset, the address or the headers.
export type PlanUsageTarget = { provider: ModelProvider; apiKey: string | null; identity: string }

// token: the newest read's, taken before it first waits; a read writes only while it is still the
// slot's, so one started before an edit or a removal writes nothing.
type Slot = { identity: string; token: object; usage: ProviderPlanUsage | undefined }

// Each provider's plan usage, for those a reader is registered for and a key is saved.
export class PlanUsageService {
  private readonly slots = new Map<string, Slot>()
  private readonly reads = new Set<Promise<void>>()
  private inFlight: Promise<void> | null = null
  private lastRefresh = Number.NEGATIVE_INFINITY
  private timer: ReturnType<typeof setInterval> | undefined
  private running = false

  constructor(
    private readonly readers: Partial<Record<ModelProviderPreset, PlanUsageReader>>,
    private readonly targets: () => PlanUsageTarget[],
    private readonly onChange: (id: string, identity: string, usage: ProviderPlanUsage | undefined) => void,
    private readonly now: () => number = Date.now
  ) {}

  start(): void {
    this.running = true
    void this.refresh()
    this.timer = setInterval(() => void this.refresh(), POLL_MS)
    this.timer.unref()
  }

  async stop(): Promise<void> {
    this.running = false
    clearInterval(this.timer)
    await Promise.all([this.inFlight, ...this.reads])
  }

  get(id: string): ProviderPlanUsage | undefined {
    return this.slots.get(id)?.usage
  }

  // Every provider's plan, unless the last refresh was under MIN_REFRESH_MS ago.
  refresh(): Promise<void> {
    if (!this.running) return Promise.resolve()
    if (this.inFlight) return this.inFlight
    if (this.now() - this.lastRefresh < MIN_REFRESH_MS) return Promise.resolve()
    this.lastRefresh = this.now()
    this.inFlight = Promise.all(this.readable().map((target) => this.read(target)))
      .then(() => {})
      .finally(() => { this.inFlight = null })
    return this.inFlight
  }

  // The provider list changed: one saved with a new key, preset or address is read at once, and
  // one removed is dropped.
  sync(): void {
    if (!this.running) return
    for (const target of this.readable()) {
      if (this.slots.get(target.provider.id)?.identity !== target.identity) void this.track(this.read(target))
    }
  }

  // The providers there is a reader and a key for; a slot of any other, or of an older identity, goes.
  private readable(): PlanUsageTarget[] {
    const targets = this.targets().filter((target) => target.apiKey !== null && this.readers[target.provider.preset] !== undefined)
    const kept = new Map(targets.map((target) => [target.provider.id, target.identity]))
    for (const [id, slot] of [...this.slots]) {
      if (kept.get(id) === slot.identity) continue
      this.slots.delete(id)
      if (slot.usage) this.onChange(id, slot.identity, undefined)
    }
    return targets
  }

  private track(work: Promise<void>): Promise<void> {
    this.reads.add(work)
    const done = () => { this.reads.delete(work) }
    work.then(done, done)
    return work
  }

  private async read(target: PlanUsageTarget): Promise<void> {
    const id = target.provider.id
    const reader = this.readers[target.provider.preset]
    if (!reader || target.apiKey === null) return
    const token = {}
    const before = this.slots.get(id)
    this.slots.set(id, { identity: target.identity, token, usage: before?.identity === target.identity ? before.usage : undefined })
    let reading: Awaited<ReturnType<PlanUsageReader>> | UsageFetchError
    try {
      reading = await reader(target.provider, target.apiKey)
    } catch (error) {
      console.error(`[antumi-core] ${target.provider.name} plan usage refresh failed:`, error instanceof Error ? error.message : error)
      reading = error instanceof UsageFetchError ? error : new UsageFetchError('request-failed', String(error))
    }
    const slot = this.slots.get(id)
    if (!slot || slot.token !== token) return
    const previous = slot.usage
    const next: ProviderPlanUsage = reading instanceof UsageFetchError
      // The numbers last read stay, marked stale, with when they really were read.
      ? { status: 'error', windows: previous?.windows ?? [], plan: previous?.plan ?? null, error: reading.code, updatedAt: previous?.updatedAt ?? this.now() }
      : { status: 'ok', windows: reading.windows, plan: reading.plan, error: null, updatedAt: this.now() }
    slot.usage = next
    if (JSON.stringify(previous) !== JSON.stringify(next)) this.onChange(id, target.identity, next)
  }
}
