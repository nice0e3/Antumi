import { expect, it } from 'vitest'
import { QUOTA_STALE_MS, type AgentUsage, type QuotaAlert } from '@antumi/protocol'
import { QuotaAlerts } from './quota-alerts'

it('compares fresh readings per account, window and model, across failed polls and reconnects', () => {
  const events: QuotaAlert[] = []
  const alerts = new QuotaAlerts((alert) => events.push(alert))
  const now = Date.now()
  const sample = (usedPercent: number, at: number, account = 'default', status: AgentUsage['status'] = 'ok') => {
    alerts.agent({ agent: 'codex', account, plan: null, error: null, resetCredits: null, status, updatedAt: at,
      windows: [{ kind: 'weekly', usedPercent, model: null, resetsAt: now + 10000, windowMinutes: 10080 }] }, now)
  }
  sample(50, now - 8)
  sample(80, now - 7)
  sample(90, now - 6)
  sample(100, now - 5, 'work')
  sample(100, now - QUOTA_STALE_MS - 1)
  sample(0, now - 4, 'default', 'error')
  sample(100, now - 3)
  sample(40, now - 5)
  sample(40, now)
  sample(40, now)
  expect(events.map((event) => event.level)).toEqual(['low', 'exhausted', 'restored'])
  expect(new Set(events.map((event) => event.id)).size).toBe(3)
  expect(events[0]).toMatchObject({ target: { kind: 'agent', account: 'default' }, window: 'weekly', resetsAt: now + 10000 })
})
