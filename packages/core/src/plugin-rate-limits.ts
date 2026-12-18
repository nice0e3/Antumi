import { PluginHostError } from './plugin-host'

const HOUR = 60 * 60_000

// How often each plugin may do what reaches the user's agents, quota or attention, or rewrites a
// file on each call, per hour (docs/PLUGIN-SYSTEM-PLAN.md, 写操作的约束). Everything else a plugin
// does is free.
export const PLUGIN_RATE_LIMITS = {
  message: 30,
  // Context added to messages people send: ordinary use matches many an hour, and it costs no one's quota.
  promptContext: 120,
  conversation: 10,
  task: 60,
  model: 60,
  notification: 10,
  routine: 10,
  // Views a plugin says changed (ui.refresh): each one sends every client showing it back for it.
  refresh: 30,
  // Badges set (ui.setBadge): each one tells every desktop and rewrites the badges file.
  badge: 600,
  // Its own data written (storage.set, storage.delete): each one rewrites the plugin's data file.
  storage: 1200
} as const
export type PluginRateBucket = keyof typeof PLUGIN_RATE_LIMITS

// A sliding window: the times still inside it, and whether one more fits.
export function admit(times: readonly number[], now: number, limit: number, windowMs = HOUR): { admitted: boolean; times: number[] } {
  const kept = times.filter((at) => at > now - windowMs)
  return kept.length < limit ? { admitted: true, times: [...kept, now] } : { admitted: false, times: kept }
}

// In memory: a restart of core starts every plugin's hour afresh, which is no worse than the limit.
export class PluginRateLimits {
  private readonly taken = new Map<string, number[]>()

  constructor(private readonly now: () => number = Date.now, private readonly limits: Record<PluginRateBucket, number> = PLUGIN_RATE_LIMITS) {}

  // Counts the attempt, refused or not, and throws rate-limited past the limit.
  take(plugin: string, bucket: PluginRateBucket): void {
    const key = `${plugin}\n${bucket}`
    const { admitted, times } = admit(this.taken.get(key) ?? [], this.now(), this.limits[bucket])
    if (times.length) this.taken.set(key, times)
    else this.taken.delete(key)
    if (!admitted) throw new PluginHostError('rate-limited', `插件每小时最多 ${this.limits[bucket]} 次（${bucket}）`)
  }
}
