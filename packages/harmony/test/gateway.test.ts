import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { base64Url, decodePairingCode as protocolDecode } from '@antumi/protocol'
import { connectMobile, computerUrls, MobileConnectError, type MobileConnection } from '../entry/src/main/ets/link/connector'
import { keyPairFromPrivate, type NoiseKeyPair } from '../entry/src/main/ets/link/noise'
import { decodePairingCode } from '../entry/src/main/ets/link/pairing'
import { RpcClient, RpcError } from '../entry/src/main/ets/link/rpc'
import type { MobileService } from '../../core/src/mobile-service'
import type { RpcHandlers, RpcServer } from '../../core/src/rpc-server'
import { until } from '../../core/src/fake-connection'
import { HELLO, nodeSocket, random, startComputer, type TestComputer } from './fixture'

// The HarmonyOS app's link code (packages/harmony, written for the ArkTS compiler) against the real
// gateway and core, as core's mobile-link.test.ts does for protocol's connector.
const BIG = Array.from({ length: 300 }, (_, index) => `/projects/${index}/${'x'.repeat(1000)}`)

function handlers(calls: string[]): Partial<RpcHandlers> {
  return {
    'conversations.list': () => [],
    'projects.recent': () => BIG,
    'conversations.interrupt': ({ id }) => {
      calls.push(`interrupt ${id}`)
      return { ok: true }
    }
  }
}

describe('the HarmonyOS app\'s link against the real gateway', () => {
  let computer: TestComputer
  let mobile: MobileService
  let server: RpcServer
  let port = 0
  let calls: string[]
  const open: MobileConnection[] = []

  beforeEach(async () => {
    calls = []
    computer = await startComputer(handlers(calls))
    mobile = computer.mobile
    server = computer.server
    port = computer.port()
  })

  afterEach(async () => {
    open.splice(0).forEach((connection) => connection.close())
    await computer.close()
  })

  async function pair(phone: NoiseKeyPair, access: 'view' | 'operate' | null = 'view') {
    const pairing = await mobile.beginPairing()
    // The phone reads the QR code with its own decoder; protocol's reads it the same.
    const code = decodePairingCode(pairing.uri)!
    expect(code).toEqual({ ...protocolDecode(pairing.uri)!, bridges: protocolDecode(pairing.uri)!.bridges ?? [] })
    let shown = ''
    const connecting = connectMobile({
      urls: [`ws://127.0.0.1:${port}/`], mode: 'pair', staticKey: phone, computerKey: base64Url.decode(code.key),
      pairingId: code.pairing, psk: base64Url.decode(code.psk), hello: HELLO, random, socket: nodeSocket,
      onPairingCode: (value) => (shown = value)
    })
    const request = await until(() => mobile.status().pairing?.request ?? undefined)
    // The code both screens show is the same.
    expect(request).toMatchObject({ name: 'HarmonyOS phone', platform: 'other', code: shown })
    mobile.confirmPairing(pairing.id, access)
    const connection = await connecting
    open.push(connection)
    return { connection, computerKey: base64Url.decode(code.key) }
  }

  it('pairs after the user confirms on the computer, and calls core over the link', async () => {
    const { connection } = await pair(keyPairFromPrivate(random(32)))
    expect(connection.welcome).toMatchObject({ access: 'view', computer: 'Studio', serverVersion: 'test' })
    expect(mobile.status().devices).toMatchObject([{ name: 'HarmonyOS phone', platform: 'other', access: 'view', online: true }])
    const rpc = new RpcClient(connection)
    expect(await rpc.call('conversations.list', {})).toEqual([])
    // A frame far over one Noise message comes back in chunks and whole.
    expect(await rpc.call('projects.recent', {})).toEqual(BIG)
  })

  it('is held to its access by core, and gets notifications', async () => {
    const phone = keyPairFromPrivate(random(32))
    const { connection, computerKey } = await pair(phone)
    const rpc = new RpcClient(connection)
    await expect(rpc.call('conversations.interrupt', { id: '00000000-0000-4000-8000-000000000000' })).rejects.toMatchObject({ reason: 'mobile-not-allowed' })
    await expect(rpc.call('files.read', { roots: ['/'], path: '/etc/hosts' })).rejects.toBeInstanceOf(RpcError)
    expect(calls).toEqual([])
    const seen: string[] = []
    rpc.on('conversations.deleted', (params) => seen.push(JSON.stringify(params)))
    server.broadcast('conversations.deleted', { id: '11111111-1111-4111-8111-111111111111' })
    await until(() => (seen.length > 0 ? true : undefined))
    expect(seen).toEqual(['{"id":"11111111-1111-4111-8111-111111111111"}'])
    mobile.setAccess(connection.welcome.deviceId, 'operate')
    expect(await connection.closed).toBe('replaced')
    const again = await connectMobile({ urls: computerUrls(['127.0.0.1'], port, []), mode: 'connect', staticKey: phone, computerKey, hello: HELLO, random, socket: nodeSocket })
    open.push(again)
    expect(again.welcome.access).toBe('operate')
    expect(await new RpcClient(again).call('conversations.interrupt', { id: '00000000-0000-4000-8000-000000000000' })).toEqual({ ok: true })
  })

  it('reconnects as the paired phone, and refuses an unknown phone or a computer with another key', async () => {
    const phone = keyPairFromPrivate(random(32))
    const { connection, computerKey } = await pair(phone)
    connection.close()
    const urls = computerUrls(['127.0.0.1'], port, [])
    const again = await connectMobile({ urls, mode: 'connect', staticKey: phone, computerKey, hello: HELLO, random, socket: nodeSocket })
    open.push(again)
    expect(again.welcome.deviceId).toBe(connection.welcome.deviceId)
    await expect(connectMobile({ urls, mode: 'connect', staticKey: keyPairFromPrivate(random(32)), computerKey, hello: HELLO, random, socket: nodeSocket }))
      .rejects.toMatchObject({ reason: 'rejected' })
    await expect(connectMobile({ urls, mode: 'connect', staticKey: phone, computerKey: keyPairFromPrivate(random(32)).publicKey, hello: HELLO, random, socket: nodeSocket }))
      .rejects.toMatchObject({ reason: 'wrong-computer' })
  })

  it('fails a pairing with the wrong secret, is told when refused, and closes when revoked', async () => {
    const pairing = await mobile.beginPairing()
    const code = decodePairingCode(pairing.uri)!
    await expect(connectMobile({
      urls: [`ws://127.0.0.1:${port}/`], mode: 'pair', staticKey: keyPairFromPrivate(random(32)), computerKey: base64Url.decode(code.key),
      pairingId: code.pairing, psk: random(32), hello: HELLO, random, socket: nodeSocket
    })).rejects.toBeInstanceOf(MobileConnectError)
    await expect(pair(keyPairFromPrivate(random(32)), null)).rejects.toMatchObject({ reason: 'rejected' })
    const { connection } = await pair(keyPairFromPrivate(random(32)))
    mobile.revoke(connection.welcome.deviceId)
    expect(await connection.closed).toBe('revoked')
  })
})
