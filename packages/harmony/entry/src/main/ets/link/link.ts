import { concatBytes, utf8Decode, utf8Encode, Utf8Error } from './bytes'
import { blake2s } from './crypto/blake2s'
import { NOISE_MAX_MESSAGE, NoiseError } from './noise'
import type { NoiseTransport } from './noise'

// One encrypted link between the phone and the gateway, after the handshake: frames go as chunks
// of one flag byte (1 = last), a big-endian u32 sequence number and up to CHUNK_BYTES of UTF-8.
// The same as packages/protocol/src/mobile/link.ts.

export const CHUNK_BYTES = 60 * 1024
export const MAX_FRAME_BYTES = 8 * 1024 * 1024
export const FRAME_TIMEOUT_MS = 30000
const HEADER_BYTES = 5
const TAG_BYTES = 16

export interface LinkSocket {
  send(data: Uint8Array): void
  close(): void
}

export type Clock = () => number
export type ReceiveTimeout = 'whole-frame' | 'between-chunks'

export class MobileLink {
  private readonly socket: LinkSocket
  private readonly transport: NoiseTransport
  private readonly now: Clock
  private readonly receiveTimeout: ReceiveTimeout
  private sent: number = 0
  private received: number = 0
  private parts: Uint8Array[] = []
  private size: number = 0
  private deadline: number = -1

  constructor(socket: LinkSocket, transport: NoiseTransport, now: Clock = Date.now, receiveTimeout: ReceiveTimeout = 'whole-frame') {
    this.socket = socket
    this.transport = transport
    this.now = now
    this.receiveTimeout = receiveTimeout
  }

  send(text: string): void {
    const bytes = utf8Encode(text)
    if (bytes.length > MAX_FRAME_BYTES) throw new NoiseError('frame too large')
    let offset = 0
    do {
      const piece = bytes.subarray(offset, offset + CHUNK_BYTES)
      offset += piece.length
      const chunk = new Uint8Array(HEADER_BYTES + piece.length)
      chunk[0] = offset >= bytes.length ? 1 : 0
      new DataView(chunk.buffer).setUint32(1, this.sent)
      this.sent += 1
      chunk.set(piece, HEADER_BYTES)
      this.socket.send(this.transport.send.encrypt(chunk))
    } while (offset < bytes.length)
  }

  // A whole frame once its last chunk is in, else null. Throws on anything out of order, too big
  // or forged; the caller then closes the socket.
  receive(data: Uint8Array): string | null {
    if (data.length > NOISE_MAX_MESSAGE || data.length < HEADER_BYTES + TAG_BYTES) throw new NoiseError('bad chunk size')
    if (this.stale()) throw new NoiseError('frame took too long')
    const chunk = this.transport.receive.decrypt(data)
    const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    const flags = view.getUint8(0)
    if (view.getUint32(1) !== this.received) throw new NoiseError('chunk out of order')
    this.received += 1
    const piece = chunk.subarray(HEADER_BYTES)
    this.size += piece.length
    if (this.size > MAX_FRAME_BYTES) throw new NoiseError('frame too large')
    this.parts.push(piece)
    if ((flags & 1) === 0) {
      if (this.deadline < 0 || this.receiveTimeout === 'between-chunks') this.deadline = this.now() + FRAME_TIMEOUT_MS
      return null
    }
    const whole = concatBytes(this.parts)
    this.parts = []
    this.size = 0
    this.deadline = -1
    try {
      return utf8Decode(whole)
    } catch (error) {
      if (error instanceof Utf8Error) throw new NoiseError('frame is not UTF-8')
      throw error
    }
  }

  // A frame begun and not finished in time.
  stale(): boolean {
    return this.deadline >= 0 && this.now() > this.deadline
  }

  close(): void {
    this.socket.close()
  }
}

// The code a pairing shows on both screens, from the handshake hash: the same on both sides only
// when nobody sat between them.
export function pairingConfirmationCode(handshakeHash: Uint8Array): string {
  const digest = blake2s(handshakeHash, utf8Encode('antumi-pair-code'))
  const value = new DataView(digest.buffer, digest.byteOffset, 4).getUint32(0)
  const code = String(value % 1000000)
  return '000000'.slice(code.length) + code
}
