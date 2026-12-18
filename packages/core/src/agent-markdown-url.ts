import { Rejection } from './rejection'

// Same cap as the desktop's import of a picked file.
const MAX_BYTES = 128 * 1024
const TIMEOUT_MS = 15_000

// A page link to a file becomes the link to its raw text; any other https link is read as it is.
export function rawMarkdownUrl(input: string): URL {
  const url = parse(input)
  const parts = url.pathname.split('/').filter(Boolean)
  if (url.hostname === 'github.com') {
    const [owner, repo, kind, ref, ...path] = parts
    if (!owner || !repo || kind !== 'blob' || !ref || path.length === 0) throw new Rejection('markdown-url-not-file')
    return new URL(`https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${path.join('/')}`)
  }
  if (url.hostname === 'gitee.com' && parts[2] === 'blob') {
    return new URL(`https://gitee.com/${[...parts.slice(0, 2), 'raw', ...parts.slice(3)].join('/')}`)
  }
  if (url.hostname === 'gitlab.com') {
    const dash = parts.indexOf('-')
    if (dash >= 0 && parts[dash + 1] === 'blob') {
      return new URL(`https://gitlab.com/${[...parts.slice(0, dash + 1), 'raw', ...parts.slice(dash + 2)].join('/')}`)
    }
  }
  return url
}

function parse(input: string): URL {
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    throw new Rejection('markdown-url-invalid')
  }
  if (url.protocol !== 'https:') throw new Rejection('markdown-url-invalid')
  return url
}

export async function fetchAgentMarkdown(input: string, fetchImpl: typeof fetch = fetch): Promise<{ text: string; name: string | null; url: string }> {
  const target = rawMarkdownUrl(input)
  let response: Response
  try {
    response = await fetchImpl(target, { redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (error) {
    throw new Rejection('markdown-url-failed', error instanceof Error ? error.message : String(error))
  }
  // A redirect must not leave https behind.
  const finalUrl = response.url ? parse(response.url) : target
  if (!response.ok) throw new Rejection('markdown-url-failed', `HTTP ${response.status}`)
  const bytes = await readCapped(response)
  if (bytes.includes(0)) throw new Rejection('markdown-url-not-text')
  const last = finalUrl.pathname.split('/').filter(Boolean).pop()
  return { text: new TextDecoder('utf-8').decode(bytes), name: last ? decodeName(last) : null, url: finalUrl.href }
}

function decodeName(name: string): string {
  try {
    return decodeURIComponent(name)
  } catch {
    return name
  }
}

async function readCapped(response: Response): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  let total = 0
  if (!response.body) return new Uint8Array()
  const reader = response.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_BYTES) throw new Rejection('markdown-url-too-large')
      chunks.push(value)
    }
  } catch (error) {
    if (error instanceof Rejection) throw error
    throw new Rejection('markdown-url-failed', error instanceof Error ? error.message : String(error))
  } finally {
    void reader.cancel().catch(() => {})
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.byteLength }
  return out
}
