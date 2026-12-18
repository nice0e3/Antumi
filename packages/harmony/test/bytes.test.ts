import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { Base64Error, base64Decode, base64UrlDecode, base64UrlEncode, utf8Decode, utf8Encode, Utf8Error } from '../entry/src/main/ets/link/bytes'

// The byte helpers ArkTS has no globals for, against Node's own.
describe('the HarmonyOS app\'s byte helpers', () => {
  it('reads base64 and base64url as Node writes them, at every length', () => {
    for (let length = 0; length < 70; length++) {
      const bytes = Uint8Array.from(randomBytes(length))
      const node = Buffer.from(bytes)
      expect(Buffer.from(base64Decode(node.toString('base64'))).equals(node)).toBe(true)
      expect(Buffer.from(base64UrlDecode(node.toString('base64url'))).equals(node)).toBe(true)
      expect(base64UrlEncode(bytes)).toBe(node.toString('base64url'))
    }
  })

  it('reads an attachment chunk, half a megabyte of it, whole', () => {
    const bytes = Uint8Array.from(randomBytes(512 * 1024))
    expect(Buffer.from(base64Decode(Buffer.from(bytes).toString('base64'))).equals(Buffer.from(bytes))).toBe(true)
  })

  it('refuses what is not base64', () => {
    expect(() => base64Decode('ab$c')).toThrow(Base64Error)
    expect(() => base64Decode('中文')).toThrow(Base64Error)
  })

  it('writes and reads UTF-8 as Node does, and refuses a broken sequence', () => {
    const text = 'Antumi 鸿蒙 😀 ü'
    expect(Buffer.from(utf8Encode(text)).equals(Buffer.from(text, 'utf8'))).toBe(true)
    expect(utf8Decode(Buffer.from(text, 'utf8'))).toBe(text)
    expect(() => utf8Decode(Uint8Array.of(0xe4, 0xb8))).toThrow(Utf8Error)
  })
})
