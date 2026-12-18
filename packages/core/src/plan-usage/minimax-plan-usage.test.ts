import { afterEach, describe, expect, it, vi } from 'vitest'
import { MODEL_PROVIDER_PRESETS, type ModelProvider } from '@antumi/protocol'
import { UsageFetchError } from '../usage-source'
import { parseMiniMaxRemains, readMiniMaxPlanUsage } from './minimax-plan-usage'

const NOW = 1_800_000_000_000
const HOUR = 3_600_000
const ok = { status_code: 0, status_msg: 'success' }
const text = {
  model_name: 'MiniMax-M2', start_time: NOW - 2 * HOUR, end_time: NOW + 3 * HOUR, remains_time: 3 * HOUR,
  current_interval_total_count: 1500, current_interval_usage_count: 1200,
  current_weekly_total_count: 15000, current_weekly_usage_count: 6000,
  weekly_start_time: NOW - 24 * HOUR, weekly_end_time: NOW + 144 * HOUR, weekly_remains_time: 144 * HOUR
}
const image = { model_name: 'image-01', current_interval_total_count: 50, current_interval_usage_count: 0 }

const provider = (preset: 'minimax' | 'minimax-cn', headers: Record<string, string> = {}): ModelProvider => {
  const table = MODEL_PROVIDER_PRESETS[preset]
  return {
    id: `${preset}-1`, name: 'MiniMax', preset, anthropic: table.anthropic, openai: table.openai, models: [...table.models],
    defaultModel: table.defaultModel, smallModel: table.smallModel, agents: [], headers, hasKey: true, revision: 1, createdAt: 0, updatedAt: 0
  }
}

const failure = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    return error instanceof UsageFetchError ? error.code : 'other'
  }
  return null
}

afterEach(() => { vi.unstubAllGlobals() })

describe('MiniMax plan usage', () => {
  it('reads usage_count as what is left, from the text models only', () => {
    expect(parseMiniMaxRemains({ base_resp: ok, current_subscribe_title: 'Plus', model_remains: [image, text] }, NOW)).toEqual({ plan: 'Plus', windows: [
      { kind: 'session', model: null, usedPercent: 20, windowMinutes: 300, resetsAt: NOW + 3 * HOUR },
      { kind: 'weekly', model: null, usedPercent: 60, windowMinutes: 10_080, resetsAt: NOW + 144 * HOUR }
    ] })
  })

  it('reads a plan billed in credits by its percentages, times in seconds', () => {
    const credits = {
      model_name: 'minimax-m2.5', current_interval_total_count: 0, current_interval_usage_count: 0, current_interval_remaining_percent: 70,
      current_weekly_total_count: 0, current_weekly_usage_count: 0, current_weekly_used_percent: 12.5,
      start_time: (NOW - HOUR) / 1000, end_time: (NOW - 1000) / 1000, remains_time: 600
    }
    const read = parseMiniMaxRemains({ data: { base_resp: ok, plan_name: 'Max', model_remains: [credits] } }, NOW)
    expect(read.plan).toBe('Max')
    // The window ended a moment ago by its end time: it resets when what remains runs out.
    expect(read.windows).toEqual([
      { kind: 'session', model: null, usedPercent: 30, windowMinutes: 60, resetsAt: NOW + 600_000 },
      { kind: 'weekly', model: null, usedPercent: 12.5, windowMinutes: 10_080, resetsAt: null }
    ])
  })

  it('reads a plan with only a weekly window', () => {
    const weekly = { model_name: 'MiniMax-M2', current_interval_total_count: 0, current_interval_usage_count: 0, current_weekly_total_count: 100, current_weekly_usage_count: 25, weekly_end_time: NOW + HOUR }
    expect(parseMiniMaxRemains({ base_resp: ok, model_remains: [weekly] }, NOW)).toEqual({ plan: null, windows: [
      { kind: 'weekly', model: null, usedPercent: 75, windowMinutes: 10_080, resetsAt: NOW + HOUR }
    ] })
  })

  it('tells a refused key from another failure', () => {
    expect(failure(() => parseMiniMaxRemains({ base_resp: { status_code: 1004, status_msg: 'login fail' } }, NOW))).toBe('auth-expired')
    expect(failure(() => parseMiniMaxRemains({ base_resp: { status_code: 2049, status_msg: 'invalid api key' } }, NOW))).toBe('auth-expired')
    expect(failure(() => parseMiniMaxRemains({ base_resp: { status_code: 1002, status_msg: 'rate limit exceeded' } }, NOW))).toBe('request-failed')
    expect(failure(() => parseMiniMaxRemains({ base_resp: ok }, NOW))).toBe('request-failed')
    expect(failure(() => parseMiniMaxRemains(null, NOW))).toBe('request-failed')
  })

  it('asks the documented path on the key\'s host, then the older one where it is missing', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
      .mockResolvedValueOnce(Response.json({ base_resp: ok, model_remains: [text] }))
    vi.stubGlobal('fetch', fetch)
    const read = await readMiniMaxPlanUsage(provider('minimax-cn', { 'X-Client': 'antumi' }), 'mm-key')
    expect(read.windows.map((window) => window.kind)).toEqual(['session', 'weekly'])
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['https://api.minimaxi.com/v1/token_plan/remains', 'https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains'])
    expect(fetch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      headers: { 'X-Client': 'antumi', Authorization: 'Bearer mm-key', Accept: 'application/json' }, redirect: 'error'
    }))
  })

  it('reads a refused key as auth-expired, and asks the international host for the global preset', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('', { status: 401 }))
    vi.stubGlobal('fetch', fetch)
    await expect(readMiniMaxPlanUsage(provider('minimax'), 'k')).rejects.toMatchObject({ code: 'auth-expired' })
    expect(fetch).toHaveBeenCalledWith('https://api.minimax.io/v1/token_plan/remains', expect.anything())
  })
})
