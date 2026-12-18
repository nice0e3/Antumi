import { ChatItem } from '../chat'
import { createRpcClient, type RpcClient } from '../client'
import { MOBILE_PROTOCOL_VERSION, MobileControl, mobilePrologue, type MobileHello, type MobileOpening } from '../mobile'
import { MobileLink, pairingConfirmationCode } from './link'
import { NoiseError, NoiseHandshake, type NoiseKeyPair } from './noise'

// The phone's side of the link: race the addresses the computer gave, run the handshake, pin the
// computer's key, then speak JSON-RPC over the encrypted link like any core client.

export type MobileWelcome = Extract<MobileControl, { type: 'welcome' }>

export type MobileConnection = RpcClient & {
  welcome: MobileWelcome
  url: string
  close(): void
  // Once the initial notification listeners are installed. The first RPC also starts delivery.
  startReceiving(): void
  // Why the link ended: a closing reason from the gateway, or 'lost'.
  closed: Promise<string>
}

export type MobileConnectOptions = {
  urls: readonly string[]
  // Addresses that become available after the first ones, such as a tunnel being opened. They join
  // the race as they arrive rather than waiting for the addresses above to fail.
  lateUrls?: Promise<readonly string[]>
  mode: 'pair' | 'connect'
  staticKey: NoiseKeyPair
  // The computer's public key, from the pairing code; a gateway with another key is not it.
  computerKey: Uint8Array
  pairing?: { id: string; psk: Uint8Array }
  hello: MobileHello
  // Pairing only: the code to show while the user confirms on the computer.
  onPairingCode?: (code: string) => void
  // What a chat item this app cannot read becomes, rather than vanishing from the conversation.
  unsupportedItemText?: string
  connectTimeoutMs?: number
  // How long a pairing waits for the user's answer on the computer.
  confirmTimeoutMs?: number
  WebSocketImpl?: typeof WebSocket
  signal?: AbortSignal
  schedule?: (callback: () => void, delayMs: number) => () => void
}

export class MobileConnectError extends Error {
  constructor(message: string, readonly reason: 'unreachable' | 'rejected' | 'wrong-computer' | 'protocol' | 'timeout') {
    super(message)
    this.name = 'MobileConnectError'
  }
}

type Incoming = { next(timeoutMs: number): Promise<Uint8Array | string> }

function defaultSchedule(callback: () => void, delay: number): () => void {
  const timer = setTimeout(callback, delay)
  return () => clearTimeout(timer)
}

function cancelled(): MobileConnectError {
  return new MobileConnectError('connection cancelled', 'unreachable')
}

function queue(closed: Promise<void>, schedule: typeof defaultSchedule): Incoming & { push(data: Uint8Array | string): void; shiftHeld(): Uint8Array | string | undefined } {
  const waiting: ((value: Uint8Array | string | Error) => void)[] = []
  const held: (Uint8Array | string)[] = []
  let ended = false
  void closed.then(() => {
    ended = true
    waiting.splice(0).forEach((resolve) => resolve(new MobileConnectError('connection closed', 'unreachable')))
  })
  return {
    push(data) {
      const resolve = waiting.shift()
      if (resolve) resolve(data)
      else held.push(data)
    },
    shiftHeld() {
      return held.shift()
    },
    next(timeoutMs) {
      const ready = held.shift()
      if (ready !== undefined) return Promise.resolve(ready)
      if (ended) return Promise.reject(new MobileConnectError('connection closed', 'unreachable'))
      return new Promise((resolve, reject) => {
        const cancel = schedule(() => {
          waiting.splice(waiting.indexOf(settle), 1)
          reject(new MobileConnectError('no answer in time', 'timeout'))
        }, timeoutMs)
        const settle = (value: Uint8Array | string | Error) => {
          cancel()
          if (value instanceof Error) reject(value)
          else resolve(value)
        }
        waiting.push(settle)
      })
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function binary(data: Uint8Array | string): Uint8Array {
  if (typeof data === 'string') throw new MobileConnectError('expected a binary message', 'protocol')
  return data
}

function sameKey(a: Uint8Array | null, b: Uint8Array): boolean {
  if (!a || a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!
  return diff === 0
}

// An item a newer core describes in a way this app cannot read turns into a notice in its place.
export function withUnsupportedItems(text: string, placeholder: string): string {
  let frame: unknown
  try {
    frame = JSON.parse(text)
  } catch {
    return text
  }
  if (!isRecord(frame)) return text
  const replace = (items: unknown): unknown => Array.isArray(items)
    ? items.map((item) => {
      if (ChatItem.safeParse(item).success || !isRecord(item)) return item
      const { id, stageId, revision, at } = item
      if (typeof id !== 'string' || typeof stageId !== 'string') return item
      return { id, stageId, revision: typeof revision === 'number' ? revision : 0, at: typeof at === 'number' ? at : 0, kind: 'notice', level: 'info', text: placeholder }
    })
    : items
  const { result, params } = frame
  if (isRecord(result) && Array.isArray(result.items) && 'before' in result) {
    return JSON.stringify({ ...frame, result: { ...result, items: replace(result.items) } })
  }
  if (frame.method === 'conversations.chatItems' && isRecord(params)) {
    return JSON.stringify({ ...frame, params: { ...params, items: replace(params.items) } })
  }
  return text
}

// How long an address has to itself before the next one is tried alongside it.
const HEAD_START_MS = 300
const OPEN = 1

type Opened = { url: string; socket: WebSocket }

// The first of the urls whose socket opens. Each has a head start before the next joins in, so a
// near address wins at once while one that never answers holds the others up only briefly. Late
// addresses, such as a tunnel that is still being opened, start as soon as they are known.
function firstOpen(urls: readonly string[], options: MobileConnectOptions): Promise<Opened | null> {
  const Impl = options.WebSocketImpl ?? WebSocket
  const timeout = options.connectTimeoutMs ?? 5000
  const schedule = options.schedule ?? defaultSchedule
  return new Promise((resolve) => {
    const addresses = [...urls]
    const trying = new Set<WebSocket>()
    let nextAddress: (() => void) | undefined
    const timers = new Map<WebSocket, () => void>()
    let next = 0
    let done = false
    let late = options.lateUrls !== undefined
    const finish = (winner: Opened | null) => {
      done = true
      options.signal?.removeEventListener('abort', abort)
      nextAddress?.()
      timers.forEach((cancel) => cancel())
      for (const socket of trying) {
        if (socket === winner?.socket) continue
        abandon(socket)
      }
      resolve(winner)
    }
    const abort = () => finish(null)
    const abandon = (socket: WebSocket) => {
      socket.onclose = socket.onerror = null
      // RN may report a late open after close while CONNECTING.
      socket.onopen = () => socket.close()
      socket.close()
    }
    const start = (url?: string) => {
      if (done) return
      if (url === undefined) {
        nextAddress?.()
        if (next >= addresses.length) {
          if (!late && trying.size === 0) finish(null)
          return
        }
        url = addresses[next++]!
        nextAddress = schedule(() => start(), HEAD_START_MS)
      }
      let socket: WebSocket
      try {
        socket = new Impl(url)
      } catch {
        start()
        return
      }
      socket.binaryType = 'arraybuffer'
      trying.add(socket)
      const failed = () => {
        timers.get(socket)?.()
        timers.delete(socket)
        trying.delete(socket)
        abandon(socket)
        // An address that fails gives its turn to the next at once.
        start()
      }
      timers.set(socket, schedule(failed, timeout))
      socket.onopen = () => {
        if (!done) finish({ url, socket })
      }
      socket.onerror = socket.onclose = failed
    }
    if (options.signal?.aborted) return abort()
    options.signal?.addEventListener('abort', abort, { once: true })
    void options.lateUrls?.then((more) => {
      if (done) return
      more.forEach((url) => start(url))
      late = false
      if (trying.size === 0 && next >= addresses.length) finish(null)
    }, () => {
      if (done) return
      late = false
      if (trying.size === 0 && next >= addresses.length) finish(null)
    })
    start()
  })
}

async function secure({ url, socket }: Opened, options: MobileConnectOptions): Promise<MobileConnection> {
  let resolveClosed: () => void = () => {}
  const closed = new Promise<void>((resolve) => (resolveClosed = resolve))
  let linkClosed = false
  const markClosed = () => {
    if (linkClosed) return
    linkClosed = true
    resolveClosed()
  }
  const incoming = queue(closed, options.schedule ?? defaultSchedule)
  let link: MobileLink | null = null
  let afterWelcome: ((text: string) => void) | null = null
  let stopped = false
  let startupFrames: string[] | null = []
  const endSocket = () => {
    socket.onmessage = null
    markClosed()
    socket.close()
  }
  const close = () => {
    stopped = true
    if (startupFrames) startupFrames.length = 0
    endSocket()
  }
  const deliver = (message: Uint8Array | string, handler: (text: string) => void) => {
    if (stopped || !link) return
    let text: string | null
    try {
      text = link.receive(binary(message))
    } catch {
      // Out of order, forged or too big: the link cannot go on.
      close()
      return
    }
    if (text !== null) handler(text)
  }
  socket.onclose = () => markClosed()
  // A transport error can follow a closing frame already queued for decryption.
  socket.onerror = endSocket
  socket.onmessage = (event: MessageEvent) => {
    const data: unknown = event.data
    const message = typeof data === 'string' ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : null
    if (message === null) {
      close()
      return
    }
    if (!afterWelcome || !link) {
      incoming.push(message)
      return
    }
    deliver(message, afterWelcome)
  }
  const timeout = options.connectTimeoutMs ?? 5000

  try {
    if (options.signal?.aborted) throw cancelled()
    options.signal?.addEventListener('abort', close, { once: true })
    // Gone again while the others were being closed.
    if (socket.readyState !== OPEN) throw new MobileConnectError(`cannot reach ${url}`, 'unreachable')
    const opening: MobileOpening = { antumi: 'mobile', v: MOBILE_PROTOCOL_VERSION, mode: options.mode, ...(options.pairing ? { pairing: options.pairing.id } : {}) }
    socket.send(JSON.stringify(opening))
    const handshake = new NoiseHandshake({
      pattern: options.mode === 'pair' ? 'XXpsk3' : 'XX',
      initiator: true,
      prologue: mobilePrologue(opening),
      staticKey: options.staticKey,
      ...(options.pairing ? { psk: options.pairing.psk } : {})
    })
    socket.send(new Uint8Array(handshake.writeMessage()))
    handshake.readMessage(binary(await incoming.next(timeout)))
    if (!sameKey(handshake.remoteStatic, options.computerKey)) throw new MobileConnectError('this is not the paired computer', 'wrong-computer')
    socket.send(new Uint8Array(handshake.writeMessage(new TextEncoder().encode(JSON.stringify(options.hello)))))
    // Large responses from a paired computer can take longer than 30 seconds on a slow link.
    const secured = new MobileLink({ send: (data) => socket.send(new Uint8Array(data)), close: () => socket.close() }, handshake.split(), Date.now, 'between-chunks')
    link = secured
    if (options.mode === 'pair') options.onPairingCode?.(pairingConfirmationCode(handshake.handshakeHash))

    const waitFor = options.mode === 'pair' ? options.confirmTimeoutMs ?? 180_000 : timeout
    let welcome: MobileWelcome | null = null
    while (!welcome) {
      const text = secured.receive(binary(await incoming.next(waitFor)))
      if (text === null) continue
      const control = MobileControl.safeParse(JSON.parse(text).mobile)
      if (!control.success) throw new MobileConnectError('unexpected message before welcome', 'protocol')
      if (control.data.type === 'welcome') welcome = control.data
      else if (control.data.type === 'pairing' && control.data.state === 'rejected') throw new MobileConnectError(control.data.reason, 'rejected')
      else if (control.data.type === 'closing') throw new MobileConnectError(control.data.reason, control.data.reason === 'revoked' ? 'rejected' : 'unreachable')
    }

    if (options.signal?.aborted) throw cancelled()
    const placeholder = options.unsupportedItemText ?? 'Open this on the computer to see it.'
    const client = createRpcClient((frame) => secured.send(frame))
    let reason = 'lost'
    const receive = (text: string) => {
      try {
        client.receive(withUnsupportedItems(text, placeholder))
      } catch (error) {
        console.error('[antumi-mobile] a message handler failed:', error)
      }
    }
    let starting = false
    const startReceiving = () => {
      if (starting || !startupFrames) return
      starting = true
      for (const frame of startupFrames) receive(frame)
      startupFrames = null
    }
    const handleFrame = (text: string) => {
      const control = (() => {
        try {
          return MobileControl.safeParse(JSON.parse(text).mobile)
        } catch {
          return null
        }
      })()
      if (control?.success) {
        if (control.data.type === 'closing') reason = control.data.reason
        return
      }
      if (startupFrames) startupFrames.push(text)
      else receive(text)
    }
    // Drain frames buffered alongside welcome before attaching the live handler so any re-entrant
    // push still queues behind them, keeping Noise sequence numbers aligned and closing reasons intact.
    let buffered = incoming.shiftHeld()
    while (!stopped && buffered !== undefined) {
      deliver(buffered, handleFrame)
      buffered = incoming.shiftHeld()
    }
    if (!stopped) afterWelcome = handleFrame
    const call: RpcClient['call'] = (method, params) => {
      startReceiving()
      return linkClosed ? Promise.reject(new Error('connection closed')) : client.call(method, params)
    }
    const ended = closed.then(() => {
      client.failAll(new Error('connection closed'))
      return reason
    })
    return { ...client, call, welcome, url, close, startReceiving, closed: ended }
  } catch (error) {
    close()
    if (options.signal?.aborted) throw cancelled()
    if (error instanceof MobileConnectError) throw error
    if (error instanceof NoiseError) throw new MobileConnectError(error.message, 'protocol')
    throw error
  } finally {
    options.signal?.removeEventListener('abort', close)
  }
}

// The first address that answers as the paired computer, the handshake run on that one alone. A
// refusal or a wrong computer stops at once; an address whose handshake fails gives way to the rest.
export async function connectMobile(options: MobileConnectOptions): Promise<MobileConnection> {
  let left = [...options.urls]
  if (left.length === 0 && !options.lateUrls) throw new MobileConnectError('no address to try', 'unreachable')
  let first = true
  let last: unknown = new MobileConnectError('no address to try', 'unreachable')
  // The first pass runs even with no direct address, so a tunnel that is still opening can be tried.
  while (left.length > 0 || first) {
    first = false
    const opened = await firstOpen(left, options)
    if (options.signal?.aborted) {
      opened?.socket.close()
      throw cancelled()
    }
    if (!opened) {
      last = new MobileConnectError(`cannot reach ${left.join(', ')}`, 'unreachable')
      break
    }
    left = left.filter((url) => url !== opened.url)
    try {
      return await secure(opened, options)
    } catch (error) {
      last = error
      if (options.signal?.aborted || error instanceof MobileConnectError && (error.reason === 'rejected' || error.reason === 'wrong-computer')) throw error
    }
  }
  throw last
}
