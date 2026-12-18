import { z } from 'zod'
import type { UsageWindow } from '@antumi/protocol'
import { UsageFetchError } from '../usage-source'
import { fetchPlanJson, planOrigin, type PlanUsageReader } from './plan-usage-reader'

// MiniMax's Token Plan (formerly Coding Plan): what is left of each model's 5-hour and weekly
// allowance, read with the plan's key from the host the key belongs to.
const HOSTS: Readonly<Record<string, string>> = { 'api.minimaxi.com': 'https://api.minimaxi.com', 'api.minimax.io': 'https://api.minimax.io' }
const PATH = '/v1/token_plan/remains'
// The older path, for a host that does not serve the documented one yet.
const LEGACY_PATH = '/v1/api/openplatform/coding_plan/remains'

const num = z.number().finite().optional().catch(undefined)
const text = z.string().optional().catch(undefined)

const Remain = z.looseObject({
  model_name: text,
  start_time: num,
  end_time: num,
  remains_time: num,
  current_interval_total_count: num,
  current_interval_usage_count: num,
  current_interval_remaining_percent: num,
  current_interval_used_percent: num,
  current_weekly_total_count: num,
  current_weekly_usage_count: num,
  weekly_start_time: num,
  weekly_end_time: num,
  weekly_remains_time: num,
  current_weekly_remaining_percent: num,
  current_weekly_used_percent: num
})
type Remain = z.infer<typeof Remain>

const Body = z.looseObject({
  base_resp: z.looseObject({ status_code: num, status_msg: text }).optional().catch(undefined),
  model_remains: z.array(z.unknown()).optional().catch(undefined),
  current_subscribe_title: text,
  plan_name: text,
  combo_title: text,
  current_plan_title: text
})
type Body = z.infer<typeof Body>

// Epoch milliseconds, or seconds where the number is too small to be milliseconds.
const epochMs = (value: number | undefined) => (value === undefined || value <= 0 ? undefined : value < 1e12 ? value * 1000 : value)
// What is left of a window: milliseconds, or seconds where small.
const durationMs = (value: number | undefined) => (value === undefined || value < 0 ? undefined : value > 1e6 ? value : value * 1000)
const clamp = (value: number) => Math.min(100, Math.max(0, value))

// The `usage_count` fields hold what is left, whatever the name says. A plan billed in credits
// sends zero counts and only the percentages.
function usedPercent(used: number | undefined, remaining: number | undefined, total: number | undefined, left: number | undefined): number | null {
  if (used !== undefined) return clamp(used)
  if (remaining !== undefined) return clamp(100 - remaining)
  if (total !== undefined && total > 0 && left !== undefined) return clamp(((total - left) / total) * 100)
  return null
}

function windowOf(kind: 'session' | 'weekly', fields: { used: number | null; start?: number; end?: number; remains?: number }, now: number): UsageWindow | null {
  if (fields.used === null) return null
  const start = epochMs(fields.start)
  const end = epochMs(fields.end)
  const span = start !== undefined && end !== undefined && end > start ? Math.round((end - start) / 60_000) : 0
  const remains = durationMs(fields.remains)
  const resetsAt = end !== undefined && end > now ? end : remains !== undefined ? now + remains : null
  return { kind, model: null, usedPercent: fields.used, windowMinutes: span > 0 ? span : kind === 'session' ? 300 : 10_080, resetsAt }
}

function windowsOf(remain: Remain, now: number): UsageWindow[] {
  const session = windowOf('session', {
    used: usedPercent(remain.current_interval_used_percent, remain.current_interval_remaining_percent, remain.current_interval_total_count, remain.current_interval_usage_count),
    start: remain.start_time, end: remain.end_time, remains: remain.remains_time
  }, now)
  const weekly = windowOf('weekly', {
    used: usedPercent(remain.current_weekly_used_percent, remain.current_weekly_remaining_percent, remain.current_weekly_total_count, remain.current_weekly_usage_count),
    start: remain.weekly_start_time, end: remain.weekly_end_time, remains: remain.weekly_remains_time
  }, now)
  return [session, weekly].filter((window) => window !== null)
}

const AUTH_MESSAGE = /invalid.*(key|token)|api.?key|unauthori[sz]ed|authenticat|login/i

export function parseMiniMaxRemains(raw: unknown, now: number): { windows: UsageWindow[]; plan: string | null } {
  const outer = Body.safeParse(raw).data
  const nested = outer && outer.model_remains === undefined ? Body.safeParse(outer.data).data : undefined
  const body: Body | undefined = nested?.model_remains !== undefined ? { ...nested, base_resp: nested.base_resp ?? outer?.base_resp } : outer
  const status = body?.base_resp?.status_code
  if (status !== undefined && status !== 0) {
    const message = body?.base_resp?.status_msg ?? `MiniMax answered status ${status}`
    throw new UsageFetchError(status === 1004 || AUTH_MESSAGE.test(message) ? 'auth-expired' : 'request-failed', message)
  }
  if (!body?.model_remains) throw new UsageFetchError('request-failed', 'MiniMax 的额度响应无法识别')
  const remains = body.model_remains.flatMap((entry) => { const remain = Remain.safeParse(entry); return remain.success ? [remain.data] : [] })
  // The text models' allowance is the plan's; image, video and speech have their own.
  const general = remains.find((remain) => remain.model_name?.toLowerCase().startsWith('minimax-m')) ?? remains[0]
  const plan = [body.current_subscribe_title, body.plan_name, body.combo_title, body.current_plan_title].find((title) => title?.trim())?.trim() ?? null
  return { windows: general ? windowsOf(general, now) : [], plan }
}

export const readMiniMaxPlanUsage: PlanUsageReader = async (provider, apiKey) => {
  const origin = planOrigin(provider, HOSTS)
  const headers = { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' }
  let response = await fetchPlanJson(provider, `${origin}${PATH}`, headers)
  if (!response.ok && (response.status === 404 || response.status === 405)) response = await fetchPlanJson(provider, `${origin}${LEGACY_PATH}`, headers)
  if (!response.ok) throw new UsageFetchError('request-failed', `MiniMax answered ${response.status}`)
  return parseMiniMaxRemains(response.body, Date.now())
}
