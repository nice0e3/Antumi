import { beforeEach, describe, expect, it, vi } from 'vitest'

const { fetch } = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('expo/fetch', () => ({ fetch }))
vi.mock('expo-application', () => ({ nativeApplicationVersion: '0.1.15' }))
vi.mock('expo-device', () => ({ supportedCpuArchitectures: ['arm64'] }))
vi.mock('./storage', () => ({
  loadUpdateCheck: vi.fn(async () => ({ checkedAt: 0, found: null, dismissed: null })),
  saveUpdateCheck: vi.fn()
}))

import { checkDaily, checkForUpdate, checkNow, updatesSupported } from './updates'

beforeEach(() => fetch.mockReset())

describe('iOS update checks', () => {
  it('does not offer Android APK updates', () => {
    expect(updatesSupported).toBe(false)
  })

  it('returns null without asking GitHub', async () => {
    await expect(checkForUpdate()).resolves.toBeNull()
    await expect(checkDaily()).resolves.toBeUndefined()
    await expect(checkNow()).resolves.toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })
})
