import type { ModelProvider, UsageWindow } from '@antumi/protocol'
import { limitedProviderText, withProviderHeaders } from '../provider-request'
import { UsageFetchError } from '../usage-source'

// Reads one provider's plan with its key. Throws UsageFetchError: 'auth-expired' when the service
// refuses the key, 'request-failed' for anything else.
export type PlanUsageReader = (provider: ModelProvider, apiKey: string) => Promise<{ windows: UsageWindow[]; plan: string | null }>

const TIMEOUT_MS = 15_000
const BODY_LIMIT = 256 * 1024

export type PlanResponse = { ok: true; body: unknown } | { ok: false; status: number }

// One GET to a plan endpoint with the provider's own headers under the ones given. A refused key
// throws auth-expired; another non-2xx status comes back for the reader to judge, as a reader may
// try another path on a 404.
export async function fetchPlanJson(provider: Pick<ModelProvider, 'headers'>, url: string, headers: Readonly<Record<string, string>>): Promise<PlanResponse> {
  let response: Response
  try {
    response = await fetch(url, { headers: withProviderHeaders(provider.headers ?? {}, headers), redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (error) {
    throw new UsageFetchError('request-failed', error instanceof Error ? error.message : String(error))
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    if (response.status === 401 || response.status === 403) throw new UsageFetchError('auth-expired', `${url} answered ${response.status}`)
    return { ok: false, status: response.status }
  }
  const text = await limitedProviderText(response, BODY_LIMIT).catch(() => null)
  if (text === null) throw new UsageFetchError('request-failed', `${url} answered too much or broke off`)
  try {
    return { ok: true, body: JSON.parse(text) }
  } catch {
    throw new UsageFetchError('request-failed', `${url} did not answer JSON`)
  }
}

// The origin of the plan's service: the host of the provider's Anthropic endpoint, when it is one
// of `hosts` over plain HTTPS. A key goes nowhere else.
export function planOrigin(provider: Pick<ModelProvider, 'anthropic'>, hosts: Readonly<Record<string, string>>): string {
  try {
    const url = new URL(provider.anthropic?.baseUrl ?? '')
    const origin = url.protocol === 'https:' && (url.port === '' || url.port === '443') ? hosts[url.hostname] : undefined
    if (origin) return origin
  } catch {
    // No address, or not a URL.
  }
  throw new UsageFetchError('request-failed', 'the provider is not at a host whose plan can be read')
}
