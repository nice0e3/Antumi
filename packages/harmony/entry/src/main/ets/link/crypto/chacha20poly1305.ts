// ChaCha20-Poly1305 (RFC 8439), the AEAD of Antumi's Noise suite. Plain TypeScript the ArkTS
// compiler accepts; held to @noble/ciphers by the Node tests.

export const TAG_BYTES = 16

export class AeadError extends Error {}

function rotl(x: number, n: number): number {
  return (x << n) | (x >>> (32 - n))
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
}

// One 64-byte ChaCha20 block for key, counter and 12-byte nonce.
function chachaBlock(key: Uint8Array, counter: number, nonce: Uint8Array, out: Uint8Array): void {
  const s = new Uint32Array(16)
  s[0] = 0x61707865
  s[1] = 0x3320646e
  s[2] = 0x79622d32
  s[3] = 0x6b206574
  for (let i = 0; i < 8; i++) s[4 + i] = readU32(key, i * 4)
  s[12] = counter >>> 0
  s[13] = readU32(nonce, 0)
  s[14] = readU32(nonce, 4)
  s[15] = readU32(nonce, 8)
  const x = new Uint32Array(s)
  const qr = (a: number, b: number, c: number, d: number): void => {
    x[a] = (x[a] + x[b]) >>> 0
    x[d] = rotl(x[d] ^ x[a], 16) >>> 0
    x[c] = (x[c] + x[d]) >>> 0
    x[b] = rotl(x[b] ^ x[c], 12) >>> 0
    x[a] = (x[a] + x[b]) >>> 0
    x[d] = rotl(x[d] ^ x[a], 8) >>> 0
    x[c] = (x[c] + x[d]) >>> 0
    x[b] = rotl(x[b] ^ x[c], 7) >>> 0
  }
  for (let i = 0; i < 10; i++) {
    qr(0, 4, 8, 12)
    qr(1, 5, 9, 13)
    qr(2, 6, 10, 14)
    qr(3, 7, 11, 15)
    qr(0, 5, 10, 15)
    qr(1, 6, 11, 12)
    qr(2, 7, 8, 13)
    qr(3, 4, 9, 14)
  }
  for (let i = 0; i < 16; i++) {
    const word = (x[i] + s[i]) >>> 0
    out[i * 4] = word & 0xff
    out[i * 4 + 1] = (word >>> 8) & 0xff
    out[i * 4 + 2] = (word >>> 16) & 0xff
    out[i * 4 + 3] = (word >>> 24) & 0xff
  }
}

// XORs data with the key stream from block `counter` on.
function chacha20Xor(key: Uint8Array, nonce: Uint8Array, counter: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length)
  const block = new Uint8Array(64)
  for (let offset = 0; offset < data.length; offset += 64) {
    chachaBlock(key, counter++, nonce, block)
    const end = Math.min(64, data.length - offset)
    for (let i = 0; i < end; i++) out[offset + i] = data[offset + i] ^ block[i]
  }
  return out
}

// Poly1305 in 13-bit limbs (ten of them for 130 bits), as TweetNaCl does: every product and sum
// stays below 2^53, so plain numbers compute it exactly.
class Poly1305 {
  private readonly r: Uint16Array = new Uint16Array(10)
  private readonly h: Uint16Array = new Uint16Array(10)
  private readonly pad: Uint16Array = new Uint16Array(8)
  private readonly buffer: Uint8Array = new Uint8Array(16)
  private filled = 0

  constructor(key: Uint8Array) {
    const t0 = key[0] | (key[1] << 8)
    const t1 = key[2] | (key[3] << 8)
    const t2 = key[4] | (key[5] << 8)
    const t3 = key[6] | (key[7] << 8)
    const t4 = key[8] | (key[9] << 8)
    const t5 = key[10] | (key[11] << 8)
    const t6 = key[12] | (key[13] << 8)
    const t7 = key[14] | (key[15] << 8)
    this.r[0] = t0 & 0x1fff
    this.r[1] = ((t0 >>> 13) | (t1 << 3)) & 0x1fff
    this.r[2] = ((t1 >>> 10) | (t2 << 6)) & 0x1f03
    this.r[3] = ((t2 >>> 7) | (t3 << 9)) & 0x1fff
    this.r[4] = ((t3 >>> 4) | (t4 << 12)) & 0x00ff
    this.r[5] = (t4 >>> 1) & 0x1ffe
    this.r[6] = ((t4 >>> 14) | (t5 << 2)) & 0x1fff
    this.r[7] = ((t5 >>> 11) | (t6 << 5)) & 0x1f81
    this.r[8] = ((t6 >>> 8) | (t7 << 8)) & 0x1fff
    this.r[9] = (t7 >>> 5) & 0x007f
    for (let i = 0; i < 8; i++) this.pad[i] = key[16 + 2 * i] | (key[17 + 2 * i] << 8)
  }

  private block(m: Uint8Array, offset: number, hibit: number): void {
    const r = this.r
    const h = this.h
    const t0 = m[offset] | (m[offset + 1] << 8)
    const t1 = m[offset + 2] | (m[offset + 3] << 8)
    const t2 = m[offset + 4] | (m[offset + 5] << 8)
    const t3 = m[offset + 6] | (m[offset + 7] << 8)
    const t4 = m[offset + 8] | (m[offset + 9] << 8)
    const t5 = m[offset + 10] | (m[offset + 11] << 8)
    const t6 = m[offset + 12] | (m[offset + 13] << 8)
    const t7 = m[offset + 14] | (m[offset + 15] << 8)
    const x: number[] = [
      h[0] + (t0 & 0x1fff),
      h[1] + (((t0 >>> 13) | (t1 << 3)) & 0x1fff),
      h[2] + (((t1 >>> 10) | (t2 << 6)) & 0x1fff),
      h[3] + (((t2 >>> 7) | (t3 << 9)) & 0x1fff),
      h[4] + (((t3 >>> 4) | (t4 << 12)) & 0x1fff),
      h[5] + ((t4 >>> 1) & 0x1fff),
      h[6] + (((t4 >>> 14) | (t5 << 2)) & 0x1fff),
      h[7] + (((t5 >>> 11) | (t6 << 5)) & 0x1fff),
      h[8] + (((t6 >>> 8) | (t7 << 8)) & 0x1fff),
      h[9] + ((t7 >>> 5) | hibit)
    ]
    const d: number[] = new Array<number>(10)
    let c = 0
    for (let i = 0; i < 10; i++) {
      let sum = c
      for (let j = 0; j < 10; j++) {
        // Limbs above i wrap around times 5, since 2^130 = 5 modulo p.
        sum += x[j] * (j <= i ? r[i - j] : 5 * r[i + 10 - j])
      }
      c = Math.floor(sum / 8192)
      d[i] = sum - c * 8192
    }
    c = ((c << 2) + c) + d[0]
    d[0] = c & 0x1fff
    c = c >>> 13
    d[1] += c
    for (let i = 0; i < 10; i++) h[i] = d[i]
  }

  update(data: Uint8Array): void {
    let offset = 0
    if (this.filled > 0) {
      const take = Math.min(16 - this.filled, data.length)
      this.buffer.set(data.subarray(0, take), this.filled)
      this.filled += take
      offset = take
      if (this.filled < 16) return
      this.block(this.buffer, 0, 1 << 11)
      this.filled = 0
    }
    for (; offset + 16 <= data.length; offset += 16) this.block(data, offset, 1 << 11)
    if (offset < data.length) {
      this.buffer.set(data.subarray(offset), 0)
      this.filled = data.length - offset
    }
  }

  // The 16-byte tag; the object is spent afterwards.
  finish(): Uint8Array {
    const h = this.h
    if (this.filled > 0) {
      this.buffer[this.filled] = 1
      this.buffer.fill(0, this.filled + 1)
      this.block(this.buffer, 0, 0)
    }
    let c = h[1] >>> 13
    h[1] &= 0x1fff
    for (let i = 2; i < 10; i++) {
      h[i] += c
      c = h[i] >>> 13
      h[i] &= 0x1fff
    }
    h[0] += c * 5
    c = h[0] >>> 13
    h[0] &= 0x1fff
    h[1] += c
    c = h[1] >>> 13
    h[1] &= 0x1fff
    h[2] += c
    // g = h - p, and keep it when it does not go negative.
    const g = new Uint16Array(10)
    g[0] = h[0] + 5
    c = g[0] >>> 13
    g[0] &= 0x1fff
    for (let i = 1; i < 10; i++) {
      g[i] = h[i] + c
      c = g[i] >>> 13
      g[i] &= 0x1fff
    }
    g[9] -= 1 << 13
    const mask = (c ^ 1) - 1
    for (let i = 0; i < 10; i++) g[i] &= mask
    const keep = ~mask
    for (let i = 0; i < 10; i++) h[i] = (h[i] & keep) | g[i]
    // Ten 13-bit limbs into eight 16-bit words, then add the pad modulo 2^128.
    const w = new Uint16Array(8)
    w[0] = (h[0] | (h[1] << 13)) & 0xffff
    w[1] = ((h[1] >>> 3) | (h[2] << 10)) & 0xffff
    w[2] = ((h[2] >>> 6) | (h[3] << 7)) & 0xffff
    w[3] = ((h[3] >>> 9) | (h[4] << 4)) & 0xffff
    w[4] = ((h[4] >>> 12) | (h[5] << 1) | (h[6] << 14)) & 0xffff
    w[5] = ((h[6] >>> 2) | (h[7] << 11)) & 0xffff
    w[6] = ((h[7] >>> 5) | (h[8] << 8)) & 0xffff
    w[7] = ((h[8] >>> 8) | (h[9] << 5)) & 0xffff
    const out = new Uint8Array(16)
    let f = 0
    for (let i = 0; i < 8; i++) {
      f = w[i] + this.pad[i] + (f >>> 16)
      out[2 * i] = f & 0xff
      out[2 * i + 1] = (f >>> 8) & 0xff
    }
    return out
  }
}

function lengths(adLength: number, dataLength: number): Uint8Array {
  const out = new Uint8Array(16)
  const view = new DataView(out.buffer)
  view.setUint32(0, adLength % 0x100000000, true)
  view.setUint32(4, Math.floor(adLength / 0x100000000), true)
  view.setUint32(8, dataLength % 0x100000000, true)
  view.setUint32(12, Math.floor(dataLength / 0x100000000), true)
  return out
}

const ZEROS = new Uint8Array(16)

function tag(key: Uint8Array, nonce: Uint8Array, ad: Uint8Array, ciphertext: Uint8Array): Uint8Array {
  const polyKey = new Uint8Array(64)
  chachaBlock(key, 0, nonce, polyKey)
  const mac = new Poly1305(polyKey.subarray(0, 32))
  mac.update(ad)
  if (ad.length % 16 !== 0) mac.update(ZEROS.subarray(0, 16 - (ad.length % 16)))
  mac.update(ciphertext)
  if (ciphertext.length % 16 !== 0) mac.update(ZEROS.subarray(0, 16 - (ciphertext.length % 16)))
  mac.update(lengths(ad.length, ciphertext.length))
  return mac.finish()
}

// Ciphertext followed by the 16-byte tag.
export function aeadEncrypt(key: Uint8Array, nonce: Uint8Array, ad: Uint8Array, plaintext: Uint8Array): Uint8Array {
  const ciphertext = chacha20Xor(key, nonce, 1, plaintext)
  const out = new Uint8Array(ciphertext.length + TAG_BYTES)
  out.set(ciphertext, 0)
  out.set(tag(key, nonce, ad, ciphertext), ciphertext.length)
  return out
}

// Throws AeadError when the tag does not match.
export function aeadDecrypt(key: Uint8Array, nonce: Uint8Array, ad: Uint8Array, sealed: Uint8Array): Uint8Array {
  if (sealed.length < TAG_BYTES) throw new AeadError('message too short')
  const ciphertext = sealed.subarray(0, sealed.length - TAG_BYTES)
  const expected = tag(key, nonce, ad, ciphertext)
  let diff = 0
  for (let i = 0; i < TAG_BYTES; i++) diff |= expected[i] ^ sealed[ciphertext.length + i]
  if (diff !== 0) throw new AeadError('message failed authentication')
  return chacha20Xor(key, nonce, 1, ciphertext)
}
