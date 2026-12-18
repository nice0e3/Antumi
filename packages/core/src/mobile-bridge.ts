import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import type { MobileBridge as MobileBridgeStatus, MobileBridgeNode, MobileBridgeState } from '@antumi/protocol'
import type { BridgeCredentials } from './bridge-link'
import { usableNodes, type BridgeGrant, type BridgeNodeState } from './bridge-nodes'
import { bridgeKeyId, bridgePhoneUrl, bridgesForPhones, type BridgeNode } from './bridge-protocol'
import type { GatewayBridge } from './gateway'

// The bridge on the user's own server, as core keeps it (docs/MOBILE.md): its address, and this
// computer's identity there, made once and kept beside the phone key. The identity is an Ed25519
// key that signs each hello and the id the bridge knows it by: derived from the key for a computer
// set up since keys, random for one set up before, which keeps it. The secret is what a version 1
// bridge checks instead, and what moves an old record there to the key. `token` is an invitation
// the user pasted that the bridge has not taken yet, `code` the bridge's shared code likewise. The gateway holds the link; core says where
// to and hears how it goes. `grant` is the bridge's latest grant of other bridges (nodes), kept so
// they work while the bridge is down; `nodes: false`, that the user chose not to use them.

const StoredGrant = z.object({
  pass: z.string(),
  exp: z.number(),
  nodes: z.array(z.object({ address: z.string(), name: z.string().optional() }))
})

const StoredBridge = z.object({
  address: z.string(),
  id: z.string(),
  secret: z.string(),
  key: z.string().optional(),
  token: z.string().optional(),
  code: z.string().optional(),
  // A malformed grant is dropped, never the identity with it.
  grant: StoredGrant.optional().catch(undefined),
  nodes: z.boolean().optional().catch(undefined)
})


export type BridgeStatusExtras = { draining?: boolean; label?: string }

// PKCS8 DER, base64.
export function newBridgeKey(): string {
  return generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64')
}

// The raw 32-byte public key the bridge is told.
export function bridgePublicKey(key: string): Buffer {
  const privateKey = createPrivateKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'pkcs8' })
  return createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).subarray(12)
}

// An id from before keys: a version 2 bridge that never knew it refuses it with any key.
export function legacyBridgeId(config: GatewayBridge): boolean {
  return config.id !== bridgeKeyId(bridgePublicKey(config.key))
}

export class MobileBridgeSettings {
  private config: GatewayBridge | null
  private saving: Promise<void> = Promise.resolve()
  private grant: BridgeGrant | null = null
  private nodesEnabled = true
  private state: { state: MobileBridgeState; error: string | null } & BridgeStatusExtras = { state: 'off', error: null }
  private nodeStates: BridgeNodeState[] = []

  // `dir` is <home>/mobile.
  constructor(private readonly dir: string, private readonly now: () => number = Date.now) {
    this.config = this.load()
  }

  gatewayConfig(): GatewayBridge | null {
    return this.config
  }

  storedGrant(): BridgeGrant | null {
    return this.config ? this.grant : null
  }

  usesNodes(): boolean {
    return this.nodesEnabled
  }

  // What phones are given to reach this computer: the nodes the bridge grants, then the bridge.
  phoneUrls(): string[] {
    const config = this.config
    if (!config) return []
    const nodes = this.nodesEnabled ? this.grantedNodes(config) : []
    return bridgesForPhones(config.address, nodes.map((node) => node.address)).map((address) => bridgePhoneUrl(address, config.id))
  }

  status(): MobileBridgeStatus | null {
    const config = this.config
    if (!config) return null
    const nodes: MobileBridgeNode[] = this.grantedNodes(config).map((node) => {
      const known = this.nodesEnabled ? this.nodeStates.find((each) => each.address === node.address) : undefined
      return {
        ...node, state: known?.state ?? 'off', ...(known?.error ? { error: known.error } : {}), ...(known?.draining ? { draining: true } : {})
      }
    })
    return { address: config.address, ...this.state, ...(nodes.length ? { nodes } : {}), nodesEnabled: this.nodesEnabled }
  }

  // As the gateway uses them (bridge-nodes.ts): a node knows only the id a key gives.
  private grantedNodes(config: GatewayBridge): BridgeNode[] {
    return legacyBridgeId(config) ? [] : usableNodes(this.grant, config.address, this.now())
  }

  setNodeStates(states: BridgeNodeState[]): void {
    this.nodeStates = states
  }

  // The bridge's grant as it last sent it; null withdraws it.
  async setGrant(grant: BridgeGrant | null): Promise<void> {
    if (!this.config || JSON.stringify(grant) === JSON.stringify(this.grant)) return
    this.grant = grant
    await this.save()
  }

  async setNodesEnabled(enabled: boolean): Promise<void> {
    if (!this.config || enabled === this.nodesEnabled) return
    this.nodesEnabled = enabled
    if (!enabled) this.nodeStates = []
    await this.save()
  }

  setState(state: MobileBridgeState, error: string | null, extras: BridgeStatusExtras = {}): void {
    this.state = { state, error, ...extras }
  }

  // A new address keeps the identity: a bridge that knew this computer still does. A token or code
  // given replaces the one waiting; another address without one drops it, as it was for the old bridge.
  async configure(address: string, given: BridgeCredentials = {}): Promise<void> {
    const same = this.config?.address === address
    const token = given.token ?? (same ? this.config?.token : undefined)
    const code = given.code ?? (same ? this.config?.code : undefined)
    const { id, secret, key } = this.config ?? newIdentity()
    // A grant is the old bridge's word, not the new one's.
    if (this.config?.address !== address) {
      this.grant = null
      this.nodeStates = []
    }
    this.config = { address, id, secret, key, ...(token ? { token } : {}), ...(code ? { code } : {}) }
    this.state = { state: 'off', error: null }
    await this.save()
  }

  // The bridge let this computer in after it was given these: it knows the key from now on. Only
  // what is still the one waiting is dropped, not one the user has given since.
  async used({ token, code }: BridgeCredentials): Promise<boolean> {
    const config = this.config
    if (!config) return false
    const next = { ...config }
    if (token !== undefined && config.token === token) delete next.token
    if (code !== undefined && config.code === code) delete next.code
    if (next.token === config.token && next.code === config.code) return false
    this.config = next
    await this.save()
    return true
  }

  // An id from before keys that a version 2 bridge turned away, because it never knew it or knows
  // it by another key: the computer takes the id its key gives, and comes there as a new one.
  async takeKeyId(): Promise<boolean> {
    if (!this.config || !legacyBridgeId(this.config)) return false
    this.config = { ...this.config, id: bridgeKeyId(bridgePublicKey(this.config.key)) }
    await this.save()
    return true
  }

  async remove(): Promise<void> {
    this.config = null
    this.grant = null
    this.nodesEnabled = true
    this.nodeStates = []
    this.state = { state: 'off', error: null }
    await this.saving.catch(() => {})
    await rm(this.file(), { force: true })
  }

  // One write at a time, each of the state as it is by then.
  private save(): Promise<void> {
    this.saving = this.saving.catch(() => {}).then(() => this.write())
    return this.saving
  }

  private async write(): Promise<void> {
    if (!this.config) return
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    // Beside the file, then over it: a crash mid-write must not cost the computer its identity.
    const partial = `${this.file()}.partial`
    await writeFile(partial, JSON.stringify(this.stored()), { mode: 0o600 })
    await rename(partial, this.file())
  }

  private stored() {
    return this.config && { ...this.config, ...(this.grant ? { grant: this.grant } : {}), ...(this.nodesEnabled ? {} : { nodes: false }) }
  }

  // A file from before keys gets one added in place, its id and secret kept.
  private load(): GatewayBridge | null {
    let parsed
    try {
      parsed = StoredBridge.safeParse(JSON.parse(readFileSync(this.file(), 'utf8')))
    } catch {
      return null
    }
    if (!parsed.success) return null
    const { key, token, code, grant, nodes, ...rest } = parsed.data
    const config: GatewayBridge = { ...rest, key: key ?? newBridgeKey(), ...(token ? { token } : {}), ...(code ? { code } : {}) }
    this.grant = grant ?? null
    this.nodesEnabled = nodes !== false
    if (!key) {
      try {
        writeFileSync(this.file(), JSON.stringify({ ...config, ...(grant ? { grant } : {}), ...(nodes === false ? { nodes } : {}) }), { mode: 0o600 })
      } catch {
        // Kept in memory; the next save writes it.
      }
    }
    return config
  }

  private file(): string {
    return path.join(this.dir, 'bridge.json')
  }
}

function newIdentity(): { id: string; secret: string; key: string } {
  const key = newBridgeKey()
  return { id: bridgeKeyId(bridgePublicKey(key)), secret: randomBytes(32).toString('base64url'), key }
}
