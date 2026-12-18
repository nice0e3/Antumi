import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import {
  BRIDGE_CLOSE, BRIDGE_OFFLINE, BRIDGE_VERSION, BRIDGE_VERSION_HEADER, base64url, bridgePassMessage, isBridgeId, isBridgeStream,
  parsedBridgeMessage, type BridgeChallenge, type BridgeControl, type BridgeRefusal
} from './bridge-protocol'
import { BridgeOffline } from './bridge-offline'
import { BridgeAdmission, readHello, type BridgeRecord } from './bridge-admission'
import { BridgeMeter } from './bridge-meter'

// The bridge, run on the user's own server (bridge-server-main.ts, docs/MOBILE.md). It pairs a
// phone's socket with one its computer opens for it and passes messages across unchanged; it holds
// no key of the phone link and cannot read what passes. A computer proves itself with a signed hello
// or, from a version 1 client, the secret it gave the first time its id was seen; whether it may
// come in at all is bridge-admission.ts's to say.

export type BridgeServerOptions = {
  port: number
  host?: string
  // Computers, invitations and mode, kept by its owner.
  admission?: BridgeAdmission
  now?: () => number
  offline?: BridgeOffline
  limits?: Partial<typeof LIMITS>
}

const LIMITS = {
  // Each phone link carries one Noise message, at most 64 KiB, per WebSocket message.
  maxPayload: 70 * 1024,
  streamsPerComputer: 8,
  // How long a phone waits for its computer to answer.
  answerMs: 10_000,
  // What a phone may send before its computer answers: its opening and first handshake message.
  heldMessages: 8,
  connectionsPerMinute: 60,
  // Phones from one address (an IPv6 /64) to one computer.
  phonesPerComputerPerMinute: 20,
  // Past this much queued toward a slow side, the faster side is paused.
  highWater: 1024 * 1024,
  // Also when a pass that has run out ends its computer's control socket.
  pingMs: 30_000
}
const HELLO_MS = 5_000

type Waiting = { id: string; phone: WebSocket; held: { data: RawData; binary: boolean }[]; timer: NodeJS.Timeout }

export class BridgeServer {
  private readonly http: Server
  private readonly sockets: WebSocketServer
  readonly admission: BridgeAdmission
  readonly meter: BridgeMeter
  private readonly computers = new Map<string, WebSocket>()
  private readonly waiting = new Map<string, Waiting>()
  // Each computer's phones that are through to it, each with the socket the computer opened for it.
  private readonly streams = new Map<string, Map<WebSocket, WebSocket>>()
  private readonly hits = new Map<string, number[]>()
  private readonly phoneHits = new Map<string, number[]>()
  private readonly limits: typeof LIMITS
  private readonly now: () => number
  private readonly offline: BridgeOffline
  private pinger: NodeJS.Timeout | null = null
  // Sockets that answered the last ping; one that did not by the next is gone.
  private readonly alive = new WeakSet<WebSocket>()

  constructor(private readonly options: BridgeServerOptions) {
    this.limits = { ...LIMITS, ...options.limits }
    this.now = options.now ?? Date.now
    this.offline = options.offline ?? new BridgeOffline(this.now)
    this.admission = options.admission ?? new BridgeAdmission({ now: this.now })
    this.meter = new BridgeMeter({ admission: this.admission, now: this.now, onDrain: (draining) => this.tell({ type: 'drain', draining }) })
    this.sockets = new WebSocketServer({ noServer: true, maxPayload: this.limits.maxPayload })
    // Tells a version 2 client to wait for the challenge; a version 1 client never looks.
    this.sockets.on('headers', (headers) => headers.push(`${BRIDGE_VERSION_HEADER}: ${BRIDGE_VERSION}`))
    this.http = createServer((request, response) => {
      response.writeHead(request.url === '/' ? 200 : 404, { 'content-type': 'text/plain' })
      response.end(request.url === '/' ? 'Antumi bridge\n' : 'Not found\n')
    })
    this.http.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => this.upgrade(request, socket, head))
  }

  start(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.http.once('error', reject)
      this.http.listen(this.options.port, this.options.host, () => {
        const address = this.http.address()
        this.pinger = setInterval(() => this.ping(), this.limits.pingMs)
        this.pinger.unref()
        resolve(typeof address === 'object' && address ? address.port : this.options.port)
      })
    })
  }

  // Computers are told first, so they come back as soon as the bridge does rather than after
  // their backoff; each gets a second to take its socket down.
  async stop(): Promise<void> {
    if (this.pinger) clearInterval(this.pinger)
    const controls = [...this.computers.values()]
    this.computers.clear()
    this.tell({ type: 'closing' }, controls)
    for (const socket of controls) socket.close(1001, 'closing')
    for (const socket of this.sockets.clients) if (!controls.includes(socket)) socket.terminate()
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      Promise.all(controls.map((socket) => new Promise((resolve) => (socket.readyState === WebSocket.CLOSED ? resolve(null) : socket.once('close', resolve))))),
      new Promise((resolve) => (timer = setTimeout(resolve, 1_000)))
    ])
    clearTimeout(timer)
    this.sockets.clients.forEach((socket) => socket.terminate())
    this.offline.stop()
    this.meter.flush()
    return new Promise((resolve) => this.http.close(() => resolve()))
  }

  private tell(message: BridgeControl, to: Iterable<WebSocket> = this.computers.values()): void {
    for (const socket of to) if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
  }

  private upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const from = request.socket.remoteAddress ?? ''
    const refuse = (status: 400 | 404 | 429 | 503) => {
      const reason = status === 400 ? 'Bad Request' : status === 404 ? 'Not Found' : 'Too Many Requests'
      socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\n\r\n`)
    }
    if (this.limited(this.hits, sourceKey(from), this.limits.connectionsPerMinute)) return refuse(429)
    let pathname: string
    try {
      pathname = new URL(request.url ?? '/', 'http://bridge').pathname
    } catch {
      return refuse(400)
    }
    const [version, kind, id, stream] = pathname.split('/').filter(Boolean)
    if (version !== 'v1' || !isBridgeId(id)) return refuse(404)
    const accept = (then: (socket: WebSocket) => void) => this.sockets.handleUpgrade(request, socket, head, (ws) => {
      this.alive.add(ws)
      ws.on('pong', () => this.alive.add(ws))
      then(ws)
    })
    const hello = { signs: request.headers[BRIDGE_VERSION_HEADER] === String(BRIDGE_VERSION), host: (request.headers.host ?? '').toLowerCase() }
    if (kind === 'computer') return accept((ws) => this.computer(ws, id, hello))
    if (kind === 'phone') {
      // Turned away before the socket opens, so a phone trying several addresses moves on at once.
      this.meter.check()
      if (!this.computers.has(id) || this.meter.draining()) return refuse(404)
      if (this.limited(this.phoneHits, `${sourceKey(from)} ${id}`, this.limits.phonesPerComputerPerMinute)) return refuse(429)
      if (this.streamCount(id) >= this.limits.streamsPerComputer) return refuse(429)
      const atOnce = this.meter.phonesAtOnce()
      if (atOnce && this.phoneCount() >= atOnce) return refuse(503)
      return accept((ws) => this.phone(ws, id, from))
    }
    if (kind === 'accept' && isBridgeStream(stream) && this.waiting.get(stream)?.id === id) {
      return accept((ws) => this.answer(ws, id, stream, hello))
    }
    refuse(404)
  }

  private limited(hits: Map<string, number[]>, key: string, perMinute: number): boolean {
    const recent = (hits.get(key) ?? []).filter((at) => this.now() - at < 60_000)
    recent.push(this.now())
    hits.set(key, recent)
    if (hits.size > 10_000) {
      for (const [address, times] of hits) if (times.every((at) => this.now() - at >= 60_000)) hits.delete(address)
    }
    return recent.length > perMinute
  }

  // The first message on a computer's socket proves it is that computer. A client that asked for
  // version 2 is sent a challenge to sign first; one that did not is a version 1 client, which sends
  // its secret and would hand anything more on an accept socket to its gateway as the phone's.
  private hello(ws: WebSocket, id: string, purpose: string, { signs, host }: Hello, then: (record: BridgeRecord) => void): void {
    const nonce = base64url(randomBytes(16))
    if (signs) ws.send(JSON.stringify({ type: 'challenge', nonce, mode: this.admission.mode, accepts: this.admission.accepts() } satisfies BridgeChallenge))
    const timer = setTimeout(() => ws.close(BRIDGE_CLOSE.noHello.code, BRIDGE_CLOSE.noHello.reason), HELLO_MS)
    ws.once('message', (data) => {
      clearTimeout(timer)
      const hello = readHello(rawText(data))
      if (!hello) {
        ws.close(BRIDGE_CLOSE.badHello.code, BRIDGE_CLOSE.badHello.reason)
        return
      }
      const result = this.admission.admit(id, hello, { host, nonce, purpose, draining: this.meter.draining() })
      if ('refusal' in result) {
        ws.close(result.refusal.code, result.refusal.reason)
        return
      }
      then(result.record)
    })
  }

  private computer(ws: WebSocket, id: string, hello: Hello): void {
    this.hello(ws, id, 'computer', hello, (record) => {
      this.computers.get(id)?.close(4000, 'replaced')
      this.computers.set(id, ws)
      const outage = this.offline.reconnect(id)
      const ready: BridgeControl = {
        type: 'ready',
        ...(this.offline.supported ? { features: [BRIDGE_OFFLINE], outage } : {}),
        // A pass computer's name is its issuer's, not one this bridge's owner gave it.
        ...(record.label && record.source !== 'pass' ? { label: record.label } : {}),
        draining: this.meter.draining()
      }
      ws.send(JSON.stringify(ready))
      const grant = this.admission.grantMessage(id)
      if (grant) ws.send(JSON.stringify(grant))
      ws.on('message', (data, binary) => {
        if (binary || this.computers.get(id) !== ws) return
        const text = rawText(data)
        const pass = bridgePassMessage(text)
        if (pass !== null) this.admission.renew(id, pass)
        else this.offline.arm(id, parsedBridgeMessage(text))
      })
      ws.on('close', () => {
        if (this.computers.get(id) !== ws) return
        this.computers.delete(id)
        this.offline.disconnected(id)
      })
    })
    ws.on('error', () => ws.terminate())
  }

  private phone(ws: WebSocket, id: string, from: string): void {
    const control = this.computers.get(id)
    if (!control) {
      ws.close(4404, 'computer offline')
      return
    }
    const stream = base64url(randomBytes(12))
    const waiting: Waiting = {
      id,
      phone: ws,
      held: [],
      timer: setTimeout(() => {
        this.waiting.delete(stream)
        ws.close(4408, 'computer did not answer')
      }, this.limits.answerMs)
    }
    this.waiting.set(stream, waiting)
    ws.on('message', (data, binary) => {
      if (!this.waiting.has(stream)) return
      waiting.held.push({ data, binary })
      if (waiting.held.length > this.limits.heldMessages) ws.close(4413, 'too much before the computer answered')
    })
    ws.on('close', () => {
      if (this.waiting.get(stream) !== waiting) return
      clearTimeout(waiting.timer)
      this.waiting.delete(stream)
    })
    ws.on('error', () => ws.terminate())
    control.send(JSON.stringify({ type: 'incoming', stream, from } satisfies BridgeControl))
  }

  private answer(ws: WebSocket, id: string, stream: string, hello: Hello): void {
    this.hello(ws, id, `accept/${stream}`, hello, () => {
      const waiting = this.waiting.get(stream)
      if (!waiting || waiting.id !== id) {
        ws.close(4404, 'phone gone')
        return
      }
      clearTimeout(waiting.timer)
      this.waiting.delete(stream)
      const { phone } = waiting
      const streams = this.streams.get(id) ?? new Map<WebSocket, WebSocket>()
      this.streams.set(id, streams.set(phone, ws))
      phone.removeAllListeners('message')
      const phoneWaits = this.carry(id, phone, ws)
      this.carry(id, ws, phone)
      for (const { data, binary } of waiting.held) {
        ws.send(data, { binary })
        phoneWaits(this.meter.charge(id, byteLength(data)))
      }
      let ended = false
      const end = (code: number, reason: Buffer) => {
        if (ended) return
        ended = true
        streams.delete(phone)
        if (!streams.size && this.streams.get(id) === streams) this.streams.delete(id)
        const passed = code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000
        phone.close(passed, reason.toString().slice(0, 120))
        ws.close(passed, reason.toString().slice(0, 120))
      }
      phone.on('close', end)
      ws.on('close', end)
    })
    ws.on('error', () => ws.terminate())
  }

  online(id: string): boolean {
    return this.computers.has(id)
  }

  // Every phone the bridge holds: those through to a computer and those waiting for one to answer.
  phoneCount(): number {
    let count = this.waiting.size
    for (const streams of this.streams.values()) count += streams.size
    return count
  }

  streamCount(id: string): number {
    return this.streams.get(id)?.size ?? 0
  }

  // Tombstones the computer and cuts it off now: its control socket, its phones and any phone
  // still waiting for it.
  remove(target: string): { id: string; label: string | null } {
    const removed = this.admission.remove(target)
    this.cut(removed.id, BRIDGE_CLOSE.removed)
    this.meter.forget(removed.id)
    return removed
  }

  // Stored, and handed to the computer now if it is connected.
  grant(target: string, grant: { pass: unknown; exp: unknown; nodes: unknown }): { id: string; exp: number } {
    const granted = this.admission.setGrant(target, grant)
    this.tellGrant(granted.id)
    return granted
  }

  clearGrant(target: string): { id: string } {
    const cleared = this.admission.clearGrant(target)
    const socket = this.computers.get(cleared.id)
    if (socket) this.tell({ type: 'grant', nodes: [] }, [socket])
    return cleared
  }

  private tellGrant(id: string): void {
    const socket = this.computers.get(id)
    const grant = this.admission.grantMessage(id)
    if (socket && grant) this.tell(grant, [socket])
  }

  // No longer trusting an issuer, the bridge cuts off the computers its passes let in.
  removeIssuer(target: string): string {
    const key = this.admission.removeIssuer(target)
    for (const [id, record] of this.admission.records) if (record.issuer === key) this.cut(id, BRIDGE_CLOSE.passInvalid)
    return key
  }

  private cut(id: string, { code, reason }: BridgeRefusal): void {
    this.computers.get(id)?.close(code, reason)
    for (const pair of this.streams.get(id) ?? []) for (const socket of pair) socket.close(code, reason)
    for (const waiting of this.waiting.values()) if (waiting.id === id) waiting.phone.close(4404, 'computer offline')
  }

  // From one side to the other, pausing the sender while the receiver falls behind or while the
  // computer, or the whole bridge, is over its rate. Returns what pauses the sender for a while.
  private carry(id: string, from: WebSocket, to: WebSocket): (ms: number) => void {
    let holds = 0
    const hold = () => {
      if (holds++ === 0) from.pause()
    }
    const release = () => {
      if (--holds === 0) from.resume()
    }
    const wait = (ms: number) => {
      if (ms <= 0) return
      hold()
      setTimeout(release, ms).unref()
    }
    from.on('message', (data, binary) => {
      if (to.readyState !== WebSocket.OPEN) return
      to.send(data, { binary })
      wait(this.meter.charge(id, byteLength(data)))
      if (to.bufferedAmount > this.limits.highWater) {
        hold()
        const check = setInterval(() => {
          if (to.readyState !== WebSocket.OPEN || to.bufferedAmount < this.limits.highWater / 4) {
            clearInterval(check)
            release()
          }
        }, 50)
      }
    })
    return wait
  }

  private ping(): void {
    // Its phones are left to end on their own.
    for (const [id, socket] of this.computers) {
      const record = this.admission.records.get(id)
      if (record && this.admission.passExpired(record)) socket.close(BRIDGE_CLOSE.passExpired.code, BRIDGE_CLOSE.passExpired.reason)
    }
    for (const socket of this.sockets.clients) {
      if (!this.alive.has(socket)) {
        socket.terminate()
        continue
      }
      this.alive.delete(socket)
      if (socket.readyState === WebSocket.OPEN) socket.ping()
    }
  }

}

type Hello = { signs: boolean; host: string }

// IPv6 addresses by their /64, what one subscriber usually has; IPv4 (mapped or not) whole.
export function sourceKey(address: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)
  if (mapped) return mapped[1]!
  if (!address.includes(':')) return address
  const bare = address.split('%')[0]!
  const groups = (part: string) => (part ? part.split(':').flatMap((group) => (group.includes('.') ? ['0', '0'] : [group])) : [])
  const [head = '', tail] = bare.split('::')
  const front = groups(head)
  const back = tail === undefined ? [] : groups(tail)
  const full = tail === undefined ? front : [...front, ...Array<string>(Math.max(0, 8 - front.length - back.length)).fill('0'), ...back]
  return `${full.slice(0, 4).map((group) => (parseInt(group, 16) || 0).toString(16)).join(':')}::/64`
}

function byteLength(data: RawData): number {
  if (Array.isArray(data)) return data.reduce((total, part) => total + part.length, 0)
  return data instanceof ArrayBuffer ? data.byteLength : data.length
}

function rawText(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  return Buffer.from(data instanceof ArrayBuffer ? new Uint8Array(data) : data).toString('utf8')
}
