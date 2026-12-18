// BLAKE2s-256 (RFC 7693), unkeyed, the hash of Antumi's Noise suite. Plain TypeScript the ArkTS
// compiler accepts, so the same file runs on the phone and in the Node tests that hold it to
// @noble/hashes, which core uses.

const IV: number[] = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
]

const SIGMA: number[][] = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
  [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
  [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
  [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
  [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0]
]

export const BLAKE2S_BLOCK = 64
export const BLAKE2S_OUT = 32

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n))
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
}

// One compression of a 64-byte block. t is the byte count so far, which stays below 2^32 for any
// message this link hashes (a frame is at most 8 MiB).
function compress(h: Uint32Array, block: Uint8Array, offset: number, t: number, last: boolean): void {
  const m = new Uint32Array(16)
  for (let i = 0; i < 16; i++) m[i] = readU32(block, offset + i * 4)
  const v = new Uint32Array(16)
  for (let i = 0; i < 8; i++) {
    v[i] = h[i]
    v[i + 8] = IV[i]
  }
  v[12] = (v[12] ^ t) >>> 0
  v[13] = (v[13] ^ Math.floor(t / 0x100000000)) >>> 0
  if (last) v[14] = (~v[14]) >>> 0
  const g = (a: number, b: number, c: number, d: number, x: number, y: number): void => {
    v[a] = (v[a] + v[b] + x) >>> 0
    v[d] = rotr(v[d] ^ v[a], 16) >>> 0
    v[c] = (v[c] + v[d]) >>> 0
    v[b] = rotr(v[b] ^ v[c], 12) >>> 0
    v[a] = (v[a] + v[b] + y) >>> 0
    v[d] = rotr(v[d] ^ v[a], 8) >>> 0
    v[c] = (v[c] + v[d]) >>> 0
    v[b] = rotr(v[b] ^ v[c], 7) >>> 0
  }
  for (let round = 0; round < 10; round++) {
    const s = SIGMA[round]
    g(0, 4, 8, 12, m[s[0]], m[s[1]])
    g(1, 5, 9, 13, m[s[2]], m[s[3]])
    g(2, 6, 10, 14, m[s[4]], m[s[5]])
    g(3, 7, 11, 15, m[s[6]], m[s[7]])
    g(0, 5, 10, 15, m[s[8]], m[s[9]])
    g(1, 6, 11, 12, m[s[10]], m[s[11]])
    g(2, 7, 8, 13, m[s[12]], m[s[13]])
    g(3, 4, 9, 14, m[s[14]], m[s[15]])
  }
  for (let i = 0; i < 8; i++) h[i] = (h[i] ^ v[i] ^ v[i + 8]) >>> 0
}

// BLAKE2s-256 of the concatenation of parts, without joining them first.
export function blake2s(...parts: Uint8Array[]): Uint8Array {
  const h = new Uint32Array(IV)
  // Parameter block: digest length 32, no key, fanout 1, depth 1.
  h[0] = (h[0] ^ 0x01010000 ^ BLAKE2S_OUT) >>> 0
  const buffer = new Uint8Array(BLAKE2S_BLOCK)
  let filled = 0
  let total = 0
  for (const part of parts) {
    let offset = 0
    while (offset < part.length) {
      // A full buffer is compressed only once more input follows: the last block is special.
      if (filled === BLAKE2S_BLOCK) {
        total += BLAKE2S_BLOCK
        compress(h, buffer, 0, total, false)
        filled = 0
      }
      const take = Math.min(BLAKE2S_BLOCK - filled, part.length - offset)
      buffer.set(part.subarray(offset, offset + take), filled)
      filled += take
      offset += take
    }
  }
  total += filled
  buffer.fill(0, filled)
  compress(h, buffer, 0, total, true)
  const out = new Uint8Array(BLAKE2S_OUT)
  for (let i = 0; i < 8; i++) {
    out[i * 4] = h[i] & 0xff
    out[i * 4 + 1] = (h[i] >>> 8) & 0xff
    out[i * 4 + 2] = (h[i] >>> 16) & 0xff
    out[i * 4 + 3] = (h[i] >>> 24) & 0xff
  }
  return out
}

// HMAC (RFC 2104) over BLAKE2s, as Noise's HKDF uses it.
export function hmacBlake2s(key: Uint8Array, ...parts: Uint8Array[]): Uint8Array {
  let k = key
  if (k.length > BLAKE2S_BLOCK) k = blake2s(k)
  const inner = new Uint8Array(BLAKE2S_BLOCK)
  const outer = new Uint8Array(BLAKE2S_BLOCK)
  for (let i = 0; i < BLAKE2S_BLOCK; i++) {
    const byte = i < k.length ? k[i] : 0
    inner[i] = byte ^ 0x36
    outer[i] = byte ^ 0x5c
  }
  const innerHash = blake2s(inner, ...parts)
  return blake2s(outer, innerHash)
}
