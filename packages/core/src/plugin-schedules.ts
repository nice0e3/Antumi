import { isDeepStrictEqual } from 'node:util'
import { nextOccurrence, type PluginManifest, type PluginSchedule } from '@antumi/protocol'

// setTimeout takes at most this; a later time is waited for in more than one go.
const MAX_DELAY = 2 ** 31 - 1

// A schedule's time after `from`: `every` that many minutes on, a cron at its next time. Null for
// a cron with none (the manifest check keeps those out).
export function nextDue(schedule: PluginSchedule, from: number): number | null {
  if ('every' in schedule) return from + schedule.every * 60_000
  // The routines' own: a cron expression means the same here.
  return nextOccurrence({ kind: 'cron', expression: schedule.cron }, from)
}

// After one fired at `now`: an interval keeps its beat unless that is already past (the machine
// slept through it), then goes on from now; a cron goes to its next time after now. Nothing missed
// is replayed.
export function dueAfter(schedule: PluginSchedule, due: number, now: number): number | null {
  if ('every' in schedule) {
    const step = schedule.every * 60_000
    return due + step > now ? due + step : now + step
  }
  return nextDue(schedule, now)
}

export type ScheduleTarget = { id: string; manifest: PluginManifest; features: readonly string[] | undefined }
type Entry = { plugin: string; schedule: PluginSchedule; due: number }

// The timers of every enabled plugin's contributes.schedules, behind one timeout armed for the
// earliest of them. With no schedule to keep there is no timer at all.
export class PluginSchedules {
  private entries = new Map<string, Entry>()
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly due: (plugin: string, schedule: string) => void, private readonly now: () => number = () => Date.now()) {}

  // For the plugins as they stand: a schedule that is new starts counting now, one that carries
  // on keeps its time, one that is gone stops.
  rebuild(targets: readonly ScheduleTarget[]): void {
    const now = this.now()
    const next = new Map<string, Entry>()
    for (const { id, manifest, features } of targets) {
      // Its SDK said it does not take schedules: they would only fail.
      if (features && !features.includes('schedule')) continue
      for (const schedule of manifest.contributes.schedules ?? []) {
        const key = `${id}\n${schedule.id}`
        const kept = this.entries.get(key)
        if (kept && isDeepStrictEqual(kept.schedule, schedule)) { next.set(key, kept); continue }
        const due = nextDue(schedule, now)
        if (due !== null) next.set(key, { plugin: id, schedule, due })
      }
    }
    this.entries = next
    this.arm()
  }

  stop(): void {
    this.entries = new Map()
    clearTimeout(this.timer)
    this.timer = undefined
  }

  get armed(): boolean { return this.timer !== undefined }

  private arm(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.entries.size === 0) return
    const earliest = Math.min(...[...this.entries.values()].map((entry) => entry.due))
    this.timer = setTimeout(() => this.fire(), Math.min(MAX_DELAY, Math.max(0, earliest - this.now())))
    this.timer.unref()
  }

  private fire(): void {
    this.timer = undefined
    const now = this.now()
    for (const [key, entry] of [...this.entries]) {
      if (entry.due > now) continue
      const due = dueAfter(entry.schedule, entry.due, now)
      if (due === null) this.entries.delete(key)
      else this.entries.set(key, { ...entry, due })
      try { this.due(entry.plugin, entry.schedule.id) } catch (error) { console.error('[antumi-core] a plugin schedule could not be queued:', error instanceof Error ? error.message : error) }
    }
    this.arm()
  }
}
