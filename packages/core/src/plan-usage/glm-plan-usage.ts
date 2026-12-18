import { z } from 'zod'
import type { UsageWindow } from '@antumi/protocol'
import { UsageFetchError } from '../usage-source'
import { fetchPlanJson, planOrigin, type PlanUsageReader } from './plan-usage-reader'

// The GLM Coding Plan's quota, as Z.ai's and BigModel's consoles read it: one GET with the plan's
// API key, from the host the key belongs to.
export const GLM_QUOTA_HOSTS: Readonly<Record<string, string>> = { 'api.z.ai': 'https://api.z.ai', 'open.bigmodel.cn': 'https://open.bigmodel.cn', 'dev.bigmodel.cn': 'https://dev.bigmodel.cn' }

export const glmQuotaUrl = (origin: string) => `${origin}/api/monitor/usage/quota/limit`

const Limit = z.looseObject({
  type: z.string(),
  unit: z.number().optional(),
  number: z.number().optional(),
  usage: z.number().optional(),
  currentValue: z.number().optional(),
  remaining: z.number().optional(),
  percentage: z.number().optional(),
  nextResetTime: z.number().optional()
})
const Quota = z.looseObject({
  success: z.boolean().optional(),
  code: z.number().optional(),
  msg: z.string().optional(),
  data: z.looseObject({ level: z.string().optional(), limits: z.array(z.unknown()).catch([]) }).optional()
})

// Its window in minutes: unit 1 is days, 3 hours, 5 minutes, 6 weeks; the monthly MCP allowance
// (TIME_LIMIT) says one minute.
function minutesOf(limit: z.infer<typeof Limit>): number | null {
  if (limit.type === 'TIME_LIMIT') return 30 * 24 * 60
  const per: Record<number, number> = { 1: 1440, 3: 60, 5: 1, 6: 10_080 }
  const multiplier = limit.unit === undefined ? undefined : per[limit.unit]
  return multiplier && limit.number && Number.isInteger(limit.number) && limit.number > 0 ? limit.number * multiplier : null
}

function usedOf(limit: z.infer<typeof Limit>): number | null {
  if (limit.usage && limit.usage > 0 && (limit.currentValue !== undefined || limit.remaining !== undefined)) {
    const used = limit.currentValue ?? limit.usage - (limit.remaining ?? 0)
    return Math.min(100, Math.max(0, (used / limit.usage) * 100))
  }
  return limit.percentage === undefined ? null : Math.min(100, Math.max(0, limit.percentage))
}

// The codes the platform documents for a key that fails authentication: wrong (1000), missing (1001)
// or expired (1003). The quota endpoint sends them in the body of an HTTP 200, so the body is the
// only sign. Two-factor sign-in (1005) and arrears (1113) are not the key's fault.
const KEY_REFUSED: ReadonlySet<number> = new Set([1000, 1001, 1003])

export function parseGlmQuota(raw: unknown): { windows: UsageWindow[]; plan: string | null } {
  const quota = Quota.safeParse(raw).data
  if (!quota?.data || quota.success === false || (quota.code !== undefined && quota.code !== 0 && quota.code !== 200)) {
    const refused = quota?.code !== undefined && KEY_REFUSED.has(quota.code)
    throw new UsageFetchError(refused ? 'auth-expired' : 'request-failed', quota?.msg ?? 'Z.ai 的额度响应无法识别')
  }
  const windows = quota.data.limits.flatMap((raw): UsageWindow[] => {
    const limit = Limit.safeParse(raw).data
    if (!limit) return []
    const minutes = minutesOf(limit)
    const used = usedOf(limit)
    const kind = limit.type === 'TIME_LIMIT' ? 'monthly' : minutes === 300 ? 'session' : minutes === 10_080 ? 'weekly' : null
    if (minutes === null || used === null || kind === null) return []
    const reset = limit.nextResetTime && limit.nextResetTime > 0 ? limit.nextResetTime : null
    return [{ kind, model: null, usedPercent: used, windowMinutes: minutes, resetsAt: reset }]
  })
  return { windows, plan: quota.data.level ?? null }
}

// A provider on the plan (BigModel's or Z.ai's): its key goes as is, with no Bearer, as the
// consoles send it.
export const readGlmPlanUsage: PlanUsageReader = async (provider, apiKey) => {
  const url = glmQuotaUrl(planOrigin(provider, GLM_QUOTA_HOSTS))
  const response = await fetchPlanJson(provider, url, { Authorization: apiKey, Accept: 'application/json', 'Accept-Language': 'en-US,en' })
  if (!response.ok) throw new UsageFetchError('request-failed', `${url} answered ${response.status}`)
  return parseGlmQuota(response.body)
}
