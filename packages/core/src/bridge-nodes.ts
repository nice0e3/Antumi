import { createPrivateKey, createPublicKey } from 'node:crypto'
import type { WebSocket } from 'ws'
import { BridgeLink, type BridgeLinkState } from './bridge-link'
import { bridgeKeyId, bridgePhoneUrl, bridgeUrl, type BridgeNode } from './bridge-protocol'

// The other bridges a computer's home bridge grants it (docs/MOBILE.md): it holds a link to each,
// with the same id and key, showing the issuer's pass, so phones still reach it while the home
// bridge is down. A grant is used only until its `exp`: after a restart the home bridge may never
// say it is withdrawn.

export type BridgeGrant = { pass: string; exp: number; nodes: BridgeNode[] }
export type BridgeNodeState = BridgeNode & Pick<BridgeLinkState, 'state' | 'error' | 'draining'>
export type BridgeIdentity = { address: string; id: string; secret: string; key: string }

export const NODES_USED = 3
// setTimeout's longest delay; a grant may run 30 days.
const LONGEST_TIMER = 2 ** 31 - 1

// The nodes a grant names that this computer uses now: unexpired, not the home bridge itself, the first 3.
export function usableNodes(grant: BridgeGrant | null | undefined, home: string, now: number): BridgeNode[] {
  if (!grant || grant.exp <= now) return []
  const seen = new Set([bridgeUrl(home)])
  return grant.nodes.filter((node) => {
    const url = bridgeUrl(node.address)
    if (seen.has(url)) return false
    seen.add(url)
    return true
  }).slice(0, NODES_USED)
}

export type BridgeNodesOptions = {
  // A phone's socket from the node at `address`.
  onSocket(socket: WebSocket, from: string, address: string): void
  onStates(states: BridgeNodeState[]): void
  now?: () => number
}

type Entry = { node: BridgeNode; link: BridgeLink; state: BridgeLinkState }

export class BridgeNodes {
  private identity: BridgeIdentity | null = null
  private grant: BridgeGrant | null = null
  private enabled = true
  private readonly links = new Map<string, Entry>()
  private timer: NodeJS.Timeout | null = null
  private reported = '[]'
  private readonly now: () => number

  constructor(private readonly options: BridgeNodesOptions) {
    this.now = options.now ?? Date.now
  }

  // The home bridge's identity, which nodes know this computer by; another one starts them over.
  setIdentity(identity: BridgeIdentity | null): void {
    const current = this.identity
    if (current && identity && current.id === identity.id && current.key === identity.key && current.address === identity.address) return
    this.stopLinks()
    // A grant is the home bridge's word; another home bridge has not given it.
    if (!identity || (current && current.address !== identity.address)) this.grant = null
    // A node knows a computer only by the id its key gives; an id from before keys has none there.
    this.identity = identity && identity.id === keyId(identity.key)
      ? { address: identity.address, id: identity.id, secret: identity.secret, key: identity.key }
      : null
    this.apply()
  }

  setGrant(grant: BridgeGrant | null): void {
    this.grant = grant
    this.apply()
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return
    this.enabled = enabled
    this.apply()
  }

  used(): BridgeNode[] {
    const identity = this.identity
    if (!identity || !this.enabled) return []
    return usableNodes(this.grant, identity.address, this.now())
  }

  phoneUrls(): string[] {
    const identity = this.identity
    return identity ? this.used().map((node) => bridgePhoneUrl(node.address, identity.id)) : []
  }

  stop(): void {
    this.stopLinks()
    this.report()
  }

  private stopLinks(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    for (const entry of this.links.values()) entry.link.stop()
    this.links.clear()
  }

  private apply(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const wanted = this.used()
    for (const [address, entry] of this.links) {
      if (wanted.some((node) => node.address === address)) continue
      entry.link.stop()
      this.links.delete(address)
    }
    const { identity, grant } = this
    if (identity && grant && wanted.length) {
      for (const node of wanted) {
        const known = this.links.get(node.address)
        if (known) {
          known.node = node
          known.link.setPass(grant.pass)
          continue
        }
        const link: BridgeLink = new BridgeLink({
          address: node.address, id: identity.id, secret: identity.secret, key: identity.key, pass: grant.pass,
          onSocket: (socket, from) => this.options.onSocket(socket, from, node.address),
          onState: (state) => {
            const entry = this.links.get(node.address)
            if (entry?.link !== link) return
            entry.state = state
            this.report()
          }
        })
        this.links.set(node.address, { node, link, state: { state: 'connecting', error: null } })
        link.start()
      }
      // Dropped when it runs out, by one timer for that moment.
      this.timer = setTimeout(() => this.apply(), Math.min(Math.max(0, grant.exp - this.now()), LONGEST_TIMER))
      this.timer.unref()
    }
    this.report()
  }

  private report(): void {
    const states = [...this.links.values()].map(({ node, state }) => ({
      ...node, state: state.state, error: state.error, ...(state.draining ? { draining: true } : {})
    }))
    const text = JSON.stringify(states)
    if (text === this.reported) return
    this.reported = text
    this.options.onStates(states)
  }
}

function keyId(key: string): string {
  const raw = createPublicKey(createPrivateKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'pkcs8' })).export({ type: 'spki', format: 'der' }).subarray(12)
  return bridgeKeyId(raw)
}
