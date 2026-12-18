// What the bridge (bridge-server.ts) and the gateway's link to it (bridge-link.ts) say to each other
// (docs/MOBILE.md). A computer keeps a control socket open; a phone asks for that computer by its
// bridge id; the bridge tells the computer, which opens a socket for that phone, and from then on
// the bridge passes each message across unchanged. Those messages are the phone link's Noise
// traffic, which the bridge cannot read.
//
// Without zod or @antumi/protocol: the bridge is bundled from this into a script pasted on a
// server, and must stay small, and run on Node 14.

import { createHash, createHmac, createPublicKey, verify } from 'node:crypto'

// MOBILE_BRIDGE_DEFAULT_PORT in @antumi/protocol; a test keeps the two the same.
export const BRIDGE_DEFAULT_PORT = 7830

export const isBridgeId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{22}$/.test(value)
export const isBridgeStream = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{16}$/.test(value)

export const bridgePaths = {
  computer: (id: string) => `/v1/computer/${id}`,
  phone: (id: string) => `/v1/phone/${id}`,
  accept: (id: string, stream: string) => `/v1/accept/${id}/${stream}`
}

// Version 2 of the computer's hello, signed with its key (docs/MOBILE.md). A client asking for it
// sends this header on the upgrade request, and a bridge that speaks it answers with the same
// header and a challenge as its first message. A bridge that does not answer with it speaks
// version 1: the client sends `{secret}` and nothing more. Without the header on the request the
// bridge stays silent, since a version 1 client hands an accept socket on to its gateway right away.
export const BRIDGE_VERSION_HEADER = 'x-antumi-bridge'
export const BRIDGE_VERSION = 2

export type BridgeMode = 'open' | 'token' | 'code'
export type BridgeChallenge = { type: 'challenge'; nonce: string; mode: BridgeMode; accepts: string[] }
// `token` is an invitation and `pass` a credential, both signed by an issuer (bridge-pass.ts).
// `code` proves the bridge's shared code (bridgeCodeProof), never the code itself.
export type BridgeHello = { type: 'hello'; key: string; signature: string; token?: string; secret?: string; pass?: string; code?: string }

// Why the bridge closed a computer's socket before it was let in, or later.
export const BRIDGE_CLOSE = {
  badHello: { code: 4400, reason: 'bad hello' },
  wrongSecret: { code: 4401, reason: 'wrong secret' },
  noHello: { code: 4401, reason: 'no hello' },
  badSignature: { code: 4402, reason: 'bad-signature' },
  tokenRequired: { code: 4403, reason: 'token-required' },
  tokenInvalid: { code: 4406, reason: 'token-invalid' },
  tokenExpired: { code: 4407, reason: 'token-expired' },
  keyMismatch: { code: 4409, reason: 'key-mismatch' },
  removed: { code: 4410, reason: 'removed' },
  passInvalid: { code: 4411, reason: 'pass-invalid' },
  passExpired: { code: 4412, reason: 'pass-expired' },
  codeRequired: { code: 4413, reason: 'code-required' },
  codeInvalid: { code: 4414, reason: 'code-invalid' },
  full: { code: 4429, reason: 'full' },
  // Near its monthly cap, the bridge takes no computer it does not know yet.
  draining: { code: 4503, reason: 'draining' }
} as const

export type BridgeRefusal = (typeof BRIDGE_CLOSE)[keyof typeof BRIDGE_CLOSE]

// base64url by hand: servers' Node may predate the encoding.
export function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromBase64url(text: string): Buffer {
  return Buffer.from(text.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
}

const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex')

// Whether `signature` (base64url) is Ed25519 over `text` by the raw public key `key` (base64url).
// Node 14 imports a raw key only as DER, so the fixed SPKI header goes in front of it.
export function ed25519Verifies(key: string, text: string, signature: string): boolean {
  try {
    const publicKey = createPublicKey({ key: Buffer.concat([SPKI_ED25519, fromBase64url(key)]), format: 'der', type: 'spki' })
    return verify(null, Buffer.from(text, 'utf8'), publicKey, fromBase64url(signature))
  } catch {
    return false
  }
}

export function validLabel(value: unknown): value is string {
  return typeof value === 'string' && value.trim() === value && value.length >= 1 && value.length <= 64 && !/[\u0000-\u001f\u007f]/.test(value)
}

export function validAddress(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 255 && /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(:\d{1,5})?$/.test(value)
}

export const isBridgeKey = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)

// A new computer's id, from its raw 32-byte Ed25519 public key.
export function bridgeKeyId(rawKey: Uint8Array): string {
  return base64url(createHash('sha256').update(rawKey).digest().subarray(0, 16))
}

// What a hello signs. `host` is the Host header the bridge was dialled with, so a signature can't
// be replayed at another bridge; `purpose` is `computer` or `accept/<stream>`.
export function bridgeSignedText(host: string, id: string, nonce: string, purpose: string): string {
  return `antumi-bridge/2\n${host.toLowerCase()}\n${id}\n${nonce}\n${purpose}`
}

// A bridge's shared code, which its owner hands their own computers. The bridge keeps only this key
// (base64url), and a computer sends only an HMAC by it of what its hello signs: bound to that
// socket's nonce, so neither the code nor a proof can be taken from the wire and used again.
export const isBridgeCode = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(value)

export function bridgeCodeKey(code: string): string {
  return base64url(createHash('sha256').update(`antumi-bridge-code/1\n${code}`, 'utf8').digest())
}

export function bridgeCodeProof(codeKey: string, signedText: string): string {
  return base64url(createHmac('sha256', fromBase64url(codeKey)).update(signedText, 'utf8').digest())
}

export function bridgeChallenge(text: string): BridgeChallenge | null {
  const message = parsedBridgeMessage(text)
  if (message?.type !== 'challenge' || typeof message.nonce !== 'string' || (message.mode !== 'open' && message.mode !== 'token' && message.mode !== 'code')) return null
  const accepts = Array.isArray(message.accepts) ? message.accepts.filter((value): value is string => typeof value === 'string') : []
  return { type: 'challenge', nonce: message.nonce, mode: message.mode, accepts }
}

// What the bridge tells a computer on its control socket. On `incoming`, a phone waits on `stream`;
// `from` is its address, for the gateway's failure limits only. `label` is the name the bridge's
// owner gave this computer; `draining`, that the bridge takes no new phones for now. `drain` says
// so later on, or with `draining: false` that it is over; `closing`, that the bridge is shutting down, so reconnect soon.
// `grant`, from the bridge a computer joined: a pass and the other bridges to use it at; no nodes withdraws it.
export type BridgeControl =
  | { type: 'ready'; features?: string[]; outage?: OfflineReceipt[]; label?: string; draining?: boolean }
  | { type: 'incoming'; stream: string; from: string }
  | { type: 'drain'; draining?: boolean }
  | { type: 'closing' }
  | { type: 'grant'; pass?: string; exp?: number; nodes: BridgeNode[] }
export type BridgeNode = { address: string; name?: string }
export const BRIDGE_NODES_MAX = 8
export type OfflineReceipt = { round: number; ticket: string }
export const BRIDGE_OFFLINE = 'computer-offline'
export const OFFLINE_BATCH_MAX = 16

export function offlineTicket(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

export function offlineRound(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function parsedBridgeMessage(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : null
  } catch {
    return null
  }
}

// The first message on each of a computer's sockets. The bridge keeps the secret's hash the first
// time it sees the id, and turns away any other secret for it after.
export function bridgeHelloSecret(text: string): string | null {
  const secret = parsedBridgeMessage(text)?.secret
  return typeof secret === 'string' && secret.length >= 32 && secret.length <= 100 ? secret : null
}

// The pass a connected computer sends on its control socket to renew the one it came in with.
export function bridgePassMessage(text: string): string | null {
  const message = parsedBridgeMessage(text)
  return message?.type === 'pass' && typeof message.pass === 'string' && message.pass.length <= BRIDGE_PASS_MAX ? message.pass : null
}

export const BRIDGE_PASS_MAX = 1024
// An invitation (bridge-pass.ts), sent in the hello's `token`.
export const BRIDGE_INVITATION_MAX = 600

export function bridgeControl(text: string): BridgeControl | null {
  const message = parsedBridgeMessage(text)
  if (message?.type === 'ready') return { ...readyFeatures(message), ...readyExtras(message) }
  if (message?.type === 'incoming' && isBridgeStream(message.stream) && typeof message.from === 'string' && message.from.length <= 64) {
    return { type: 'incoming', stream: message.stream, from: message.from }
  }
  if (message?.type === 'drain') return { type: 'drain', ...(message.draining === false ? { draining: false } : {}) }
  if (message?.type === 'closing') return { type: 'closing' }
  if (message?.type === 'grant') return bridgeGrant(message)
  return null
}

// All or nothing: a computer acts on a grant only as the bridge sent it.
function bridgeGrant(message: Record<string, unknown>): BridgeControl | null {
  const { pass, exp } = message
  const nodes = bridgeNodes(message.nodes)
  if (!nodes) return null
  if (pass !== undefined && (typeof pass !== 'string' || !pass || pass.length > BRIDGE_PASS_MAX)) return null
  if (exp !== undefined && (typeof exp !== 'number' || !Number.isSafeInteger(exp))) return null
  return { type: 'grant', ...(typeof pass === 'string' ? { pass } : {}), ...(typeof exp === 'number' ? { exp } : {}), nodes }
}

// Bridges as a grant names them, or null if any is malformed.
export function bridgeNodes(value: unknown): BridgeNode[] | null {
  if (!Array.isArray(value) || value.length > BRIDGE_NODES_MAX) return null
  const nodes: BridgeNode[] = []
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return null
    const { address, name } = Object.fromEntries(Object.entries(entry))
    if (!validAddress(address) || (name !== undefined && !validLabel(name))) return null
    nodes.push(name === undefined ? { address } : { address, name })
  }
  return nodes
}

// Only what a version 2 bridge adds, so a version 1 bridge's `ready` reads as it always did.
function readyExtras(message: Record<string, unknown>): { label?: string; draining?: boolean } {
  return {
    ...(typeof message.label === 'string' && message.label.length <= 64 ? { label: message.label } : {}),
    ...(typeof message.draining === 'boolean' ? { draining: message.draining } : {})
  }
}

function readyFeatures(message: Record<string, unknown>): { type: 'ready'; features?: string[]; outage?: OfflineReceipt[] } {
  if (!Array.isArray(message.features) || !message.features.includes(BRIDGE_OFFLINE)) return { type: 'ready' }
  const outage: OfflineReceipt[] = []
  if (Array.isArray(message.outage) && message.outage.length <= OFFLINE_BATCH_MAX) {
    for (const value of message.outage) {
      if (typeof value !== 'object' || value === null) continue
      const { ticket, round } = Object.fromEntries(Object.entries(value))
      if (offlineTicket(ticket) && offlineRound(round)) outage.push({ ticket, round })
    }
  }
  return { type: 'ready', features: [BRIDGE_OFFLINE], outage }
}

// host or host:port, as the user gave it, to the bridge's base URL.
export function bridgeUrl(address: string): string {
  return /:\d+$/.test(address) ? `ws://${address}` : `ws://${address}:${BRIDGE_DEFAULT_PORT}`
}

// The order phones are given a computer's bridges in: nodes first, its own bridge last. A phone
// gives each address a head start over the next, so the home bridge, which every computer needs
// for control, carries phones only when no node answers.
export const BRIDGE_PHONE_URLS_MAX = 4
export function bridgesForPhones<T>(home: T, nodes: readonly T[]): T[] {
  return [...nodes.slice(0, BRIDGE_PHONE_URLS_MAX - 1), home]
}

export function bridgePhoneUrl(address: string, id: string): string {
  return `${bridgeUrl(address)}${bridgePaths.phone(id)}`
}
