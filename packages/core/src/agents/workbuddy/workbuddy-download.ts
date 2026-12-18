import { open, rm } from 'node:fs/promises'
import { UsageFetchError } from '../../usage-source'

// What WorkBuddy made, from the address it gave. Only https (the one other address taken is this machine's own, for a test's
// stand-in), never a redirect (it could lead off https), and never more than the limit, whether the server says its size or not.
const MOST_VIDEO_BYTES = 500 * 1024 * 1024

async function chunks(url: string, most: number, what: string, take: (chunk: Uint8Array) => void | Promise<void>): Promise<number> {
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1')) throw new UsageFetchError('request-failed', `${what}地址不是 https，已拒绝`)
  let response: Response
  try {
    response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10 * 60_000) })
  } catch (error) {
    throw new UsageFetchError('request-failed', error instanceof Error ? error.message : String(error))
  }
  if (response.status >= 300 && response.status < 400) throw new UsageFetchError('request-failed', `${what}地址要跳转（${response.status}），已拒绝`)
  if (!response.ok) throw new UsageFetchError('request-failed', `${what}下载失败（${response.status}）`)
  const tooBig = () => new UsageFetchError('request-failed', `${what}太大，超过 ${Math.floor(most / 1024 / 1024) || most} ${most >= 1024 * 1024 ? 'MB' : '字节'}，已拒绝`)
  const said = Number(response.headers.get('content-length'))
  if (Number.isFinite(said) && said > most) throw tooBig()
  const reader = response.body?.getReader()
  if (!reader) throw new UsageFetchError('request-failed', `${what}下载没有内容`)
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return total
    total += value.byteLength
    if (total > most) { await reader.cancel(); throw tooBig() }
    await take(value)
  }
}

// A small thing (a picture) as its bytes.
export async function downloadBytes(url: string, most: number, what: string): Promise<Uint8Array> {
  const parts: Uint8Array[] = []
  const total = await chunks(url, most, what, (chunk) => { parts.push(chunk) })
  const bytes = new Uint8Array(total)
  let at = 0
  for (const part of parts) { bytes.set(part, at); at += part.byteLength }
  return bytes
}

// A finished video, written to the file as it arrives, so one of hundreds of megabytes is never held in memory; the file is the
// owner's alone, and none is left of a download that failed.
export async function downloadVideo(url: string, file: string, most = MOST_VIDEO_BYTES): Promise<void> {
  const handle = await open(file, 'wx', 0o600)
  try {
    await chunks(url, most, '视频', async (chunk) => { await handle.writeFile(chunk) })
    await handle.close()
  } catch (error) {
    await handle.close().catch(() => {})
    await rm(file, { force: true })
    throw error
  }
}
