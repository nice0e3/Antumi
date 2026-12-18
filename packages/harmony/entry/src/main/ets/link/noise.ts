import { concatBytes, utf8Encode } from './bytes'
import { blake2s, hmacBlake2s } from './crypto/blake2s'
import { AeadError, aeadDecrypt, aeadEncrypt } from './crypto/chacha20poly1305'
import { X25519Error, x25519, x25519PublicKey } from './crypto/x25519'

// Noise (noiseprotocol.org, revision 34) for the phone link: XX, and XXpsk3 for pairing, over
// 25519, ChaChaPoly and BLAKE2s. The same as packages/protocol/src/mobile/noise.ts, written for
// the ArkTS compiler (no imports of npm packages, explicit types). The Node tests run it against
// the cacophony vectors and against protocol's own implementation.

export const NOISE_MAX_MESSAGE = 65535
const DH_LEN = 32
const HASH_LEN = 32
const TAG_LEN = 16
const MAX_NONCE = Number.MAX_SAFE_INTEGER

export interface NoiseKeyPair {
  publicKey: Uint8Array
  privateKey: Uint8Array
}

export type NoisePattern = 'XX' | 'XXpsk3'

export class NoiseError extends Error {}

export type RandomBytes = (length: number) => Uint8Array

export function keyPairFromPrivate(privateKey: Uint8Array): NoiseKeyPair {
  return { privateKey: privateKey, publicKey: x25519PublicKey(privateKey) }
}

export function generateKeyPair(random: RandomBytes): NoiseKeyPair {
  return keyPairFromPrivate(random(32))
}

function hkdf(chainingKey: Uint8Array, ikm: Uint8Array, outputs: number): Uint8Array[] {
  const temp = hmacBlake2s(chainingKey, ikm)
  const first = hmacBlake2s(temp, Uint8Array.of(1))
  const second = hmacBlake2s(temp, first, Uint8Array.of(2))
  if (outputs === 2) return [first, second]
  return [first, second, hmacBlake2s(temp, second, Uint8Array.of(3))]
}

function dh(privateKey: Uint8Array, publicKey: Uint8Array): Uint8Array {
  try {
    return x25519(privateKey, publicKey)
  } catch (error) {
    if (error instanceof X25519Error) throw new NoiseError('invalid public key')
    throw error
  }
}

// 32 bits of zeros, then the counter as 64 bits little-endian.
function nonce(n: number): Uint8Array {
  const out = new Uint8Array(12)
  const view = new DataView(out.buffer)
  view.setUint32(4, n % 0x100000000, true)
  view.setUint32(8, Math.floor(n / 0x100000000), true)
  return out
}

const EMPTY = new Uint8Array(0)

export class CipherState {
  private key: Uint8Array | null
  private n: number = 0

  constructor(key: Uint8Array | null) {
    this.key = key
  }

  get hasKey(): boolean {
    return this.key !== null
  }

  initializeKey(key: Uint8Array): void {
    this.key = key
    this.n = 0
  }

  encrypt(plaintext: Uint8Array, ad: Uint8Array = EMPTY): Uint8Array {
    const key = this.key
    if (key === null) return plaintext
    if (this.n >= MAX_NONCE) throw new NoiseError('nonce exhausted')
    const out = aeadEncrypt(key, nonce(this.n), ad, plaintext)
    this.n += 1
    return out
  }

  decrypt(ciphertext: Uint8Array, ad: Uint8Array = EMPTY): Uint8Array {
    const key = this.key
    if (key === null) return ciphertext
    if (this.n >= MAX_NONCE) throw new NoiseError('nonce exhausted')
    let out: Uint8Array
    try {
      out = aeadDecrypt(key, nonce(this.n), ad, ciphertext)
    } catch (error) {
      if (error instanceof AeadError) throw new NoiseError('message failed authentication')
      throw error
    }
    this.n += 1
    return out
  }
}

class SymmetricState {
  readonly cipher: CipherState = new CipherState(null)
  private ck: Uint8Array
  h: Uint8Array

  constructor(protocolName: string) {
    const name = utf8Encode(protocolName)
    this.h = name.length <= HASH_LEN ? concatBytes([name, new Uint8Array(HASH_LEN - name.length)]) : blake2s(name)
    this.ck = this.h
  }

  mixKey(ikm: Uint8Array): void {
    const out = hkdf(this.ck, ikm, 2)
    this.ck = out[0]
    this.cipher.initializeKey(out[1])
  }

  mixHash(data: Uint8Array): void {
    this.h = blake2s(this.h, data)
  }

  mixKeyAndHash(ikm: Uint8Array): void {
    const out = hkdf(this.ck, ikm, 3)
    this.ck = out[0]
    this.mixHash(out[1])
    this.cipher.initializeKey(out[2])
  }

  encryptAndHash(plaintext: Uint8Array): Uint8Array {
    const out = this.cipher.encrypt(plaintext, this.h)
    this.mixHash(out)
    return out
  }

  decryptAndHash(ciphertext: Uint8Array): Uint8Array {
    const out = this.cipher.decrypt(ciphertext, this.h)
    this.mixHash(ciphertext)
    return out
  }

  split(): CipherState[] {
    const out = hkdf(this.ck, EMPTY, 2)
    return [new CipherState(out[0]), new CipherState(out[1])]
  }
}

type Token = 'e' | 's' | 'ee' | 'es' | 'se' | 'psk'

function patternTokens(pattern: NoisePattern): Token[][] {
  if (pattern === 'XX') return [['e'], ['e', 'ee', 's', 'es'], ['s', 'se']]
  return [['e'], ['e', 'ee', 's', 'es'], ['s', 'se', 'psk']]
}

export interface NoiseHandshakeOptions {
  pattern: NoisePattern
  initiator: boolean
  prologue: Uint8Array
  staticKey: NoiseKeyPair
  // For XXpsk3: 32 bytes both sides hold before the handshake.
  psk?: Uint8Array
  // Where ephemeral keys come from; fixed keys for the test vectors.
  random?: RandomBytes
  ephemeral?: NoiseKeyPair
}

export interface NoiseTransport {
  send: CipherState
  receive: CipherState
}

export class NoiseHandshake {
  private readonly options: NoiseHandshakeOptions
  private readonly symmetric: SymmetricState
  private readonly messages: Token[][]
  private readonly psk: Uint8Array | null
  private e: NoiseKeyPair | null = null
  private re: Uint8Array | null = null
  private rs: Uint8Array | null = null
  private index: number = 0
  private transport: NoiseTransport | null = null

  constructor(options: NoiseHandshakeOptions) {
    this.options = options
    this.messages = patternTokens(options.pattern)
    const usesPsk = options.pattern === 'XXpsk3'
    const psk = options.psk
    if (usesPsk && (psk === undefined || psk.length !== 32)) throw new NoiseError('XXpsk3 needs a 32-byte psk')
    this.psk = usesPsk && psk !== undefined ? psk : null
    this.symmetric = new SymmetricState(`Noise_${options.pattern}_25519_ChaChaPoly_BLAKE2s`)
    this.symmetric.mixHash(options.prologue)
  }

  get complete(): boolean {
    return this.transport !== null
  }

  // The same on both sides once complete; what a pairing's confirmation code is taken from.
  get handshakeHash(): Uint8Array {
    return this.symmetric.h
  }

  get remoteStatic(): Uint8Array | null {
    return this.rs
  }

  // Whose turn it is: the initiator writes the even messages.
  get writing(): boolean {
    return (this.index % 2 === 0) === this.options.initiator
  }

  writeMessage(payload: Uint8Array = EMPTY): Uint8Array {
    if (this.complete || !this.writing) throw new NoiseError('not this side\'s turn to write')
    const parts: Uint8Array[] = []
    for (const token of this.messages[this.index]) {
      if (token === 'e') {
        const e = this.newEphemeral()
        this.e = e
        parts.push(e.publicKey)
        this.symmetric.mixHash(e.publicKey)
        if (this.psk !== null) this.symmetric.mixKey(e.publicKey)
      } else if (token === 's') {
        parts.push(this.symmetric.encryptAndHash(this.options.staticKey.publicKey))
      } else {
        this.mixToken(token)
      }
    }
    parts.push(this.symmetric.encryptAndHash(payload))
    const message = concatBytes(parts)
    if (message.length > NOISE_MAX_MESSAGE) throw new NoiseError('handshake message too long')
    this.advance()
    return message
  }

  readMessage(message: Uint8Array): Uint8Array {
    if (this.complete || this.writing) throw new NoiseError('not this side\'s turn to read')
    if (message.length > NOISE_MAX_MESSAGE) throw new NoiseError('handshake message too long')
    let offset = 0
    const take = (length: number): Uint8Array => {
      if (offset + length > message.length) throw new NoiseError('handshake message too short')
      const out = message.subarray(offset, offset + length)
      offset += length
      return out
    }
    for (const token of this.messages[this.index]) {
      if (token === 'e') {
        const re = take(DH_LEN).slice()
        this.re = re
        this.symmetric.mixHash(re)
        if (this.psk !== null) this.symmetric.mixKey(re)
      } else if (token === 's') {
        this.rs = this.symmetric.decryptAndHash(take(this.symmetric.cipher.hasKey ? DH_LEN + TAG_LEN : DH_LEN)).slice()
      } else {
        this.mixToken(token)
      }
    }
    const payload = this.symmetric.decryptAndHash(message.subarray(offset))
    this.advance()
    return payload
  }

  // The two cipher states, once the last message is through: send and receive for this side.
  split(): NoiseTransport {
    const transport = this.transport
    if (transport === null) throw new NoiseError('handshake not complete')
    return transport
  }

  private newEphemeral(): NoiseKeyPair {
    const fixed = this.options.ephemeral
    if (fixed !== undefined) return fixed
    const random = this.options.random
    if (random === undefined) throw new NoiseError('no source of random bytes')
    return generateKeyPair(random)
  }

  private mixToken(token: Token): void {
    if (token === 'psk') {
      const psk = this.psk
      if (psk === null) throw new NoiseError('psk missing')
      this.symmetric.mixKeyAndHash(psk)
      return
    }
    const e = this.e
    const s = this.options.staticKey
    const initiator = this.options.initiator
    if (e === null) throw new NoiseError('no ephemeral key yet')
    if (token === 'ee') this.symmetric.mixKey(dh(e.privateKey, this.need(this.re)))
    // es: the initiator's ephemeral with the responder's static; se the other way round.
    else if (token === 'es') this.symmetric.mixKey(initiator ? dh(e.privateKey, this.need(this.rs)) : dh(s.privateKey, this.need(this.re)))
    else this.symmetric.mixKey(initiator ? dh(s.privateKey, this.need(this.re)) : dh(e.privateKey, this.need(this.rs)))
  }

  private need(key: Uint8Array | null): Uint8Array {
    if (key === null) throw new NoiseError('remote key missing')
    return key
  }

  private advance(): void {
    this.index += 1
    if (this.index === this.messages.length) {
      const states = this.symmetric.split()
      this.transport = this.options.initiator ? { send: states[0], receive: states[1] } : { send: states[1], receive: states[0] }
    }
  }
}
