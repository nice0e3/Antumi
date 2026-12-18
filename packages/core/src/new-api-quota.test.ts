import { afterEach, expect, it, vi } from 'vitest'
import { type NewApiQuota } from '@antumi/protocol'
import { readNewApiQuota } from './new-api-quota'
import { QuotaAlerts } from './quota-alerts'

const endpoint = { openai: { responsesUrl: 'https://site.example/v1', chatUrl: null }, anthropic: null }
afterEach(() => vi.unstubAllGlobals())

it.each([
  [401, {}, { status: 'denied' }],
  [403, {}, { status: 'denied' }],
  [404, {}, { status: 'unsupported' }],
  [500, {}, { status: 'failed' }],
  [200, { code: false }, { status: 'failed' }],
  [200, { code: true, data: {} }, { status: 'unsupported' }],
  [200, { code: true, data: { unlimited_quota: false, total_available: 12 } }, { status: 'ok', key: 12, balance: null }],
  [200, { code: true, data: { unlimited_quota: true, total_available: 0, user_quota: { total_available: -1 } } }, { status: 'ok', key: null, balance: -1 }]
] as const)('reads HTTP %i response %j', async (status, body, expected) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(body, { status })))
  expect(await readNewApiQuota(endpoint, 'key')).toEqual(expected)
})

it('tracks the limited key and account independently through errors and an unlimited key', () => {
  const emit = vi.fn()
  const alerts = new QuotaAlerts(emit)
  const provider = { id: 'site', name: 'Site', newApiThreshold: 10 }
  const read = (quota: NewApiQuota) => alerts.provider(provider, quota, 100)
  alerts.resetProvider(provider.id, true)
  read({ status: 'ok', key: 10, balance: 12 })
  read({ status: 'ok', key: 5, balance: 11 })
  read({ status: 'ok', key: 0, balance: 5 })
  read({ status: 'denied' })
  read({ status: 'ok', key: null, balance: null })
  read({ status: 'ok', key: null, balance: 5 })
  read({ status: 'ok', key: null, balance: 0 })
  read({ status: 'ok', key: null, balance: 4 })
  read({ status: 'ok', key: null, balance: 12 })
  expect(emit.mock.calls.map(([alert]) => [alert.window, alert.level])).toEqual([
    ['key', 'low'], ['key', 'exhausted'], ['balance', 'low'], ['key', 'restored'], ['balance', 'exhausted'], ['balance', 'restored']
  ])
})
