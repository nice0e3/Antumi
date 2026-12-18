import { expect, it } from 'vitest'
import { quotaAlertText, type QuotaAlert } from './quota-alert'

it('names the window, the level and the reset in local time', () => {
  const resetsAt = new Date(2026, 11, 5, 8, 0).getTime()
  const alert: QuotaAlert = { id: '21d98f36-e912-44ca-b990-bbac0f48895b', target: { kind: 'agent', agent: 'codex', account: 'work' },
    subject: 'Codex · work', window: 'weekly', model: null, level: 'low', resetsAt }
  expect(quotaAlertText(alert, true)).toEqual({ title: 'Codex · work', body: '每周 · 额度偏低 · 12月5日 08:00 重置' })
  expect(quotaAlertText({ ...alert, resetsAt: null }, false).body).toBe('Weekly · Quota low')
})
