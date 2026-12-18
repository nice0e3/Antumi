import { sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { signInvitation, signPass, verifyInvitation, verifyPass } from './bridge-pass'
import { BRIDGE_CLOSE, base64url } from './bridge-protocol'
import { bridgeIdentity } from './fake-bridge-computer'

const NOW = 1_800_000_000_000
const SECONDS = NOW / 1000
const DAY = 86_400

describe('a pass', () => {
  const issuer = bridgeIdentity()
  const computer = bridgeIdentity()
  const fields = { key: computer.key, name: 'u-1a2b3c', iat: SECONDS, exp: SECONDS + 2 * DAY }

  it('lets its computer in under a trusted issuer until it runs out', () => {
    const pass = signPass(fields, issuer.privateKey)
    expect(verifyPass(pass, computer.key, [bridgeIdentity().key, issuer.key], NOW)).toEqual({ issuer: issuer.key, name: 'u-1a2b3c', exp: (SECONDS + 2 * DAY) * 1000 })
    // Five minutes of skew on when it was issued.
    expect(verifyPass(signPass({ ...fields, iat: SECONDS + 299 }, issuer.privateKey), computer.key, [issuer.key], NOW)).toMatchObject({ issuer: issuer.key })
  })

  it('is invalid when anything but the time is wrong', () => {
    const pass = signPass(fields, issuer.privateKey)
    const invalid = { refusal: BRIDGE_CLOSE.passInvalid }
    expect(verifyPass(pass, computer.key, [bridgeIdentity().key], NOW)).toEqual(invalid)
    expect(verifyPass(pass, bridgeIdentity().key, [issuer.key], NOW)).toEqual(invalid)
    expect(verifyPass(signPass(fields, bridgeIdentity().privateKey), computer.key, [issuer.key], NOW)).toEqual(invalid)
    expect(verifyPass(signPass({ ...fields, exp: SECONDS + 31 * DAY }, issuer.privateKey), computer.key, [issuer.key], NOW)).toEqual(invalid)
    expect(verifyPass(signPass({ ...fields, name: '' }, issuer.privateKey), computer.key, [issuer.key], NOW)).toEqual(invalid)
    expect(verifyPass('garbled', computer.key, [issuer.key], NOW)).toEqual(invalid)
    expect(verifyPass(`${pass}.more`, computer.key, [issuer.key], NOW)).toEqual(invalid)
    expect(verifyPass(`${pass}${'x'.repeat(1024)}`, computer.key, [issuer.key], NOW)).toEqual(invalid)
    // Another version, signed as this one is.
    const encoded = base64url(Buffer.from(JSON.stringify({ ...fields, v: 2 })))
    const other = `${encoded}.${base64url(sign(null, Buffer.from(`antumi-pass/1\n${encoded}`), issuer.privateKey))}`
    expect(verifyPass(other, computer.key, [issuer.key], NOW)).toEqual(invalid)
    // Its payload changed after signing.
    const [, signature] = pass.split('.')
    const forged = `${base64url(Buffer.from(JSON.stringify({ v: 1, ...fields, exp: SECONDS + 9 * DAY })))}.${signature}`
    expect(verifyPass(forged, computer.key, [issuer.key], NOW)).toEqual(invalid)
  })

  it('is expired when only the time is wrong', () => {
    const expired = { refusal: BRIDGE_CLOSE.passExpired }
    expect(verifyPass(signPass(fields, issuer.privateKey), computer.key, [issuer.key], NOW + 2 * DAY * 1000)).toEqual(expired)
    expect(verifyPass(signPass({ ...fields, iat: SECONDS + 301 }, issuer.privateKey), computer.key, [issuer.key], NOW)).toEqual(expired)
  })
})

describe('an invitation', () => {
  const issuer = bridgeIdentity()
  const fields = { id: 'Inv_ite-0123', name: 'studio', iat: SECONDS, exp: SECONDS + 7 * DAY }

  it('is good under an issuer that may invite until it runs out', () => {
    const invitation = signInvitation(fields, issuer.privateKey)
    expect(invitation.length).toBeLessThanOrEqual(600)
    expect(verifyInvitation(invitation, [bridgeIdentity().key, issuer.key], NOW)).toEqual({ issuer: issuer.key, id: 'Inv_ite-0123', name: 'studio', exp: (SECONDS + 7 * DAY) * 1000 })
    expect(verifyInvitation(signInvitation({ ...fields, iat: SECONDS + 299 }, issuer.privateKey), [issuer.key], NOW)).toMatchObject({ id: 'Inv_ite-0123' })
  })

  it('is invalid when anything but the time is wrong, and expired when only the time is', () => {
    const invitation = signInvitation(fields, issuer.privateKey)
    const invalid = { refusal: BRIDGE_CLOSE.tokenInvalid }
    expect(verifyInvitation(invitation, [], NOW)).toEqual(invalid)
    expect(verifyInvitation(invitation, [bridgeIdentity().key], NOW)).toEqual(invalid)
    for (const id of ['short', 'Inv_ite-01234', 'Inv.ite-0123', 7]) expect(verifyInvitation(signInvitation({ ...fields, id: String(id) }, issuer.privateKey), [issuer.key], NOW), String(id)).toEqual(invalid)
    expect(verifyInvitation(signInvitation({ ...fields, exp: SECONDS + 31 * DAY }, issuer.privateKey), [issuer.key], NOW)).toEqual(invalid)
    expect(verifyInvitation(signInvitation({ ...fields, name: ' padded' }, issuer.privateKey), [issuer.key], NOW)).toEqual(invalid)
    expect(verifyInvitation(signInvitation({ ...fields, name: 'n'.repeat(400) }, issuer.privateKey), [issuer.key], NOW)).toEqual(invalid)
    expect(verifyInvitation('garbled', [issuer.key], NOW)).toEqual(invalid)
    const [, signature] = invitation.split('.')
    const forged = `${base64url(Buffer.from(JSON.stringify({ v: 1, ...fields, name: 'other' })))}.${signature}`
    expect(verifyInvitation(forged, [issuer.key], NOW)).toEqual(invalid)
    const expired = { refusal: BRIDGE_CLOSE.tokenExpired }
    expect(verifyInvitation(invitation, [issuer.key], NOW + 7 * DAY * 1000)).toEqual(expired)
    expect(verifyInvitation(signInvitation({ ...fields, iat: SECONDS + 301 }, issuer.privateKey), [issuer.key], NOW)).toEqual(expired)
  })

  it('is never taken for a pass, nor a pass for it', () => {
    const computer = bridgeIdentity()
    const pass = signPass({ key: computer.key, name: 'u-1a2b3c', iat: SECONDS, exp: SECONDS + DAY }, issuer.privateKey)
    expect(verifyInvitation(pass, [issuer.key], NOW)).toEqual({ refusal: BRIDGE_CLOSE.tokenInvalid })
    // The same payload a pass would carry, signed as an invitation.
    const both = { ...fields, key: computer.key }
    expect(verifyPass(signInvitation(both, issuer.privateKey), computer.key, [issuer.key], NOW)).toEqual({ refusal: BRIDGE_CLOSE.passInvalid })
    expect(verifyInvitation(signPass(both, issuer.privateKey), [issuer.key], NOW)).toEqual({ refusal: BRIDGE_CLOSE.tokenInvalid })
  })
})
