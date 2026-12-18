import { z } from 'zod'
import type { UsageWindow } from '@antumi/protocol'
import { fetchUsageJson, UsageFetchError, type UsageReading } from '../../usage-source'
import type { CheckinClaim, CheckinReading, CreditsAuth } from '../agent-adapter'
import { record } from './workbuddy-api'

// WorkBuddy's balance and check-in are on its billing service, the same calls its desktop app makes with the user's sign-in
// (billing/meter). Antumi makes them with a token the user gives it for an account (never one read out of the app's own
// store, which that app keeps encrypted), and says what it read, or why it could not, rather than a number it guessed.

// The billing service of each site, where the app's own client asks (the China one is its API host, copilot.tencent.com).
const ORIGINS: Record<string, string> = { china: 'https://copilot.tencent.com', international: 'https://www.workbuddy.ai' }

// The service an edition's account lives on; null for an edition that has none.
export function workbuddyOrigin(edition: string | null | undefined): string | null {
  return ORIGINS[edition ?? ''] ?? null
}

export type CreditSite = 'china' | 'international'
const siteOf = (auth: CreditsAuth): CreditSite => (auth.origin === ORIGINS.international ? 'international' : 'china')

// Package codes from WorkBuddy's own app (5.11.3), which say whose credits a package holds.
const pkg = (number: string, tail: string) => `TCACA_code_${number}_${tail}`
const FREE_MONTH = pkg('008', 'cfWoLwvjU4')
// A plan's own credits, as the app's usage panel groups them: the paid plans, the international free month and the Pro trials. The
// China site's free month is one too; on the international site it is an extra.
const PLAN = new Set([pkg('002', 'AkiJS3ZHF5'), pkg('005', 'maRGyrHhw1'), pkg('003', 'FAnt7lcmRT'), pkg('023', '4xbGhMrE6q'), pkg('026', 'BaESVICNoi'),
  pkg('027', '0FCGVA6vSa'), pkg('043', '6oIkxT7Z0S'), pkg('035', 'ArVxJcGDsm'), pkg('039', 'KRcQj7wUat'), pkg('040', 'mi9rCYg46x')])
// The extra credits the panel shows beside the plan's, in the list each is kept in: packs bought (paid), the plan's bonus and platform
// rewards (free), and on the international site the free month and gifts.
const PAID_EXTRA = [pkg('009', '0XmEQc2xOf'), pkg('038', 'OhvqZtiPKr'), pkg('036', 'lupO5WgNdG')]
const FREE_EXTRA = [pkg('028', 'NtpWi0jzXs'), pkg('037', 'WxOD3MpI2o'), pkg('007', 'nzdH5h4Nl0'), pkg('029', '6wCGEWquYy'), pkg('030', 'BjSt89qTvr')]
const FREE_EXTRA_INTERNATIONAL = [...FREE_EXTRA, FREE_MONTH, pkg('006', 'DbXS0lrypC')]
// The summary's credit group (Kind) each extra code is counted in, as the app's panel groups them: the plan's bonus, packs bought,
// and rewards (on the international site the free month and gifts too).
const BONUS = [pkg('028', 'NtpWi0jzXs'), pkg('037', 'WxOD3MpI2o')]
const REWARDS = [pkg('007', 'nzdH5h4Nl0'), pkg('029', '6wCGEWquYy'), pkg('030', 'BjSt89qTvr')]
const KIND_CODES: Record<CreditSite, Record<string, readonly string[]>> = {
  china: { plan_bonus: BONUS, addon: PAID_EXTRA, benefit: REWARDS },
  international: { plan_bonus: BONUS, addon: PAID_EXTRA, benefit: [...REWARDS, FREE_MONTH, pkg('006', 'DbXS0lrypC')] }
}
// The service's own time, which its day and its "YYYY-MM-DD HH:MM:SS" times are in.
const SHANGHAI_MS = 8 * 3_600_000

// `client`: the headers of the app's own client, sent with a browser sign-in's calls (workbuddy-signin.ts); none with a token the user gave.
export type { CreditsAuth }

const headers = (auth: CreditsAuth): Record<string, string> => ({
  ...auth.client, Authorization: `Bearer ${auth.token}`, 'X-User-Id': encodeURIComponent(auth.userId), 'Content-Type': 'application/json', Accept: 'application/json'
})

const Envelope = z.looseObject({ code: z.number().optional(), msg: z.string().optional(), data: z.unknown().optional() })

// Keep a reported zero distinct from an absent or invalid capacity.
function capacity(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
  return Number.isFinite(n) && n >= 0 ? n : null
}
const count = (value: unknown): number => capacity(value) ?? 0
const rows = (value: unknown): Array<Record<string, unknown>> => (Array.isArray(value) ? value.filter((each): each is Record<string, unknown> => typeof each === 'object' && each !== null) : [])

export type CreditsSummary = {
  plan: string | null
  // Packages with a total: their credits and what was used of them. left adds the prepaid remainder to what is left of those.
  total: number
  used: number
  left: number
  // Packages with a remainder and no total (a prepaid balance): how many, and what they hold.
  bags: number
  prepaid: number
  // Of total, the credits that are not the plan's own; and the codes of the credits it counts (see below).
  extra: number
  codes: string[]
}

// Credit groups take precedence over package totals. Remainder-only packages add to the balance. The plan's own credits are told from
// the rest as WorkBuddy's usage panel tells them: a group of kind plan_base, else a package of a plan's code or of the subscription the
// summary names.
export function parseSummary(data: unknown, site: CreditSite = 'china'): CreditsSummary | null {
  if (typeof data !== 'object' || data === null) return null
  const summary = record(data)
  const ofPlan = (code: unknown) => typeof code === 'string' && code !== '' && (code === summary.SubscriptionPackageCode || PLAN.has(code) || (site === 'china' && code === FREE_MONTH))
  let total = 0
  let used = 0
  let extra = 0
  let prepaid = 0
  let bags = 0
  let named = false
  const groups = rows(summary.CreditGroups).filter((group) => capacity(group.CycleTotalCapacity) !== null)
  for (const group of groups) {
    named = true
    total += count(group.CycleTotalCapacity)
    used += count(group.CycleUsedCapacity)
    if (group.Kind !== 'plan_base') extra += count(group.CycleTotalCapacity)
  }
  const packages = rows(summary.Packages)
  for (const each of packages) {
    if (capacity(each.CycleTotalCapacity) !== null) {
      named = true
      if (groups.length) continue
      total += count(each.CycleTotalCapacity)
      used += count(each.CycleUsedCapacity)
      if (!ofPlan(each.PackageCode)) extra += count(each.CycleTotalCapacity)
    } else if (capacity(each.CycleRemainCapacity) !== null) {
      named = true
      prepaid += count(each.CycleRemainCapacity)
      bags++
    }
  }
  // What is left of a share is its total less what was used, never more than the total: the package's own remainder is the same
  // number where it is sent, and the groups carry none.
  let left = Math.max(0, total - used) + prepaid
  if (!groups.length && total > 0) {
    let remain = 0
    for (const each of packages) if (capacity(each.CycleTotalCapacity) !== null) remain += capacity(each.CycleRemainCapacity) !== null ? Math.min(count(each.CycleTotalCapacity), count(each.CycleRemainCapacity)) : Math.max(0, count(each.CycleTotalCapacity) - count(each.CycleUsedCapacity))
    left = remain + prepaid
  }
  if (!named) return null
  const plan = typeof summary.SubscriptionPackageName === 'string' ? summary.SubscriptionPackageName.trim() : ''
  // What the summary counts, by code, since nothing else ties it to the lists (it has no ResourceId; a line per code, summing its
  // packages): a package line with a capacity, and every code of an extra kind whose group's total its lines do not account for. A
  // group its lines add up to holds those codes only, so another code of its kind in a list is still added.
  const codes = new Set<string>()
  const lined = new Map<string, number>()
  for (const each of packages) {
    if (typeof each.PackageCode !== 'string' || (capacity(each.CycleTotalCapacity) === null && capacity(each.CycleRemainCapacity) === null)) continue
    codes.add(each.PackageCode)
    lined.set(each.PackageCode, (lined.get(each.PackageCode) ?? 0) + count(each.CycleTotalCapacity))
  }
  for (const group of groups) {
    const kind = KIND_CODES[site][String(group.Kind)] ?? []
    const groupTotal = count(group.CycleTotalCapacity)
    const ofLines = kind.reduce((sum, code) => sum + (lined.get(code) ?? 0), 0)
    if (groupTotal > 0 && ofLines < groupTotal - 1e-6) for (const code of kind) codes.add(code)
  }
  return { plan: plan || null, total, used, left, bags, prepaid, extra, codes: [...codes] }
}

const extraCodes = (site: CreditSite): string[] => [...PAID_EXTRA, ...(site === 'international' ? FREE_EXTRA_INTERNATIONAL : FREE_EXTRA)]

// The extra credits the packages' lists hold beyond the summary, counted as WorkBuddy's usage panel counts them: a package of an extra
// kind the summary does not count, not past its end, one handed out by slices (CapacityType 4) by its day's slice, and none with more
// left than its size. One by slices with no slice counts nothing: its whole cycle is not the day's to spend.
export function extraCredits(packages: readonly Record<string, unknown>[], site: CreditSite, summed: ReadonlySet<string>, now: number): { total: number; left: number } {
  const kinds = new Set(extraCodes(site))
  const seen = new Set<string>()
  let total = 0
  let left = 0
  for (const each of packages) {
    const code = typeof each.PackageCode === 'string' ? each.PackageCode : ''
    if (!kinds.has(code) || summed.has(code)) continue
    // The same package twice (pages that moved while read) is one.
    const id = each.ResourceId === undefined || each.ResourceId === null ? '' : String(each.ResourceId)
    if (id && seen.has(id)) continue
    if (id) seen.add(id)
    const end = endOf(each)
    if (end > 0 && end <= now) continue
    const sliced = Number(each.CapacityType) === 4
    const slice = sliced ? rows(each.SlicePeriodUsageDetails)[0] : undefined
    if (sliced && !slice) continue
    const size = count(slice ? slice.SlicePeriodCapacitySizePrecise : each.CycleCapacitySizePrecise)
    total += size
    left += Math.min(size, count(slice ? slice.SlicePeriodCapacityRemainPrecise : each.CycleCapacityRemainPrecise))
  }
  return { total, left }
}

// When a package's credits are lost: DeductionEndTime (milliseconds), else its ExpiredTime or the cycle's end, which are Shanghai time.
// 0 when it says none.
function endOf(each: Record<string, unknown>): number {
  const at = Number(each.DeductionEndTime)
  if (Number.isFinite(at) && at > 0) return at
  for (const value of [each.ExpiredTime, each.CycleEndTime]) {
    if (typeof value !== 'string' || !value.trim()) continue
    const text = value.trim()
    const parsed = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text) ? Date.parse(`${text.replace(' ', 'T')}+08:00`) : Date.parse(text)
    if (parsed > 0) return parsed
  }
  return 0
}

// What the service answered, as a shape only (the names of what is there, never its values): for the message of a reading that
// found no credits in it, so a difference from what this expects can be seen.
function shapeOf(data: unknown): string {
  if (typeof data !== 'object' || data === null) return typeof data
  const names = (value: Record<string, unknown>) => Object.keys(value).slice(0, 24).join(', ')
  const top = data as Record<string, unknown>
  const first = rows(top.Packages)[0]
  return `${names(top)}${first ? `；Packages 里每项有：${names(first)}` : ''}`
}

async function post(auth: CreditsAuth, path: string, body: Record<string, unknown> = {}): Promise<z.infer<typeof Envelope>> {
  const answer = Envelope.safeParse(await fetchUsageJson(`${auth.origin}${path}`, headers(auth), JSON.stringify(body)))
  if (!answer.success) throw new UsageFetchError('request-failed', 'WorkBuddy 的回答无法识别')
  return answer.data
}

// The packages of the given kinds in one of the account's two lists, asked as WorkBuddy's app asks: in use or used up (Status 0 and
// 3), up to ten pages of 200; one longer than that is not read. The service refuses a list that names no kinds.
async function listed(auth: CreditsAuth, path: string, codes: readonly string[], more: Record<string, unknown>): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = []
  let claimed = 0
  for (let page = 1; page <= 10; page++) {
    const answer = await post(auth, path, { PageNumber: page, PageSize: 200, Status: [0, 3], PackageCodes: codes, ...more })
    if (answer.code !== undefined && answer.code !== 0) throw new UsageFetchError('request-failed', `WorkBuddy 回了错误码 ${answer.code}`)
    const data = record(answer.data)
    // An empty list says so ({"Accounts":[],"TotalCount":0}); one without Accounts is not read.
    if (!Array.isArray(data.Accounts)) throw new UsageFetchError('request-failed', 'WorkBuddy 的积分包列表里没有 Accounts')
    const got = rows(data.Accounts)
    out.push(...got)
    claimed = count(data.TotalCount)
    if (got.length < 200 || out.length >= claimed) return out
  }
  // Ten full pages and more said to follow: a part of the list is not a reading of it.
  if (out.length < claimed) throw new UsageFetchError('request-failed', `WorkBuddy 的积分包列表有 ${claimed} 个，超出能读的页数`)
  return out
}

// Both lists or nothing: a part would be a number neither the service nor its app gives. Null when either cannot be read.
async function listedExtra(auth: CreditsAuth, site: CreditSite, summed: ReadonlySet<string>, now: number): Promise<{ total: number; left: number } | null> {
  const day = new Date(now + SHANGHAI_MS).toISOString().slice(0, 10)
  // Settled, not raced: no request outlives the reading.
  const [paid, free] = await Promise.allSettled([
    listed(auth, '/billing/meter/get-user-resource-paid-packages', PAID_EXTRA, { NeedRenewInfo: true }),
    listed(auth, '/billing/meter/get-user-resource-free-packages', site === 'international' ? FREE_EXTRA_INTERNATIONAL : FREE_EXTRA,
      { SlicePeriodStartTime: `${day} 00:00:00`, SlicePeriodEndTime: `${day} 23:59:59` })
  ])
  if (paid.status === 'rejected' || free.status === 'rejected') return null
  return extraCredits([...paid.value, ...free.value], site, summed, now)
}

export type CreditsReading = Extract<UsageReading, { signedIn: true }> & { left: number; total: number }

export async function creditsReading(auth: CreditsAuth, now = Date.now()): Promise<CreditsReading> {
  const answer = await post(auth, '/billing/meter/get-user-resource-summary')
  if (answer.code !== undefined && answer.code !== 0) throw new UsageFetchError('request-failed', `WorkBuddy 回了错误码 ${answer.code}${answer.msg ? `：${answer.msg}` : ''}`)
  const site = siteOf(auth)
  const summary = parseSummary(answer.data, site)
  if (!summary) throw new UsageFetchError('request-failed', `WorkBuddy 的余额回答里没有认得出的积分包，无法读出余额。它回答的内容有：${shapeOf(answer.data)}`)
  const { plan, bags, prepaid } = summary
  let { total, left } = summary
  // A summary can leave out extra credits (its bonus, packs bought, rewards) that only the packages' lists hold: WorkBuddy's own usage
  // panel counts them, and the service goes on serving the account on them once the plan's are spent. The lists are asked unless the
  // summary counts every extra kind already; lists that cannot be read leave the summary's numbers.
  if (total > 0 && !extraCodes(site).every((code) => summary.codes.includes(code))) {
    const more = await listedExtra(auth, site, new Set(summary.codes), now)
    if (more) {
      total += more.total
      left += more.left
    }
  }
  // A zero total has no share to rank by, except remainder-only packages with nothing left: those are spent.
  const spent = total === 0 && bags > 0 && left === 0
  if (total === 0 && !spent) return { signedIn: true, plan, left, total, windows: [] }
  // The share used of every credit the account holds, a prepaid remainder counted as credits not used yet: the account is out only once
  // all of them are. Rounding must not reach 100 while any credit is left: 1 of 10,100 would read as spent and switch the account out.
  const ceiling = left > 0 ? 99.9 : 100
  const usedPercent = spent ? 100 : Math.min(ceiling, Math.max(0, Math.round((1 - left / (total + prepaid)) * 1000) / 10))
  const window: UsageWindow = { kind: 'monthly', model: null, usedPercent, windowMinutes: 43200, resetsAt: null }
  return { signedIn: true, plan, left, total, windows: [window] }
}

const Status = z.looseObject({
  active: z.boolean().optional(),
  today_checked_in: z.boolean().optional(),
  todayCheckedIn: z.boolean().optional(),
  streak_days: z.number().optional()
})

// A missing field does not mean the account can check in.
export async function checkinStatus(auth: CreditsAuth): Promise<CheckinReading | null> {
  const answer = await post(auth, '/v2/billing/meter/checkin-activity-status')
  // 1001 is the day already claimed, said as the status's own code; the streak is not part of that answer.
  if (answer.code === 1001) return { active: null, checkedIn: true, streakDays: null }
  if (answer.code !== undefined && answer.code !== 0) throw checkinError(answer.code)
  const status = Status.safeParse(answer.data).data
  if (!status) return null
  const checkedIn = status.today_checked_in ?? status.todayCheckedIn
  if (checkedIn === undefined) return null
  return { active: status.active ?? null, checkedIn, streakDays: status.streak_days ?? null }
}

const Claimed = z.looseObject({ credit: z.number().optional(), streak_days: z.number().optional() })
const NOT_CLAIMED: Record<number, 'already-claimed' | 'not-eligible' | 'event-ended'> = { 1001: 'already-claimed', 1002: 'not-eligible', 1003: 'event-ended' }

function checkinError(code: number): UsageFetchError {
  // The server's free-form message can include credentials or account data.
  return new UsageFetchError('request-failed', `WorkBuddy 签到接口错误码 ${code}`, Number.isSafeInteger(code) ? { serviceCode: code } : undefined)
}

export async function claimCheckin(auth: CreditsAuth): Promise<CheckinClaim> {
  const answer = await post(auth, '/v2/billing/meter/daily-checkin')
  if (answer.code !== undefined && answer.code !== 0) {
    const reason = NOT_CLAIMED[answer.code]
    if (reason) return { claimed: false, reason }
    throw checkinError(answer.code)
  }
  const claimed = Claimed.safeParse(answer.data).data
  return { claimed: true, credit: claimed?.credit ?? null, streakDays: claimed?.streak_days ?? null }
}

function creditText(amount: number): string {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 4, useGrouping: false }).format(amount)
}

export function workbuddyUsage(auth: (home: string | undefined) => CreditsAuth | 'own' | null): (home?: string) => Promise<UsageReading> {
  return async (home) => {
    const found = auth(home)
    if (found === 'own') return { signedIn: false }
    if (found === null) return { signedIn: true, windows: [], plan: null }
    const { left, total: _total, ...reading } = await creditsReading(found)
    return { ...reading, wallet: { balance: creditText(left), hasCredits: left > 0, unlimited: false } }
  }
}
