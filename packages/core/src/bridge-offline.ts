import { promises as dns } from 'node:dns'
import { request } from 'node:https'
import { isIP } from 'node:net'
import { publicAddressesSupported, publicNetworkAddress } from './public-network-address'
import { OFFLINE_BATCH_MAX, offlineRound, offlineTicket, type OfflineReceipt } from './bridge-protocol'

export const OFFLINE_GRACE_MS = 90_000
export const OFFLINE_PUSH_TTL = '120'
const AUTHORIZATION_MS = 12 * 60 * 60_000
const MAX_BATCHES = 1024
const MAX_RECEIPTS = 1024
const MAX_REQUESTS = 32
const PUSH_TIMEOUT_MS = 10_000

export type OfflineLetter = { ticket: string; endpoint: string; authorization: string; body: string; expiresAt: number }

export function offlinePushUrl(endpoint: string): URL | null {
  try {
    const url = new URL(endpoint)
    const hostname = url.hostname.replace(/^\[|\]$/g, '')
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) return null
    if (isIP(hostname) && !publicNetworkAddress(hostname)) return null
    return url
  } catch {
    return null
  }
}

function readLetter(raw: unknown, now: number): OfflineLetter | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { ticket, endpoint, authorization, body, expiresAt } = Object.fromEntries(Object.entries(raw))
  if (!offlineTicket(ticket) || typeof endpoint !== 'string' || endpoint.length > 2048 || !offlinePushUrl(endpoint)) return null
  if (typeof authorization !== 'string' || authorization.length > 768 ||
      !/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/.test(authorization)) return null
  if (typeof body !== 'string' || !body.length || body.length > 1024 || !/^[\w-]+$/.test(body)) return null
  if (!offlineRound(expiresAt) || expiresAt <= now || expiresAt > now + AUTHORIZATION_MS + 300_000) return null
  return { ticket, endpoint, authorization, body, expiresAt }
}

export function readOfflineArm(raw: unknown, now: number): { round: number; letters: OfflineLetter[] } | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { type, round, letters } = Object.fromEntries(Object.entries(raw))
  if (type !== 'arm' || !offlineRound(round) || !Array.isArray(letters) || letters.length > OFFLINE_BATCH_MAX) return null
  const parsed = new Map<string, OfflineLetter>()
  for (const value of letters) {
    const letter = readLetter(value, now)
    if (!letter || parsed.has(letter.ticket)) return null
    parsed.set(letter.ticket, letter)
  }
  return { round, letters: [...parsed.values()] }
}

export async function postOfflinePush(letter: OfflineLetter, stopped: () => boolean): Promise<boolean | null> {
  const url = offlinePushUrl(letter.endpoint)
  if (!url) return false
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  const start = Date.now()
  const family = isIP(hostname)
  const addresses = family ? [{ address: hostname, family }] : await new Promise<{ address: string; family: number }[]>((resolve) => {
    const timeout = setTimeout(() => resolve([]), PUSH_TIMEOUT_MS)
    timeout.unref()
    void dns.lookup(hostname, { all: true }).then(resolve, () => resolve([])).finally(() => clearTimeout(timeout))
  })
  const address = addresses.find((entry) => publicNetworkAddress(entry.address))
  const timeLeft = PUSH_TIMEOUT_MS - (Date.now() - start)
  if (stopped() || !address || timeLeft <= 0 || letter.expiresAt <= Date.now()) return false
  const body = Buffer.from(letter.body, 'base64')
  return new Promise((resolve) => {
    // Use the checked address while TLS authenticates the endpoint's hostname.
    const outgoing = request(url, {
      method: 'POST', agent: false, family: address.family,
      lookup: (_host, _options, done) => done(null, address.address, address.family),
      headers: { Authorization: letter.authorization, 'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream', 'Content-Length': body.length, TTL: OFFLINE_PUSH_TTL }
    }, (response) => {
      clearTimeout(timer)
      response.destroy()
      resolve((response.statusCode ?? 0) >= 200 && (response.statusCode ?? 0) < 300)
    })
    const timer = setTimeout(() => outgoing.destroy(), timeLeft)
    timer.unref()
    outgoing.on('error', () => {
      clearTimeout(timer)
      resolve(null)
    })
    outgoing.end(body)
  })
}

type Batch = {
  round: number
  letters: OfflineLetter[]
  timer: NodeJS.Timeout
}

export class BridgeOffline {
  readonly supported = publicAddressesSupported
  private readonly batches = new Map<string, Batch>()
  private readonly receipts = new Map<string, OfflineReceipt[]>()
  private requests = 0

  constructor(
    private readonly now: () => number,
    private readonly post = postOfflinePush,
    private readonly graceMs = OFFLINE_GRACE_MS
  ) {}

  arm(id: string, raw: unknown): void {
    const batch = readOfflineArm(raw, this.now())
    if (!batch || !this.supported) return
    this.reconnect(id)
    if (!batch.letters.length || this.batches.size >= MAX_BATCHES) return
    const expiry = Math.max(...batch.letters.map((letter) => letter.expiresAt))
    const timer = setTimeout(() => this.reconnect(id), expiry - this.now())
    timer.unref()
    this.batches.set(id, { ...batch, timer })
  }

  disconnected(id: string): void {
    const batch = this.batches.get(id)
    if (!batch) return
    clearTimeout(batch.timer)
    batch.timer = setTimeout(() => this.send(id, batch), this.graceMs)
    batch.timer.unref()
  }

  reconnect(id: string): OfflineReceipt[] {
    const batch = this.batches.get(id)
    if (batch) {
      this.batches.delete(id)
      clearTimeout(batch.timer)
    }
    const receipts = this.receipts.get(id) ?? []
    this.receipts.delete(id)
    return receipts
  }

  stop(): void {
    for (const id of this.batches.keys()) this.reconnect(id)
    this.receipts.clear()
  }

  private send(id: string, batch: Batch): void {
    // Keep receipts briefly for a computer coming back, without retaining its credentials.
    this.batches.delete(id)
    if (this.receipts.size >= MAX_RECEIPTS) {
      const oldest = this.receipts.keys().next().value
      if (oldest !== undefined) this.receipts.delete(oldest)
    }
    const notified: OfflineReceipt[] = []
    this.receipts.set(id, notified)
    for (const letter of batch.letters) {
      if (letter.expiresAt <= this.now() || this.requests >= MAX_REQUESTS) continue
      this.requests++
      // A request in flight at reconnect might already have reached the distributor. The
      // receiving phone checks its own journal before displaying a recovery for it.
      const receipt = { round: batch.round, ticket: letter.ticket }
      notified.push(receipt)
      const stopped = () => this.receipts.get(id) !== notified
      const failed = () => {
        const index = notified.indexOf(receipt)
        if (index !== -1) notified.splice(index, 1)
      }
      void this.post(letter, stopped).then((accepted) => {
        if (accepted === false) failed()
      }).catch(failed).finally(() => this.requests--)
    }
  }
}
