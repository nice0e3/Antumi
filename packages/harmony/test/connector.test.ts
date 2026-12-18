import { describe, expect, it, vi } from 'vitest'
import { MobileOpening as ProtocolOpening } from '@antumi/protocol'
import { ConnectCancel, connectMobile, type MobileConnection } from '../entry/src/main/ets/link/connector'
import { CHUNK_BYTES, MobileLink } from '../entry/src/main/ets/link/link'
import { keyPairFromPrivate, NoiseHandshake, type NoiseKeyPair } from '../entry/src/main/ets/link/noise'
import { mobilePrologue } from '../entry/src/main/ets/link/pairing'
import { RpcClient } from '../entry/src/main/ets/link/rpc'
import type { Socket, SocketFactory } from '../entry/src/main/ets/link/socket'
import { HELLO, random } from './fixture'

interface FakeServerControls {
  captureChunks: () => () => Uint8Array[]
  pushRaw: (data: Uint8Array | string) => void
  close: () => void
}

interface FakeServerHooks {
  onWelcome: (link: MobileLink, controls: FakeServerControls) => void
  onFrame?: (frame: string, link: MobileLink) => void
}

function makeSocketFactory(computerKey: NoiseKeyPair, hooks: FakeServerHooks): SocketFactory {
  return (_url, handlers) => {
    let closed = false
    let step: 'opening' | 'msg1' | 'msg3' | 'open' = 'opening'
    let handshake: NoiseHandshake | null = null
    let serverLink: MobileLink | null = null
    let captured: Uint8Array[] | null = null

    const close = (): void => {
      if (closed) return
      closed = true
      handlers.onClose()
    }
    const pushRaw = (data: Uint8Array | string): void => {
      if (closed) return
      handlers.onMessage(data)
    }
    queueMicrotask(() => {
      if (!closed) handlers.onOpen()
    })

    const socket: Socket = {
      sendText: (text: string): void => {
        if (closed || step !== 'opening') return
        const opening = ProtocolOpening.parse(JSON.parse(text))
        handshake = new NoiseHandshake({
          pattern: 'XX',
          initiator: false,
          prologue: mobilePrologue(opening),
          staticKey: computerKey,
          random
        })
        step = 'msg1'
      },
      sendBinary: (data: Uint8Array): void => {
        if (closed) return
        if (step === 'msg1') {
          handshake!.readMessage(data)
          step = 'msg3'
          const reply = handshake!.writeMessage()
          queueMicrotask(() => pushRaw(reply))
          return
        }
        if (step === 'msg3') {
          handshake!.readMessage(data)
          const link = new MobileLink(
            {
              send: (chunk: Uint8Array): void => {
                if (captured !== null) captured.push(chunk)
                else pushRaw(chunk)
              },
              close
            },
            handshake!.split()
          )
          serverLink = link
          step = 'open'
          const controls: FakeServerControls = {
            captureChunks: () => {
              const bucket: Uint8Array[] = []
              captured = bucket
              return () => {
                captured = null
                return bucket
              }
            },
            pushRaw,
            close
          }
          queueMicrotask(() => hooks.onWelcome(link, controls))
          return
        }
        const frame = serverLink!.receive(data)
        if (frame !== null) hooks.onFrame?.(frame, serverLink!)
      },
      close
    }
    return socket
  }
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

describe('HarmonyOS connectMobile buffered frames after welcome', () => {
  it('delivers buffered and live notifications in order once listeners are ready', async () => {
    const firstId = '00000000-0000-4000-8000-000000000001'
    const secondId = '00000000-0000-4000-8000-000000000002'
    const thirdId = '00000000-0000-4000-8000-000000000003'
    const pending: { send: () => void } = { send: () => {} }
    const computer = keyPairFromPrivate(random(32))
    const phone = keyPairFromPrivate(random(32))
    const socket = makeSocketFactory(computer, {
      onWelcome: (link) => {
        link.send(WELCOME)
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
      hello: HELLO,
      random,
      socket
    })
    try {
      const rpc = new RpcClient(connection)
      const received: string[] = []
      rpc.on('conversations.deleted', (params) => {
        if (params && typeof params === 'object' && 'id' in params && typeof params.id === 'string') received.push(params.id)
      })
      pending.send()
      expect(received).toEqual([])
      connection.startReceiving()
      connection.startReceiving()
      expect(await rpc.call('conversations.list', {})).toEqual([])
      expect(received).toEqual([firstId, secondId, thirdId])
    } finally {
      connection.close()
    }
  })

  it('preserves a closing reason delivered in the same burst as welcome even if the socket closes at once', async () => {
    const computer = keyPairFromPrivate(random(32))
    const phone = keyPairFromPrivate(random(32))
    const socket = makeSocketFactory(computer, {
      onWelcome: (link, controls) => {
        link.send(WELCOME)
        link.send(JSON.stringify({ mobile: { type: 'closing', reason: 'revoked' } }))
        controls.close()
      }
    })

    const connection = await connectMobile({
      urls: ['ws://127.0.0.1:1/'],
      mode: 'connect',
      staticKey: phone,
      computerKey: computer.publicKey,
      hello: HELLO,
      random,
      socket
    })
    const rpc = new RpcClient(connection)
    await expect(rpc.call('conversations.list', {})).rejects.toThrow('connection closed')
    expect(await connection.closed).toBe('revoked')
  })

  it.each([0, 20_000])('reassembles a frame begun alongside welcome with %i ms between chunks', async (gap) => {
    const computer = keyPairFromPrivate(random(32))
    const phone = keyPairFromPrivate(random(32))
    const payload = 'a'.repeat(CHUNK_BYTES * 2 + 256)
    const pending: { send: (() => void) | null } = { send: null }
    const clock = vi.spyOn(Date, 'now').mockReturnValue(0)
    let connection: MobileConnection | undefined

    const socket = makeSocketFactory(computer, {
      onWelcome: (link, controls) => {
        link.send(WELCOME)
        const stop = controls.captureChunks()
        link.send(JSON.stringify({ jsonrpc: '2.0', method: 'conversations.deleted', params: { id: payload } }))
        const chunks = stop()
        expect(chunks).toHaveLength(3)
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
        hello: HELLO,
        random,
        socket
      })
      const rpc = new RpcClient(connection)
      const received: string[] = []
      rpc.on('conversations.deleted', (params) => {
        if (params && typeof params === 'object' && 'id' in params && typeof params.id === 'string') received.push(params.id)
      })
      expect(pending.send).not.toBeNull()
      connection.startReceiving()
      pending.send?.()
      expect(received).toHaveLength(1)
      expect(received[0]).toBe(payload)
    } finally {
      connection?.close()
      clock.mockRestore()
    }
  })

  it('closes cleanly and stops draining when a corrupt frame follows welcome', async () => {
    const computer = keyPairFromPrivate(random(32))
    const phone = keyPairFromPrivate(random(32))
    const socket = makeSocketFactory(computer, {
      onWelcome: (link, controls) => {
        link.send(WELCOME)
        controls.pushRaw(new Uint8Array(32).fill(7))
        link.send(JSON.stringify({ mobile: { type: 'closing', reason: 'revoked' } }))
      }
    })

    const connection = await connectMobile({
      urls: ['ws://127.0.0.1:1/'],
      mode: 'connect',
      staticKey: phone,
      computerKey: computer.publicKey,
      hello: HELLO,
      random,
      socket
    })
    const rpc = new RpcClient(connection)
    await expect(rpc.call('conversations.list', {})).rejects.toThrow('connection closed')
    expect(await connection.closed).toBe('lost')
  })

  it('closes cleanly and stops draining when a text frame follows welcome', async () => {
    const computer = keyPairFromPrivate(random(32))
    const phone = keyPairFromPrivate(random(32))
    const socket = makeSocketFactory(computer, {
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
      hello: HELLO,
      random,
      socket
    })
    const rpc = new RpcClient(connection)
    await expect(rpc.call('conversations.list', {})).rejects.toThrow('connection closed')
    expect(await connection.closed).toBe('lost')
  })

  it('rejects cleanly when cancelled as welcome arrives with buffered frames', async () => {
    const computer = keyPairFromPrivate(random(32))
    const phone = keyPairFromPrivate(random(32))
    const cancel = new ConnectCancel()
    const socket = makeSocketFactory(computer, {
      onWelcome: (link) => {
        link.send(WELCOME)
        link.send(JSON.stringify({ mobile: { type: 'closing', reason: 'revoked' } }))
        cancel.cancel()
      }
    })

    await expect(connectMobile({
      urls: ['ws://127.0.0.1:1/'],
      mode: 'connect',
      staticKey: phone,
      computerKey: computer.publicKey,
      hello: HELLO,
      random,
      socket,
      cancel
    })).rejects.toMatchObject({ reason: 'cancelled' })
  })
})
