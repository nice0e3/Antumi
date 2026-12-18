import type { Computer } from './storage'

// What one pairing chose for the computer-offline notice. Kept per computer, so changing A never
// turns on B's notice.

export type OfflinePreference = { alerts: boolean; recovery: boolean }

type Choice = Partial<Pick<Computer, 'offlineAlerts' | 'offlineRecovery'>>

export function offlinePreference(computer: Choice | null | undefined): OfflinePreference {
  const alerts = computer?.offlineAlerts ?? false
  return { alerts, recovery: alerts && (computer?.offlineRecovery ?? false) }
}
