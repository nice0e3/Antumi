import { randomBytes as nodeRandom } from 'node:crypto'
import { chacha20poly1305 } from '@noble/ciphers/chacha.js'
import { x25519 as nobleX25519 } from '@noble/curves/ed25519.js'
import { blake2s as nobleBlake2s } from '@noble/hashes/blake2.js'
import { hmac } from '@noble/hashes/hmac.js'
import { describe, expect, it } from 'vitest'
import { blake2s, hmacBlake2s } from '../entry/src/main/ets/link/crypto/blake2s'
import { AeadError, aeadDecrypt, aeadEncrypt } from '../entry/src/main/ets/link/crypto/chacha20poly1305'
import { X25519Error, x25519, x25519PublicKey } from '../entry/src/main/ets/link/crypto/x25519'

// The phone's own crypto (packages/harmony, written for the ArkTS compiler) held to @noble, which
// core's gateway uses: what the two sides compute must agree to the byte.

const random = (length: number): Uint8Array => Uint8Array.from(nodeRandom(length))
const hex = (data: Uint8Array): string => Buffer.from(data).toString('hex')
const bytes = (text: string): Uint8Array => Uint8Array.from(Buffer.from(text, 'hex'))

describe('BLAKE2s-256', () => {
  it('matches RFC 7693 for "abc" and the empty string', () => {
    expect(hex(blake2s(new TextEncoder().encode('abc')))).toBe('508c5e8c327c14e2e1a72ba34eeb452f37458b209ed63a294d999b4c86675982')
    expect(hex(blake2s(new Uint8Array(0)))).toBe('69217a3079908094e11121d042354a7c1f55b6482ca1a51e1b250dfd1ed0eef9')
  })

  it('matches @noble at every length around the block size, and when split into parts', () => {
    for (const length of [1, 31, 32, 63, 64, 65, 127, 128, 129, 1000, 4097]) {
      const data = random(length)
      expect(hex(blake2s(data))).toBe(hex(nobleBlake2s(data)))
      const cut = Math.floor(length / 3)
      expect(hex(blake2s(data.subarray(0, cut), data.subarray(cut)))).toBe(hex(nobleBlake2s(data)))
    }
  })

  it('HMAC matches @noble, short and long keys', () => {
    for (const keyLength of [0, 16, 32, 64, 65, 100]) {
      const key = random(keyLength)
      const message = random(77)
      expect(hex(hmacBlake2s(key, message))).toBe(hex(hmac(nobleBlake2s, key, message)))
    }
  })
})

describe('ChaCha20-Poly1305', () => {
  it('matches the RFC 8439 section 2.8.2 example', () => {
    const key = bytes('808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f')
    const nonce = bytes('070000004041424344454647')
    const ad = bytes('50515253c0c1c2c3c4c5c6c7')
    const plaintext = new TextEncoder().encode("Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.")
    const sealed = aeadEncrypt(key, nonce, ad, plaintext)
    expect(hex(sealed.subarray(sealed.length - 16))).toBe('1ae10b594f09e26a7e902ecbd0600691')
    expect(new TextDecoder().decode(aeadDecrypt(key, nonce, ad, sealed))).toBe(new TextDecoder().decode(plaintext))
  })

  it('matches @noble for lengths around block and tag boundaries', () => {
    for (const length of [0, 1, 15, 16, 17, 63, 64, 65, 1000, 61445]) {
      const key = random(32)
      const nonce = random(12)
      const ad = random(length % 40)
      const plaintext = random(length)
      const ours = aeadEncrypt(key, nonce, ad, plaintext)
      expect(hex(ours)).toBe(hex(chacha20poly1305(key, nonce, ad).encrypt(plaintext)))
      expect(hex(aeadDecrypt(key, nonce, ad, ours))).toBe(hex(plaintext))
    }
  })

  it('refuses a tampered message', () => {
    const key = random(32)
    const nonce = random(12)
    const sealed = aeadEncrypt(key, nonce, new Uint8Array(0), random(40))
    sealed[3] ^= 1
    expect(() => aeadDecrypt(key, nonce, new Uint8Array(0), sealed)).toThrow(AeadError)
  })

  it('carries Poly1305 correctly where the accumulator is all ones', () => {
    // RFC 8439 A.3 test vector 6: h reaches 2^130 - 5 exactly.
    const key = new Uint8Array(32)
    key[0] = 2
    const nonce = new Uint8Array(12)
    const plaintext = new Uint8Array(16).fill(0xff)
    const ours = aeadEncrypt(key, nonce, new Uint8Array(0), plaintext)
    expect(hex(ours)).toBe(hex(chacha20poly1305(key, nonce, new Uint8Array(0)).encrypt(plaintext)))
  })
})

describe('X25519', () => {
  it('matches RFC 7748 section 6.1 (Alice and Bob)', () => {
    const alice = bytes('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a')
    const bob = bytes('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb')
    expect(hex(x25519PublicKey(alice))).toBe('8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a')
    expect(hex(x25519PublicKey(bob))).toBe('de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f')
    expect(hex(x25519(alice, x25519PublicKey(bob)))).toBe('4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742')
  })

  it('matches @noble for random keys, both ways', () => {
    for (let i = 0; i < 20; i++) {
      const a = random(32)
      const b = random(32)
      expect(hex(x25519PublicKey(a))).toBe(hex(nobleX25519.getPublicKey(a)))
      expect(hex(x25519(a, nobleX25519.getPublicKey(b)))).toBe(hex(nobleX25519.getSharedSecret(a, nobleX25519.getPublicKey(b))))
    }
  })

  it('refuses a small-order point', () => {
    expect(() => x25519(random(32), new Uint8Array(32))).toThrow(X25519Error)
  })
})
