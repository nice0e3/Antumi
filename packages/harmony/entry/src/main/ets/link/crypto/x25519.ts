// X25519 (RFC 7748), the DH of Antumi's Noise suite. The field is GF(2^255 - 19) in BigInt, which
// the ArkTS runtime has; a phone does a handful of these per connection, so speed does not matter.
// Held to @noble/curves by the Node tests.

const P: bigint = (BigInt(1) << BigInt(255)) - BigInt(19)
const A24: bigint = BigInt(121665)
const ZERO: bigint = BigInt(0)
const ONE: bigint = BigInt(1)
const TWO: bigint = BigInt(2)

export class X25519Error extends Error {}

function mod(a: bigint): bigint {
  const r = a % P
  return r >= ZERO ? r : r + P
}

function pow(base: bigint, exponent: bigint): bigint {
  let result = ONE
  let b = mod(base)
  let e = exponent
  while (e > ZERO) {
    if ((e & ONE) === ONE) result = mod(result * b)
    b = mod(b * b)
    e >>= ONE
  }
  return result
}

function decodeLittleEndian(bytes: Uint8Array): bigint {
  let n = ZERO
  for (let i = bytes.length - 1; i >= 0; i--) n = (n << BigInt(8)) | BigInt(bytes[i])
  return n
}

function encodeLittleEndian(n: bigint): Uint8Array {
  const out = new Uint8Array(32)
  let v = n
  for (let i = 0; i < 32; i++) {
    out[i] = Number(v & BigInt(0xff))
    v >>= BigInt(8)
  }
  return out
}

function decodeScalar(scalar: Uint8Array): bigint {
  const k = scalar.slice(0, 32)
  k[0] &= 248
  k[31] &= 127
  k[31] |= 64
  return decodeLittleEndian(k)
}

function decodeU(u: Uint8Array): bigint {
  const copy = u.slice(0, 32)
  copy[31] &= 127
  return mod(decodeLittleEndian(copy))
}

// The Montgomery ladder of RFC 7748 section 5.
function ladder(k: bigint, u: bigint): bigint {
  const x1 = u
  let x2 = ONE
  let z2 = ZERO
  let x3 = u
  let z3 = ONE
  let swap = ZERO
  for (let t = 254; t >= 0; t--) {
    const kt = (k >> BigInt(t)) & ONE
    swap ^= kt
    if (swap === ONE) {
      const tx = x2; x2 = x3; x3 = tx
      const tz = z2; z2 = z3; z3 = tz
    }
    swap = kt
    const a = mod(x2 + z2)
    const aa = mod(a * a)
    const b = mod(x2 - z2)
    const bb = mod(b * b)
    const e = mod(aa - bb)
    const c = mod(x3 + z3)
    const d = mod(x3 - z3)
    const da = mod(d * a)
    const cb = mod(c * b)
    const sum = mod(da + cb)
    const diff = mod(da - cb)
    x3 = mod(sum * sum)
    z3 = mod(x1 * mod(diff * diff))
    x2 = mod(aa * bb)
    z2 = mod(e * mod(aa + A24 * e))
  }
  if (swap === ONE) {
    x2 = x3
    z2 = z3
  }
  return mod(x2 * pow(z2, P - TWO))
}

export function x25519(scalar: Uint8Array, u: Uint8Array): Uint8Array {
  if (scalar.length !== 32 || u.length !== 32) throw new X25519Error('X25519 takes 32-byte inputs')
  const out = encodeLittleEndian(ladder(decodeScalar(scalar), decodeU(u)))
  // An all-zero result means the peer sent a point of small order.
  let any = 0
  for (let i = 0; i < 32; i++) any |= out[i]
  if (any === 0) throw new X25519Error('invalid public key')
  return out
}

const BASE = new Uint8Array(32)
BASE[0] = 9

export function x25519PublicKey(privateKey: Uint8Array): Uint8Array {
  return x25519(privateKey, BASE)
}
