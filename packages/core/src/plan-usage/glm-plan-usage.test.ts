import { afterEach, describe, expect, it, vi } from 'vitest'
import { MODEL_PROVIDER_PRESETS, type ModelProvider } from '@antumi/protocol'
import { parseGlmQuota, readGlmPlanUsage } from './glm-plan-usage'

const quota = { code: 200, msg: 'ok', success: true, data: { level: 'pro', limits: [
  { type: 'TOKENS_LIMIT', unit: 3, number: 5, usage: 1000, currentValue: 250, remaining: 750, nextResetTime: 1_800_000_000_000 },
  { type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 40, nextResetTime: 1_800_500_000_000 },
  { type: 'TIME_LIMIT', unit: 5, number: 1, usage: 100, currentValue: 10 },
  { type: 'TOKENS_LIMIT', unit: 9, number: 1, percentage: 5 }
] } }

const provider = (preset: 'zhipu-glm-coding' | 'zai-glm-coding'): ModelProvider => {
  const table = MODEL_PROVIDER_PRESETS[preset]
  return {
    id: `${preset}-1`, name: 'GLM', preset, anthropic: table.anthropic, openai: table.openai, models: [...table.models],
    defaultModel: table.defaultModel, smallModel: table.smallModel, agents: [], hasKey: true, revision: 1, createdAt: 0, updatedAt: 0
  }
}

afterEach(() => { vi.unstubAllGlobals() })

describe('GLM Coding Plan quota', () => {
  it('reads the 5-hour, weekly and monthly windows, leaving one it cannot place', () => {
    expect(parseGlmQuota(quota)).toEqual({ plan: 'pro', windows: [
      { kind: 'session', model: null, usedPercent: 25, windowMinutes: 300, resetsAt: 1_800_000_000_000 },
      { kind: 'weekly', model: null, usedPercent: 40, windowMinutes: 10_080, resetsAt: 1_800_500_000_000 },
      { kind: 'monthly', model: null, usedPercent: 10, windowMinutes: 43_200, resetsAt: null }
    ] })
    expect(() => parseGlmQuota({ code: 1001, msg: 'invalid key', success: false })).toThrow('invalid key')
  })

  it('reads a refused key as auth-expired, and nothing else', () => {
    for (const code of [1000, 1001, 1003]) expect(() => parseGlmQuota({ code, msg: 'refused', success: false })).toThrow(expect.objectContaining({ code: 'auth-expired' }))
    for (const code of [500, 1002, 1004, 1005, 1113]) expect(() => parseGlmQuota({ code, msg: 'other', success: false })).toThrow(expect.objectContaining({ code: 'request-failed' }))
  })

  // What both hosts answered a made-up key on 2026-12-06: HTTP 200, the refusal only in the body.
  it('reads the endpoint\'s own answer to a wrong key as auth-expired', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: 1000, msg: '身份验证失败。', success: false })))
    await expect(readGlmPlanUsage(provider('zhipu-glm-coding'), 'wrong')).rejects.toMatchObject({ code: 'auth-expired', message: '身份验证失败。' })
  })

  it('asks the host of the provider\'s plan with its key as is', async () => {
    const fetch = vi.fn(async () => Response.json(quota))
    vi.stubGlobal('fetch', fetch)
    expect(await readGlmPlanUsage(provider('zhipu-glm-coding'), 'zk')).toMatchObject({ plan: 'pro', windows: [{ kind: 'session' }, { kind: 'weekly' }, { kind: 'monthly' }] })
    expect(fetch).toHaveBeenCalledWith('https://open.bigmodel.cn/api/monitor/usage/quota/limit', expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'zk' }), redirect: 'error' }))
    await readGlmPlanUsage(provider('zai-glm-coding'), 'zk')
    expect(fetch).toHaveBeenLastCalledWith('https://api.z.ai/api/monitor/usage/quota/limit', expect.anything())
  })
})
