import { utf8Encode } from './bytes'
import { MobileLink, pairingConfirmationCode } from './link'
import { NoiseError, NoiseHandshake } from './noise'
import type { NoiseKeyPair, RandomBytes } from './noise'
import { MOBILE_PROTOCOL_VERSION, controlOf, helloJson, mobilePrologue, openingJson } from './pairing'
import type { Control, MobileHello, MobileOpening, Welcome } from './pairing'
import type { Socket, SocketFactory, SocketHandlers } from './socket'

// The phone's side of the link: race the addresses the computer gave, run the handshake, pin the
// computer's key, then carry JSON-RPC frames. The same as packages/protocol/src/mobile/connector.ts,
// minus the RPC client, which sits on top (rpc.ts).

export type ConnectFailure = 'unreachable' | 'rejected' | 'wrong-computer' | 'protocol' | 'timeout' | 'cancelled'

export class MobileConnectError extends Error {
  readonly reason: ConnectFailure

  constructor(message: string, reason: ConnectFailure) {
    super(message)
    this.name = 'MobileConnectError'
    this.reason = reason
  }
}

export interface ConnectOptions {
  urls: string[]
  mode: 'pair' | 'connect'
  staticKey: NoiseKeyPair
  // The computer's public key, from the pairing code; a gateway with another key is not it.
  computerKey: Uint8Array
  pairingId?: string
  psk?: Uint8Array
  hello: MobileHello
  random: RandomBytes
  socket: SocketFactory
  // Pairing only: the code to show while the user confirms on the computer.
  onPairingCode?: (code: string) => void
  connectTimeoutMs?: number
  confirmTimeoutMs?: number
  cancel?: ConnectCancel
}

// Stops a connect or a pairing still under way, as protocol's connector takes an AbortSignal:
// the user left the pairing page, so its sockets and the wait for the computer's answer end now.
export class ConnectCancel {
  private done: boolean = false
  private readonly listeners: Array<() => void> = []

  get cancelled(): boolean {
    return this.done
  }

  cancel(): void {
    if (this.done) return
    this.done = true
    for (const listener of this.listeners.splice(0)) listener()
  }

  // Runs listener on cancel, at once when already cancelled; the returned function unhooks it.
  onCancel(listener: () => void): () => void {
    if (this.done) {
      listener()
      return (): void => {}
    }
    this.listeners.push(listener)
    return (): void => {
      const index = this.listeners.indexOf(listener)
      if (index >= 0) this.listeners.splice(index, 1)
    }
  }
}

function cancelled(): MobileConnectError {
  return new MobileConnectError('connection cancelled', 'cancelled')
}

// A secured link: frames out with send(), frames in through onFrame, which the RPC client sets.
export class MobileConnection {
  readonly welcome: Welcome
  readonly url: string
  // Why the link ended: a closing reason from the gateway, or 'lost'.
  readonly closed: Promise<string>
  onFrame: (frame: string) => void = () => {}
  private readonly link: MobileLink
  private startupFrames: string[] | null = []
  private starting: boolean = false

  constructor(welcome: Welcome, url: string, link: MobileLink, closed: Promise<string>) {
    this.welcome = welcome
    this.url = url
    this.link = link
    this.closed = closed
  }

  // Once the initial notification listeners are installed. The first RPC also starts delivery.
  startReceiving(): void {
    const frames = this.startupFrames
    if (this.starting || frames === null) return
    this.starting = true
    for (const frame of frames) this.deliver(frame)
    this.startupFrames = null
  }

  receive(frame: string): void {
    const frames = this.startupFrames
    if (frames === null) this.deliver(frame)
    else frames.push(frame)
  }

  send(frame: string): void {
    this.startReceiving()
    this.link.send(frame)
  }

  close(): void {
    const frames = this.startupFrames
    if (frames !== null) frames.length = 0
    this.link.close()
  }

  private deliver(frame: string): void {
    try {
      this.onFrame(frame)
    } catch (error) {
      console.error(`[antumi] a frame handler failed: ${String(error)}`)
    }
  }
}

const HEAD_START_MS = 300

interface Opened {
  url: string
  socket: Socket
  incoming: Incoming
}

// Messages that arrive before a reader asks for them wait here; a reader that asks first waits for
// one, up to its timeout.
class Incoming {
  private readonly held: Array<Uint8Array | string> = []
  private readonly waiting: Array<(value: Uint8Array | string | Error) => void> = []
  private ended: boolean = false
  // After the welcome every message goes here instead, in order.
  private sink: ((data: Uint8Array | string) => void) | null = null
  private stopped: boolean = false
  onEnd: (() => void) | null = null

  push(data: Uint8Array | string): void {
    if (this.stopped) return
    const sink = this.sink
    if (sink !== null) {
      sink(data)
      return
    }
    const resolve = this.waiting.shift()
    if (resolve !== undefined) resolve(data)
    else this.held.push(data)
  }

  pipe(sink: (data: Uint8Array | string) => void): void {
    if (this.stopped) return
    // Drain anything that arrived alongside welcome before attaching the live sink, so any
    // re-entrant push while draining still queues in order behind buffered frames.
    while (!this.stopped && this.held.length > 0) {
      const next = this.held.shift()
      if (next !== undefined) sink(next)
    }
    if (!this.stopped) this.sink = sink
  }

  stop(): void {
    this.stopped = true
    this.sink = null
    this.held.length = 0
  }

  end(): void {
    if (this.ended) return
    this.ended = true
    for (const resolve of this.waiting.splice(0)) resolve(new MobileConnectError('connection closed', 'unreachable'))
    const onEnd = this.onEnd
    if (onEnd !== null) onEnd()
  }

  get isEnded(): boolean {
    return this.ended
  }

  next(timeoutMs: number, socket: Socket): Promise<Uint8Array | string> {
    const ready = this.held.shift()
    if (ready !== undefined) return Promise.resolve(ready)
    if (this.ended) return Promise.reject(new MobileConnectError('connection closed', 'unreachable'))
    return new Promise<Uint8Array | string>((resolve, reject) => {
      const settle = (value: Uint8Array | string | Error): void => {
        clearTimeout(timer)
        if (value instanceof Error) reject(value)
        else resolve(value)
      }
      const timer = setTimeout(() => {
        const index = this.waiting.indexOf(settle)
        if (index >= 0) this.waiting.splice(index, 1)
        socket.close()
        reject(new MobileConnectError('no answer in time', 'timeout'))
      }, timeoutMs)
      this.waiting.push(settle)
    })
  }
}

function binary(data: Uint8Array | string): Uint8Array {
  if (typeof data === 'string') throw new MobileConnectError('expected a binary message', 'protocol')
  return data
}

function sameKey(a: Uint8Array | null, b: Uint8Array): boolean {
  if (a === null || a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
}

// The first url whose socket opens. Each gets a head start before the next joins in, so a near
// address wins at once while one that never answers holds the others up only briefly.
function firstOpen(urls: string[], options: ConnectOptions): Promise<Opened | null> {
  const timeout = options.connectTimeoutMs ?? 5000
  return new Promise<Opened | null>((resolve) => {
    const trying: Opened[] = []
    const timers: Array<ReturnType<typeof setTimeout>> = []
    let next = 0
    let done = false
    let unhook: () => void = () => {}
    const finish = (winner: Opened | null): void => {
      if (done) return
      done = true
      unhook()
      for (const timer of timers) clearTimeout(timer)
      for (const each of trying.slice()) {
        if (winner === null || each.socket !== winner.socket) each.socket.close()
      }
      resolve(winner)
    }
    const start = (): void => {
      if (done) return
      const url = next < urls.length ? urls[next] : undefined
      next += 1
      if (url === undefined) {
        if (trying.length === 0) finish(null)
        return
      }
      const incoming = new Incoming()
      let opened: Opened | null = null
      const handlers: SocketHandlers = {
        onOpen: (): void => {
          if (opened !== null) finish(opened)
        },
        onMessage: (data: Uint8Array | string): void => incoming.push(data),
        onClose: (): void => {
          incoming.end()
          const index = opened === null ? -1 : trying.indexOf(opened)
          if (index >= 0) trying.splice(index, 1)
          clearTimeout(giveUp)
          // One that fails gives its turn to the next at once.
          if (!done) start()
        }
      }
      const socket = options.socket(url, handlers)
      opened = { url: url, socket: socket, incoming: incoming }
      trying.push(opened)
      const giveUp = setTimeout(() => socket.close(), timeout)
      timers.push(giveUp)
      timers.push(setTimeout(start, HEAD_START_MS))
    }
    if (options.cancel !== undefined) unhook = options.cancel.onCancel(() => finish(null))
    start()
  })
}

async function secure(opened: Opened, options: ConnectOptions): Promise<MobileConnection> {
  const socket = opened.socket
  const incoming = opened.incoming
  const timeout = options.connectTimeoutMs ?? 5000
  // Closing the socket ends whatever read is waiting on it.
  const unhook = options.cancel !== undefined ? options.cancel.onCancel(() => socket.close()) : (): void => {}
  try {
    if (incoming.isEnded) throw new MobileConnectError(`cannot reach ${opened.url}`, 'unreachable')
    const opening: MobileOpening = { antumi: 'mobile', v: MOBILE_PROTOCOL_VERSION, mode: options.mode }
    if (options.pairingId !== undefined) opening.pairing = options.pairingId
    socket.sendText(openingJson(opening))
    const handshake = new NoiseHandshake({
      pattern: options.mode === 'pair' ? 'XXpsk3' : 'XX',
      initiator: true,
      prologue: mobilePrologue(opening),
      staticKey: options.staticKey,
      psk: options.psk,
      random: options.random
    })
    socket.sendBinary(handshake.writeMessage())
    handshake.readMessage(binary(await incoming.next(timeout, socket)))
    if (!sameKey(handshake.remoteStatic, options.computerKey)) throw new MobileConnectError('this is not the paired computer', 'wrong-computer')
    socket.sendBinary(handshake.writeMessage(utf8Encode(helloJson(options.hello))))
    // Large responses from a paired computer can take longer than 30 seconds on a slow link.
    const link = new MobileLink({ send: (data: Uint8Array): void => socket.sendBinary(data), close: (): void => socket.close() }, handshake.split(), Date.now, 'between-chunks')
    if (options.mode === 'pair' && options.onPairingCode !== undefined) options.onPairingCode(pairingConfirmationCode(handshake.handshakeHash))

    const waitFor = options.mode === 'pair' ? options.confirmTimeoutMs ?? 180000 : timeout
    let welcome: Welcome | null = null
    while (welcome === null) {
      const frame = link.receive(binary(await incoming.next(waitFor, socket)))
      if (frame === null) continue
      const control: Control | null = controlOf(frame)
      if (control === null) throw new MobileConnectError('unexpected message before welcome', 'protocol')
      if (control.type === 'welcome') welcome = control.welcome
      else if (control.type === 'pairing' && control.state === 'rejected') throw new MobileConnectError(control.reason, 'rejected')
      else if (control.type === 'closing') throw new MobileConnectError(control.reason, control.reason === 'revoked' ? 'rejected' : 'unreachable')
    }

    if (options.cancel !== undefined && options.cancel.cancelled) throw cancelled()
    let reason = 'lost'
    let markClosed: (value: string) => void = () => {}
    const closed = new Promise<string>((resolve) => {
      markClosed = resolve
    })
    const connection = new MobileConnection(welcome, opened.url, link, closed)
    incoming.onEnd = (): void => markClosed(reason)
    incoming.pipe((data: Uint8Array | string): void => {
      let frame: string | null
      try {
        frame = link.receive(binary(data))
      } catch {
        // Out of order, forged or too big: the link cannot go on.
        incoming.stop()
        connection.close()
        return
      }
      if (frame === null) return
      const control = controlOf(frame)
      if (control !== null) {
        if (control.type === 'closing') reason = control.reason
        return
      }
      connection.receive(frame)
    })
    if (incoming.isEnded) markClosed(reason)
    unhook()
    return connection
  } catch (error) {
    unhook()
    incoming.stop()
    socket.close()
    if (options.cancel !== undefined && options.cancel.cancelled) throw cancelled()
    if (error instanceof MobileConnectError) throw error
    if (error instanceof NoiseError) throw new MobileConnectError(error.message, 'protocol')
    throw error
  }
}

// The first address that answers as the paired computer, the handshake run on that one alone. A
// refusal or a wrong computer stops at once; an address whose handshake fails gives way to the rest.
export async function connectMobile(options: ConnectOptions): Promise<MobileConnection> {
  let left = options.urls.slice()
  let last: Error = new MobileConnectError('no address to try', 'unreachable')
  while (left.length > 0) {
    const opened = await firstOpen(left, options)
    if (options.cancel !== undefined && options.cancel.cancelled) {
      if (opened !== null) opened.socket.close()
      throw cancelled()
    }
    if (opened === null) {
      last = new MobileConnectError(`cannot reach ${left.join(', ')}`, 'unreachable')
      break
    }
    const winner = opened.url
    left = left.filter((url: string) => url !== winner)
    try {
      return await secure(opened, options)
    } catch (error) {
      if (!(error instanceof Error)) throw error
      last = error
      if (error instanceof MobileConnectError && (error.reason === 'rejected' || error.reason === 'wrong-computer' || error.reason === 'cancelled')) throw error
    }
  }
  throw last
}

// The ws:// addresses for a computer: its hosts first, which win when near; bridges after.
export function computerUrls(hosts: string[], port: number, bridges: string[]): string[] {
  const out: string[] = []
  for (const host of hosts) {
    const bracketed = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
    out.push(`ws://${bracketed}:${port}/`)
  }
  for (const bridge of bridges) out.push(bridge)
  return out
}

