type CronField = { values: number[]; wildcard: boolean }

export type Cron = {
  minutes: CronField
  hours: CronField
  days: CronField
  months: CronField
  weekdays: CronField
}

const MONTHS = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ')
const WEEKDAYS = 'SUN MON TUE WED THU FRI SAT'.split(' ')

function parseField(field: string, min: number, max: number, names: readonly string[] = []): CronField | null {
  const number = (text: string) => /^\d+$/.test(text) ? Number(text) : names.indexOf(text.toUpperCase()) + min
  const values = new Set<number>()
  for (const item of field.split(',')) {
    const match = /^(\*|[\da-z]+)(?:-([\da-z]+))?(?:\/(\d+))?$/i.exec(item)
    if (!match) return null
    const [, first, last, stride] = match
    if (first === undefined) return null
    const from = first === '*' ? min : number(first)
    const to = first === '*' ? max : last === undefined ? from : number(last)
    if (from < min || to > max || from > to || (first === '*' && last !== undefined)) return null
    const step = stride === undefined ? 1 : Number(stride)
    if (!Number.isSafeInteger(step) || step < 1 || (stride !== undefined && first !== '*' && last === undefined)) return null
    for (let value = from; value <= to; value += step) values.add(value)
  }
  return { values: [...values].sort((a, b) => a - b), wildcard: field.startsWith('*') }
}

export const MAX_CRON_LENGTH = 256

export function parseCron(expression: string): Cron | null {
  if (expression.length > MAX_CRON_LENGTH) return null
  const [minute, hour, day, month, weekday, extra] = expression.trim().split(/[ \t]+/)
  if (!minute || !hour || !day || !month || !weekday || extra !== undefined) return null
  const minutes = parseField(minute, 0, 59)
  const hours = parseField(hour, 0, 23)
  const days = parseField(day, 1, 31)
  const months = parseField(month, 1, 12, MONTHS)
  const weekdays = parseField(weekday, 0, 7, WEEKDAYS)
  return minutes && hours && days && months && weekdays ? { minutes, hours, days, months, weekdays } : null
}

function matchesDay(cron: Cron, date: Date): boolean {
  const day = cron.days.values.includes(date.getUTCDate())
  const weekday = date.getUTCDay()
  const week = cron.weekdays.values.includes(weekday) || (weekday === 0 && cron.weekdays.values.includes(7))
  // Cron matches either day field when both are restricted, and both when either starts with *.
  return cron.days.wildcard || cron.weekdays.wildcard ? day && week : day || week
}

// The Gregorian calendar repeats its leap years and weekdays every 400 years.
const GREGORIAN_CYCLE_MONTHS = 400 * 12

export function cronOccurrence(cron: Cron, instant: number, direction: 1 | -1): number | null {
  const local = new Date(instant)
  if (!Number.isFinite(local.getTime())) return null
  // Walk calendar dates in UTC so a skipped local date cannot change a day-of-week match.
  const date = new Date(0)
  date.setUTCFullYear(local.getFullYear(), local.getMonth(), 1)
  const monthEnd = new Date(0)
  for (let offset = 0; offset <= GREGORIAN_CYCLE_MONTHS; offset++) {
    const year = date.getUTCFullYear()
    const month = date.getUTCMonth()
    if (cron.months.values.includes(month + 1)) {
      monthEnd.setUTCFullYear(year, month + 1, 0)
      const lastDay = monthEnd.getUTCDate()
      const first = offset === 0 ? local.getDate() : direction === 1 ? 1 : lastDay
      for (let day = first; day >= 1 && day <= lastDay; day += direction) {
        date.setUTCDate(day)
        if (!matchesDay(cron, date)) continue
        const found = occurrenceOnDay(cron, year, month, day, instant, direction)
        if (found !== null) return found
      }
    }
    date.setUTCMonth(month + direction, 1)
  }
  return null
}

function occurrenceOnDay(cron: Cron, year: number, month: number, day: number, instant: number, direction: 1 | -1): number | null {
  let found: number | null = null
  for (const hour of cron.hours.values) {
    for (const minute of cron.minutes.values) {
      // Date chooses the earlier instant during a fold and shifts nonexistent times through a gap.
      const candidate = new Date(year, month, day, hour, minute)
      if (candidate.getFullYear() !== year || candidate.getMonth() !== month || candidate.getDate() !== day) continue
      const time = candidate.getTime()
      if (direction === 1 && time > instant && (found === null || time < found)) found = time
      if (direction === -1 && time <= instant && (found === null || time > found)) found = time
    }
  }
  return found
}
