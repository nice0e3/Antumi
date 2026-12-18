import { createPrivateKey, createPublicKey, randomUUID, sign, type KeyObject } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { WebSocket } from 'ws'
import {
  BRIDGE_CLOSE, BRIDGE_OFFLINE, BRIDGE_VERSION, BRIDGE_VERSION_HEADER, base64url, bridgeChallenge, bridgeCodeKey, bridgeCodeProof, bridgeControl,
  bridgeKeyId, bridgePaths, bridgeSignedText, bridgeUrl, type BridgeControl, type OfflineReceipt
} from './bridge-protocol'
import type { OfflineLetter } from './bridge-offline'

// The gateway's side of the bridge (docs/MOBILE.md): a control socket kept open to it, and for each
// phone it announces, a socket opened for that phone, handed to the gateway like one a phone opened
// on the port. The phone link runs over it unchanged.
//
// Each socket starts with a hello. A bridge that answers the version header sends a challenge,
// which the computer's key signs; one that does not is a version 1 bridge, sent the secret.
//
// A node link (given `pass`) goes to a bridge the home bridge granted: it shows the pass, never the
// token, the code or the secret, which are the home bridge's alone.

export type BridgeLinkState = {
  state: 'connecting' | 'connected' | 'failed'
  error: string | null
  offline?: { session: string; outage: OfflineReceipt[] }
  // Near its monthly cap the bridge lets no phone through until its next period.
  draining?: boolean
  // The name the bridge's owner gave this computer.
  label?: string
  // The invitation or code the bridge was given before it let this computer in: neither is needed again.
  used?: BridgeCredentials
}

export type BridgeCredentials = { token?: string; code?: string }

export type BridgeLinkOptions = {
  address: string
  id: string
  secret: string
  // PKCS8 DER, base64: the Ed25519 key that signs each hello.
  key: string
  token?: string
  // The bridge's shared code, proven only where the challenge asks for it.
  code?: string
  // An issuer's pass, for a node; a link without one is the home bridge's.
  pass?: string
  // A phone's socket, open and with the bridge's hello done; `from` is the phone's address.
  onSocket(socket: WebSocket, from: string): void
  onState(state: BridgeLinkState): void
  // What the home bridge hands on: a pass and the nodes to use it at.
  onGrant?(grant: Extract<BridgeControl, { type: 'grant' }>): void
}

const RETRY_MS = [1_000, 5_000, 15_000, 30_000, 60_000]
const PING_MS = 25_000
const CHALLENGE_MS = 10_000

// The bridge's refusals by close code, as the settings page names them.
const CLOSE_ERRORS = new Map<number, string>([
  [BRIDGE_CLOSE.badSignature.code, 'bad-signature'],
  [BRIDGE_CLOSE.tokenRequired.code, 'token-required'],
  [BRIDGE_CLOSE.tokenInvalid.code, 'token-invalid'],
  [BRIDGE_CLOSE.tokenExpired.code, 'token-expired'],
  [BRIDGE_CLOSE.keyMismatch.code, 'key-mismatch'],
  [BRIDGE_CLOSE.removed.code, 'removed'],
  [BRIDGE_CLOSE.passInvalid.code, 'pass-invalid'],
  [BRIDGE_CLOSE.passExpired.code, 'pass-expired'],
  [BRIDGE_CLOSE.codeRequired.code, 'code-required'],
  [BRIDGE_CLOSE.codeInvalid.code, 'code-invalid'],
  [BRIDGE_CLOSE.full.code, 'full'],
  [BRIDGE_CLOSE.draining.code, 'drained']
])
// Nothing changes on the bridge for these until the user does something, so trying again is noise.
const FINAL = new Set(['token-required', 'token-invalid', 'token-expired', 'code-required', 'code-invalid', 'key-mismatch', 'removed'])
// Only another pass changes these: the link waits for the home bridge's next grant.
const PASS_REFUSED = new Set(['pass-invalid', 'pass-expired'])

function closeError(code: number, reason: string): string | null {
  if (code === BRIDGE_CLOSE.wrongSecret.code && reason !== BRIDGE_CLOSE.noHello.reason) return 'wrong-secret'
  return CLOSE_ERRORS.get(code) ?? null
}

export class BridgeLink {
  private control: WebSocket | null = null
  private retry: NodeJS.Timeout | null = null
  private pinger: NodeJS.Timeout | null = null
  private attempts = 0
  private stopped = false
  private offlineSession: string | null = null
  private readonly privateKey: KeyObject
  private readonly publicKey: string
  // An id from before keys sends its secret along, for the bridge to move its record to the key.
  private moving: boolean
  private token: string | undefined
  private code: string | undefined
  private pass: string | undefined
  private ready = false
  // The bridge refused this computer for a reason only the user can change.
  halted = false
  // A node refused the pass: stopped until setPass gives another.
  awaitingPass = false

  constructor(private readonly options: BridgeLinkOptions) {
    this.privateKey = createPrivateKey({ key: Buffer.from(options.key, 'base64'), format: 'der', type: 'pkcs8' })
    const raw = createPublicKey(this.privateKey).export({ type: 'spki', format: 'der' }).subarray(12)
    this.publicKey = base64url(raw)
    this.moving = options.id !== bridgeKeyId(raw)
    this.token = options.token
    this.code = options.code
    this.pass = options.pass
  }

  start(): void {
    this.stopped = false
    this.halted = false
    this.awaitingPass = false
    this.connect()
  }

  // A newer pass: an open node link renews in place, one the node refused tries again with it.
  setPass(pass: string): void {
    if (this.pass === undefined || this.pass === pass) return
    this.pass = pass
    if (this.ready && this.control?.readyState === WebSocket.OPEN) this.control.send(JSON.stringify({ type: 'pass', pass }))
    else if (this.awaitingPass && !this.stopped) this.start()
  }

  stop(): void {
    this.stopped = true
    if (this.retry) clearTimeout(this.retry)
    if (this.pinger) clearInterval(this.pinger)
    this.control?.close()
    this.control = null
  }

  arm(session: string, round: number, letters: OfflineLetter[]): void {
    if (this.offlineSession === session && this.control?.readyState === WebSocket.OPEN) {
      this.control.send(JSON.stringify({ type: 'arm', round, letters }))
    }
  }

  private connect(): void {
    this.options.onState({ state: 'connecting', error: null })
    const control = this.open(bridgePaths.computer(this.options.id), { handshakeTimeout: 10_000 })
    this.control = control
    this.offlineSession = null
    this.ready = false
    const node = this.pass !== undefined
    let alive = true
    let reason: string | null = null
    let closing = false
    let draining = false
    let label: string | undefined
    let sent: BridgeCredentials & { secret: boolean } = { secret: false }
    const connected = (extra: Pick<BridgeLinkState, 'offline' | 'used'> = {}) => this.options.onState({
      state: 'connected', error: null, ...extra, ...(draining ? { draining } : {}), ...(label ? { label } : {})
    })
    control.on('open', () => {
      this.pinger = setInterval(() => {
        // No pong since the last ping: the way to the bridge is gone, though no close said so.
        if (!alive) control.terminate()
        alive = false
        control.ping()
      }, PING_MS)
      this.pinger.unref()
    })
    let code: string | undefined
    this.hello(control, 'computer', (signed, accepts) => {
      if (node) return { pass: this.pass }
      code = this.code !== undefined && accepts.includes('code') ? this.code : undefined
      return {
        ...(this.token ? { token: this.token } : {}), ...(this.moving ? { secret: this.options.secret } : {}),
        ...(code !== undefined ? { code: bridgeCodeProof(bridgeCodeKey(code), signed) } : {})
      }
    }, (hello) => {
      // A version 1 hello is the secret alone; only a signed one can move the record or spend an invitation.
      sent = 'key' in hello ? {
        ...(typeof hello.token === 'string' ? { token: hello.token } : {}), ...('code' in hello && code !== undefined ? { code } : {}), secret: 'secret' in hello
      } : { secret: false }
      control.on('message', (data) => {
        const message = bridgeControl(data.toString())
        if (!message) return
        if (message.type === 'ready') {
          this.attempts = 0
          this.ready = true
          draining = message.draining === true
          label = message.label
          // The bridge holds the key now; the secret need not cross the wire again.
          if (sent.secret) this.moving = false
          const used: BridgeCredentials = { ...(sent.token ? { token: sent.token } : {}), ...(sent.code ? { code: sent.code } : {}) }
          if (used.token && this.token === used.token) this.token = undefined
          if (used.code && this.code === used.code) this.code = undefined
          // Offline alerts are armed at the home bridge alone.
          this.offlineSession = !node && message.features?.includes(BRIDGE_OFFLINE) ? randomUUID() : null
          connected({
            ...(this.offlineSession ? { offline: { session: this.offlineSession, outage: message.outage ?? [] } } : {}),
            ...(used.token || used.code ? { used } : {})
          })
        } else if (message.type === 'incoming') {
          this.answer(message.stream, message.from)
        } else if (message.type === 'drain') {
          draining = message.draining !== false
          connected()
        } else if (message.type === 'grant') {
          if (!node) this.options.onGrant?.(message)
        } else {
          closing = true
        }
      })
    })
    control.on('pong', () => (alive = true))
    control.on('unexpected-response', (_request, response) => {
      reason = `HTTP ${response.statusCode}`
      control.terminate()
    })
    control.on('error', (error) => {
      reason = reason ?? error.message
    })
    control.on('close', (code, why) => {
      if (this.pinger) clearInterval(this.pinger)
      if (this.control !== control || this.stopped) return
      this.control = null
      const error = closeError(code, why.toString())
      if (error && node && PASS_REFUSED.has(error)) {
        this.awaitingPass = true
        this.options.onState({ state: 'failed', error })
        return
      }
      if (error && FINAL.has(error)) {
        this.halted = true
        this.options.onState({ state: 'failed', error })
        return
      }
      // The bridge is restarting: back as soon as it is, with no failure counted.
      if (closing) {
        this.options.onState({ state: 'connecting', error: null })
        this.schedule(RETRY_MS[0]!)
        return
      }
      this.options.onState({ state: 'failed', error: error ?? (why.toString() || reason || `closed ${code}`) })
      this.schedule(RETRY_MS[Math.min(this.attempts, RETRY_MS.length - 1)]!)
      this.attempts += 1
    })
  }

  private schedule(delay: number): void {
    this.retry = setTimeout(() => this.connect(), delay)
    this.retry.unref()
  }

  private answer(stream: string, from: string): void {
    const socket = this.open(bridgePaths.accept(this.options.id, stream), { handshakeTimeout: 10_000, maxPayload: 66 * 1024 })
    socket.on('error', () => socket.terminate())
    // Only once the hello is done: from then on all that arrives is the phone's.
    this.hello(socket, `accept/${stream}`, () => ({}), () => this.options.onSocket(socket, from))
  }

  private open(path: string, options: { handshakeTimeout: number; maxPayload?: number }): WebSocket {
    return new WebSocket(`${bridgeUrl(this.options.address)}${path}`, {
      ...options, headers: { [BRIDGE_VERSION_HEADER]: String(BRIDGE_VERSION) }
    })
  }

  // Says who this computer is, the first thing on each socket. `extra` is read when the hello is
  // sent, so it carries the token as it is then; it is given what the hello signs and what the
  // challenge accepts. A version 1 bridge is never asked, so it is never sent the code.
  private hello(socket: WebSocket, purpose: string, extra: (signed: string, accepts: string[]) => { token?: string; secret?: string; pass?: string; code?: string }, then: (hello: Record<string, unknown>) => void): void {
    let signs = false
    socket.once('upgrade', (response: IncomingMessage) => {
      const header = response.headers[BRIDGE_VERSION_HEADER]
      signs = (Array.isArray(header) ? header[0] : header) === String(BRIDGE_VERSION)
    })
    socket.once('open', () => {
      if (!signs) {
        // A node is never sent the secret; one that cannot check a pass is no node.
        if (this.pass !== undefined) {
          socket.terminate()
          return
        }
        const hello = { secret: this.options.secret }
        socket.send(JSON.stringify(hello))
        then(hello)
        return
      }
      const timer = setTimeout(() => socket.terminate(), CHALLENGE_MS)
      socket.once('close', () => clearTimeout(timer))
      socket.once('message', (data) => {
        clearTimeout(timer)
        const challenge = bridgeChallenge(data.toString())
        if (!challenge) {
          socket.terminate()
          return
        }
        const host = new URL(bridgeUrl(this.options.address)).host
        const text = bridgeSignedText(host, this.options.id, challenge.nonce, purpose)
        const hello = { type: 'hello', key: this.publicKey, signature: base64url(sign(null, Buffer.from(text, 'utf8'), this.privateKey)), ...extra(text, challenge.accepts) }
        socket.send(JSON.stringify(hello))
        then(hello)
      })
    })
  }
}
