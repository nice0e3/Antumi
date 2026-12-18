import { sign, type KeyObject } from 'node:crypto'
import {
  BRIDGE_CLOSE, BRIDGE_INVITATION_MAX, BRIDGE_PASS_MAX, base64url, ed25519Verifies, fromBase64url, isBridgeKey, parsedBridgeMessage, validLabel,
  type BridgeRefusal
} from './bridge-protocol'

// A pass: an issuer's word, good for a short while, that one computer key may use a bridge that
// trusts the issuer. It lets a computer reach bridges other than the one it joined, without an
// invitation at each. The bridge checks the signature itself and stores nothing of the issuer but
// its public key.
//
// An invitation is signed the same way under another prefix, so neither can pass for the other. It
// names no key: the bridge binds it to the first computer that shows it, once. The bridge can only
// check one; making one takes the issuer's private key.

export type BridgePassPayload = { v: 1; key: string; name: string; iat: number; exp: number }
export type BridgeInvitationPayload = { v: 1; id: string; name: string; iat: number; exp: number }

// Seconds: clock skew allowed on `iat`, and the longest a pass or an invitation may run.
const SKEW = 300
const LONGEST = 30 * 86_400

const PASS_PREFIX = 'antumi-pass/1\n'
const INVITATION_PREFIX = 'antumi-invite/1\n'

export const isInvitationId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{12}$/.test(value)

function signed(prefix: string, payload: object, issuer: KeyObject): string {
  const encoded = base64url(Buffer.from(JSON.stringify({ v: 1, ...payload }), 'utf8'))
  return `${encoded}.${base64url(sign(null, Buffer.from(`${prefix}${encoded}`, 'utf8'), issuer))}`
}

export function signPass(payload: Omit<BridgePassPayload, 'v'>, issuer: KeyObject): string {
  return signed(PASS_PREFIX, payload, issuer)
}

export function signInvitation(payload: Omit<BridgeInvitationPayload, 'v'>, issuer: KeyObject): string {
  return signed(INVITATION_PREFIX, payload, issuer)
}

type Signed = { payload: Record<string, unknown>; name: string; iat: number; exp: number; verifies: (issuer: string) => boolean }

// The payload of a well-formed `text`, version 1 with a lifetime in bounds, and a check of its
// signature under `prefix`; null if any of that is wrong.
function readSigned(text: string, max: number, prefix: string): Signed | null {
  const parts = text.length <= max ? text.split('.') : []
  const [encoded, signature] = parts
  if (parts.length !== 2 || !encoded || !/^[A-Za-z0-9_-]+$/.test(encoded) || !signature || !/^[A-Za-z0-9_-]{86}$/.test(signature)) return null
  const payload = parsedBridgeMessage(fromBase64url(encoded).toString('utf8'))
  if (!payload || payload.v !== 1) return null
  const { name, iat, exp } = payload
  if (!validLabel(name) || typeof iat !== 'number' || typeof exp !== 'number' || !Number.isSafeInteger(iat) || !Number.isSafeInteger(exp) || exp - iat > LONGEST) return null
  return { payload, name, iat, exp, verifies: (issuer) => ed25519Verifies(issuer, `${prefix}${encoded}`, signature) }
}

function inTime({ iat, exp }: Signed, now: number): boolean {
  const seconds = Math.floor(now / 1000)
  return iat - SKEW <= seconds && seconds < exp
}

export type VerifiedPass = { issuer: string; name: string; exp: number }

// Whether `pass` lets `key` in at `now` (ms) under one of `issuers`. Anything wrong with it but the
// time is `pass-invalid`; the time alone, `pass-expired`, so the computer knows a fresh one will do.
export function verifyPass(pass: string, key: string, issuers: string[], now: number): VerifiedPass | { refusal: BridgeRefusal } {
  const invalid = { refusal: BRIDGE_CLOSE.passInvalid }
  const read = readSigned(pass, BRIDGE_PASS_MAX, PASS_PREFIX)
  if (!read || read.payload.key !== key || !isBridgeKey(read.payload.key)) return invalid
  const issuer = issuers.find(read.verifies)
  if (!issuer) return invalid
  if (!inTime(read, now)) return { refusal: BRIDGE_CLOSE.passExpired }
  return { issuer, name: read.name, exp: read.exp * 1000 }
}

export type VerifiedInvitation = { issuer: string; id: string; name: string; exp: number }

// Whether `invitation` is good at `now` (ms) under one of `issuers`, those that may invite. Whether
// its id was spent is the bridge's to know. Refused as `token-invalid`, or `token-expired` when only
// the time is wrong.
export function verifyInvitation(invitation: string, issuers: string[], now: number): VerifiedInvitation | { refusal: BridgeRefusal } {
  const invalid = { refusal: BRIDGE_CLOSE.tokenInvalid }
  const read = readSigned(invitation, BRIDGE_INVITATION_MAX, INVITATION_PREFIX)
  const id = read?.payload.id
  if (!read || !isInvitationId(id)) return invalid
  const issuer = issuers.find(read.verifies)
  if (!issuer) return invalid
  if (!inTime(read, now)) return { refusal: BRIDGE_CLOSE.tokenExpired }
  return { issuer, id, name: read.name, exp: read.exp * 1000 }
}
