import { z } from 'zod'
import { newApiUsageUrl, type ModelProvider, type NewApiQuota } from '@antumi/protocol'
import { limitedProviderText, withProviderHeaders } from './provider-request'

const Usage = z.object({
  code: z.literal(true),
  data: z.object({
    unlimited_quota: z.boolean(),
    total_available: z.number().finite(),
    user_quota: z.object({ total_available: z.number().finite() }).nullish()
  })
})

export async function readNewApiQuota(provider: Pick<ModelProvider, 'openai' | 'anthropic' | 'gemini' | 'headers'>, key: string): Promise<NewApiQuota> {
  const url = newApiUsageUrl(provider)
  if (!url) return { status: 'unsupported' }
  let text: string | null
  try {
    const response = await fetch(url, {
      headers: withProviderHeaders(provider.headers ?? {}, { authorization: 'Bearer ' + key }),
      redirect: 'error', signal: AbortSignal.timeout(15_000)
    })
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 401 || response.status === 403) return { status: 'denied' }
      return { status: [404, 405, 501].includes(response.status) ? 'unsupported' : 'failed' }
    }
    text = await limitedProviderText(response, 256 * 1024)
  } catch {
    return { status: 'failed' }
  }
  if (!text) return { status: 'failed' }
  let body: unknown
  try { body = JSON.parse(text) } catch { return { status: 'unsupported' } }
  if (z.object({ success: z.literal(false) }).safeParse(body).success || z.object({ code: z.literal(false) }).safeParse(body).success) return { status: 'failed' }
  const result = Usage.safeParse(body)
  if (!result.success) return { status: 'unsupported' }
  const data = result.data.data
  return { status: 'ok', key: data.unlimited_quota ? null : data.total_available, balance: data.user_quota?.total_available ?? null }
}
