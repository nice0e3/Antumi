import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelProvider, ProviderPlanUsage, UsageWindow } from '@antumi/protocol'
import { UsageFetchError } from '../usage-source'
import type { PlanUsageReader } from './plan-usage-reader'
import { PlanUsageService, type PlanUsageTarget } from './plan-usage-service'

const window = (usedPercent: number): UsageWindow => ({ kind: 'session', model: null, usedPercent, windowMinutes: 300, resetsAt: null })
const provider = (id: string, preset: ModelProvider['preset'] = 'minimax-cn'): ModelProvider => ({
  id, name: id, preset, anthropic: null, openai: null, models: [{ id: 'm', label: null, contextWindow: null, maxOutput: null, efforts: [] }],
  defaultModel: 'm', smallModel: 'm', agents: [], hasKey: true, revision: 1, createdAt: 0, updatedAt: 0
})
const target = (id: string, identity = 'a', apiKey: string | null = 'key', preset?: ModelProvider['preset']): PlanUsageTarget => ({ provider: provider(id, preset), apiKey, identity })

// A reader whose answers the test hands out one by one.
function pendingReader() {
  const calls: Array<{ id: string; key: string; resolve: (value: { windows: UsageWindow[]; plan: string | null }) => void; reject: (error: unknown) => void }> = []
  const reader: PlanUsageReader = (target, key) => new Promise((resolve, reject) => { calls.push({ id: target.id, key, resolve, reject }) })
  return { calls, reader }
}

const flush = () => new Promise((resolve) => setImmediate(resolve))

let service: PlanUsageService | undefined
afterEach(async () => { await service?.stop(); service = undefined })

function setup(targets: PlanUsageTarget[], reader: PlanUsageReader, clock = { now: 1000 }) {
  const list = { targets }
  const changes: Array<[string, string, ProviderPlanUsage | undefined]> = []
  service = new PlanUsageService({ 'minimax-cn': reader }, () => list.targets, (id, identity, usage) => { changes.push([id, identity, usage]) }, () => clock.now)
  return { list, changes, service, clock }
}

describe('PlanUsageService', () => {
  it('reads only providers with a reader and a key', async () => {
    const reader = vi.fn<PlanUsageReader>(async () => ({ windows: [window(10)], plan: 'Plus' }))
    const { changes, service } = setup([target('keyed'), target('keyless', 'a', null), target('other', 'a', 'key', 'deepseek')], reader)
    service.start()
    await flush()
    expect(reader).toHaveBeenCalledTimes(1)
    expect(changes).toEqual([['keyed', 'a', { status: 'ok', windows: [window(10)], plan: 'Plus', error: null, updatedAt: 1000 }]])
    expect(service.get('keyless')).toBeUndefined()
  })

  it('writes nothing from a read started before the provider was edited or removed', async () => {
    const { calls, reader } = pendingReader()
    const { list, changes, service } = setup([target('edited'), target('removed')], reader)
    service.start()
    expect(calls.map((call) => call.id)).toEqual(['edited', 'removed'])
    list.targets = [target('edited', 'b')]
    service.sync()
    // The edit is read at once; the removed provider is not read again.
    expect(calls.map((call) => call.id)).toEqual(['edited', 'removed', 'edited'])
    calls[0]?.resolve({ windows: [window(90)], plan: null })
    calls[1]?.resolve({ windows: [window(90)], plan: null })
    await flush()
    expect(changes).toEqual([])
    calls[2]?.resolve({ windows: [window(5)], plan: null })
    await flush()
    expect(changes).toEqual([['edited', 'b', expect.objectContaining({ windows: [window(5)] })]])
    expect(service.get('removed')).toBeUndefined()
  })

  it('keeps the last windows, marked stale, when a read fails', async () => {
    const reader = vi.fn<PlanUsageReader>()
      .mockResolvedValueOnce({ windows: [window(40)], plan: 'Plus' })
      .mockRejectedValueOnce(new UsageFetchError('auth-expired', 'refused'))
      .mockRejectedValueOnce(new UsageFetchError('auth-expired', 'refused'))
    const { changes, service, clock } = setup([target('p')], reader)
    service.start()
    await flush()
    clock.now += 60_000
    await service.refresh()
    expect(service.get('p')).toEqual({ status: 'error', windows: [window(40)], plan: 'Plus', error: 'auth-expired', updatedAt: 1000 })
    clock.now += 60_000
    await service.refresh()
    // The same failure again changes nothing.
    expect(changes).toHaveLength(2)
  })

  it('answers a refresh within 30 seconds of the last with what it holds', async () => {
    const reader = vi.fn<PlanUsageReader>(async () => ({ windows: [window(10)], plan: null }))
    const { service, clock } = setup([target('p')], reader)
    service.start()
    await flush()
    clock.now += 10_000
    await service.refresh()
    expect(reader).toHaveBeenCalledTimes(1)
    clock.now += 30_000
    await service.refresh()
    expect(reader).toHaveBeenCalledTimes(2)
  })

  it('drops a reading whose provider lost its reader or was removed', async () => {
    const reader = vi.fn<PlanUsageReader>(async () => ({ windows: [window(10)], plan: null }))
    const { list, changes, service } = setup([target('p')], reader)
    service.start()
    await flush()
    list.targets = []
    service.sync()
    expect(changes.at(-1)).toEqual(['p', 'a', undefined])
    expect(service.get('p')).toBeUndefined()
  })
})
