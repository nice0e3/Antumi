// Byte helpers the link needs, without TextEncoder, TextDecoder, atob or btoa: ArkTS reaches those
// through @kit.ArkTS rather than as globals, and these files also run in Node for the tests.

export function concatBytes(parts: Uint8Array[]): Uint8Array {
  let length = 0
  for (const part of parts) length += part.length
  const out = new Uint8Array(length)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export function utf8Encode(text: string): Uint8Array {
  const out: number[] = []
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1)
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00)
        i += 1
      }
    }
    if (code < 0x80) out.push(code)
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
  }
  return new Uint8Array(out)
}

export class Utf8Error extends Error {}

// Strict: a malformed sequence throws rather than turning into U+FFFD, as the gateway decodes.
export function utf8Decode(bytes: Uint8Array): string {
  const units: number[] = []
  let out = ''
  const flush = (): void => {
    out += String.fromCharCode(...units)
    units.length = 0
  }
  let i = 0
  while (i < bytes.length) {
    const b0 = bytes[i]
    let code = 0
    let extra = 0
    let min = 0
    if (b0 < 0x80) {
      code = b0
    } else if ((b0 & 0xe0) === 0xc0) {
      code = b0 & 0x1f
      extra = 1
      min = 0x80
    } else if ((b0 & 0xf0) === 0xe0) {
      code = b0 & 0x0f
      extra = 2
      min = 0x800
    } else if ((b0 & 0xf8) === 0xf0) {
      code = b0 & 0x07
      extra = 3
      min = 0x10000
    } else {
      throw new Utf8Error('invalid UTF-8')
    }
    if (i + extra >= bytes.length) throw new Utf8Error('truncated UTF-8')
    for (let k = 1; k <= extra; k++) {
      const next = bytes[i + k]
      if ((next & 0xc0) !== 0x80) throw new Utf8Error('invalid UTF-8')
      code = (code << 6) | (next & 0x3f)
    }
    if (extra > 0 && (code < min || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff))) throw new Utf8Error('invalid UTF-8')
    if (code >= 0x10000) {
      const v = code - 0x10000
      units.push(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff))
    } else {
      units.push(code)
    }
    if (units.length >= 4096) flush()
    i += extra + 1
  }
  flush()
  return out
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

export function base64UrlEncode(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0
    out += B64[b0 >> 2] + B64[((b0 & 3) << 4) | (b1 >> 4)]
    if (i + 1 < bytes.length) out += B64[((b1 & 15) << 2) | (b2 >> 6)]
    if (i + 2 < bytes.length) out += B64[b2 & 63]
  }
  return out
}

export class Base64Error extends Error {}

// Each character's six bits, for base64url and standard base64 alike; -1 for any other.
const SIXES: Int8Array = ((): Int8Array => {
  const table = new Int8Array(128).fill(-1)
  for (let i = 0; i < B64.length; i++) table[B64.charCodeAt(i)] = i
  table['+'.charCodeAt(0)] = 62
  table['/'.charCodeAt(0)] = 63
  return table
})()

// Reads base64url, and standard base64 with padding, as protocol's decoder does. Sized up front:
// an image comes as half a megabyte of it at a time.
export function base64UrlDecode(text: string): Uint8Array {
  let end = text.length
  while (end > 0 && text.charCodeAt(end - 1) === 61) end -= 1
  const out = new Uint8Array(Math.floor((end * 6) / 8))
  let at = 0
  let buffer = 0
  let bits = 0
  for (let i = 0; i < end; i++) {
    const code = text.charCodeAt(i)
    const value = code < 128 ? SIXES[code] : -1
    if (value < 0) throw new Base64Error('not base64')
    buffer = ((buffer << 6) | value) & 0xffffff
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[at] = (buffer >> bits) & 0xff
      at += 1
    }
  }
  return at === out.length ? out : out.subarray(0, at)
}

// Standard base64, as core sends attachment bytes.
export function base64Decode(text: string): Uint8Array {
  return base64UrlDecode(text)
}

const STANDARD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

// Standard base64 with padding, as core takes attachment bytes. Built in pieces: an upload chunk
// is half a megabyte.
export function base64Encode(bytes: Uint8Array): string {
  const parts: string[] = []
  let line = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0
    line += STANDARD[b0 >> 2] + STANDARD[((b0 & 3) << 4) | (b1 >> 4)]
    line += i + 1 < bytes.length ? STANDARD[((b1 & 15) << 2) | (b2 >> 6)] : '='
    line += i + 2 < bytes.length ? STANDARD[b2 & 63] : '='
    if (line.length >= 8192) {
      parts.push(line)
      line = ''
    }
  }
  parts.push(line)
  return parts.join('')
}
