import { describe, expect, it, vi } from 'vitest'
import { MobileOpening, mobilePrologue } from '../mobile'
import { connectMobile, type MobileConnection } from './connector'
import { CHUNK_BYTES, MobileLink } from './link'
import { generateKeyPair, NoiseHandshake, type NoiseKeyPair } from './noise'

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer
}

function toBytes(data: string | ArrayBufferLike | Blob | ArrayBufferView): Uint8Array {
  if (typeof data === 'string') return new TextEncoder().encode(data)
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
  if (data instanceof ArrayBuffer) return new Uint8Array(data).slice()
  throw new Error('unsupported test payload')
}

interface FakeServerControls {
  // Capture outbound chunks instead of delivering them immediately; returns them when stopped.
  captureChunks: () => () => Uint8Array[]
  pushRaw: (data: Uint8Array | string) => void
  close: () => void
  fail: () => void
}

interface FakeServerHooks {
  onWelcome: (link: MobileLink, controls: FakeServerControls) => void
  onFrame?: (frame: string, link: MobileLink) => void
  // Track which addresses were attempted, and fail some before they open.
  urls?: string[]
  failUrls?: readonly string[]
}

// An in-memory WebSocket paired with a Noise responder so tests can deliver frames in the exact
// same turn as welcome without socket scheduling hiding the race.
function makeWebSocketImpl(computerKey: NoiseKeyPair, hooks: FakeServerHooks): typeof WebSocket {
  class FakeSocket extends EventTarget implements WebSocket {
    static readonly CONNECTING = 0
    static readonly OPEN = 1
    static readonly CLOSING = 2
    static readonly CLOSED = 3

    readonly CONNECTING = 0
    readonly OPEN = 1
    readonly CLOSING = 2
    readonly CLOSED = 3

    binaryType: BinaryType = 'blob'
    bufferedAmount = 0
    extensions = ''
    protocol = ''
    readyState: 0 | 1 | 2 | 3 = FakeSocket.CONNECTING
    readonly url: string
    onopen: ((this: WebSocket, ev: Event) => unknown) | null = null
    onmessage: ((this: WebSocket, ev: MessageEvent) => unknown) | null = null
    onerror: ((this: WebSocket, ev: Event) => unknown) | null = null
    onclose: ((this: WebSocket, ev: CloseEvent) => unknown) | null = null

    private step: 'opening' | 'msg1' | 'msg3' | 'open' = 'opening'
    private handshake: NoiseHandshake | null = null
    private serverLink: MobileLink | null = null
    private captured: Uint8Array[] | null = null

    constructor(url: string | URL) {
      super()
      this.url = String(url)
      hooks.urls?.push(this.url)
      if (hooks.failUrls?.includes(this.url)) {
        queueMicrotask(() => {
          if (this.readyState !== FakeSocket.CONNECTING) return
          this.readyState = FakeSocket.CLOSED
          this.onerror?.call(this, new Event('error'))
          this.onclose?.call(this, new CloseEvent('close'))
        })
        return
      }
      queueMicrotask(() => {
        if (this.readyState !== FakeSocket.CONNECTING) return
        this.readyState = FakeSocket.OPEN
        this.onopen?.call(this, new Event('open'))
      })
    }

    private pushRaw(data: Uint8Array | string): void {
      if (this.readyState !== FakeSocket.OPEN) return
      const payload = typeof data === 'string' ? data : toArrayBuffer(data)
      this.onmessage?.call(this, new MessageEvent('message', { data: payload }))
    }

    private serverClose(): void {
      if (this.readyState === FakeSocket.CLOSED) return
      this.readyState = FakeSocket.CLOSED
      this.onclose?.call(this, new CloseEvent('close'))
    }

    send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
      if (this.readyState !== FakeSocket.OPEN) return
      if (this.step === 'opening') {
        const opening = MobileOpening.parse(JSON.parse(String(data)))
        this.handshake = new NoiseHandshake({
          pattern: 'XX',
          initiator: false,
          prologue: mobilePrologue(opening),
          staticKey: computerKey
        })
        this.step = 'msg1'
        return
      }
      if (this.step === 'msg1') {
        this.handshake!.readMessage(toBytes(data))
        this.step = 'msg3'
        const reply = this.handshake!.writeMessage()
        queueMicrotask(() => this.pushRaw(reply))
        return
      }
      if (this.step === 'msg3') {
        this.handshake!.readMessage(toBytes(data))
        const link = new MobileLink(
          {
            send: (chunk) => {
              if (this.captured) this.captured.push(chunk)
              else this.pushRaw(chunk)
            },
            close: () => this.serverClose()
          },
          this.handshake!.split()
        )
        this.serverLink = link
        this.step = 'open'
        const controls: FakeServerControls = {
          captureChunks: () => {
            const bucket: Uint8Array[] = []
            this.captured = bucket
            return () => {
              this.captured = null
              return bucket
            }
          },
          pushRaw: (raw) => this.pushRaw(raw),
          close: () => this.serverClose(),
          fail: () => {
            this.readyState = FakeSocket.CLOSED
            this.onerror?.call(this, new Event('error'))
            this.onclose?.call(this, new CloseEvent('close', { code: 1006 }))
          }
        }
        queueMicrotask(() => hooks.onWelcome(link, controls))
        return
      }
      const frame = this.serverLink!.receive(toBytes(data))
      if (frame !== null) hooks.onFrame?.(frame, this.serverLink!)
    }

    close(): void {
      if (this.readyState === FakeSocket.CLOSED) return
      this.readyState = FakeSocket.CLOSED
      queueMicrotask(() => this.onclose?.call(this, new CloseEvent('close')))
    }
  }

  return FakeSocket
}

const WELCOME = JSON.stringify({
  mobile: {
    type: 'welcome',
    deviceId: 'dev-1',
    access: 'view',
    computer: 'Studio',
    serverVersion: 'test',
    features: ['mobile'],
    hosts: ['127.0.0.1']
  }
})

describe('connectMobile buffered frames after welcome', () => {
  it('delivers buffered and live notifications in order once listeners are ready', async () => {
    const firstId = '00000000-0000-4000-8000-000000000001'
    const secondId = '00000000-0000-4000-8000-000000000002'
    const thirdId = '00000000-0000-4000-8000-000000000003'
    const pending: { send: () => void } = { send: () => {} }
    const computer = generateKeyPair()
    const phone = generateKeyPair()
    const WebSocketImpl = makeWebSocketImpl(computer, {
      onWelcome: (link) => {
        link.send(WELCOME)
        // Sent in the same synchronous burst as welcome, before connectMobile sets afterWelcome.
        const notify = (id: string) => link.send(JSON.stringify({ jsonrpc: '2.0', method: 'conversations.deleted', params: { id } }))
        notify(firstId)
        pending.send = () => notify(secondId)
      },
      onFrame: (frame, link) => {
        const request: unknown = JSON.parse(frame)
        if (request && typeof request === 'object' && 'id' in request && typeof request.id === 'number') {
          link.send(JSON.stringify({ jsonrpc: '2.0', method: 'conversations.deleted', params: { id: thirdId } }))
          link.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: [] }))
        }
      }
    })

    const connection = await connectMobile({
      urls: ['ws://127.0.0.1:1/'],
      mode: 'connect',
      staticKey: phone,
      computerKey: computer.publicKey,
      hello: { name: 'Pixel', platform: 'android', app: 'test' },
      WebSocketImpl
    })
    try {
      const received: string[] = []
      connection.on('conversations.deleted', ({ id }) => received.push(id))
      pending.send()
      expect(received).toEqual([])
      connection.startReceiving()
      connection.startReceiving()
      expect(await connection.call('conversations.list', {})).toEqual([])
      expect(received).toEqual([firstId, secondId, thirdId])
    } finally {
      connection.close()
    }
    await connection.closed
    await expect(connection.call('conversations.list', {})).rejects.toThrow('connection closed')
  })

  it.each(['close', 'fail'] as const)('preserves a closing reason buffered alongside welcome on %s', async (end) => {
    const computer = generateKeyPair()
    const phone = generateKeyPair()
    const WebSocketImpl = makeWebSocketImpl(computer, {
      onWelcome: (link, controls) => {
        link.send(WELCOME)
        link.send(JSON.stringify({ mobile: { type: 'closing', reason: 'revoked' } }))
        controls[end]()
      }
    })

    const connection = await connectMobile({
      urls: ['ws://127.0.0.1:1/'],
      mode: 'connect',
      staticKey: phone,
      computerKey: computer.publicKey,
      hello: { name: 'Pixel', platform: 'android', app: 'test' },
      WebSocketImpl
    })
    await expect(connection.call('conversations.list', {})).rejects.toThrow('connection closed')
    expect(await connection.closed).toBe('revoked')
  })

  it.each([0, 20_000])('reassembles a frame begun alongside welcome with %i ms between chunks', async (gap) => {
    const computer = generateKeyPair()
    const phone = generateKeyPair()
    const largeText = 'a'.repeat(CHUNK_BYTES * 2 + 256)
    const pending: { send: (() => void) | null } = { send: null }
    const clock = vi.spyOn(Date, 'now').mockReturnValue(0)
    let connection: MobileConnection | undefined

    const WebSocketImpl = makeWebSocketImpl(computer, {
      onWelcome: (link, controls) => {
        link.send(WELCOME)
        const stop = controls.captureChunks()
        link.send(JSON.stringify({
          jsonrpc: '2.0',
          method: 'conversations.chatItems',
          params: {
            conversationId: '00000000-0000-4000-8000-000000000001',
            items: [{ id: 'm1', stageId: 's1', revision: 1, at: 1, kind: 'assistant', text: largeText, streaming: false }]
          }
        }))
        const chunks = stop()
        expect(chunks).toHaveLength(3)
        // Deliver the first chunk in the welcome burst and hold the rest until the caller attaches listeners.
        controls.pushRaw(chunks[0]!)
        pending.send = () => {
          chunks.slice(1).forEach((chunk, index) => {
            clock.mockReturnValue(gap * (index + 1))
            controls.pushRaw(chunk)
          })
        }
      }
    })

    try {
      connection = await connectMobile({
        urls: ['ws://127.0.0.1:1/'],
        mode: 'connect',
        staticKey: phone,
        computerKey: computer.publicKey,
        hello: { name: 'Pixel', platform: 'android', app: 'test' },
        WebSocketImpl
      })
      const received: string[] = []
      connection.on('conversations.chatItems', ({ items }) => {
        const first = items[0]
        if (first && first.kind === 'assistant') received.push(first.text)
      })
      expect(pending.send).not.toBeNull()
      connection.startReceiving()
      pending.send?.()
      expect(received).toHaveLength(1)
      expect(received[0]).toBe(largeText)
    } finally {
      connection?.close()
      clock.mockRestore()
    }
  })

  it('closes cleanly and stops draining when a corrupt frame follows welcome', async () => {
    const computer = generateKeyPair()
    const phone = generateKeyPair()
    const WebSocketImpl = makeWebSocketImpl(computer, {
      onWelcome: (link, controls) => {
        link.send(WELCOME)
        // Corrupt ciphertext immediately after welcome, followed by a closing frame that must not be read.
        controls.pushRaw(new Uint8Array(32).fill(7))
        link.send(JSON.stringify({ mobile: { type: 'closing', reason: 'revoked' } }))
      }
    })

    const connection = await connectMobile({
      urls: ['ws://127.0.0.1:1/'],
      mode: 'connect',
      staticKey: phone,
      computerKey: computer.publicKey,
      hello: { name: 'Pixel', platform: 'android', app: 'test' },
      WebSocketImpl
    })
    await expect(connection.call('conversations.list', {})).rejects.toThrow('connection closed')
    expect(await connection.closed).toBe('lost')
  })

  it('closes cleanly and stops draining when a text frame follows welcome', async () => {
    const computer = generateKeyPair()
    const phone = generateKeyPair()
    const WebSocketImpl = makeWebSocketImpl(computer, {
      onWelcome: (link, controls) => {
        link.send(WELCOME)
        controls.pushRaw('unexpected-text-frame')
        link.send(JSON.stringify({ mobile: { type: 'closing', reason: 'revoked' } }))
      }
    })

    const connection = await connectMobile({
      urls: ['ws://127.0.0.1:1/'],
      mode: 'connect',
      staticKey: phone,
      computerKey: computer.publicKey,
      hello: { name: 'Pixel', platform: 'android', app: 'test' },
      WebSocketImpl
    })
    await expect(connection.call('conversations.list', {})).rejects.toThrow('connection closed')
    expect(await connection.closed).toBe('lost')
  })

  it('rejects cleanly when aborted as welcome arrives with buffered frames', async () => {
    const computer = generateKeyPair()
    const phone = generateKeyPair()
    const controller = new AbortController()
    const WebSocketImpl = makeWebSocketImpl(computer, {
      onWelcome: (link) => {
        link.send(WELCOME)
        link.send(JSON.stringify({ mobile: { type: 'closing', reason: 'revoked' } }))
        controller.abort()
      }
    })

    await expect(connectMobile({
      urls: ['ws://127.0.0.1:1/'],
      mode: 'connect',
      staticKey: phone,
      computerKey: computer.publicKey,
      hello: { name: 'Pixel', platform: 'android', app: 'test' },
      signal: controller.signal,
      WebSocketImpl
    })).rejects.toThrow('connection cancelled')
  })
})

describe('connectMobile late addresses', () => {
  const hello = { name: 'Pixel', platform: 'android' as const, app: 'test' }

  it('opens a late address after the direct one failed', async () => {
    const computer = generateKeyPair()
    const WebSocketImpl = makeWebSocketImpl(computer, {
      failUrls: ['ws://direct'],
      onWelcome: (link) => link.send(WELCOME)
    })
    const connection = await connectMobile({
      urls: ['ws://direct'],
      lateUrls: Promise.resolve(['ws://late']),
      mode: 'connect',
      staticKey: generateKeyPair(),
      computerKey: computer.publicKey,
      hello,
      WebSocketImpl
    })
    try {
      expect(connection.url).toBe('ws://late')
    } finally {
      connection.close()
    }
  })

  it('opens a late address when there is no direct address', async () => {
    const computer = generateKeyPair()
    const WebSocketImpl = makeWebSocketImpl(computer, { onWelcome: (link) => link.send(WELCOME) })
    const connection = await connectMobile({
      urls: [],
      lateUrls: Promise.resolve(['ws://late']),
      mode: 'connect',
      staticKey: generateKeyPair(),
      computerKey: computer.publicKey,
      hello,
      WebSocketImpl
    })
    try {
      expect(connection.url).toBe('ws://late')
    } finally {
      connection.close()
    }
  })

  it('fails when the direct and late addresses all fail', async () => {
    const computer = generateKeyPair()
    const WebSocketImpl = makeWebSocketImpl(computer, {
      failUrls: ['ws://direct', 'ws://late'],
      onWelcome: (link) => link.send(WELCOME)
    })
    await expect(connectMobile({
      urls: ['ws://direct'],
      lateUrls: Promise.resolve(['ws://late']),
      mode: 'connect',
      staticKey: generateKeyPair(),
      computerKey: computer.publicKey,
      hello,
      WebSocketImpl
    })).rejects.toThrow('cannot reach ws://direct')
  })

  it('rejects when the late addresses fail too', async () => {
    const computer = generateKeyPair()
    const WebSocketImpl = makeWebSocketImpl(computer, {
      failUrls: ['ws://direct'],
      onWelcome: (link) => link.send(WELCOME)
    })
    await expect(connectMobile({
      urls: ['ws://direct'],
      lateUrls: Promise.reject(new Error('tunnel failed')),
      mode: 'connect',
      staticKey: generateKeyPair(),
      computerKey: computer.publicKey,
      hello,
      WebSocketImpl
    })).rejects.toThrow('cannot reach ws://direct')
  })

  it('cleans up when aborted while waiting for a late address', async () => {
    const computer = generateKeyPair()
    const controller = new AbortController()
    const WebSocketImpl = makeWebSocketImpl(computer, {
      failUrls: ['ws://direct'],
      onWelcome: (link) => link.send(WELCOME)
    })
    const pending = connectMobile({
      urls: ['ws://direct'],
      lateUrls: new Promise<string[]>(() => {}),
      mode: 'connect',
      staticKey: generateKeyPair(),
      computerKey: computer.publicKey,
      hello,
      signal: controller.signal,
      WebSocketImpl
    })
    controller.abort()
    await expect(pending).rejects.toThrow('connection cancelled')
  })
})
