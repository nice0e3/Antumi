import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGENT_READS, AgentCall, PROTOCOL_VERSION, RpcError, base64Url, coreUrl, decodePairingCode, rpcSchemas, type MobilePairingCode, type MobileStatus, type RpcMethod } from '@antumi/protocol'
import { connectMobile, generateKeyPair, keyPairFromPrivate, MAX_FRAME_BYTES, MobileConnectError, type MobileConnection, type NoiseKeyPair } from '@antumi/protocol/mobile'
import { BridgeAdmission } from './bridge-admission'
import { signPass } from './bridge-pass'
import { base64url, bridgePhoneUrl } from './bridge-protocol'
import { BridgeServer } from './bridge-server'
import { bridgeIdentity, bridgeInvitation } from './fake-bridge-computer'
import { bridgePublicKey } from './mobile-bridge'
import { Gateway, isPrivateAddress } from './gateway'
import type { GatewayLauncher } from './mobile-service'
import { MobileService } from './mobile-service'
import { MobileStore } from './mobile-store'
import { Rejection } from './rejection'
import { startRpcServer, type RpcHandlers, type RpcServer } from './rpc-server'
import { TaskStore } from './task-store'
import { until } from './fake-connection'

// The whole phone link in one process: core's RPC server, the gateway, and a phone using the
// connector the app uses.

const CALL = AgentCall.parse({
  id: '11111111-1111-4111-8111-111111111111', parentId: '22222222-2222-4222-8222-222222222222', conversationId: '33333333-3333-4333-8333-333333333333',
  profile: { id: '44444444-4444-4444-8444-444444444444', name: 'Reviewer', agent: 'codex', archivedAt: null, createdAt: 0, updatedAt: 0 },
  instruction: 'Review', permissionMode: 'readOnly', readOnly: true, state: 'running', result: null, error: null, delivered: false, createdAt: 1, updatedAt: 1
})

const BIG = Array.from({ length: 300 }, (_, index) => `/projects/${index}/${'x'.repeat(1000)}`)

// Answers the waiting mobile.chatDefaults call.
let release = () => {}

function handlers(mobile: () => MobileService, calls: string[]): RpcHandlers {
  const implemented: Partial<RpcHandlers> = {
    'system.hello': ({ client, reads }, connection) => {
      connection.reads = new Set(reads)
      if (client?.kind === 'mobile') mobile().authorize(connection, client.deviceId)
      return { protocolVersion: PROTOCOL_VERSION, serverVersion: 'test', features: ['mobile'] }
    },
    'conversations.list': () => [],
    'agentCalls.list': () => [CALL],
    'projects.recent': () => BIG,
    'conversations.messages': ({ id }) => [{
      sequence: 1, conversationId: id, stageId: '00000000-0000-4000-8000-000000000001',
      role: 'assistant', agent: 'codex', createdAt: 0, eventKey: 'reply',
      text: '你'.repeat(Math.ceil(MAX_FRAME_BYTES / 3)), complete: true
    }],
    'conversations.interrupt': ({ id }) => {
      calls.push(`interrupt ${id}`)
      return { ok: true }
    },
    'conversations.delete': ({ id }) => {
      calls.push(`delete ${id}`)
      return { ok: true }
    },
    'conversations.setArchived': ({ id, archived }) => {
      calls.push(`archive ${id}`)
      return {
        id, title: '', titleLocked: false, agent: 'codex', workspacePath: '/project', projectPaths: [],
        managedWorkspace: false, sessionId: null, createdAt: 0, updatedAt: 0, archivedAt: archived ? 1 : null
      }
    },
    'mobile.revoke': ({ deviceId }, connection) => mobile().revoke(deviceId, connection),
    // Answers when a test lets it, so a call can be left waiting.
    'mobile.chatDefaults': () => new Promise((resolve) => { release = () => resolve({ defaultPermissionMode: null }) }),
    'files.read': () => {
      calls.push('files.read')
      throw new Rejection('unexpected')
    }
  }
  const missing = () => {
    throw new Rejection('not-in-test')
  }
  // Tests only: every other method refuses.
  return Object.fromEntries((Object.keys(rpcSchemas) as RpcMethod[]).map((method) => [method, implemented[method] ?? missing])) as RpcHandlers
}

// The gateway in this process, on a free loopback port.
function inProcess(onPort: (port: number) => void): GatewayLauncher {
  return (onMessage, onExit) => {
    let gateway: Gateway | null = null
    return {
      send: (message) => {
        if (message.type === 'start') {
          const { config } = message
          gateway = new Gateway({
            port: 0, host: '127.0.0.1', coreUrl: config.coreUrl, computerName: config.computerName,
            staticKey: keyPairFromPrivate(base64Url.decode(config.privateKey)),
            onPairing: (pairing) => onMessage({ type: 'paired', ...pairing }),
            onBridge: (state) => onMessage({ type: 'bridge', ...state }),
            onGrant: (grant) => onMessage({ type: 'bridgeGrant', grant }),
            onNodes: (nodes) => onMessage({ type: 'bridgeNodes', nodes })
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
        else if (message.type === 'bridgeArm') gateway?.armBridge(message.session, message.round, message.letters)
        else if (message.type === 'bridgeGrant') gateway?.setGrant(message.grant)
        else if (message.type === 'bridgeNodes') gateway?.setNodesEnabled(message.enabled)
        else gateway?.revoke(message.deviceId)
      },
      stop: () => void gateway?.stop().then(onExit)
    }
  }
}

// bridge.json as it stands, or undefined while it is being rewritten.
function stored(file: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

describe('the phone link', () => {
  let dir: string
  let tasks: TaskStore
  let store: MobileStore
  let server: RpcServer
  let mobile: MobileService
  let port = 0
  let statuses: MobileStatus[]
  let calls: string[]
  const open: MobileConnection[] = []

  beforeEach(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-mobile-'))
    tasks = new TaskStore(path.join(dir, 'antumi.db'))
    store = new MobileStore(path.join(dir, 'antumi.db'))
    statuses = []
    calls = []
    const token = 'test-token'
    server = await startRpcServer({ port: 0, token, handlers: handlers(() => mobile, calls) })
    mobile = new MobileService(store, {
      dir: path.join(dir, 'mobile'),
      connections: () => server.connections,
      changed: (status) => statuses.push(status),
      launch: inProcess((value) => (port = value)),
      computerName: 'Studio',
      addresses: async () => ['127.0.0.1']
    })
    await mobile.start(coreUrl({ port: server.port, token }))
    await mobile.setEnabled(true)
    await until(() => (mobile.status().state === 'running' ? true : undefined))
  })

  afterEach(async () => {
    open.splice(0).forEach((connection) => connection.close())
    mobile.stop()
    await server.close()
    // Each connection records when its phone was last seen as it closes.
    await until(() => (server.connections.size === 0 ? true : undefined))
    await new Promise((resolve) => setTimeout(resolve, 20))
    store.close()
    tasks.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const url = () => [`ws://127.0.0.1:${port}/`]

  async function pair(phone: NoiseKeyPair, access: 'view' | 'operate' | null = 'view', urlsOf: (code: MobilePairingCode) => string[] = url) {
    const pairing = await mobile.beginPairing()
    const code = decodePairingCode(pairing.uri)!
    let shown = ''
    const connecting = connectMobile({
      urls: urlsOf(code), mode: 'pair', staticKey: phone, computerKey: base64Url.decode(code.key),
      pairing: { id: code.pairing, psk: base64Url.decode(code.psk) }, hello: { name: 'Pixel', platform: 'android', app: 'test' },
      onPairingCode: (value) => (shown = value)
    })
    const request = await until(() => mobile.status().pairing?.request ?? undefined)
    // The code both screens show is the same.
    expect(request).toMatchObject({ name: 'Pixel', platform: 'android', code: shown })
    mobile.confirmPairing(pairing.id, access)
    const connection = await connecting
    open.push(connection)
    return { connection, computerKey: base64Url.decode(code.key) }
  }

  it('pairs a phone after the user confirms, keeping the computer key private on disk', async () => {
    const { connection } = await pair(generateKeyPair())
    expect(connection.welcome).toMatchObject({ type: 'welcome', access: 'view', computer: 'Studio', serverVersion: 'test' })
    expect(mobile.status().devices).toMatchObject([{ name: 'Pixel', platform: 'android', access: 'view', online: true }])
    expect(mobile.status().pairing).toBeNull()
    if (process.platform !== 'win32') expect(statSync(path.join(dir, 'mobile', 'key.json')).mode & 0o777).toBe(0o600)
  })

  it('forwards the phone’s own agent capabilities on each connection', async () => {
    const phone = generateKeyPair()
    const { connection, computerKey } = await pair(phone)
    expect([...server.connections][0]?.reads?.has('agent-openclaw')).toBe(false)
    connection.close()
    await until(() => server.connections.size === 0 ? true : undefined)
    const next = await connectMobile({ urls: url(), mode: 'connect', staticKey: phone, computerKey,
      hello: { name: 'Pixel', platform: 'android', app: 'test', reads: AGENT_READS } })
    open.push(next)
    expect([...server.connections][0]?.reads?.has('agent-openclaw')).toBe(true)
  })

  it('holds a phone to its access, before any handler runs, and sends it only its notifications', async () => {
    const phone = generateKeyPair()
    const { connection, computerKey } = await pair(phone)
    expect(await connection.call('conversations.list', {})).toEqual([])
    await expect(connection.call('conversations.interrupt', { id: '00000000-0000-4000-8000-000000000000' })).rejects.toMatchObject({ reason: 'mobile-not-allowed' })
    await expect(connection.call('conversations.delete', { id: '00000000-0000-4000-8000-000000000000' })).rejects.toMatchObject({ reason: 'mobile-not-allowed' })
    await expect(connection.call('conversations.setArchived', { id: '00000000-0000-4000-8000-000000000000', archived: true })).rejects.toMatchObject({ reason: 'mobile-not-allowed' })
    await expect(connection.call('files.read', { roots: ['/'], path: '/etc/hosts' })).rejects.toBeInstanceOf(RpcError)
    expect(calls).toEqual([])

    const seen: string[] = []
    connection.on('conversations.deleted', ({ id }) => seen.push(`deleted ${id}`))
    connection.on('git.changed', () => seen.push('git'))
    connection.on('tasks.reviewReady', ({ id, taskId }) => seen.push(`review ${id} ${taskId}`))
    server.broadcast('git.changed', {})
    server.broadcast('conversations.deleted', { id: '11111111-1111-4111-8111-111111111111' })
    const delivery = { id: '21d98f36-e912-44ca-b990-bbac0f48895b', taskId: '7504e048-33ca-4672-8c77-75ad298eec6c' }
    server.broadcast('tasks.reviewReady', delivery)
    await until(() => (seen.length >= 2 ? true : undefined))
    expect(seen).toEqual(['deleted 11111111-1111-4111-8111-111111111111', `review ${delivery.id} ${delivery.taskId}`])
    await expect(connection.call('tasks.move', { id: delivery.taskId, status: 'done' })).rejects.toMatchObject({ reason: 'mobile-not-allowed' })

    mobile.setAccess(connection.welcome.deviceId, 'operate')
    expect(await connection.closed).toBe('replaced')
    const operate = await connectMobile({ urls: url(), mode: 'connect', staticKey: phone, computerKey, hello: { name: 'Pixel', platform: 'android', app: 'test' } })
    open.push(operate)
    expect(operate.welcome.access).toBe('operate')
    await expect(operate.call('config.export', {})).rejects.toMatchObject({ reason: 'mobile-not-allowed' })
    await expect(operate.call('config.previewImport', { content: '{}' })).rejects.toMatchObject({ reason: 'mobile-not-allowed' })
    await expect(operate.call('config.import', { token: 'test' })).rejects.toMatchObject({ reason: 'mobile-not-allowed' })
    expect(await operate.call('conversations.interrupt', { id: '00000000-0000-4000-8000-000000000000' })).toEqual({ ok: true })
    expect(calls).toEqual(['interrupt 00000000-0000-4000-8000-000000000000'])
    expect(await operate.call('conversations.setArchived', { id: '00000000-0000-4000-8000-000000000000', archived: true })).toMatchObject({ archivedAt: 1 })
    expect(await operate.call('conversations.delete', { id: '00000000-0000-4000-8000-000000000000' })).toEqual({ ok: true })
    expect(calls.slice(1)).toEqual(['archive 00000000-0000-4000-8000-000000000000', 'delete 00000000-0000-4000-8000-000000000000'])
    mobile.setAccess(operate.welcome.deviceId, 'view')
    expect(await operate.closed).toBe('replaced')
    const view = await connectMobile({ urls: url(), mode: 'connect', staticKey: phone, computerKey, hello: { name: 'Pixel', platform: 'android', app: 'test' } })
    open.push(view)
    expect(view.welcome.access).toBe('view')
    await expect(view.call('conversations.delete', { id: '00000000-0000-4000-8000-000000000000' })).rejects.toMatchObject({ reason: 'mobile-not-allowed' })
    expect(calls).toHaveLength(3)
  })

  it('carries delegation progress through the encrypted gateway to a view-only phone', async () => {
    const { connection } = await pair(generateKeyPair())
    expect(await connection.call('agentCalls.list', { id: CALL.parentId })).toEqual([CALL])
    const changes: string[] = []
    connection.on('agentCalls.changed', ({ call }) => changes.push(call.state))
    server.broadcast('agentCalls.changed', { call: { ...CALL, state: 'completed', result: 'Reviewed' } })
    await until(() => changes.length ? true : undefined)
    expect(changes).toEqual(['completed'])
    await expect(connection.call('agentCalls.cancel', { id: CALL.parentId, callId: CALL.id })).rejects.toMatchObject({ reason: 'mobile-not-allowed' })
  })

  it('does not wait out an address that never answers before trying the next', async () => {
    // Accepts the connection and never answers it, like a home address tried from outside.
    const silent = createServer(() => {})
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))
    const address = silent.address()
    const silentPort = typeof address === 'object' && address ? address.port : 0
    try {
      const phone = generateKeyPair()
      const { connection, computerKey } = await pair(phone)
      connection.close()
      const startedAt = Date.now()
      const again = await connectMobile({ urls: [`ws://127.0.0.1:${silentPort}/`, ...url()], mode: 'connect', staticKey: phone, computerKey, hello: { name: 'Pixel', platform: 'android', app: 'test' } })
      open.push(again)
      expect(again.url).toBe(url()[0])
      expect(Date.now() - startedAt).toBeLessThan(2_000)
      await expect(connectMobile({ urls: [`ws://127.0.0.1:${silentPort}/`], mode: 'connect', staticKey: phone, computerKey, hello: { name: 'Pixel', platform: 'android', app: 'test' }, connectTimeoutMs: 300 }))
        .rejects.toMatchObject({ reason: 'unreachable' })
    } finally {
      silent.close()
    }
  })

  it('pairs and serves a phone through a bridge alone, and tells it where the bridge is', async () => {
    const bridge = new BridgeServer({ port: 0, host: '127.0.0.1' })
    const bridgePort = await bridge.start()
    try {
      await mobile.setBridge(`127.0.0.1:${bridgePort}`)
      await until(() => (mobile.status().bridge?.state === 'connected' ? true : undefined))
      const { connection } = await pair(generateKeyPair(), 'operate', (code) => code.bridges ?? [])
      expect(connection.url).toContain(`ws://127.0.0.1:${bridgePort}/v1/phone/`)
      expect(connection.welcome.bridges).toEqual([connection.url])
      expect(await connection.call('conversations.interrupt', { id: '00000000-0000-4000-8000-000000000000' })).toEqual({ ok: true })
      expect(await connection.call('projects.recent', {})).toEqual(BIG)
    } finally {
      await bridge.stop()
    }
  })

  it('spends an invitation the first time the bridge lets this computer in, and serves a phone through it', async () => {
    const issuer = bridgeIdentity()
    const admission = new BridgeAdmission({ config: { mode: 'token', issuers: [{ key: issuer.key, invites: true }] } })
    const bridge = new BridgeServer({ port: 0, host: '127.0.0.1', admission })
    const bridgePort = await bridge.start()
    try {
      const token = bridgeInvitation(issuer, 'Studio')
      await mobile.setBridge(`127.0.0.1:${bridgePort}`, { token })
      await until(() => (mobile.status().bridge?.state === 'connected' ? true : undefined))
      expect(mobile.status().bridge).toMatchObject({ address: `127.0.0.1:${bridgePort}`, label: 'Studio' })
      const file = path.join(dir, 'mobile', 'bridge.json')
      await until(() => (stored(file) && stored(file)?.token === undefined ? true : undefined))
      const { connection } = await pair(generateKeyPair(), 'operate', (code) => code.bridges ?? [])
      expect(connection.url).toContain(`ws://127.0.0.1:${bridgePort}/v1/phone/`)
      expect(await connection.call('conversations.interrupt', { id: '00000000-0000-4000-8000-000000000000' })).toEqual({ ok: true })
    } finally {
      await bridge.stop()
    }
  })

  it('joins a code-mode bridge with its code, keeps the code only until then, and stops on a wrong one', async () => {
    const admission = new BridgeAdmission({ config: { mode: 'token' } })
    const code = admission.generateCode()
    admission.setMode('code')
    const bridge = new BridgeServer({ port: 0, host: '127.0.0.1', admission })
    const address = `127.0.0.1:${await bridge.start()}`
    const file = path.join(dir, 'mobile', 'bridge.json')
    try {
      await mobile.setBridge(address, { code: 'w'.repeat(43) })
      await until(() => (mobile.status().bridge?.state === 'failed' ? true : undefined))
      expect(mobile.status().bridge?.error).toBe('code-invalid')
      // Kept: the user may yet be told the right one.
      expect(await until(() => stored(file))).toMatchObject({ code: 'w'.repeat(43) })
      await mobile.setBridge(address, { code })
      await until(() => (mobile.status().bridge?.state === 'connected' ? true : undefined))
      await until(() => (stored(file) && stored(file)?.code === undefined ? true : undefined))
      expect(JSON.stringify(stored(file))).not.toContain(code)
      expect([...admission.records.values()]).toMatchObject([{ source: 'code' }])
      const { connection } = await pair(generateKeyPair(), 'operate', (pairing) => pairing.bridges ?? [])
      expect(await connection.call('conversations.interrupt', { id: '00000000-0000-4000-8000-000000000000' })).toEqual({ ok: true })
    } finally {
      await bridge.stop()
    }
  })

  it('serves a phone through a node its bridge grants, while the bridge itself is down', async () => {
    const issuer = bridgeIdentity()
    const home = new BridgeServer({ port: 0, host: '127.0.0.1' })
    const node = new BridgeServer({ port: 0, host: '127.0.0.1', admission: new BridgeAdmission({ config: { mode: 'token', issuers: [{ key: issuer.key }] } }) })
    const homeAddress = `127.0.0.1:${await home.start()}`
    const nodeAddress = `127.0.0.1:${await node.start()}`
    try {
      await mobile.setBridge(homeAddress)
      await until(() => (mobile.status().bridge?.state === 'connected' ? true : undefined))
      const file = path.join(dir, 'mobile', 'bridge.json')
      const { id, key } = JSON.parse(readFileSync(file, 'utf8'))
      const at = Math.floor(Date.now() / 1000)
      const pass = signPass({ key: base64url(bridgePublicKey(key)), name: 'u-abcdef', iat: at, exp: at + 3600 }, issuer.privateKey)
      home.grant(id, { pass, exp: Date.now() + 3_600_000, nodes: [{ address: nodeAddress, name: 'Tokyo' }] })
      expect(await until(() => (mobile.status().bridge?.nodes?.[0]?.state === 'connected' ? mobile.status().bridge : undefined)))
        .toMatchObject({ nodesEnabled: true, nodes: [{ address: nodeAddress, name: 'Tokyo', state: 'connected' }] })
      await until(() => {
        const grant = stored(file)?.grant
        return typeof grant === 'object' && grant !== null && 'pass' in grant && grant.pass === pass ? true : undefined
      })
      const phone = generateKeyPair()
      // Nodes come first, so phones go to them while they answer and spare the home bridge.
      const urls = [bridgePhoneUrl(nodeAddress, id), bridgePhoneUrl(homeAddress, id)]
      const { connection, computerKey } = await pair(phone, 'operate', (code) => {
        expect(code.bridges).toEqual(urls)
        return code.bridges?.slice(1) ?? []
      })
      expect(connection.welcome.bridges).toEqual(urls)
      connection.close()
      await home.stop()
      const again = await connectMobile({ urls: [urls[0]!], mode: 'connect', staticKey: phone, computerKey, hello: { name: 'Pixel', platform: 'android', app: 'test' } })
      open.push(again)
      expect(await again.call('conversations.interrupt', { id: '00000000-0000-4000-8000-000000000000' })).toEqual({ ok: true })
      // Switched off, phones are given the bridge alone and the node lets the computer go.
      await mobile.setBridgeNodes(false)
      expect(mobile.status().bridge).toMatchObject({ nodesEnabled: false, nodes: [{ address: nodeAddress, state: 'off' }] })
      await until(() => (node.online(id) ? undefined : true))
      expect(decodePairingCode((await mobile.beginPairing()).uri)?.bridges).toEqual(urls.slice(1))
    } finally {
      await home.stop()
      await node.stop()
    }
  })

  it('takes the id its key gives when a version 2 bridge never knew its id from before keys', async () => {
    const bridge = new BridgeServer({ port: 0, host: '127.0.0.1' })
    const bridgePort = await bridge.start()
    const legacyDir = path.join(dir, 'legacy')
    mkdirSync(legacyDir)
    const legacy = { address: `127.0.0.1:${bridgePort}`, id: 'AAAAAAAAAAAAAAAAAAAAAA', secret: 'a'.repeat(43) }
    writeFileSync(path.join(legacyDir, 'bridge.json'), JSON.stringify(legacy))
    const other = new MobileService(store, {
      dir: legacyDir, connections: () => server.connections, changed: () => {}, launch: inProcess(() => {}),
      computerName: 'Studio', addresses: async () => ['127.0.0.1']
    })
    try {
      await other.start(coreUrl({ port: server.port, token: 'test-token' }))
      await other.setEnabled(true)
      await until(() => (other.status().bridge?.state === 'connected' ? true : undefined))
      const stored = JSON.parse(readFileSync(path.join(legacyDir, 'bridge.json'), 'utf8'))
      expect(stored).toMatchObject({ address: legacy.address, secret: legacy.secret })
      expect(stored.id).not.toBe(legacy.id)
      expect(bridge.admission.state().records[stored.id]).toMatchObject({ source: 'open' })
    } finally {
      other.stop()
      await bridge.stop()
    }
  })

  it('carries a frame far over one Noise message both ways', async () => {
    const { connection } = await pair(generateKeyPair())
    expect(await connection.call('projects.recent', {})).toEqual(BIG)
  })

  it('keeps the gateway and phone connection open when an RPC result exceeds the frame limit', async () => {
    const { connection } = await pair(generateKeyPair())
    await expect(connection.call('conversations.messages', { id: '00000000-0000-4000-8000-000000000000' }))
      .rejects.toMatchObject({ reason: 'mobile-response-too-large' })
    expect(await connection.call('conversations.list', {})).toEqual([])
  })

  it('reconnects a paired phone, and refuses an unknown key or a computer with another key', async () => {
    const phone = generateKeyPair()
    const { connection, computerKey } = await pair(phone)
    connection.close()
    const again = await connectMobile({ urls: url(), mode: 'connect', staticKey: phone, computerKey, hello: { name: 'Pixel', platform: 'android', app: 'test' } })
    open.push(again)
    expect(again.welcome.deviceId).toBe(connection.welcome.deviceId)
    await expect(connectMobile({ urls: url(), mode: 'connect', staticKey: generateKeyPair(), computerKey, hello: { name: 'X', platform: 'android', app: '' } }))
      .rejects.toMatchObject({ reason: 'rejected' })
    await expect(connectMobile({ urls: url(), mode: 'connect', staticKey: phone, computerKey: generateKeyPair().publicKey, hello: { name: 'X', platform: 'android', app: '' } }))
      .rejects.toMatchObject({ reason: 'wrong-computer' })
  })

  it('keeps the code for the right phone when another tries a wrong secret, and spends it once used', async () => {
    const pairing = await mobile.beginPairing()
    const code = decodePairingCode(pairing.uri)!
    const options = (psk: Uint8Array) => ({
      urls: url(), mode: 'pair' as const, staticKey: generateKeyPair(), computerKey: base64Url.decode(code.key),
      pairing: { id: code.pairing, psk }, hello: { name: 'Pixel', platform: 'android' as const, app: '' }
    })
    await expect(connectMobile(options(new Uint8Array(32).fill(1)))).rejects.toBeInstanceOf(MobileConnectError)
    const right = connectMobile(options(base64Url.decode(code.psk)))
    await until(() => mobile.status().pairing?.request ?? undefined)
    await expect(connectMobile(options(base64Url.decode(code.psk)))).rejects.toBeInstanceOf(MobileConnectError)
    mobile.confirmPairing(pairing.id, 'operate')
    open.push(await right)
  })

  it('refuses system.hello once paired, so a view phone cannot switch to an operate device', async () => {
    const { connection: operate } = await pair(generateKeyPair(), 'operate')
    const { connection: viewer } = await pair(generateKeyPair(), 'view')
    await expect(viewer.call('system.hello', {
      protocolVersion: PROTOCOL_VERSION,
      client: { kind: 'mobile', deviceId: operate.welcome.deviceId }
    })).rejects.toMatchObject({ reason: 'mobile-not-allowed' })
    await expect(viewer.call('system.hello', { protocolVersion: PROTOCOL_VERSION })).rejects.toMatchObject({ reason: 'mobile-not-allowed' })
    await expect(viewer.call('conversations.interrupt', { id: '00000000-0000-4000-8000-000000000000' }))
      .rejects.toMatchObject({ reason: 'mobile-not-allowed' })
    expect(calls).toEqual([])
    expect(await viewer.call('conversations.list', {})).toEqual([])
  })

  it('turns away a malformed upgrade URL without crashing the RPC server', async () => {
    const statusLine = await new Promise<string>((resolve, reject) => {
      let response = ''
      const socket = connect(server.port, '127.0.0.1', () => {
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
    const { connection } = await pair(generateKeyPair())
    expect(await connection.call('conversations.list', {})).toEqual([])
  })

  it('tells a phone it was refused, and closes a revoked one', async () => {
    await expect(pair(generateKeyPair(), null)).rejects.toMatchObject({ reason: 'rejected' })
    expect(mobile.status().devices).toEqual([])
    const { connection } = await pair(generateKeyPair())
    mobile.revoke(connection.welcome.deviceId)
    expect(await connection.closed).toBe('revoked')
    expect(mobile.status().devices).toEqual([])
  })

  it('answers a phone removing its own pairing before closing it', async () => {
    const { connection } = await pair(generateKeyPair())
    const deviceId = connection.welcome.deviceId
    await expect(connection.call('mobile.revoke', { deviceId })).resolves.toMatchObject({ devices: [] })
    expect(await connection.closed).toBe('revoked')
    expect(mobile.status().devices).toEqual([])
  })

  it('lets a phone remove only its own pairing', async () => {
    const { connection: one } = await pair(generateKeyPair())
    const { connection: other } = await pair(generateKeyPair())
    await expect(one.call('mobile.revoke', { deviceId: other.welcome.deviceId })).rejects.toMatchObject({ reason: 'mobile-self-only' })
    expect(mobile.status().devices).toHaveLength(2)
  })

  it('takes nothing more from a revoked phone while it waits for its last answer', async () => {
    const { connection } = await pair(generateKeyPair(), 'operate')
    const waiting = connection.call('mobile.chatDefaults', {})
    await new Promise((resolve) => setTimeout(resolve, 20))
    mobile.revoke(connection.welcome.deviceId)
    await expect(connection.call('conversations.interrupt', { id: '00000000-0000-4000-8000-000000000000' })).rejects.toMatchObject({ reason: 'mobile-revoked' })
    expect(calls).toEqual([])
    release()
    await expect(waiting).resolves.toEqual({ defaultPermissionMode: null })
    expect(await connection.closed).toBe('revoked')
  })
})

describe('isPrivateAddress', () => {
  it('lets through private, CGNAT, link-local and ULA addresses, and nothing public', () => {
    for (const address of ['10.1.2.3', '172.20.0.1', '192.168.1.5', '100.101.102.103', '127.0.0.1', '::ffff:192.168.1.5', '::1', 'fd7a:115c:a1e0::1', 'fe80::1%en0']) {
      expect(isPrivateAddress(address)).toBe(true)
    }
    for (const address of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '::ffff:8.8.8.8', '2001:4860:4860::8888', undefined]) {
      expect(isPrivateAddress(address)).toBe(false)
    }
  })
})
