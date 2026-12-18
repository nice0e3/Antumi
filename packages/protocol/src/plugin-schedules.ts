import { z } from 'zod'
import { MAX_CRON_LENGTH, parseCron } from './cron'

export const MIN_PLUGIN_SCHEDULE_MINUTES = 5
export const PluginScheduleId = z.string().regex(/^[a-z][a-zA-Z0-9-]{0,31}$/)

// Whether a cron expression ever fires twice within the minimum: its minutes, around the hour,
// are never closer than that (two hours apart are at least an hour apart).
function cronSpaced(expression: string): boolean {
  const cron = parseCron(expression)
  if (!cron) return false
  const minutes = cron.minutes.values
  if (minutes.length < 2) return true
  let previous = (minutes.at(-1) ?? 0) - 60
  for (const minute of minutes) {
    if (minute - previous < MIN_PLUGIN_SCHEDULE_MINUTES) return false
    previous = minute
  }
  return true
}

// A timed trigger (contributes.schedules): every so many minutes, or at what a 5-field cron names.
export const PluginSchedule = z.union([
  z.strictObject({ id: PluginScheduleId, every: z.number().int().min(MIN_PLUGIN_SCHEDULE_MINUTES).max(7 * 24 * 60) }),
  z.strictObject({ id: PluginScheduleId, cron: z.string().max(MAX_CRON_LENGTH).refine(cronSpaced, { message: `A cron schedule must be valid and fire at most every ${MIN_PLUGIN_SCHEDULE_MINUTES} minutes` }) })
])
export type PluginSchedule = z.infer<typeof PluginSchedule>
