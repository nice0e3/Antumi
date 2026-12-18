import { randomUUID } from 'node:crypto'
import { agentDescriptor, QUOTA_STALE_MS, usageAccount, usageLevel, quotaTarget, type NewApiQuota, type ModelProvider, type AgentUsage, type QuotaAlert } from '@antumi/protocol'

type Reading = 'normal' | 'low' | 'exhausted'
type Sample = Omit<QuotaAlert, 'id' | 'level'>

// The first valid reading establishes a baseline. A failed poll leaves the last good state intact.
export class QuotaAlerts {
  private readonly last = new Map<string, { reading: Reading; at: number; level?: QuotaAlert['level'] }>()

  constructor(private readonly emit: (alert: QuotaAlert) => void) {}

  private observe(sample: Sample, reading: Reading, at: number): void {
    const key = JSON.stringify([quotaTarget(sample), sample.window, sample.model])
    const previous = this.last.get(key)
    if (previous && at < previous.at) return
    let level = previous?.level
    if (previous && reading !== previous.reading) {
      const transition = reading === 'normal' || (reading === 'low' && previous.reading === 'exhausted') ? 'restored' : reading
      // A top-up can arrive in parts: capacity is restored as soon as there is room again.
      if (transition !== level) {
        level = transition
        this.emit({ ...sample, level, id: randomUUID() })
      }
    }
    this.last.set(key, { reading, at, level })
  }

  resetProvider(id: string, enabled: boolean): void {
    for (const source of ['key', 'balance']) {
      const key = JSON.stringify(['provider/' + id, source, null])
      if (enabled) this.last.set(key, { reading: 'normal', at: 0 })
      else this.last.delete(key)
    }
  }

  provider(provider: Pick<ModelProvider, 'id' | 'name' | 'newApiThreshold'>, quota: NewApiQuota, at: number): void {
    if (quota.status !== 'ok' || provider.newApiThreshold == null) return
    const target = { kind: 'provider', id: provider.id } as const
    for (const window of ['key', 'balance'] as const) {
      const value = quota[window]
      if (window === 'balance' && value === null) continue
      const reading = value === null ? 'normal' : value <= 0 ? 'exhausted' : value < provider.newApiThreshold ? 'low' : 'normal'
      this.observe({ target, subject: provider.name, window, model: null, resetsAt: null }, reading, at)
    }
  }

  agent(usage: AgentUsage, now: number): void {
    if (usage.status !== 'ok' || now - usage.updatedAt > QUOTA_STALE_MS) return
    const account = usageAccount(usage)
    const target = { kind: 'agent', agent: usage.agent, account } as const
    const subject = [agentDescriptor(usage.agent).label, account].join(' · ')
    for (const window of usage.windows) {
      if (window.resetsAt !== null && window.resetsAt <= now) continue
      const reading = window.usedPercent >= 100 ? 'exhausted' : usageLevel(window.usedPercent) === 'critical' ? 'low' : 'normal'
      this.observe({ target, subject, window: window.kind, model: window.model, resetsAt: window.resetsAt }, reading, usage.updatedAt)
    }
  }
}
