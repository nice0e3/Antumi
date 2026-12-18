import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { bridgeKeyId } from './bridge-protocol'
import { bridgePublicKey, legacyBridgeId, MobileBridgeSettings } from './mobile-bridge'

const LEGACY = { address: '8.8.8.8', id: 'AAAAAAAAAAAAAAAAAAAAAA', secret: 'a'.repeat(43) }

describe('the bridge identity', () => {
  let dir: string
  beforeEach(() => {
    dir = path.join(mkdtempSync(path.join(os.tmpdir(), 'antumi-bridge-id-')), 'mobile')
  })
  afterEach(() => rmSync(path.dirname(dir), { recursive: true, force: true }))

  const file = () => path.join(dir, 'bridge.json')
  const stored = () => JSON.parse(readFileSync(file(), 'utf8'))

  it('gives a new computer a key first, and the id the key gives', async () => {
    const settings = new MobileBridgeSettings(dir)
    await settings.configure('relay.example.com')
    const config = settings.gatewayConfig()!
    expect(config.id).toBe(bridgeKeyId(bridgePublicKey(config.key)))
    expect(config.secret.length).toBeGreaterThanOrEqual(32)
    expect(legacyBridgeId(config)).toBe(false)
    expect(stored()).toEqual(config)
    if (process.platform !== 'win32') expect(statSync(file()).mode & 0o777).toBe(0o600)
  })

  it('adds a key to a file from before keys, keeping its id and secret', () => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(file(), JSON.stringify(LEGACY), { mode: 0o600 })
    const config = new MobileBridgeSettings(dir).gatewayConfig()!
    expect(config).toMatchObject(LEGACY)
    expect(legacyBridgeId(config)).toBe(true)
    expect(stored()).toEqual(config)
    // Read again, the key is the same one.
    expect(new MobileBridgeSettings(dir).gatewayConfig()).toEqual(config)
  })

  it('keeps an invitation until the bridge takes it, and drops it for another address', async () => {
    const settings = new MobileBridgeSettings(dir)
    await settings.configure('relay.example.com', { token: 'first' })
    const { id, key } = settings.gatewayConfig()!
    await settings.configure('relay.example.com')
    expect(settings.gatewayConfig()?.token).toBe('first')
    await settings.configure('relay.example.com', { token: 'second' })
    expect(await settings.used({ token: 'first' })).toBe(false)
    expect(settings.gatewayConfig()?.token).toBe('second')
    expect(await settings.used({ token: 'second' })).toBe(true)
    expect(stored().token).toBeUndefined()
    await settings.configure('relay.example.com:7831', { token: 'third' })
    await settings.configure('other.example.com')
    expect(settings.gatewayConfig()).toMatchObject({ address: 'other.example.com', id, key })
    expect(settings.gatewayConfig()?.token).toBeUndefined()
  })

  it('keeps a code beside an invitation until the bridge lets the computer in with it, and drops it for another address', async () => {
    const settings = new MobileBridgeSettings(dir)
    const code = 'c'.repeat(43)
    await settings.configure('relay.example.com', { code })
    await settings.configure('relay.example.com', { token: 'invite' })
    expect(settings.gatewayConfig()).toMatchObject({ token: 'invite', code })
    // Read again from the file, as at core's next start.
    expect(new MobileBridgeSettings(dir).gatewayConfig()).toMatchObject({ token: 'invite', code })
    expect(await settings.used({ code: 'other'.repeat(4) })).toBe(false)
    expect(await settings.used({ code })).toBe(true)
    expect(stored().code).toBeUndefined()
    expect(stored().token).toBe('invite')
    await settings.configure('relay.example.com', { code })
    await settings.configure('other.example.com')
    expect(settings.gatewayConfig()?.code).toBeUndefined()
    await settings.configure('other.example.com', { code })
    await settings.remove()
    expect(new MobileBridgeSettings(dir).gatewayConfig()).toBeNull()
  })

  it('takes the id its key gives once a version 2 bridge turns its old id away, and only then', async () => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(file(), JSON.stringify(LEGACY), { mode: 0o600 })
    const settings = new MobileBridgeSettings(dir)
    expect(await settings.takeKeyId()).toBe(true)
    const config = settings.gatewayConfig()!
    expect(config.id).toBe(bridgeKeyId(bridgePublicKey(config.key)))
    expect(config.secret).toBe(LEGACY.secret)
    expect(stored().id).toBe(config.id)
    expect(await settings.takeKeyId()).toBe(false)
  })

  describe('with a grant of nodes', () => {
    const nodes = ['n1.example.com:7830', 'n2.example.com', 'n3.example.com:9000', 'n4.example.com'].map((address) => ({ address }))
    const later = Date.now() + 3_600_000

    it('gives phones up to 3 nodes, then the bridge, while the grant lasts and nodes are on', async () => {
      let now = Date.now()
      const settings = new MobileBridgeSettings(dir, () => now)
      await settings.configure('relay.example.com')
      const { id } = settings.gatewayConfig()!
      await settings.setGrant({ pass: 'p.q', exp: later, nodes: [{ address: 'relay.example.com:7830' }, ...nodes] })
      expect(settings.phoneUrls()).toEqual([
        `ws://n1.example.com:7830/v1/phone/${id}`, `ws://n2.example.com:7830/v1/phone/${id}`,
        `ws://n3.example.com:9000/v1/phone/${id}`, `ws://relay.example.com:7830/v1/phone/${id}`
      ])
      expect(settings.status()?.nodes).toEqual(nodes.slice(0, 3).map((node) => ({ ...node, state: 'off' })))
      settings.setNodeStates([{ address: 'n2.example.com', state: 'failed', error: 'pass-expired' }])
      expect(settings.status()?.nodes?.[1]).toEqual({ address: 'n2.example.com', state: 'failed', error: 'pass-expired' })
      await settings.setNodesEnabled(false)
      expect(settings.phoneUrls()).toHaveLength(1)
      expect(settings.status()).toMatchObject({ nodesEnabled: false, nodes: nodes.slice(0, 3).map((node) => ({ ...node, state: 'off' })) })
      await settings.setNodesEnabled(true)
      now = later
      expect(settings.phoneUrls()).toHaveLength(1)
      expect(settings.status()?.nodes).toBeUndefined()
    })

    it('keeps the grant and the switch across a restart, and a file without them loads as before', async () => {
      const settings = new MobileBridgeSettings(dir)
      await settings.configure('relay.example.com')
      const before = stored()
      expect(before.grant).toBeUndefined()
      expect(before.nodes).toBeUndefined()
      expect(settings.status()?.nodesEnabled).toBe(true)
      const grant = { pass: 'p.q', exp: later, nodes: nodes.slice(0, 2) }
      await settings.setGrant(grant)
      await settings.setNodesEnabled(false)
      const again = new MobileBridgeSettings(dir)
      expect(again.storedGrant()).toEqual(grant)
      expect(again.usesNodes()).toBe(false)
      expect(again.gatewayConfig()).toEqual(settings.gatewayConfig())
      // A garbled grant costs the grant, never the identity.
      writeFileSync(file(), JSON.stringify({ ...stored(), grant: { pass: 1 } }))
      const garbled = new MobileBridgeSettings(dir)
      expect(garbled.gatewayConfig()).toEqual(settings.gatewayConfig())
      expect(garbled.storedGrant()).toBeNull()
    })

    it('drops the grant with the bridge or for another address, and keeps it for a new invitation', async () => {
      const settings = new MobileBridgeSettings(dir)
      await settings.configure('relay.example.com')
      const grant = { pass: 'p.q', exp: later, nodes }
      await settings.setGrant(grant)
      await settings.configure('relay.example.com', { token: 'token' })
      expect(settings.storedGrant()).toEqual(grant)
      await settings.configure('other.example.com')
      expect(settings.storedGrant()).toBeNull()
      expect(stored().grant).toBeUndefined()
      await settings.setGrant(grant)
      await settings.remove()
      await settings.configure('relay.example.com')
      expect(settings.storedGrant()).toBeNull()
    })
  })
})
