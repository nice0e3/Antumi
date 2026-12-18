import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import WebSocket from 'ws'
import { PROTOCOL_VERSION, base64Url, coreUrl, rpcSchemas, type MobileAccess, type RpcMethod } from '@antumi/protocol'
import { keyPairFromPrivate as protocolKeyPair } from '@antumi/protocol/mobile'
import type { SocketFactory } from '../entry/src/main/ets/link/socket'
import { Gateway } from '../../core/src/gateway'
import type { GatewayLauncher } from '../../core/src/mobile-service'
import { MobileService } from '../../core/src/mobile-service'
import type { HarmonyPushSender } from '../../core/src/harmony-push'
import { MobileStore } from '../../core/src/mobile-store'
import { Rejection } from '../../core/src/rejection'
import { startRpcServer, type RpcHandlers, type RpcServer } from '../../core/src/rpc-server'
import { TaskStore } from '../../core/src/task-store'
import { until } from '../../core/src/fake-connection'

// A computer for the HarmonyOS app's code to reach: the real RPC server, MobileService and gateway
// in this process, with only the handlers a test gives. What works against it is what the phone
// will speak; only the socket under it differs.

export const random = (length: number): Uint8Array => Uint8Array.from(randomBytes(length))

export const HELLO = { name: 'HarmonyOS phone', platform: 'other', app: 'harmony-test' }

const sockets = new Set<WebSocket>()

// Node's `ws` behind the socket interface the connector speaks to; on the phone it is
// @ohos.net.webSocket behind the same interface.
export const nodeSocket: SocketFactory = (url, handlers) => {
  const socket = new WebSocket(url)
  sockets.add(socket)
  socket.binaryType = 'nodebuffer'
  let closed = false
  const close = () => {
    sockets.delete(socket)
    if (closed) return
    closed = true
    handlers.onClose()
  }
  socket.on('open', () => handlers.onOpen())
  socket.on('message', (data: Buffer, isBinary: boolean) => handlers.onMessage(isBinary ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice() : data.toString('utf8')))
  socket.on('close', close)
  socket.on('error', () => socket.terminate())
  return {
    sendText: (text) => socket.send(text),
    sendBinary: (data) => socket.send(data),
    close: () => {
      if (socket.readyState === WebSocket.CONNECTING) socket.terminate()
      else socket.close()
    }
  }
}

// Every phone socket cut at once, as a network that drops.
export function dropSockets(): void {
  for (const socket of [...sockets]) socket.terminate()
}

function inProcess(onPort: (port: number) => void): GatewayLauncher {
  return (onMessage, onExit) => {
    let gateway: Gateway | null = null
    return {
      send: (message) => {
        if (message.type === 'start') {
          const { config } = message
          gateway = new Gateway({
            port: config.port, host: '127.0.0.1', coreUrl: config.coreUrl, computerName: config.computerName,
            staticKey: protocolKeyPair(base64Url.decode(config.privateKey)),
            onPairing: (pairing) => onMessage({ type: 'paired', ...pairing }),
            onBridge: (state) => onMessage({ type: 'bridge', ...state })
          })
          void gateway.start().then((port) => {
            onPort(port)
            onMessage({ type: 'listening', port })
          })
        } else if (message.type === 'devices') gateway?.setDevices(message.devices)
        else if (message.type === 'hosts') gateway?.setHosts(message.hosts)
        else if (message.type === 'pairing') gateway?.setPairing(message.pairing)
        else if (message.type === 'answer') gateway?.answerPairing(message.pairingId, message.answer)
        else if (message.type === 'bridge') gateway?.setBridge(message.bridge)
        else if (message.type === 'revoke') gateway?.revoke(message.deviceId)
      },
      stop: () => void gateway?.stop().then(onExit)
    }
  }
}

// A port nothing listens on: the pairing code carries the configured port, and the default one
// may be the real Antumi's on this machine.
async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const address = probe.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  await new Promise<void>((resolve) => probe.close(() => resolve()))
  return port
}

export interface TestComputer {
  mobile: MobileService
  store: MobileStore
  server: RpcServer
  port: () => number
  close: () => Promise<void>
}

// harmonyPush: the computer pushes to HarmonyOS phones through it, and says so in its features;
// features: what else it says it does.
export async function startComputer(implemented: Partial<RpcHandlers>, harmonyPush: HarmonyPushSender | null = null, features: string[] = []): Promise<TestComputer> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-harmony-'))
  // The task store migrates the database the mobile store shares.
  const tasks = new TaskStore(path.join(dir, 'antumi.db'))
  const store = new MobileStore(path.join(dir, 'antumi.db'))
  let mobile: MobileService
  let port = 0
  const all: Partial<RpcHandlers> = {
    'system.hello': ({ client }, connection) => {
      if (client?.kind === 'mobile') mobile.authorize(connection, client.deviceId)
      return { protocolVersion: PROTOCOL_VERSION, serverVersion: 'test', features: [...(harmonyPush ? ['mobile', 'mobile-push', 'mobile-push-harmony'] : ['mobile']), ...features] }
    },
    'mobile.setPush': ({ subscription }, connection) => {
      mobile.setPush(connection, subscription)
      return { ok: true }
    },
    ...implemented
  }
  const missing = () => {
    throw new Rejection('not-in-test')
  }
  const handlers = Object.fromEntries((Object.keys(rpcSchemas) as RpcMethod[]).map((method) => [method, all[method] ?? missing])) as RpcHandlers
  const token = 'test-token'
  const server = await startRpcServer({ port: 0, token, handlers })
  mobile = new MobileService(store, {
    dir: path.join(dir, 'mobile'),
    connections: () => server.connections,
    changed: () => {},
    launch: inProcess((value) => (port = value)),
    computerName: 'Studio',
    addresses: async () => ['127.0.0.1'],
    harmonyPush
  })
  await mobile.start(coreUrl({ port: server.port, token }))
  await mobile.setPort(await freePort())
  await mobile.setEnabled(true)
  await until(() => (mobile.status().state === 'running' && port !== 0 ? true : undefined))
  if (port !== mobile.status().port) throw new Error(`the gateway listens on ${port}, the pairing code says ${mobile.status().port}`)
  return {
    mobile,
    store,
    server,
    port: () => port,
    close: async () => {
      dropSockets()
      mobile.stop()
      await server.close()
      await until(() => (server.connections.size === 0 ? true : undefined))
      await new Promise((resolve) => setTimeout(resolve, 20))
      store.close()
      tasks.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

// The user answers the pairing on the computer once the phone has asked; the code it shows.
export async function answerPairing(mobile: MobileService, pairingId: string, access: MobileAccess | null): Promise<string> {
  const request = await until(() => mobile.status().pairing?.request ?? undefined)
  mobile.confirmPairing(pairingId, access)
  return request.code
}
