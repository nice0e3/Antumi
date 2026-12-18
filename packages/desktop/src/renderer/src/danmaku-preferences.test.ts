import { describe, expect, it } from 'vitest'
import { DEFAULT_DANMAKU_HOURLY_REQUESTS, MAX_DANMAKU_HOURLY_REQUESTS } from '@antumi/protocol'
import { DanmakuPreferences, DEFAULT_DANMAKU_PREFERENCES } from './danmaku-preferences'

describe('DanmakuPreferences', () => {
  it('defaults to off and local only, 55% area, mixed skin & size, roast tone, 16px and 8 max visible', () => {
    expect(DEFAULT_DANMAKU_PREFERENCES.enabled).toBe(false)
    expect(DEFAULT_DANMAKU_PREFERENCES.areaPercent).toBe(55)
    expect(DEFAULT_DANMAKU_PREFERENCES.maxVisible).toBe(8)
    expect(DEFAULT_DANMAKU_PREFERENCES.fontSize).toBe(16)
    expect(DEFAULT_DANMAKU_PREFERENCES.sizePreset).toBe('mixed')
    expect(DEFAULT_DANMAKU_PREFERENCES.skin).toBe('mixed')
    expect(DEFAULT_DANMAKU_PREFERENCES.presentation).toBe('mixed')
    expect(DEFAULT_DANMAKU_PREFERENCES.tone).toBe('roast')
    expect(DEFAULT_DANMAKU_PREFERENCES.scope).toBe('global')
    expect(DEFAULT_DANMAKU_PREFERENCES.source).toBe('local')
    expect(DEFAULT_DANMAKU_PREFERENCES.hourlyAiLimit).toBe(DEFAULT_DANMAKU_HOURLY_REQUESTS)
  })

  it('falls back per field without resetting valid preferences', () => {
    const parsed = DanmakuPreferences.parse({
      enabled: true,
      areaPercent: 999,
      maxVisible: 10,
      skin: 'neon',
      tone: 'invalid-tone',
      hourlyAiLimit: -5
    })
    expect(parsed.enabled).toBe(true)
    expect(parsed.areaPercent).toBe(55)
    expect(parsed.maxVisible).toBe(10)
    expect(parsed.skin).toBe('neon')
    expect(parsed.tone).toBe('roast')
    expect(parsed.hourlyAiLimit).toBe(DEFAULT_DANMAKU_HOURLY_REQUESTS)
    expect(DanmakuPreferences.parse({ hourlyAiLimit: MAX_DANMAKU_HOURLY_REQUESTS + 1 }).hourlyAiLimit).toBe(DEFAULT_DANMAKU_HOURLY_REQUESTS)
  })
})
