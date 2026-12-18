import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { PROTOCOL_VERSION, connectRpc, coreUrl, isRpcMethod, rpcSchemas } from '@antumi/protocol'
import { until } from './fake-connection'
import { Rejection } from './rejection'
import { startRpcServer, type Connection, type RpcHandlers, type RpcServer } from './rpc-server'

function stubHandlers(implemented: Partial<RpcHandlers>): RpcHandlers {
  const missing = () => { throw new Rejection('not-in-test') }
  // Tests only: every other method refuses.
  return Object.fromEntries(
    Object.keys(rpcSchemas).filter(isRpcMethod).map((method) => [method, implemented[method] ?? missing])
  ) as RpcHandlers
}

describe('startRpcServer close listeners', () => {
  let server: RpcServer
  let url: string
  let onHello: ((connection: Connection) => void) | null

  beforeEach(async () => {
    onHello = null
    server = await startRpcServer({
      port: 0,
      token: 'test-token',
      handlers: stubHandlers({
        'system.hello': (_params, connection) => {
          onHello?.(connection)
          return { protocolVersion: PROTOCOL_VERSION, serverVersion: 'test', features: [] }
        },
        'conversations.list': () => []
      })
    })
    url = coreUrl({ port: server.port, token: 'test-token' })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await server.close()
  })

  it('runs remaining close listeners and stays up when one throws', async () => {
    const ran: string[] = []
    const uncaught: unknown[] = []
    const onUncaught = (error: unknown) => { uncaught.push(error) }
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    process.on('uncaughtException', onUncaught)

    try {
      onHello = (connection) => {
        connection.onClose(() => { ran.push('first') })
        connection.onClose(() => { throw new Error('boom') })
        connection.onClose(() => { ran.push('third') })
      }
      const client = await connectRpc(url)
      client.close()
      await client.closed

      await until(() => (ran.includes('third') && server.connections.size === 0 ? true : undefined))
      expect(ran).toEqual(['first', 'third'])
      expect(errorSpy).toHaveBeenCalledTimes(1)
      expect(uncaught).toEqual([])

      onHello = null
      const next = await connectRpc(url)
      try {
        expect(await next.call('conversations.list', {})).toEqual([])
      } finally {
        next.close()
        await next.closed
      }
    } finally {
      process.off('uncaughtException', onUncaught)
    }
  })

  it('skips a close listener after its unsubscribe function runs', async () => {
    const ran: string[] = []
    onHello = (connection) => {
      const release = connection.onClose(() => { ran.push('removed') })
      connection.onClose(() => { ran.push('kept') })
      release()
    }
    const client = await connectRpc(url)
    client.close()
    await client.closed

    await until(() => (ran.includes('kept') && server.connections.size === 0 ? true : undefined))
    expect(ran).toEqual(['kept'])
  })
})

describe('startRpcServer oversized frames', () => {
  let server: RpcServer
  let url: string

  beforeEach(async () => {
    server = await startRpcServer({
      port: 0,
      token: 'test-token',
      maxPayload: 1024,
      handlers: stubHandlers({
        'system.hello': () => ({ protocolVersion: PROTOCOL_VERSION, serverVersion: 'test', features: [] }),
        'conversations.list': () => []
      })
    })
    url = coreUrl({ port: server.port, token: 'test-token' })
  })

  afterEach(async () => {
    await server.close()
  })

  it('keeps serving after a frame larger than the ceiling', async () => {
    const uncaught: unknown[] = []
    const onUncaught = (error: unknown) => { uncaught.push(error) }
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    process.on('uncaughtException', onUncaught)

    try {
      // A client that ignores the ceiling: ws answers the oversized frame with an error event,
      // which without a listener would take core down with the connection.
      const client = new WebSocket(url)
      await new Promise<void>((resolve, reject) => {
        client.on('open', () => resolve())
        client.on('error', reject)
      })
      client.send('x'.repeat(2048))
      await until(() => (server.connections.size === 0 ? true : undefined))
      expect(uncaught).toEqual([])
      expect(errorSpy).toHaveBeenCalled()

      const next = await connectRpc(url)
      try {
        expect(await next.call('conversations.list', {})).toEqual([])
      } finally {
        next.close()
        await next.closed
      }
    } finally {
      process.off('uncaughtException', onUncaught)
      errorSpy.mockRestore()
    }
  })
})
describe('startRpcServer refusals', () => {
  it('sends what a refusal says beyond its reason, for the client to read', async () => {
    const server = await startRpcServer({
      port: 0,
      token: 'test-token',
      handlers: stubHandlers({
        'system.hello': () => ({ protocolVersion: PROTOCOL_VERSION, serverVersion: 'test', features: [] }),
        'plugins.update': () => { throw new Rejection('plugin-access-widened', 'needs more', undefined, { version: '1.1.0' }) }
      })
    })
    const client = await connectRpc(coreUrl({ port: server.port, token: 'test-token' }))
    try {
      await expect(client.call('plugins.update', { id: 'demo.source' })).rejects.toMatchObject({ reason: 'plugin-access-widened', payload: { version: '1.1.0' } })
      await expect(client.call('plugins.list', {})).rejects.toMatchObject({ reason: 'not-in-test', payload: undefined })
    } finally {
      client.close()
      await server.close()
    }
  })
})
