import { UsageFetchError } from '../../usage-source'

// What WorkBuddy's image and video calls share: the sign-in the account holds (workbuddy-signin.ts) sent as the app's own client sends
// it, the {code, msg, data} envelope, and the account's model config (GET /v3/config) read by tag.

export type DrawAuth = { origin: string; token: string; userId: string; client?: Record<string, string> }

const headers = (auth: DrawAuth): Record<string, string> => ({
  ...auth.client, Authorization: `Bearer ${auth.token}`, 'X-User-Id': encodeURIComponent(auth.userId), 'Content-Type': 'application/json', Accept: 'application/json'
})

export type Listed = { id: string; name: string; tags: string[]; spec: Record<string, unknown> }
export const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {})
export const tagged = (model: Listed, tag: string): boolean => model.tags.some((each) => each.trim().toLowerCase() === tag)

export async function call(auth: DrawAuth, method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(`${auth.origin}${path}`, { method, headers: headers(auth), body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(180_000) })
  } catch (error) {
    throw new UsageFetchError('request-failed', error instanceof Error ? error.message : String(error))
  }
  if (response.status === 401 || response.status === 403) throw new UsageFetchError('auth-expired', `${path} answered ${response.status}`)
  const text = await response.text()
  let envelope: Record<string, unknown> = {}
  try { envelope = record(JSON.parse(text)) } catch { /* not JSON: said by the status below */ }
  const code = Number.parseInt(String(envelope.code ?? 0), 10) || 0
  const said = typeof envelope.msg === 'string' ? envelope.msg : ''
  if (!response.ok || code !== 0) throw new UsageFetchError('request-failed', `WorkBuddy：${said || text.slice(0, 120) || response.statusText}（${response.status}${code ? `，错误码 ${code}` : ''}）`)
  return envelope.data
}

export async function listed(auth: DrawAuth): Promise<Listed[]> {
  const data = record(await call(auth, 'GET', '/v3/config'))
  const models = Array.isArray(data.models) ? data.models : []
  return models.map(record).flatMap((each): Listed[] => {
    const id = typeof each.id === 'string' ? each.id : ''
    if (!id) return []
    return [{ id, name: typeof each.name === 'string' && each.name ? each.name : id, tags: Array.isArray(each.tags) ? each.tags.filter((tag): tag is string => typeof tag === 'string') : [], spec: record(each.videoGeneration) }]
  })
}

