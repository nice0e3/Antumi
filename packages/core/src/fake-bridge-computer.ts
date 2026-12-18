import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { WebSocket } from 'ws'
import {
  BRIDGE_VERSION, BRIDGE_VERSION_HEADER, base64url, bridgeChallenge, bridgeCodeKey, bridgeCodeProof, bridgeControl, bridgeKeyId, bridgePaths, bridgeSignedText,
  bridgeUrl, type BridgeChallenge, type BridgeControl
} from './bridge-protocol'
import { signInvitation } from './bridge-pass'

// A version 2 computer for the bridge's tests: just enough of the handshake to see what the bridge
// decides.

export type BridgeIdentity = { key: string; id: string; privateKey: KeyObject }

export function bridgeIdentity(): BridgeIdentity {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const raw = publicKey.export({ type: 'spki', format: 'der' }).subarray(12)
  return { key: base64url(raw), id: bridgeKeyId(raw), privateKey }
}

// An invitation by `issuer` naming the computer `name`, good from `now` (ms) for `days`.
export function bridgeInvitation(issuer: BridgeIdentity, name: string, { id = 'Invitation_1', now = Date.now(), days = 7 } = {}): string {
  const iat = Math.floor(now / 1000)
  return signInvitation({ id, name, iat, exp: iat + days * 86_400 }, issuer.privateKey)
}

export type SignedHelloOptions = {
  id?: string
  token?: string
  secret?: string
  pass?: string
  // The bridge's shared code, proven for this socket; or a proof to send as it is.
  code?: string
  codeProof?: string
  // What to sign instead of the real thing, to see the bridge refuse it.
  host?: string
  purpose?: string
  stream?: string
  // Sends this hello as it is, whatever the challenge.
  replay?: Record<string, unknown>
}

export type SignedHelloResult = {
  socket: WebSocket
  versionHeader: string | undefined
  // The hello that was sent, for replaying elsewhere.
  hello: Record<string, unknown>
  // The challenge, and the first control message after the hello, or how the socket was closed.
  challenge?: BridgeChallenge
  ready?: BridgeControl
  closed?: { code: number; reason: string }
  messages: BridgeControl[]
}

export function signedHello(address: string, who: BridgeIdentity, options: SignedHelloOptions = {}): Promise<SignedHelloResult> {
  const id = options.id ?? who.id
  const path = options.stream ? bridgePaths.accept(id, options.stream) : bridgePaths.computer(id)
  const socket = new WebSocket(`${bridgeUrl(address)}${path}`, { headers: { [BRIDGE_VERSION_HEADER]: String(BRIDGE_VERSION) } })
  const result: SignedHelloResult = { socket, versionHeader: undefined, hello: {}, messages: [] }
  return new Promise((resolve) => {
    let challenged = false
    socket.on('error', () => {})
    socket.on('upgrade', (response) => {
      const header = response.headers[BRIDGE_VERSION_HEADER]
      result.versionHeader = Array.isArray(header) ? header[0] : header
    })
    socket.on('message', (data) => {
      const text = data.toString()
      if (!challenged) {
        const challenge = bridgeChallenge(text)
        if (!challenge) return
        challenged = true
        result.challenge = challenge
        const purpose = options.purpose ?? (options.stream ? `accept/${options.stream}` : 'computer')
        const signed = bridgeSignedText(options.host ?? address, id, challenge.nonce, purpose)
        result.hello = options.replay ?? {
          type: 'hello', key: who.key, signature: base64url(sign(null, Buffer.from(signed), who.privateKey)),
          ...(options.token ? { token: options.token } : {}), ...(options.secret ? { secret: options.secret } : {}),
          ...(options.pass ? { pass: options.pass } : {}),
          ...(options.code ? { code: bridgeCodeProof(bridgeCodeKey(options.code), signed) } : options.codeProof ? { code: options.codeProof } : {})
        }
        socket.send(JSON.stringify(result.hello))
        // An accept socket says nothing once let in: it is the phone's from here on.
        if (options.stream) resolve(result)
        return
      }
      const message = bridgeControl(text)
      if (!message) return
      result.messages.push(message)
      if (!result.ready && message.type === 'ready') {
        result.ready = message
        resolve(result)
      }
    })
    socket.on('close', (code, reason) => {
      result.closed = { code, reason: reason.toString() }
      resolve(result)
    })
  })
}

// A computer as version 1 clients are: the secret as its first message, no header asking for more.
// `states` holds what it heard: ready, or how its control socket closed.
export function versionOneComputer(address: string, id: string, secret: string, onSocket: (socket: WebSocket) => void = () => {}) {
  const states: { state: 'connected' | 'failed'; error: string | null }[] = []
  const control = new WebSocket(`${bridgeUrl(address)}${bridgePaths.computer(id)}`)
  control.on('error', () => {})
  control.on('open', () => control.send(JSON.stringify({ secret })))
  control.on('message', (data) => {
    const message = bridgeControl(data.toString())
    if (message?.type === 'ready') states.push({ state: 'connected', error: null })
    if (message?.type !== 'incoming') return
    const socket = new WebSocket(`${bridgeUrl(address)}${bridgePaths.accept(id, message.stream)}`)
    socket.on('error', () => {})
    socket.once('open', () => {
      socket.send(JSON.stringify({ secret }))
      onSocket(socket)
    })
  })
  control.on('close', (code, reason) => states.push({ state: 'failed', error: code === 4401 ? 'wrong-secret' : reason.toString() }))
  return { states, stop: () => control.close() }
}
