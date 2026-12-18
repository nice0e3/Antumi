// The wire protocol hdcd speaks on 127.0.0.1:8710-style TCP connections, as far as this app needs
// it: authenticate with an RSA-3072 key, run one shell command, read its output. Plain TypeScript
// so it runs under vitest while the ArkTS client uses it on device.

export const HDC_PORT = 35161;

export enum HdcCommand {
  Handshake = 1,
  ChannelClose = 2,
  Echo = 9,
  EchoRaw = 10,
  UnityExecute = 1001,
}

export enum HdcAuthType {
  None = 0,
  Token = 1,
  Signature = 2,
  PublicKey = 3,
  Ok = 4,
  Fail = 5,
}

// The daemon asks the user to allow an unknown key, and refuses one the user rejected.
export const EMG_DIALOG_PENDING = 'E000002';
export const EMG_REFUSED = 'E000003';
export const EMG_BAD_SIGNATURE = 'E000010';

export interface SessionHandshake {
  banner: string;
  authType: number;
  sessionId: number;
  connectKey: string;
  buf: Uint8Array;
  version: string;
}

export interface PayloadProtect {
  channelId: number;
  commandFlag: number;
  checkSum: number;
  vCode: number;
}

export interface HdcFrame {
  protect: PayloadProtect;
  body: Uint8Array;
  // Bytes the frame occupied in the buffer it was parsed from; the reader drops this many.
  total: number;
}

// The host half of every frame: flag, reserved, version, then big-endian head and data sizes.
const HEAD_PREFIX = 'HW';
const HEAD_VERSION = 1;
const HEAD_FIXED = 11;
export const HDC_VCODE = 9;

export function encodeVarint(value: number): number[] {
  const out: number[] = [];
  let v = value;
  do {
    let byte = v % 128;
    v = Math.floor(v / 128);
    if (v > 0) byte += 128;
    out.push(byte);
  } while (v > 0);
  return out;
}

// UTF-8 without TextEncoder: ArkTS has no global codec, and Node's differs by import, so the
// bytes come from the encoding itself.
export function utf8Encode(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    let code = text.charCodeAt(i);
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      // A surrogate pair is one code point; both halves are consumed here.
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
        i += 1;
        out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      } else {
        out.push(0xef, 0xbf, 0xbd);
      }
    } else if (code >= 0xd800 && code <= 0xdfff) {
      out.push(0xef, 0xbf, 0xbd);
    } else {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return new Uint8Array(out);
}

export function utf8Decode(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const byte = byteAt(bytes, i);
    let code = 0;
    let extra = 0;
    if (byte < 0x80) {
      code = byte;
    } else if (byte >= 0xc0 && byte < 0xe0) {
      code = byte & 0x1f;
      extra = 1;
    } else if (byte >= 0xe0 && byte < 0xf0) {
      code = byte & 0x0f;
      extra = 2;
    } else if (byte >= 0xf0 && byte < 0xf8) {
      code = byte & 0x07;
      extra = 3;
    } else {
      code = 0xfffd;
    }
    for (let n = 0; n < extra; n += 1) {
      const cont = byteAt(bytes, i + 1 + n);
      code = code * 64 + (cont & 0x3f);
    }
    i += 1 + extra;
    if (code > 0xffff) {
      const wide = code - 0x10000;
      out += String.fromCharCode(0xd800 + (wide >> 10), 0xdc00 + (wide & 0x3ff));
    } else {
      out += String.fromCharCode(code);
    }
  }
  return out;
}

function fieldVarint(field: number, value: number): number[] {
  return [...encodeVarint((field << 3) | 0), ...encodeVarint(value)];
}

function fieldBytes(field: number, bytes: Uint8Array): number[] {
  return [...encodeVarint((field << 3) | 2), ...encodeVarint(bytes.length), ...bytes];
}

function fieldString(field: number, text: string): number[] {
  const bytes = utf8Encode(text);
  return [...encodeVarint((field << 3) | 2), ...encodeVarint(bytes.length), ...bytes];
}

export function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function encodeSessionHandshake(hs: SessionHandshake): Uint8Array {
  return concatBytes([
    new Uint8Array(fieldString(1, hs.banner)),
    new Uint8Array(fieldVarint(2, hs.authType)),
    new Uint8Array(fieldVarint(3, hs.sessionId)),
    new Uint8Array(fieldString(4, hs.connectKey)),
    new Uint8Array(fieldBytes(5, hs.buf)),
    new Uint8Array(fieldString(6, hs.version)),
  ]);
}

function byteAt(buf: Uint8Array, pos: number): number {
  const byte = buf[pos];
  if (byte === undefined) throw new Error('hdc truncated message');
  return byte;
}

export function decodeSessionHandshake(body: Uint8Array): SessionHandshake {
  const hs: SessionHandshake = {
    banner: '', authType: 0, sessionId: 0, connectKey: '', buf: new Uint8Array(0), version: '',
  };
  let pos = 0;
  const readVarint = (): number => {
    let value = 0;
    let shift = 0;
    for (;;) {
      const byte = byteAt(body, pos);
      pos += 1;
      value += (byte & 0x7f) * 2 ** shift;
      shift += 7;
      if ((byte & 0x80) === 0) return value;
    }
  };
  while (pos < body.length) {
    const key = byteAt(body, pos);
    pos += 1;
    const field = key >> 3;
    if ((key & 7) === 0) {
      const value = readVarint();
      if (field === 2) hs.authType = value;
      else if (field === 3) hs.sessionId = value;
    } else if ((key & 7) === 2) {
      const len = readVarint();
      const value = body.subarray(pos, pos + len);
      pos += len;
      if (field === 1) hs.banner = utf8Decode(value);
      else if (field === 4) hs.connectKey = utf8Decode(value);
      else if (field === 5) hs.buf = value;
      else if (field === 6) hs.version = utf8Decode(value);
    } else {
      throw new Error(`hdc handshake wire type ${key & 7}`);
    }
  }
  return hs;
}

export function encodeFrame(protect: PayloadProtect, body: Uint8Array): Uint8Array {
  const head = concatBytes([
    new Uint8Array(fieldVarint(1, protect.channelId)),
    new Uint8Array(fieldVarint(2, protect.commandFlag)),
    new Uint8Array(fieldVarint(3, protect.checkSum)),
    new Uint8Array(fieldVarint(4, protect.vCode)),
  ]);
  const out = new Uint8Array(HEAD_FIXED + head.length + body.length);
  out[0] = HEAD_PREFIX.charCodeAt(0);
  out[1] = HEAD_PREFIX.charCodeAt(1);
  out[4] = HEAD_VERSION;
  out[5] = head.length >> 8;
  out[6] = head.length & 0xff;
  new DataView(out.buffer).setUint32(7, body.length);
  out.set(head, HEAD_FIXED);
  out.set(body, HEAD_FIXED + head.length);
  return out;
}

// Returns the first complete frame, or null when the buffer holds less than one. Nothing is
// consumed from `data`; the caller drops `total` bytes after each parsed frame.
export function parseFrame(data: Uint8Array): HdcFrame | null {
  if (data.length < HEAD_FIXED) return null;
  if (data[0] !== HEAD_PREFIX.charCodeAt(0) || data[1] !== HEAD_PREFIX.charCodeAt(1)) {
    throw new Error('hdc frame flag mismatch');
  }
  const headSize = (byteAt(data, 5) << 8) | byteAt(data, 6);
  const dataSize = new DataView(data.buffer, data.byteOffset).getUint32(7);
  const total = HEAD_FIXED + headSize + dataSize;
  if (data.length < total) return null;
  let pos = HEAD_FIXED;
  const protect: PayloadProtect = { channelId: 0, commandFlag: 0, checkSum: 0, vCode: 0 };
  while (pos < HEAD_FIXED + headSize) {
    const key = byteAt(data, pos);
    pos += 1;
    const field = key >> 3;
    if ((key & 7) !== 0) throw new Error(`hdc frame wire type ${key & 7}`);
    let value = 0;
    let shift = 0;
    for (;;) {
      const byte = byteAt(data, pos);
      pos += 1;
      value += (byte & 0x7f) * 2 ** shift;
      shift += 7;
      if ((byte & 0x80) === 0) break;
    }
    if (field === 1) protect.channelId = value;
    else if (field === 2) protect.commandFlag = value;
    else if (field === 3) protect.checkSum = value;
    else if (field === 4) protect.vCode = value;
  }
  return { protect, body: data.slice(HEAD_FIXED + headSize, total), total };
}

// The 16+16 byte space-padded tag/length records the daemon uses in auth payloads.
const TLV_FIELD = 16;

export function encodeTlv(tag: string, value: string): Uint8Array {
  const valueBytes = utf8Encode(value);
  const out = new Uint8Array(TLV_FIELD * 2 + valueBytes.length);
  out.fill(0x20);
  out.set(utf8Encode(tag), 0);
  out.set(utf8Encode(String(valueBytes.length)), TLV_FIELD);
  out.set(valueBytes, TLV_FIELD * 2);
  return out;
}

export function parseTlv(buf: Uint8Array): Record<string, string> | null {
  const map: Record<string, string> = {};
  let pos = 0;
  while (pos + TLV_FIELD * 2 <= buf.length) {
    const tag = utf8Decode(buf.subarray(pos, pos + TLV_FIELD)).trim();
    pos += TLV_FIELD;
    const len = Number(utf8Decode(buf.subarray(pos, pos + TLV_FIELD)).trim());
    pos += TLV_FIELD;
    if (!Number.isInteger(len) || len < 0 || pos + len > buf.length) return null;
    map[tag] = utf8Decode(buf.subarray(pos, pos + len));
    pos += len;
  }
  return pos === buf.length ? map : null;
}

// Mirrors what a real hdc client sends, down to the feature list the daemon echoes back.
export const HDC_SUPPORT_FEATURES = 'Ver: 3.2.0f,TCP,oh,heartbeat';
export const HDC_VERSION = 'Ver: 3.2.0f73c487f8b34a2ba5';

export function buildHello(sessionId: number, connectKey: string): Uint8Array {
  return encodeSessionHandshake({
    banner: 'OHOS HDC',
    authType: HdcAuthType.None,
    sessionId,
    connectKey,
    buf: concatBytes([encodeTlv('authtype', '1'), encodeTlv('supportfeatures', HDC_SUPPORT_FEATURES)]),
    version: HDC_VERSION,
  });
}

// The auth payload for our public key: hostname, the daemon's field separator, then the PEM.
export const HDC_FIELD_SEPARATOR = '\f';

export function buildPublicKeyBody(hostname: string, publicKeyPem: string): Uint8Array {
  return utf8Encode(hostname + HDC_FIELD_SEPARATOR + publicKeyPem);
}
