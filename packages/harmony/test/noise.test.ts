import { randomBytes as nodeRandom } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as protocolNoise from '../../protocol/src/mobile/noise'
import { NoiseHandshake, keyPairFromPrivate, type NoisePattern } from '../entry/src/main/ets/link/noise'

// The phone's Noise (packages/harmony) against the cacophony vectors protocol is checked against,
// and against protocol's own implementation, which core's gateway runs.

type Vector = {
  protocol_name: string
  init_prologue: string
  init_static: string
  init_ephemeral: string
  init_psks?: string[]
  resp_prologue: string
  resp_static: string
  resp_ephemeral: string
  resp_psks?: string[]
  handshake_hash: string
  messages: { payload: string; ciphertext: string }[]
}

const vectors: Vector[] = JSON.parse(readFileSync(new URL('../../protocol/src/mobile/noise-vectors.json', import.meta.url), 'utf8')).vectors
const bytes = (text: string): Uint8Array => Uint8Array.from(Buffer.from(text, 'hex'))
const hex = (data: Uint8Array): string => Buffer.from(data).toString('hex')
const random = (length: number): Uint8Array => Uint8Array.from(nodeRandom(length))

describe('the phone\'s Noise against the cacophony vectors', () => {
  it.each(vectors.map((vector) => [vector.protocol_name, vector] as const))('%s', (_name, vector) => {
    const pattern: NoisePattern = vector.protocol_name.includes('psk3') ? 'XXpsk3' : 'XX'
    const initiator = new NoiseHandshake({
      pattern, initiator: true, prologue: bytes(vector.init_prologue), staticKey: keyPairFromPrivate(bytes(vector.init_static)),
      ephemeral: keyPairFromPrivate(bytes(vector.init_ephemeral)), ...(vector.init_psks ? { psk: bytes(vector.init_psks[0]!) } : {})
    })
    const responder = new NoiseHandshake({
      pattern, initiator: false, prologue: bytes(vector.resp_prologue), staticKey: keyPairFromPrivate(bytes(vector.resp_static)),
      ephemeral: keyPairFromPrivate(bytes(vector.resp_ephemeral)), ...(vector.resp_psks ? { psk: bytes(vector.resp_psks[0]!) } : {})
    })
    vector.messages.slice(0, 3).forEach((message, index) => {
      const [writer, reader] = index % 2 === 0 ? [initiator, responder] : [responder, initiator]
      const sent = writer.writeMessage(bytes(message.payload))
      expect(hex(sent)).toBe(message.ciphertext)
      expect(hex(reader.readMessage(sent))).toBe(message.payload)
    })
    expect(hex(initiator.handshakeHash)).toBe(vector.handshake_hash)
    const i = initiator.split()
    const r = responder.split()
    vector.messages.slice(3).forEach((message, index) => {
      const [send, receive] = index % 2 === 0 ? [r.send, i.receive] : [i.send, r.receive]
      const sent = send.encrypt(bytes(message.payload))
      expect(hex(sent)).toBe(message.ciphertext)
      expect(hex(receive.decrypt(sent))).toBe(message.payload)
    })
  })
})

describe('the phone\'s Noise with core\'s', () => {
  it.each(['XX', 'XXpsk3'] as const)('completes %s with protocol as the responder, and both read each other', (pattern) => {
    const prologue = new TextEncoder().encode('antumi-mobile/1/pair/abc')
    const psk = random(32)
    const phone = new NoiseHandshake({ pattern, initiator: true, prologue, staticKey: keyPairFromPrivate(random(32)), random, ...(pattern === 'XXpsk3' ? { psk } : {}) })
    const computerKey = protocolNoise.generateKeyPair()
    const computer = new protocolNoise.NoiseHandshake({ pattern, initiator: false, prologue, staticKey: computerKey, ...(pattern === 'XXpsk3' ? { psk } : {}) })
    computer.readMessage(phone.writeMessage())
    phone.readMessage(computer.writeMessage())
    const hello = new TextEncoder().encode('{"name":"HarmonyOS phone","platform":"other","app":"harmony"}')
    expect(new TextDecoder().decode(computer.readMessage(phone.writeMessage(hello)))).toBe(new TextDecoder().decode(hello))
    expect(hex(phone.remoteStatic!)).toBe(hex(computerKey.publicKey))
    expect(hex(phone.handshakeHash)).toBe(hex(computer.handshakeHash))
    const p = phone.split()
    const c = computer.split()
    const up = random(1000)
    const down = random(70000)
    expect(hex(c.receive.decrypt(p.send.encrypt(up)))).toBe(hex(up))
    expect(hex(p.receive.decrypt(c.send.encrypt(down.subarray(0, 60000))))).toBe(hex(down.subarray(0, 60000)))
  })

  it('fails the pairing handshake when the one-time secret differs', () => {
    const prologue = new TextEncoder().encode('antumi-mobile/1/pair/abc')
    const phone = new NoiseHandshake({ pattern: 'XXpsk3', initiator: true, prologue, staticKey: keyPairFromPrivate(random(32)), random, psk: random(32) })
    const computer = new protocolNoise.NoiseHandshake({ pattern: 'XXpsk3', initiator: false, prologue, staticKey: protocolNoise.generateKeyPair(), psk: random(32) })
    computer.readMessage(phone.writeMessage())
    phone.readMessage(computer.writeMessage())
    expect(() => computer.readMessage(phone.writeMessage())).toThrow(protocolNoise.NoiseError)
  })
})
