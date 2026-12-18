import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { isValidSchedule, latestOccurrenceAtOrBefore, nextOccurrence, Routine, RoutineList, RoutineSchedule } from './routine'

const at = (year: number, month: number, day: number, hour: number, minute = 0) => new Date(year, month - 1, day, hour, minute).getTime()

describe('nextOccurrence', () => {
  it('names the time today when it is still to come, else tomorrow', () => {
    const daily: RoutineSchedule = { kind: 'daily', time: '09:00' }
    expect(nextOccurrence(daily, at(2026, 10, 4, 8, 59))).toBe(at(2026, 10, 4, 9))
    expect(nextOccurrence(daily, at(2026, 10, 4, 9, 0))).toBe(at(2026, 10, 5, 9))
    expect(nextOccurrence(daily, at(2026, 10, 4, 9, 1))).toBe(at(2026, 10, 5, 9))
  })

  it('skips the weekend for a weekdays schedule', () => {
    // 2026-10-03 is a Saturday.
    expect(nextOccurrence({ kind: 'weekdays', time: '09:00' }, at(2026, 10, 3, 10))).toBe(at(2026, 10, 5, 9))
    expect(nextOccurrence({ kind: 'weekdays', time: '09:00' }, at(2026, 10, 2, 10))).toBe(at(2026, 10, 5, 9))
  })

  it('finds the named weekday up to a week out', () => {
    // 2026-10-04 is a Sunday; 3 is Wednesday.
    expect(nextOccurrence({ kind: 'weekly', days: [3], time: '18:30' }, at(2026, 10, 4, 12))).toBe(at(2026, 10, 7, 18, 30))
    expect(nextOccurrence({ kind: 'weekly', days: [0], time: '18:30' }, at(2026, 10, 4, 19))).toBe(at(2026, 10, 11, 18, 30))
    expect(nextOccurrence({ kind: 'weekly', days: [0, 3], time: '18:30' }, at(2026, 10, 4, 18, 30))).toBe(at(2026, 10, 7, 18, 30))
  })

  it('aligns hourly runs to midnight and wraps to the next day', () => {
    expect(nextOccurrence({ kind: 'hourly', every: 1 }, at(2026, 10, 4, 8, 30))).toBe(at(2026, 10, 4, 9))
    expect(nextOccurrence({ kind: 'hourly', every: 3 }, at(2026, 10, 4, 8, 30))).toBe(at(2026, 10, 4, 9))
    expect(nextOccurrence({ kind: 'hourly', every: 3 }, at(2026, 10, 4, 9, 0))).toBe(at(2026, 10, 4, 12))
    expect(nextOccurrence({ kind: 'hourly', every: 12 }, at(2026, 10, 4, 12, 0))).toBe(at(2026, 10, 5, 0))
    expect(nextOccurrence({ kind: 'hourly', every: 1 }, at(2026, 10, 4, 23, 30))).toBe(at(2026, 10, 5, 0))
  })

  it('runs at the specified minute of each eligible hour and wraps after midnight', () => {
    const hourly: RoutineSchedule = { kind: 'hourly', every: 2, minute: 12 }
    expect(nextOccurrence(hourly, at(2026, 10, 4, 8, 11))).toBe(at(2026, 10, 4, 8, 12))
    expect(nextOccurrence(hourly, at(2026, 10, 4, 8, 12))).toBe(at(2026, 10, 4, 10, 12))
    expect(nextOccurrence(hourly, at(2026, 10, 4, 23, 59))).toBe(at(2026, 10, 5, 0, 12))
  })

  it('names nothing for a manual or malformed schedule', () => {
    expect(nextOccurrence({ kind: 'manual' }, at(2026, 10, 4, 8))).toBeNull()
    expect(nextOccurrence({ kind: 'daily', time: '25:00' }, at(2026, 10, 4, 8))).toBeNull()
    expect(nextOccurrence({ kind: 'daily', time: '9:00' }, at(2026, 10, 4, 8))).toBeNull()
    expect(nextOccurrence({ kind: 'weekly', days: [], time: '09:00' }, at(2026, 10, 4, 8))).toBeNull()
    expect(nextOccurrence({ kind: 'weekly', days: [7], time: '09:00' }, at(2026, 10, 4, 8))).toBeNull()
    expect(nextOccurrence({ kind: 'hourly', every: 5 }, at(2026, 10, 4, 8))).toBeNull()
  })
})

describe('latestOccurrenceAtOrBefore', () => {
  it('names the most recent time at or before now, which a sleeping computer makes up for', () => {
    const daily: RoutineSchedule = { kind: 'daily', time: '09:00' }
    expect(latestOccurrenceAtOrBefore(daily, at(2026, 10, 4, 9, 0))).toBe(at(2026, 10, 4, 9))
    expect(latestOccurrenceAtOrBefore(daily, at(2026, 10, 4, 8, 59))).toBe(at(2026, 10, 3, 9))
    expect(latestOccurrenceAtOrBefore({ kind: 'weekdays', time: '09:00' }, at(2026, 10, 4, 12))).toBe(at(2026, 10, 2, 9))
    expect(latestOccurrenceAtOrBefore({ kind: 'hourly', every: 3 }, at(2026, 10, 4, 0, 30))).toBe(at(2026, 10, 4, 0))
    expect(latestOccurrenceAtOrBefore({ kind: 'hourly', every: 6 }, at(2026, 10, 4, 5, 30))).toBe(at(2026, 10, 4, 0))
    expect(latestOccurrenceAtOrBefore({ kind: 'manual' }, at(2026, 10, 4, 5))).toBeNull()
  })

  it('catches up to the latest eligible minute, including from the prior day', () => {
    const hourly: RoutineSchedule = { kind: 'hourly', every: 2, minute: 12 }
    expect(latestOccurrenceAtOrBefore(hourly, at(2026, 10, 5, 0, 11))).toBe(at(2026, 10, 4, 22, 12))
    expect(latestOccurrenceAtOrBefore(hourly, at(2026, 10, 5, 0, 12))).toBe(at(2026, 10, 5, 0, 12))
  })

  it('is the inverse of nextOccurrence', () => {
    const weekly: RoutineSchedule = { kind: 'weekly', days: [1, 4], time: '07:15' }
    const next = nextOccurrence(weekly, at(2026, 10, 4, 0))!
    expect(latestOccurrenceAtOrBefore(weekly, next)).toBe(next)
    expect(nextOccurrence(weekly, next - 1)).toBe(next)
    expect(latestOccurrenceAtOrBefore(weekly, next - 1)).toBeLessThan(next)
  })
})

describe('hourly schedule schema', () => {
  it('keeps existing schedules without a minute on the hour', () => {
    const stored = { kind: 'hourly', every: 2 }
    const parsed = RoutineSchedule.parse(stored)
    expect(parsed).toEqual(stored)
    expect(nextOccurrence(parsed, at(2026, 10, 4, 9))).toBe(at(2026, 10, 4, 10))
  })

  it.each([0, 59])('accepts boundary minute %i', (minute) => {
    const schedule = { kind: 'hourly', every: 1, minute } as const
    expect(RoutineSchedule.parse(schedule)).toEqual(schedule)
    expect(nextOccurrence(schedule, at(2026, 10, 4, 8, 59))).toBe(at(2026, 10, 4, 9, minute))
  })

  it.each([-1, 60, 12.5])('rejects invalid minute %s', (minute) => {
    const schedule = { kind: 'hourly', every: 1, minute } as const
    expect(RoutineSchedule.safeParse(schedule).success).toBe(false)
    expect(isValidSchedule(schedule)).toBe(false)
  })
})

describe('isValidSchedule', () => {
  it('accepts manual and anything that names a time', () => {
    expect(isValidSchedule({ kind: 'manual' })).toBe(true)
    expect(isValidSchedule({ kind: 'daily', time: '00:00' })).toBe(true)
    expect(isValidSchedule({ kind: 'weekly', days: [], time: '09:00' })).toBe(false)
    expect(isValidSchedule({ kind: 'hourly', every: 7 })).toBe(false)
  })
})

describe('across a change of clocks', () => {
  const tz = process.env.TZ
  beforeAll(() => {
    process.env.TZ = 'America/New_York'
  })
  afterAll(() => {
    if (tz === undefined) delete process.env.TZ
    else process.env.TZ = tz
  })

  it('runs an hour late, once, at a time the spring-forward day skips', () => {
    // 2026-03-08: 02:00 becomes 03:00.
    const next = nextOccurrence({ kind: 'daily', time: '02:30' }, at(2026, 3, 8, 0))!
    const when = new Date(next)
    expect([when.getDate(), when.getHours(), when.getMinutes()]).toEqual([8, 3, 30])
    const after = new Date(nextOccurrence({ kind: 'daily', time: '02:30' }, next)!)
    expect([after.getDate(), after.getHours(), after.getMinutes()]).toEqual([9, 2, 30])
  })

  it('keeps Cron occurrences ordered and unique when the clocks advance', () => {
    const schedule = { kind: 'cron', expression: '0,30 2,3 * * *' } as const
    const first = nextOccurrence(schedule, at(2026, 3, 8, 0))!
    const second = nextOccurrence(schedule, first)!
    expect([first, second]).toEqual([at(2026, 3, 8, 3), at(2026, 3, 8, 3, 30)])
    expect(nextOccurrence(schedule, second)).toBe(at(2026, 3, 9, 2))
    expect(latestOccurrenceAtOrBefore(schedule, at(2026, 3, 8, 3, 15))).toBe(first)
  })

  it('uses the first instant for a repeated Cron wall-clock time', () => {
    const schedule = { kind: 'cron', expression: '30 1 * * *' } as const
    const first = at(2026, 11, 1, 1, 30)
    expect(nextOccurrence(schedule, at(2026, 11, 1, 0))).toBe(first)
    expect(nextOccurrence(schedule, first)).toBe(at(2026, 11, 2, 1, 30))
    expect(latestOccurrenceAtOrBefore(schedule, first + 3_600_000)).toBe(first)
  })

  it('runs once at a time the fall-back day has twice', () => {
    // 2026-11-01: 02:00 becomes 01:00 again.
    const first = nextOccurrence({ kind: 'daily', time: '01:30' }, at(2026, 11, 1, 0))!
    const second = nextOccurrence({ kind: 'daily', time: '01:30' }, first)!
    expect(new Date(first).getDate()).toBe(1)
    expect(new Date(second).getDate()).toBe(2)
    // The hourly schedule has a slot for each hour the day counts, including the repeated one.
    const hours: number[] = []
    for (let time = at(2026, 11, 1, 0); time < at(2026, 11, 2, 0); time = nextOccurrence({ kind: 'hourly', every: 1 }, time)!) hours.push(time)
    expect(hours.length).toBe(24)
  })
})

describe('RoutineList', () => {
  const routine = {
    id: '00000000-0000-4000-8000-000000000001',
    title: '日报',
    enabled: true,
    schedule: { kind: 'daily', time: '09:00' },
    target: { kind: 'new', agent: 'auto', projectPaths: [], text: '写日报' },
    nextRunAt: 1,
    lastFiredAt: null,
    unread: 0,
    lastRun: null,
    createdAt: 0,
    updatedAt: 0
  }

  it('drops a routine this client does not understand and keeps the rest', () => {
    const odd = { ...routine, id: '00000000-0000-4000-8000-000000000002', schedule: { kind: 'lunar', phase: 'full' } }
    expect(RoutineList.parse([routine, odd]).map((each) => each.id)).toEqual([routine.id])
    expect(Routine.parse(routine).target).toMatchObject({ kind: 'new', agent: 'auto' })
  })

  it('takes a routine that runs a saved agent, which a client from before leaves out', () => {
    const profileId = '00000000-0000-4000-8000-000000000009'
    const agents = { ...routine, id: '00000000-0000-4000-8000-000000000003', target: { kind: 'profile', profileId, into: 'new', projectPaths: [], text: '巡视' } }
    expect(RoutineList.parse([routine, agents]).map((each) => each.target.kind)).toEqual(['new', 'profile'])
    expect(Routine.parse(agents).target).toEqual({ kind: 'profile', profileId, into: 'new', projectPaths: [], text: '巡视' })
    // The model is the agent's own: a routine names none for it.
    expect(Routine.parse({ ...agents, target: { ...agents.target, model: 'opus' } }).target).not.toHaveProperty('model')
    expect(Routine.safeParse({ ...agents, target: { ...agents.target, into: 'elsewhere' } }).success).toBe(false)
    // What a client from before knows of targets: it reads the list one routine at a time.
    const Before = Routine.extend({ target: z.object({ kind: z.literal('new') }) })
    const list = (routines: unknown[]) => routines.flatMap((each) => { const parsed = Before.safeParse(each); return parsed.success ? [parsed.data.id] : [] })
    expect(list([routine, agents])).toEqual([routine.id])
  })
})

describe('Cron routines', () => {
  const at = (year: number, month: number, day: number, hour = 0, minute = 0) => new Date(year, month - 1, day, hour, minute).getTime()
  const cron = (expression: string) => ({ kind: 'cron', expression } as const)

  it('finds a monthly run in both directions and excludes the starting instant from the next run', () => {
    const schedule = cron('0 9 1 * *')
    expect(nextOccurrence(schedule, at(2026, 12, 1, 9))).toBe(at(2027, 1, 1, 9))
    expect(latestOccurrenceAtOrBefore(schedule, at(2027, 1, 30))).toBe(at(2027, 1, 1, 9))
  })

  it('handles month ends and the eight years between leap days at a century boundary', () => {
    expect(nextOccurrence(cron('0 9 31 * *'), at(2027, 4, 1))).toBe(at(2027, 5, 31, 9))
    expect(nextOccurrence(cron('0 9 29 FEB *'), at(2096, 2, 29, 9))).toBe(at(2104, 2, 29, 9))
    expect(latestOccurrenceAtOrBefore(cron('0 9 29 FEB *'), at(2104, 2, 28))).toBe(at(2096, 2, 29, 9))
  })

  it('keeps scheduling leap days restricted to a weekday across decades', () => {
    const schedule = cron('0 9 29 2 */7')
    expect(nextOccurrence(schedule, at(2032, 2, 29, 9))).toBe(at(2060, 2, 29, 9))
    expect(latestOccurrenceAtOrBefore(schedule, at(2060, 2, 28))).toBe(at(2032, 2, 29, 9))
  })

  it('accepts lists, ranges, steps, day names and both Sunday numbers', () => {
    expect(nextOccurrence(cron('5,10-30/10 9 * JAN mon-fri'), at(2027, 1, 1, 9, 10))).toBe(at(2027, 1, 1, 9, 20))
    expect(nextOccurrence(cron('*/15 9 * * 0,7'), at(2027, 1, 3, 9))).toBe(at(2027, 1, 3, 9, 15))
  })

  it('matches either restricted day field and honors the other field when one starts with a wildcard', () => {
    const schedule = cron('0 9 1 * MON')
    expect(nextOccurrence(schedule, at(2027, 1, 1))).toBe(at(2027, 1, 1, 9))
    expect(nextOccurrence(schedule, at(2027, 1, 1, 9))).toBe(at(2027, 1, 4, 9))
    expect(nextOccurrence(cron('0 9 */2 * MON'), at(2027, 1, 1))).toBe(at(2027, 1, 11, 9))
  })

  it.each(['@daily', '0 0 9 * * *', '60 9 * * *', '0 9 * * 8', '*/0 9 * * *', '0 9 * NOV-FEB *', '0, 9 * * *', '0 9 31 FEB *'])('rejects %s', (expression) => {
    expect(isValidSchedule(cron(expression))).toBe(false)
  })
})
