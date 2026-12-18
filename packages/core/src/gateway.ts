import type { IncomingMessage } from 'node:http'
import { isIPv4 } from 'node:net'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import {
  MOBILE_PROTOCOL_VERSION,
  MobileHello,
  MobileOpening,
  PROTOCOL_VERSION,
  base64Url,
  mobilePrologue,
  type MobileAccess,
  type MobileControl,
  type MobileHello as Hello
} from '@antumi/protocol'
import { MobileLink, NoiseError, NoiseHandshake, mobileDeviceId, pairingConfirmationCode, type NoiseKeyPair } from '@antumi/protocol/mobile'
import { BridgeLink, type BridgeLinkState } from './bridge-link'
import { BridgeNodes, type BridgeGrant, type BridgeNodeState } from './bridge-nodes'
import { bridgePhoneUrl, bridgesForPhones } from './bridge-protocol'

// The phone link's listener (docs/MOBILE.md): it owns the port phones reach, runs the Noise
// handshake and pairing, and carries each paired phone's JSON-RPC to core over a loopback
// connection of its own, which core then holds to what that device may do. It decides nothing
// about access itself; core does.

export const MAX_ONLINE_DEVICES = 8
export const MAX_DEVICE_CONNECTIONS = 2
export const MAX_PENDING_REQUESTS = 16
const HANDSHAKE_TIMEOUT_MS = 10_000
const FAILURES_PER_MINUTE = 10
const SEND_HIGH_WATER = 4 * 1024 * 1024

export type GatewayDevice = { id: string; publicKey: string; access: MobileAccess }
export type GatewayPairing = { id: string; psk: string; expiresAt: number }
export type PairingAnswer = { deviceId: string; access: MobileAccess } | { rejected: string }
// `key` is the Ed25519 private key that signs the hello (PKCS8 DER, base64); `token` and `code`, an
// invitation or the bridge's shared code, until the bridge has let this computer in with it.
export type GatewayBridge = { address: string; id: string; secret: string; key: string; token?: string; code?: string }

export type GatewayOptions = {
  port: number
  staticKey: NoiseKeyPair
  // ws://127.0.0.1:<port>/?token=… for core.
  coreUrl: string
  computerName: string
  // A completed pairing handshake, for core to confirm with the user.
  onPairing(pairing: { pairingId: string; publicKey: string; hello: Hello; code: string }): void
  onSeen?(deviceId: string): void
  onBridge?(state: BridgeLinkState): void
  // The home bridge's latest grant, for core to keep; null when withdrawn.
  onGrant?(grant: BridgeGrant | null): void
  onNodes?(nodes: BridgeNodeState[]): void
  // Bound for tests; any interface otherwise.
  host?: string
  now?: () => number
}

// Loopback, the private ranges, CGNAT (Tailscale's 100.64/10), link-local and IPv6 ULA. A filter
// on where a socket comes from, not who it is: that is the pairing key's to say.
export function isPrivateAddress(raw: string | undefined): boolean {
  if (!raw) return false
  const address = raw.toLowerCase().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '').replace(/%.*$/, '')
  if (isIPv4(address)) {
    const [a = 0, b = 0] = address.split('.').map(Number)
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
  }
  if (address === '::1') return true
  const first = parseInt(address.split(':')[0] || '0', 16)
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80
}

type CloseReason = Extract<MobileControl, { type: 'closing' }>['reason']

type Session = {
  socket: WebSocket
  link: MobileLink | null
  deviceId: string | null
  access: MobileAccess | null
  core: WebSocket | null
  pending: Set<number | string>
  // Why this phone is on its way out; it goes once its last answer has been sent.
  closing: CloseReason | null
  close(reason: CloseReason): void
  closeWhenIdle(reason: CloseReason): void
}

export class Gateway {
  private server: WebSocketServer | null = null
  private devices = new Map<string, GatewayDevice>()
  private pairing: (GatewayPairing & { used: boolean }) | null = null
  private readonly waiting = new Map<string, (answer: PairingAnswer) => void>()
  private readonly sessions = new Set<Session>()
  private readonly failures = new Map<string, number[]>()
  private timer: NodeJS.Timeout | null = null
  private hosts: string[] = []
  private toBridge: { config: GatewayBridge; link: BridgeLink } | null = null
  private readonly nodes: BridgeNodes
  private readonly now: () => number

  constructor(private readonly options: GatewayOptions) {
    this.now = options.now ?? Date.now
    this.nodes = new BridgeNodes({
      onSocket: (socket, from, address) => this.admit(socket, `bridge:${address} ${from}`),
      onStates: (states) => this.options.onNodes?.(states),
      now: this.now
    })
  }

  async start(): Promise<number> {
    const listen = (host: string) => new Promise<WebSocketServer>((resolve, reject) => {
      const server = new WebSocketServer({ host, port: this.options.port, maxPayload: 66 * 1024 })
      server.once('listening', () => resolve(server))
      server.once('error', reject)
    })
    try {
      this.server = await listen(this.options.host ?? '::')
    } catch (error) {
      // A machine without IPv6 cannot bind ::; IPv4 alone then.
      if (this.options.host || !(error instanceof Error && 'code' in error && error.code === 'EAFNOSUPPORT')) throw error
      this.server = await listen('0.0.0.0')
    }
    this.server.on('connection', (socket, request) => this.accept(socket, request))
    this.timer = setInterval(() => this.sweep(), 5_000)
    this.timer.unref()
    const address = this.server.address()
    return typeof address === 'object' && address !== null ? address.port : this.options.port
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer)
    this.toBridge?.link.stop()
    this.toBridge = null
    this.nodes.stop()
    this.sessions.forEach((session) => session.close('shutdown'))
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()))
    this.server = null
  }

  setDevices(devices: readonly GatewayDevice[]): void {
    this.devices = new Map(devices.map((device) => [device.publicKey, device]))
    // A device gone from the list, or whose access changed, starts over.
    for (const session of this.sessions) {
      if (!session.deviceId) continue
      const device = [...this.devices.values()].find((each) => each.id === session.deviceId)
      if (!device) session.closeWhenIdle('revoked')
      else if (device.access !== session.access) session.close('replaced')
    }
  }

  setPairing(pairing: GatewayPairing | null): void {
    this.pairing = pairing ? { ...pairing, used: false } : null
  }

  answerPairing(pairingId: string, answer: PairingAnswer): void {
    this.waiting.get(pairingId)?.(answer)
    this.waiting.delete(pairingId)
  }

  setHosts(hosts: readonly string[]): void {
    this.hosts = [...hosts]
  }

  // Keeps a link open to the bridge, whose phones come in like those on the port.
  setBridge(config: GatewayBridge | null): void {
    // Nodes exist only beside a home bridge, but do not wait for it to be up.
    this.nodes.setIdentity(config)
    const current = this.toBridge?.config
    const same = current && config && current.address === config.address && current.id === config.id &&
      current.secret === config.secret && current.key === config.key
    // A used token or code dropped changes nothing; a new one, or a link the bridge refused for good, starts again.
    if (same && this.toBridge && !this.toBridge.link.halted && (config.token === undefined || config.token === current.token) &&
      (config.code === undefined || config.code === current.code)) {
      this.toBridge.config = config
      return
    }
    this.toBridge?.link.stop()
    this.toBridge = null
    if (!config) return
    const link = new BridgeLink({
      ...config,
      // Its own failure limits per phone: the bridge's address is every phone's.
      onSocket: (socket, from) => this.admit(socket, `bridge:${config.address} ${from}`),
      onState: (state) => this.options.onBridge?.(state),
      onGrant: ({ pass, exp, nodes }) => {
        // No nodes, or nothing to show them, withdraws it.
        const grant = nodes.length && pass !== undefined && exp !== undefined ? { pass, exp, nodes } : null
        this.nodes.setGrant(grant)
        this.options.onGrant?.(grant)
      }
    })
    this.toBridge = { config, link }
    link.start()
  }

  // The grant core kept, at start or when it drops it.
  setGrant(grant: BridgeGrant | null): void {
    this.nodes.setGrant(grant)
  }

  setNodesEnabled(enabled: boolean): void {
    this.nodes.setEnabled(enabled)
  }

  revoke(deviceId: string): void {
    for (const session of this.sessions) if (session.deviceId === deviceId) session.closeWhenIdle('revoked')
  }

  armBridge(...args: Parameters<BridgeLink['arm']>): void {
    this.toBridge?.link.arm(...args)
  }

  online(): string[] {
    return [...new Set([...this.sessions].flatMap((session) => (session.deviceId && session.core ? [session.deviceId] : [])))]
  }

  private failed(address: string): void {
    const recent = (this.failures.get(address) ?? []).filter((at) => this.now() - at < 60_000)
    recent.push(this.now())
    this.failures.set(address, recent)
  }

  private blocked(address: string): boolean {
    return (this.failures.get(address) ?? []).filter((at) => this.now() - at < 60_000).length >= FAILURES_PER_MINUTE
  }

  private sweep(): void {
    for (const session of this.sessions) if (session.link?.stale()) session.close('error')
    for (const [address, times] of this.failures) {
      if (times.every((at) => this.now() - at >= 60_000)) this.failures.delete(address)
    }
  }

  private accept(socket: WebSocket, request: IncomingMessage): void {
    const address = request.socket.remoteAddress ?? ''
    if (!isPrivateAddress(address)) {
      socket.terminate()
      return
    }
    this.admit(socket, address)
  }

  // A phone's socket, from the port or the bridge; `address` keys its failure limits.
  private admit(socket: WebSocket, address: string): void {
    if (this.blocked(address)) {
      socket.terminate()
      return
    }
    let closed = false
    let forced: NodeJS.Timeout | null = null
    const session: Session = {
      socket,
      link: null,
      deviceId: null,
      access: null,
      core: null,
      pending: new Set(),
      closing: null,
      close: (reason) => {
        if (closed) return
        closed = true
        if (forced) clearTimeout(forced)
        if (session.link) {
          try {
            session.link.send(JSON.stringify({ mobile: { type: 'closing', reason } }))
          } catch {
            // Closing anyway.
          }
        }
        session.core?.close()
        socket.close()
      },
      // A revoked phone gets the answer to the call that revoked it before its link goes.
      closeWhenIdle: (reason) => {
        if (closed || session.closing) return
        session.closing = reason
        if (session.pending.size === 0) session.close(reason)
        else forced = setTimeout(() => session.close(reason), 2_000).unref()
      }
    }
    this.sessions.add(session)
    socket.on('close', () => {
      closed = true
      this.sessions.delete(session)
      session.core?.close()
    })
    socket.on('error', () => socket.terminate())
    void this.handshake(session, address).catch(() => {
      this.failed(address)
      session.close('error')
    })
  }

  private async handshake(session: Session, address: string): Promise<void> {
    const { socket } = session
    // The opening is text; everything after it binary.
    type Message = { bytes: Uint8Array; isBinary: boolean }
    const incoming: Message[] = []
    const waiters: ((message: Message | null) => void)[] = []
    const onMessage = (data: RawData, isBinary: boolean) => {
      const message = { bytes: toBytes(data), isBinary }
      const waiter = waiters.shift()
      if (waiter) waiter(message)
      else incoming.push(message)
    }
    socket.on('message', onMessage)
    socket.once('close', () => waiters.splice(0).forEach((waiter) => waiter(null)))
    const deadline = this.now() + HANDSHAKE_TIMEOUT_MS
    const next = (): Promise<Message> => {
      const ready = incoming.shift()
      if (ready) return Promise.resolve(ready)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('handshake timed out')), Math.max(0, deadline - this.now()))
        waiters.push((message) => {
          clearTimeout(timer)
          if (message === null) reject(new Error('closed'))
          else resolve(message)
        })
      })
    }
    const binary = async (): Promise<Uint8Array> => {
      const message = await next()
      if (!message.isBinary) throw new NoiseError('expected a binary message')
      return message.bytes
    }

    const first = await next()
    if (first.isBinary) throw new Error('expected the opening')
    const opening = MobileOpening.parse(JSON.parse(new TextDecoder().decode(first.bytes)))
    if (opening.v !== MOBILE_PROTOCOL_VERSION) throw new Error('unsupported version')
    const pairing = opening.mode === 'pair' ? this.pairing : null
    if (opening.mode === 'pair' && (!pairing || pairing.used || pairing.id !== opening.pairing || pairing.expiresAt <= this.now())) {
      throw new Error('no such pairing')
    }
    const handshake = new NoiseHandshake({
      pattern: pairing ? 'XXpsk3' : 'XX',
      initiator: false,
      prologue: mobilePrologue(opening),
      staticKey: this.options.staticKey,
      ...(pairing ? { psk: base64Url.decode(pairing.psk) } : {})
    })
    handshake.readMessage(await binary())
    socket.send(handshake.writeMessage())
    // A failed psk fails here, which also keeps the code for whoever holds the real one.
    const hello = MobileHello.parse(JSON.parse(new TextDecoder().decode(handshake.readMessage(await binary()))))
    const remote = handshake.remoteStatic
    if (!remote) throw new NoiseError('no remote key')
    const publicKey = base64Url.encode(remote)
    const link = new MobileLink({ send: (data) => socket.send(data), close: () => socket.close() }, handshake.split(), this.now)
    session.link = link
    socket.off('message', onMessage)
    // What came in early belongs to the link now.
    const early = incoming.splice(0).filter((message) => message.isBinary).map((message) => message.bytes)

    let device: { id: string; access: MobileAccess }
    if (pairing) {
      // Taken at once: one code, one phone, whatever the user answers.
      pairing.used = true
      const code = pairingConfirmationCode(handshake.handshakeHash)
      link.send(JSON.stringify({ mobile: { type: 'pairing', state: 'confirming', code } }))
      const answer = await new Promise<PairingAnswer>((resolve) => {
        this.waiting.set(pairing.id, resolve)
        socket.once('close', () => resolve({ rejected: 'closed' }))
        this.options.onPairing({ pairingId: pairing.id, publicKey, hello, code })
      })
      if ('rejected' in answer) {
        link.send(JSON.stringify({ mobile: { type: 'pairing', state: 'rejected', reason: answer.rejected } }))
        socket.close()
        return
      }
      if (answer.deviceId !== mobileDeviceId(remote)) throw new Error('device id mismatch')
      device = { id: answer.deviceId, access: answer.access }
    } else {
      const known = this.devices.get(publicKey)
      if (!known) {
        this.failed(address)
        link.send(JSON.stringify({ mobile: { type: 'closing', reason: 'revoked' } }))
        socket.close()
        return
      }
      device = { id: known.id, access: known.access }
    }

    const others = [...this.sessions].filter((other) => other !== session && other.deviceId === device.id)
    if (others.length >= MAX_DEVICE_CONNECTIONS) others[0]!.close('replaced')
    const onlineDevices = new Set([...this.sessions].flatMap((other) => (other.deviceId && other !== session ? [other.deviceId] : [])))
    if (!onlineDevices.has(device.id) && onlineDevices.size >= MAX_ONLINE_DEVICES) {
      session.close('error')
      return
    }
    session.deviceId = device.id
    session.access = device.access
    await this.bridge(session, link, device, early, hello.reads)
  }

  // One loopback connection to core per phone connection, declared as that device's.
  private async bridge(session: Session, link: MobileLink, device: { id: string; access: MobileAccess }, early: Uint8Array[], reads?: string[]): Promise<void> {
    const core = new WebSocket(this.options.coreUrl, { maxPayload: 16 * 1024 * 1024 })
    session.core = core
    await new Promise<void>((resolve, reject) => {
      core.once('open', () => resolve())
      core.once('error', reject)
    })
    const hello = await new Promise<{ serverVersion: string; features: string[]; home?: { path: string; windows: boolean } }>((resolve, reject) => {
      core.once('message', (data) => {
        try {
          const frame = JSON.parse(data.toString())
          if (frame.error) reject(new Error(frame.error.message))
          else resolve(frame.result)
        } catch (error) {
          reject(error)
        }
      })
      core.send(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'system.hello', params: { protocolVersion: PROTOCOL_VERSION, reads, client: { kind: 'mobile', deviceId: device.id } } }))
    })
    this.options.onSeen?.(device.id)
    link.send(JSON.stringify({
      mobile: {
        type: 'welcome', deviceId: device.id, access: device.access, computer: this.options.computerName,
        serverVersion: hello.serverVersion, features: hello.features ?? [], ...(hello.home ? { home: hello.home } : {}), hosts: this.hosts,
        bridges: this.toBridge ? bridgesForPhones(bridgePhoneUrl(this.toBridge.config.address, this.toBridge.config.id), this.nodes.phoneUrls()) : []
      }
    }))

    const toPhone = (text: string) => {
      try {
        const frame = JSON.parse(text)
        if (frame && typeof frame === 'object' && 'id' in frame) session.pending.delete(frame.id)
      } catch {
        // Not JSON-RPC: core never sends that; drop it.
        return
      }
      try {
        link.send(text)
      } catch {
        session.close('error')
        return
      }
      // The phone has its last answer; now the closing frame may follow.
      if (session.closing && session.pending.size === 0) session.close(session.closing)
      // A phone that reads slowly holds core back rather than the gateway's memory.
      if (session.socket.bufferedAmount > SEND_HIGH_WATER) {
        core.pause()
        const wait = setInterval(() => {
          if (session.socket.readyState !== WebSocket.OPEN || session.socket.bufferedAmount < SEND_HIGH_WATER / 2) {
            clearInterval(wait)
            core.resume()
          }
        }, 50)
      }
    }
    core.on('message', (data) => toPhone(data.toString()))
    core.on('close', () => session.close('shutdown'))
    core.on('error', () => core.terminate())

    const fromPhone = (data: Uint8Array) => {
      let text: string | null
      try {
        text = link.receive(data)
      } catch {
        session.close('error')
        return
      }
      if (text === null) return
      let frame: { id?: unknown; method?: unknown }
      try {
        frame = JSON.parse(text)
      } catch {
        session.close('error')
        return
      }
      const id = frame.id
      // A phone on its way out waits for its answers; it starts nothing new.
      if (session.closing) {
        if (typeof id === 'number' || typeof id === 'string') {
          link.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'This phone is no longer paired', data: { reason: 'mobile-revoked' } } }))
        }
        return
      }
      if (typeof id === 'number' || typeof id === 'string') {
        if (session.pending.size >= MAX_PENDING_REQUESTS) {
          link.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'too many requests at once', data: { reason: 'mobile-busy' } } }))
          return
        }
        session.pending.add(id)
      }
      core.send(text)
    }
    session.socket.on('message', (data, isBinary) => {
      if (isBinary) fromPhone(toBytes(data))
      else session.close('error')
    })
    early.forEach(fromPhone)
  }
}

function toBytes(data: RawData): Uint8Array {
  if (Buffer.isBuffer(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data))
  return new Uint8Array(data)
}

