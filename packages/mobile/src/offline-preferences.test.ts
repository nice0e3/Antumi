import { describe, expect, it } from 'vitest'
import { offlinePreference } from './offline-preferences'
import type { Computer } from './storage'

function computer(key: string, extra: Partial<Computer> = {}): Computer {
  return { key, name: key, port: 7820, hosts: [], bridges: [], deviceId: key, access: 'view', pairedAt: 1, lastOnlineAt: null, ...extra }
}

describe('offline notice preferences per pairing', () => {
  it('reads a pairing\'s own choice and never another\'s', () => {
    expect(offlinePreference(computer('a', { offlineAlerts: true, offlineRecovery: true }))).toEqual({ alerts: true, recovery: true })
    expect(offlinePreference(computer('b', { offlineAlerts: false, offlineRecovery: true }))).toEqual({ alerts: false, recovery: false })
    expect(offlinePreference(null)).toEqual({ alerts: false, recovery: false })
  })

  it('defaults to off for a pairing made before the choice was kept', () => {
    expect(offlinePreference(computer('c'))).toEqual({ alerts: false, recovery: false })
  })

  it('reads recovery only when notices are on', () => {
    expect(offlinePreference(computer('d', { offlineAlerts: false, offlineRecovery: true }))).toEqual({ alerts: false, recovery: false })
    expect(offlinePreference(computer('e', { offlineAlerts: true, offlineRecovery: false }))).toEqual({ alerts: true, recovery: false })
  })
})
