import { describe, expect, it } from 'vitest'
// The hdcd wire format, pinned to bytes captured from the real daemon.
import {
  HDC_VCODE,
  HdcAuthType,
  HdcCommand,
  buildHello,
  buildPublicKeyBody,
  concatBytes,
  decodeSessionHandshake,
  encodeFrame,
  encodeSessionHandshake,
  encodeTlv,
  encodeVarint,
  parseFrame,
  parseTlv,
  utf8Decode,
  utf8Encode,
} from '../../entry/src/main/ets/host/HdcProtocol'

function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function fromHex(text: string): Uint8Array {
  return new Uint8Array(text.match(/../g)!.map((h) => parseInt(h, 16)))
}

describe('utf8', () => {
  it('round-trips ascii, separators and multi-byte text', () => {
    const samples = ['OHOS HDC', 'localhost\f-----BEGIN', '后台服务未运行', '🚀 antumi']
    for (const text of samples) {
      expect(utf8Decode(utf8Encode(text))).toBe(text)
    }
  })

  it('agrees with the platform codec on the PEM shape', () => {
    const pem = '-----BEGIN PUBLIC KEY-----\nMIIBojANBgkqhki\n-----END PUBLIC KEY-----\n'
    expect([...utf8Encode(pem)]).toEqual([...new TextEncoder().encode(pem)])
  })
})

describe('encodeVarint', () => {
  it('encodes small and wide values', () => {
    expect(encodeVarint(0)).toEqual([0])
    expect(encodeVarint(1)).toEqual([1])
    expect(encodeVarint(9)).toEqual([9])
    expect(encodeVarint(1001)).toEqual([0xe9, 0x07])
    expect(encodeVarint(0x7fffffff)).toEqual([0xff, 0xff, 0xff, 0xff, 0x07])
  })
})

describe('session handshake', () => {
  it('round-trips the auth fields', () => {
    const hs = {
      banner: 'OHOS HDC',
      authType: HdcAuthType.PublicKey,
      sessionId: 123456789,
      connectKey: '127.0.0.1:35161',
      buf: encodeTlv('authtype', '1'),
      version: 'Ver: 3.2.0f',
    }
    const back = decodeSessionHandshake(encodeSessionHandshake(hs))
    expect(back.banner).toBe('OHOS HDC')
    expect(back.authType).toBe(3)
    expect(back.sessionId).toBe(123456789)
    expect(back.connectKey).toBe('127.0.0.1:35161')
    expect(hex(back.buf)).toBe(hex(hs.buf))
    expect(back.version).toBe('Ver: 3.2.0f')
  })

  it('decodes the daemon hello the probe captured', () => {
    // Daemon AUTH_PUBLICKEY frame body: banner, authType 3, empty connectKey, authtype TLV.
    const body = fromHex(
      '0a084f484f5320484443' + '1003' + '1800' + '2200' + '2a21' +
      '617574687479706520202020202020203120202020202020202020202020202031')
    const hs = decodeSessionHandshake(body)
    expect(hs.authType).toBe(3)
    expect(hs.buf.length).toBe(33)
    expect(parseTlv(hs.buf)?.authtype).toBe('1')
  })
})

describe('frames', () => {
  it('encodes an execute frame shaped like the real client\'s', () => {
    const frame = encodeFrame(
      { channelId: 3001311698, commandFlag: HdcCommand.UnityExecute, checkSum: 0, vCode: HDC_VCODE },
      new TextEncoder().encode('id'),
    )
    // HW, reserved, version 1, headSize 13, dataSize 2, protect head, then the payload.
    expect(hex(frame)).toBe('4857000001000d0000000208d2c391970b10e907180020096964')
  })

  it('encodes a close ack', () => {
    const frame = encodeFrame(
      { channelId: 0, commandFlag: HdcCommand.ChannelClose, checkSum: 0, vCode: HDC_VCODE },
      new Uint8Array([0]),
    )
    expect(hex(frame)).toBe('4857000001000800000001080010021800200900')
  })

  it('parses back a frame and keeps the rest of the stream', () => {
    const frame = encodeFrame(
      { channelId: 42, commandFlag: HdcCommand.EchoRaw, checkSum: 0, vCode: HDC_VCODE },
      new TextEncoder().encode('out\n'),
    )
    const stream = concatBytes([new Uint8Array([1, 2, 3]), frame, new Uint8Array([9])])
    // Feeding it piecewise returns null until the whole frame arrived.
    expect(parseFrame(stream.subarray(0, 5))).toBeNull()
    const parsed = parseFrame(stream.subarray(3))
    expect(parsed).not.toBeNull()
    expect(parsed!.protect.channelId).toBe(42)
    expect(parsed!.protect.commandFlag).toBe(10)
    expect(new TextDecoder().decode(parsed!.body)).toBe('out\n')
  })

  it('round-trips a daemon auth-ok frame', () => {
    const body = concatBytes([
      encodeSessionHandshake({
        banner: 'OHOS HDC', authType: HdcAuthType.Ok, sessionId: 0, connectKey: '',
        buf: concatBytes([
          encodeTlv('emgmsg', ''), encodeTlv('devname', 'localhost'),
          encodeTlv('daemonauthstatus', 'SUCCESS'), encodeTlv('supportfeatures', 'heartbeat,encrypt_tcp'),
        ]),
        version: 'Ver: 3.2.0f',
      }),
    ])
    const frame = encodeFrame(
      { channelId: 0, commandFlag: HdcCommand.Handshake, checkSum: 0, vCode: HDC_VCODE }, body)
    const parsed = parseFrame(frame)
    expect(parsed!.protect.commandFlag).toBe(1)
    const hs = decodeSessionHandshake(parsed!.body)
    const tlv = parseTlv(hs.buf)
    expect(tlv!.daemonauthstatus).toBe('SUCCESS')
    expect(tlv!['1200']).toBeUndefined()
  })
})

describe('string TLV', () => {
  it('pads tag and length fields to 16 bytes', () => {
    // Captured from the daemon's own hello: authtype=1 as 33 bytes.
    expect(hex(encodeTlv('authtype', '1'))).toBe(
      '617574687479706520202020202020203120202020202020202020202020202031')
  })

  it('parses the daemon feature list', () => {
    const buf = concatBytes([encodeTlv('1200', 'enable'), encodeTlv('supportfeatures', 'heartbeat,encrypt_tcp')])
    expect(parseTlv(buf)).toEqual({ '1200': 'enable', supportfeatures: 'heartbeat,encrypt_tcp' })
  })
})

describe('hello and key body', () => {
  it('builds a hello negotiating RSA_3072_SHA512', () => {
    const hello = buildHello(7, '127.0.0.1:35161')
    const frame = encodeFrame(
      { channelId: 0, commandFlag: HdcCommand.Handshake, checkSum: 0, vCode: HDC_VCODE }, hello)
    const hs = decodeSessionHandshake(parseFrame(frame)!.body)
    expect(hs.banner).toBe('OHOS HDC')
    expect(hs.sessionId).toBe(7)
    expect(hs.version).toBe('Ver: 3.2.0f73c487f8b34a2ba5')
    const tlv = parseTlv(hs.buf)
    expect(tlv!.authtype).toBe('1')
    expect(tlv!.supportfeatures).toBe('Ver: 3.2.0f,TCP,oh,heartbeat')
  })

  it('joins hostname, separator and PEM for the public key message', () => {
    const body = buildPublicKeyBody('localhost', '-----BEGIN')
    expect(new TextDecoder().decode(body)).toBe('localhost\f-----BEGIN')
  })
})
