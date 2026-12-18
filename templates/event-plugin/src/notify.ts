import { PluginError, type PluginCallFields } from '@antumi/plugin-sdk'

export type Post = (url: string, text: string, signal: AbortSignal) => Promise<void>

const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost'])

// The webhook address is a secret: it must never reach an error message, a notice or a log line.
// https anywhere; http only on this machine, so an author can try the plugin against a local listener.
// 'none' is no address at all, 'refused' one that is set but not accepted.
export function webhookUrl(secrets: PluginCallFields['secrets']): { url: string } | 'none' | 'refused' {
  const value = secrets.webhookUrl?.trim()
  if (!value) return 'none'
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname)) ? { url: value } : 'refused'
  } catch { return 'refused' }
}

export function postJson(fetchImpl: typeof fetch = fetch): Post {
  return async (url, text, signal) => {
    let response: Response
    try {
      response = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }), redirect: 'error', signal })
    } catch (error) {
      if (signal.aborted) throw error
      // fetch's own message can name the address, so it is not passed on.
      throw new PluginError('连不上 webhook，请检查地址和网络')
    }
    if (!response.ok) throw new PluginError(`webhook 返回了 ${response.status}，请检查地址`)
  }
}
