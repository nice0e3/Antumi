import { connect } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { browserHostUrl } from '@antumi/protocol/node'
import { startHostServer, type HostHandlers, type HostServer } from './host-server'

const unused = (): never => {
  throw new Error('unused in test')
}

const handlers: HostHandlers = {
  'plugin.session': unused,
  status: unused,
  'tabs.list': unused,
  'tabs.open': unused,
  'tabs.close': unused,
  'tabs.closeAll': unused,
  'tabs.share': unused,
  capture: unused,
  'capture.cancel': unused,
  devtools: unused,
  navigate: unused,
  viewport: unused,
  snapshot: unused,
  screenshot: unused,
  click: unused,
  type: unused,
  press: unused,
  hover: unused,
  scroll: unused,
  select: unused,
  wait: unused,
  console: unused,
  upload: unused,
  'downloads.list': unused,
  'downloads.action': unused,
  'host.resolve': unused,
  shutdown: unused
}

describe('startHostServer', () => {
  let server: HostServer | null = null

  afterEach(async () => {
    if (server) {
      await server.close()
      server = null
    }
  })

  it('refuses a malformed upgrade URL without crashing and keeps accepting valid clients', async () => {
    const host = await startHostServer(handlers)
    server = host
    const statusLine = await new Promise<string>((resolve, reject) => {
      let response = ''
      const socket = connect(host.port, '127.0.0.1', () => {
        socket.write('GET //: HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n')
      })
      socket.on('data', (chunk) => { response += chunk.toString() })
      socket.on('close', () => resolve(response.split('\r\n')[0] ?? ''))
      socket.on('error', (error) => {
        if (response) resolve(response.split('\r\n')[0] ?? '')
        else reject(error)
      })
    })
    expect(statusLine).toMatch(/^HTTP\/1\.1 401\b/)

    const client = new WebSocket(browserHostUrl(host))
    await new Promise<void>((resolve, reject) => {
      client.once('open', () => resolve())
      client.once('error', reject)
    })
    client.close()
  })
})
