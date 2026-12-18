import { afterEach, describe, expect, it } from 'vitest'
import { generateKeyPair } from '@antumi/protocol/mobile'
import { BridgeAdmission } from './bridge-admission'
import type { BridgeGrant, BridgeNodeState } from './bridge-nodes'
import { usableNodes } from './bridge-nodes'
import { signPass } from './bridge-pass'
import { base64url, bridgeKeyId, bridgePhoneUrl, bridgesForPhones } from './bridge-protocol'
import { BridgeServer } from './bridge-server'
import { bridgeIdentity } from './fake-bridge-computer'
import { until } from './fake-connection'
import { Gateway } from './gateway'
import { bridgePublicKey, newBridgeKey } from './mobile-bridge'

// A gateway's links to the nodes its home bridge grants, against real bridges.

const issuer = bridgeIdentity()

describe('the nodes a bridge grants', () => {
  const stops: (() => unknown)[] = []
  afterEach(async () => {
    for (const stop of stops.splice(0).reverse()) await stop()
  })

  async function bridge(issuers = true) {
    const admission = new BridgeAdmission({ config: { mode: issuers ? 'token' : 'open', ...(issuers ? { issuers: [{ key: issuer.key }] } : {}) } })
    const server = new BridgeServer({ port: 0, host: '127.0.0.1', admission })
    const port = await server.start()
    let stopped = false
    stops.push(() => (stopped ? undefined : server.stop()))
    return { address: `127.0.0.1:${port}`, admission, server, stop: () => { stopped = true; return server.stop() } }
  }

  function computer() {
    const key = newBridgeKey()
    const config = { id: bridgeKeyId(bridgePublicKey(key)), secret: 'a'.repeat(43), key }
    const states: BridgeNodeState[][] = []
    const grants: (BridgeGrant | null)[] = []
    const gateway = new Gateway({
      port: 0, host: '127.0.0.1', staticKey: generateKeyPair(), coreUrl: 'ws://127.0.0.1:1/', computerName: 'Studio',
      onPairing: () => {}, onGrant: (grant) => grants.push(grant), onNodes: (nodes) => states.push(nodes)
    })
    stops.push(() => gateway.stop())
    const pass = (hours = 48) => signPass({
      key: base64url(bridgePublicKey(key)), name: 'u-abcdef', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + hours * 3600
    }, issuer.privateKey)
    return { config, gateway, states, grants, pass }
  }

  const nodeStates = (states: BridgeNodeState[][]) => states.at(-1) ?? []
  const allConnected = (states: BridgeNodeState[][], count: number) =>
    until(() => (nodeStates(states).length === count && nodeStates(states).every((node) => node.state === 'connected') ? true : undefined))

  it('joins each node with its pass, renews in place, and follows a changed set', async () => {
    const home = await bridge(false)
    const [a, b, c] = [await bridge(), await bridge(), await bridge()]
    const { config, gateway, states, grants, pass } = computer()
    gateway.setBridge({ address: home.address, ...config })
    await until(() => (home.server.online(config.id) ? true : undefined))
    const exp = Date.now() + 3_600_000
    home.server.grant(config.id, { pass: pass(1), exp, nodes: [{ address: a!.address, name: 'A' }, { address: b!.address }] })
    await allConnected(states, 2)
    expect(nodeStates(states)).toEqual([
      { address: a!.address, name: 'A', state: 'connected', error: null },
      { address: b!.address, state: 'connected', error: null }
    ])
    expect(grants.at(-1)).toMatchObject({ exp, nodes: [{ address: a!.address, name: 'A' }, { address: b!.address }] })
    // The same nodes: the pass is renewed on the open sockets, nothing reconnects.
    const reports = states.length
    const before = a!.admission.state().records[config.id]?.passExp ?? 0
    home.server.grant(config.id, { pass: pass(3), exp: exp + 1, nodes: [{ address: a!.address, name: 'A' }, { address: b!.address }] })
    await until(() => ((a!.admission.state().records[config.id]?.passExp ?? 0) > before ? true : undefined))
    expect(states.length).toBe(reports)
    // B dropped, C added.
    home.server.grant(config.id, { pass: pass(3), exp: exp + 2, nodes: [{ address: a!.address, name: 'A' }, { address: c!.address }] })
    await until(() => (c!.server.online(config.id) && !b!.server.online(config.id) ? true : undefined))
    expect(a!.server.online(config.id)).toBe(true)
    await allConnected(states, 2)
    expect(nodeStates(states).map((node) => node.address)).toEqual([a!.address, c!.address])
    // Withdrawn: every node link stops.
    home.server.clearGrant(config.id)
    await until(() => (nodeStates(states).length === 0 && !a!.server.online(config.id) ? true : undefined))
    expect(grants.at(-1)).toBeNull()
  })

  it('drops the nodes when the grant runs out, with no word from the bridge', async () => {
    const home = await bridge(false)
    const node = await bridge()
    const { config, gateway, states, pass } = computer()
    gateway.setBridge({ address: home.address, ...config })
    gateway.setGrant({ pass: pass(), exp: Date.now() + 1_000, nodes: [{ address: node.address }] })
    await allConnected(states, 1)
    await until(() => (nodeStates(states).length === 0 ? true : undefined), 3_000)
    await until(() => (node.server.online(config.id) ? undefined : true))
  })

  it('uses no node while switched off, or without a home bridge', async () => {
    const home = await bridge(false)
    const node = await bridge()
    const { config, gateway, states, pass } = computer()
    gateway.setNodesEnabled(false)
    gateway.setBridge({ address: home.address, ...config })
    gateway.setGrant({ pass: pass(), exp: Date.now() + 3_600_000, nodes: [{ address: node.address }] })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(node.server.online(config.id)).toBe(false)
    expect(states).toEqual([])
    gateway.setNodesEnabled(true)
    await allConnected(states, 1)
    gateway.setNodesEnabled(false)
    await until(() => (nodeStates(states).length === 0 && !node.server.online(config.id) ? true : undefined))
    gateway.setNodesEnabled(true)
    await allConnected(states, 1)
    gateway.setBridge(null)
    await until(() => (nodeStates(states).length === 0 && !node.server.online(config.id) ? true : undefined))
  })

  it('keeps a node while the home bridge is down, and restarts one that wanted a new pass', async () => {
    const home = await bridge(false)
    const node = await bridge()
    const { config, gateway, states, pass } = computer()
    gateway.setBridge({ address: home.address, ...config })
    await until(() => (home.server.online(config.id) ? true : undefined))
    home.server.grant(config.id, { pass: 'garbled.pass', exp: Date.now() + 3_600_000, nodes: [{ address: node.address }] })
    expect(await until(() => nodeStates(states).find((each) => each.state === 'failed'))).toMatchObject({ error: 'pass-invalid' })
    home.server.grant(config.id, { pass: pass(), exp: Date.now() + 3_600_000, nodes: [{ address: node.address }] })
    await allConnected(states, 1)
    await home.stop()
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(node.server.online(config.id)).toBe(true)
    expect(nodeStates(states)).toMatchObject([{ state: 'connected' }])
  })

  it('takes the first 3 nodes that are not the home bridge, only before they run out', () => {
    const nodes = ['a:1', 'home:7830', 'b:1', 'a:1', 'c:1', 'd:1'].map((address) => ({ address }))
    expect(usableNodes({ pass: 'p', exp: 2, nodes }, 'home', 1).map((node) => node.address)).toEqual(['a:1', 'b:1', 'c:1'])
    expect(usableNodes({ pass: 'p', exp: 1, nodes }, 'home', 1)).toEqual([])
    expect(usableNodes(null, 'home', 1)).toEqual([])
    expect(bridgePhoneUrl('a:1', 'x')).toBe('ws://a:1/v1/phone/x')
    expect(bridgesForPhones('home', ['a', 'b', 'c', 'd'])).toEqual(['a', 'b', 'c', 'home'])
    expect(bridgesForPhones('home', [])).toEqual(['home'])
  })
})
