import { createHash, sign } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BridgeAdmission, readBridgeState, readHello, writeBridgeFile, type ParsedHello } from './bridge-admission'
import { signInvitation, signPass } from './bridge-pass'
import { BRIDGE_CLOSE, base64url, bridgeCodeKey, bridgeCodeProof, bridgeSignedText } from './bridge-protocol'
import { bridgeIdentity, type BridgeIdentity } from './fake-bridge-computer'

const DAY = 86_400_000
const NOW = 1_800_000_000_000
const LEGACY = 'AAAAAAAAAAAAAAAAAAAAAA'

describe('the bridge\'s admission', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  function dataDir(): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-bridge-'))
    dirs.push(dir)
    return dir
  }

  it('reads what a version 1 bridge wrote, and forgets only unnamed computers unseen for half a year', () => {
    const dir = dataDir()
    writeFileSync(path.join(dir, 'computers.json'), JSON.stringify({
      recent: { hash: 'h1', seenAt: NOW - DAY },
      stale: { hash: 'h2', seenAt: NOW - 200 * DAY },
      named: { key: 'k', label: 'bob', source: 'token', seenAt: NOW - 200 * DAY },
      gone: { key: 'k2', seenAt: NOW - 400 * DAY, removed: NOW - 300 * DAY },
      broken: { seenAt: NOW }
    }))
    const { records, config, invites } = readBridgeState(dir, NOW)
    expect(Object.keys(records).sort()).toEqual(['gone', 'named', 'recent'])
    expect(records.recent).toEqual({ hash: 'h1', seenAt: NOW - DAY, source: 'legacy' })
    expect(config).toEqual({ mode: 'open' })
    expect(invites).toEqual({})
  })

  it('keeps names unique among computers, and finds a computer by name or id', () => {
    const admission = new BridgeAdmission({
      now: () => NOW,
      records: { one: { key: 'a', label: 'twin', seenAt: NOW }, two: { key: 'b', label: 'twin', seenAt: NOW }, three: { key: 'c', label: 'solo', seenAt: NOW } }
    })
    expect(() => admission.rename('one', 'solo')).toThrow(expect.objectContaining({ code: 'label-taken' }))
    expect(() => admission.rename('one', ' padded')).toThrow(expect.objectContaining({ code: 'invalid' }))
    expect(() => admission.find('twin')).toThrow(expect.objectContaining({ code: 'ambiguous' }))
    expect(() => admission.find('nobody')).toThrow(expect.objectContaining({ code: 'not-found' }))
    expect(admission.find('solo')).toBe('three')
    expect(admission.find('one')).toBe('one')
    expect(admission.rename('one', 'first')).toEqual({ id: 'one', label: 'first' })
    expect(admission.find('twin')).toBe('two')
    // A removed computer's name is free again.
    admission.remove('solo')
    expect(admission.rename('two', 'solo')).toEqual({ id: 'two', label: 'solo' })
  })

  it('reads both versions of the hello, and nothing else', () => {
    const secret = 's'.repeat(40)
    expect(readHello(JSON.stringify({ secret }))).toEqual({ version: 1, secret })
    const key = 'k'.repeat(43)
    const signature = 'g'.repeat(86)
    expect(readHello(JSON.stringify({ type: 'hello', key, signature, token: 't', pass: 'p' }))).toEqual({ version: 2, key, signature, token: 't', pass: 'p' })
    expect(readHello(JSON.stringify({ type: 'hello', key, signature, pass: 7 }))).toBeNull()
    expect(readHello(JSON.stringify({ type: 'hello', key, signature, pass: 'p'.repeat(1025) }))).toBeNull()
    expect(readHello(JSON.stringify({ type: 'hello', key, signature, code: 'c'.repeat(43) }))).toEqual({ version: 2, key, signature, code: 'c'.repeat(43) })
    expect(readHello(JSON.stringify({ type: 'hello', key, signature, code: 7 }))).toBeNull()
    expect(readHello(JSON.stringify({ type: 'hello', key, signature, code: 'c'.repeat(65) }))).toBeNull()
    expect(readHello(JSON.stringify({ type: 'hello', key: 'short', signature }))).toBeNull()
    expect(readHello('not json')).toBeNull()
  })

  function hello(who: BridgeIdentity, purpose: string, pass?: string, token?: string): ParsedHello {
    const signature = base64url(sign(null, Buffer.from(bridgeSignedText('bridge', who.id, 'n', purpose)), who.privateKey))
    return { version: 2, key: who.key, signature, ...(pass ? { pass } : {}), ...(token ? { token } : {}) }
  }

  const joining = { host: 'bridge', nonce: 'n', purpose: 'computer' }
  const SECONDS = NOW / 1000

  function invitation(issuer: BridgeIdentity, fields: { id?: string; name?: string; iat?: number; exp?: number } = {}): string {
    return signInvitation({ id: 'Invitation_1', name: 'studio', iat: SECONDS, exp: SECONDS + 7 * 86_400, ...fields }, issuer.privateKey)
  }

  describe('by invitation', () => {
    it('lets a computer in once, names it, and remembers the spent id on disk until the invitation runs out, across a restart', () => {
      const dir = dataDir()
      const issuer = bridgeIdentity()
      const persist = (file: Parameters<typeof writeBridgeFile>[1], state: Parameters<typeof writeBridgeFile>[2]) => writeBridgeFile(dir, file, state)
      const admission = new BridgeAdmission({ now: () => NOW, persist })
      admission.setMode('token')
      admission.addIssuer(issuer.key, undefined, true)
      const token = invitation(issuer)
      const who = bridgeIdentity()
      expect(admission.admit(who.id, hello(who, 'computer', undefined, token), joining)).toEqual({
        record: { key: who.key, label: 'studio', source: 'token', invite: 'Invitation_1', seenAt: NOW, addedAt: NOW }
      })
      const exp = (SECONDS + 7 * 86_400) * 1000
      expect(JSON.parse(readFileSync(path.join(dir, 'invites.json'), 'utf8'))).toEqual({ Invitation_1: exp })
      // Its key alone from then on, with or without the invitation.
      expect(admission.admit(who.id, hello(who, 'computer', undefined, token), joining)).toHaveProperty('record')
      const other = bridgeIdentity()
      expect(admission.admit(other.id, hello(other, 'computer', undefined, token), joining)).toEqual({ refusal: BRIDGE_CLOSE.tokenInvalid })
      const state = readBridgeState(dir, NOW)
      expect(state.records[who.id]).toMatchObject({ label: 'studio', source: 'token', invite: 'Invitation_1' })
      const restarted = new BridgeAdmission({ ...state, now: () => NOW })
      expect(restarted.admit(other.id, hello(other, 'computer', undefined, token), joining)).toEqual({ refusal: BRIDGE_CLOSE.tokenInvalid })
      expect(readBridgeState(dir, exp).invites).toEqual({})
    })

    it('refuses one that ran out, one by an issuer that may not invite, and a pass in its place, spending nothing', () => {
      const inviting = bridgeIdentity()
      const passing = bridgeIdentity()
      const admission = new BridgeAdmission({ now: () => NOW, config: { mode: 'token', issuers: [{ key: inviting.key, invites: true }, { key: passing.key }] } })
      const who = bridgeIdentity()
      const admit = (token: string) => admission.admit(who.id, hello(who, 'computer', undefined, token), joining)
      expect(admit(invitation(inviting, { iat: SECONDS - 8 * 86_400, exp: SECONDS - 86_400 }))).toEqual({ refusal: BRIDGE_CLOSE.tokenExpired })
      expect(admit(invitation(passing))).toEqual({ refusal: BRIDGE_CLOSE.tokenInvalid })
      expect(admit(signPass({ key: who.key, name: 'studio', iat: SECONDS, exp: SECONDS + 3600 }, inviting.privateKey))).toEqual({ refusal: BRIDGE_CLOSE.tokenInvalid })
      expect(admission.admit(who.id, hello(who, 'computer'), joining)).toEqual({ refusal: BRIDGE_CLOSE.tokenRequired })
      // An invitation is no pass either.
      expect(admission.admit(who.id, hello(who, 'computer', invitation(inviting)), joining)).toEqual({ refusal: BRIDGE_CLOSE.passInvalid })
      expect(admission.invites.size).toBe(0)
      expect(admission.records.size).toBe(0)
    })

    it('in open mode, uses a valid one and ignores an invalid one', () => {
      const issuer = bridgeIdentity()
      const admission = new BridgeAdmission({ now: () => NOW, config: { mode: 'open', issuers: [{ key: issuer.key, invites: true }] } })
      const named = bridgeIdentity()
      expect(admission.admit(named.id, hello(named, 'computer', undefined, invitation(issuer)), joining)).toMatchObject({ record: { label: 'studio', source: 'token', invite: 'Invitation_1' } })
      const stale = bridgeIdentity()
      expect(admission.admit(stale.id, hello(stale, 'computer', undefined, invitation(issuer)), joining)).toEqual({ record: { key: stale.key, source: 'open', seenAt: NOW, addedAt: NOW } })
      const garbled = bridgeIdentity()
      expect(admission.admit(garbled.id, hello(garbled, 'computer', undefined, 'garbled'), joining)).toMatchObject({ record: { source: 'open' } })
    })

    it('in token mode with no issuer that may invite, refuses newcomers but a pass, and offers no invitations', () => {
      const issuer = bridgeIdentity()
      const admission = new BridgeAdmission({ now: () => NOW, config: { mode: 'token', issuers: [{ key: issuer.key }] } })
      expect(admission.accepts()).toEqual(['pass'])
      const who = bridgeIdentity()
      expect(admission.admit(who.id, hello(who, 'computer', undefined, invitation(issuer)), joining)).toEqual({ refusal: BRIDGE_CLOSE.tokenInvalid })
      expect(admission.admit(who.id, hello(who, 'computer'), joining)).toEqual({ refusal: BRIDGE_CLOSE.tokenRequired })
      const pass = signPass({ key: who.key, name: 'u-abcdef', iat: SECONDS, exp: SECONDS + 3600 }, issuer.privateKey)
      expect(admission.admit(who.id, hello(who, 'computer', pass), joining)).toMatchObject({ record: { source: 'pass' } })
      admission.addIssuer(issuer.key, undefined, true)
      expect(admission.accepts()).toEqual(['token', 'pass'])
    })

    it('revokes one not used yet, but not one a computer joined with', () => {
      const issuer = bridgeIdentity()
      const admission = new BridgeAdmission({ now: () => NOW, config: { mode: 'token', issuers: [{ key: issuer.key, invites: true }] } })
      const exp = NOW + 7 * DAY
      expect(admission.revokeInvite('Invitation_2', exp)).toEqual({ id: 'Invitation_2' })
      const who = bridgeIdentity()
      expect(admission.admit(who.id, hello(who, 'computer', undefined, invitation(issuer, { id: 'Invitation_2' })), joining)).toEqual({ refusal: BRIDGE_CLOSE.tokenInvalid })
      admission.admit(who.id, hello(who, 'computer', undefined, invitation(issuer)), joining)
      expect(() => admission.revokeInvite('Invitation_1', exp)).toThrow(expect.objectContaining({ code: 'conflict', message: expect.stringContaining(`studio (${who.id})`) }))
      for (const [id, until] of [['short', exp], ['Invitation_3', NOW], ['Invitation_3', NOW + 31 * DAY], ['Invitation_3', 'soon']] as const) {
        expect(() => admission.revokeInvite(id, until)).toThrow(expect.objectContaining({ code: 'invalid' }))
      }
    })

    it('gives and takes an issuer\'s right to invite, keeping it on disk', () => {
      const dir = dataDir()
      const issuer = bridgeIdentity()
      const admission = new BridgeAdmission({ now: () => NOW, persist: (file, state) => writeBridgeFile(dir, file, state) })
      expect(admission.accepts()).toEqual([])
      admission.addIssuer(issuer.key, 'owner', true)
      expect(admission.issuers()).toEqual([{ key: issuer.key, name: 'owner', invites: true }])
      expect(readBridgeState(dir, NOW).config.issuers).toEqual([{ key: issuer.key, name: 'owner', invites: true }])
      // Untouched when not given, renamed or not.
      admission.addIssuer(issuer.key, 'renamed')
      expect(admission.issuers()).toEqual([{ key: issuer.key, name: 'renamed', invites: true }])
      admission.addIssuer(issuer.key, undefined, false)
      expect(readBridgeState(dir, NOW).config.issuers).toEqual([{ key: issuer.key, name: 'renamed' }])
    })
  })

  it('lets a computer in by a pass, holds its other sockets to the pass\'s time, and keeps issuers and pass fields on disk', () => {
    const dir = dataDir()
    let now = NOW
    const issuer = bridgeIdentity()
    const who = bridgeIdentity()
    const persist = (file: Parameters<typeof writeBridgeFile>[1], state: Parameters<typeof writeBridgeFile>[2]) => writeBridgeFile(dir, file, state)
    const admission = new BridgeAdmission({ now: () => now, persist })
    expect(admission.accepts()).toEqual([])
    admission.addIssuer(issuer.key, 'owner')
    expect(admission.accepts()).toEqual(['pass'])
    const pass = signPass({ key: who.key, name: 'u-abcdef', iat: NOW / 1000, exp: NOW / 1000 + 3600 }, issuer.privateKey)
    expect(admission.admit(who.id, hello(who, 'computer', pass), { host: 'bridge', nonce: 'n', purpose: 'computer' })).toMatchObject({ record: { source: 'pass' } })
    expect(admission.admit(who.id, hello(who, 'accept/AAAAAAAAAAAAAAAA'), { host: 'bridge', nonce: 'n', purpose: 'accept/AAAAAAAAAAAAAAAA' })).toHaveProperty('record')
    now += 3_600_000
    expect(admission.admit(who.id, hello(who, 'accept/AAAAAAAAAAAAAAAA'), { host: 'bridge', nonce: 'n', purpose: 'accept/AAAAAAAAAAAAAAAA' })).toEqual({ refusal: BRIDGE_CLOSE.passExpired })
    const state = readBridgeState(dir, now)
    expect(state.config.issuers).toEqual([{ key: issuer.key, name: 'owner' }])
    expect(state.records[who.id]).toMatchObject({ key: who.key, label: 'u-abcdef', source: 'pass', issuer: issuer.key, passExp: NOW + 3_600_000 })
    // Its name is the issuer's, not the owner's: forgotten after half a year like an unnamed computer.
    expect(readBridgeState(dir, now + 200 * DAY).records).toEqual({})
  })

  it('trusts at most eight issuers, renames a known one, and removes one by key or name', () => {
    const admission = new BridgeAdmission({ now: () => NOW })
    const keys = Array.from({ length: 9 }, () => bridgeIdentity().key)
    expect(() => admission.addIssuer('short')).toThrow(expect.objectContaining({ code: 'invalid' }))
    expect(() => admission.addIssuer(keys[0]!, ' padded')).toThrow(expect.objectContaining({ code: 'invalid' }))
    for (const key of keys.slice(0, 8)) admission.addIssuer(key)
    expect(() => admission.addIssuer(keys[8]!)).toThrow(expect.objectContaining({ code: 'invalid' }))
    admission.addIssuer(keys[0]!, 'first')
    admission.addIssuer(keys[0]!)
    expect(admission.issuers()[0]).toEqual({ key: keys[0], name: 'first' })
    expect(admission.removeIssuer('first')).toBe(keys[0])
    expect(admission.removeIssuer(keys[1]!)).toBe(keys[1])
    expect(() => admission.removeIssuer('first')).toThrow(expect.objectContaining({ code: 'not-found' }))
    expect(admission.issuers()).toHaveLength(6)
  })

  describe('with a shared code', () => {
    const CODE = 'Shared_code-0123456789'
    const check = (nonce = 'n', purpose = 'computer') => ({ host: 'bridge', nonce, purpose })
    // A signed hello for `nonce`, with the code's proof for `proofNonce` (the same one unless replayed).
    function coded(who: BridgeIdentity, extra: { code?: string; nonce?: string; proofNonce?: string; token?: string; secret?: string; id?: string } = {}): Extract<ParsedHello, { version: 2 }> {
      const id = extra.id ?? who.id
      const nonce = extra.nonce ?? 'n'
      const signed = bridgeSignedText('bridge', id, nonce, 'computer')
      const signature = base64url(sign(null, Buffer.from(signed), who.privateKey))
      const proof = extra.code ? bridgeCodeProof(bridgeCodeKey(extra.code), bridgeSignedText('bridge', id, extra.proofNonce ?? nonce, 'computer')) : undefined
      return {
        version: 2, key: who.key, signature, ...(proof ? { code: proof } : {}), ...(extra.token ? { token: extra.token } : {}), ...(extra.secret ? { secret: extra.secret } : {})
      }
    }
    function codeBridge(mode: 'open' | 'token' | 'code', dir?: string) {
      const admission = new BridgeAdmission({ now: () => NOW, ...(dir ? { persist: (file, state) => writeBridgeFile(dir, file, state) } : {}) })
      admission.setCode(CODE)
      admission.setMode(mode)
      return admission
    }

    it('lets a computer in by the code in code mode, then by its key alone, whatever becomes of the code', () => {
      const admission = codeBridge('code')
      expect(admission.accepts()).toEqual(['code'])
      const who = bridgeIdentity()
      expect(admission.admit(who.id, coded(who, { code: CODE }), check())).toEqual({ record: { key: who.key, source: 'code', seenAt: NOW, addedAt: NOW } })
      admission.setCode('Another_code-0123456789')
      expect(admission.admit(who.id, coded(who, { nonce: 'later' }), check('later'))).toHaveProperty('record')
      expect(admission.rename(who.id, 'laptop')).toEqual({ id: who.id, label: 'laptop' })
      // The old code lets no newcomer in.
      const newcomer = bridgeIdentity()
      expect(admission.admit(newcomer.id, coded(newcomer, { code: CODE }), check())).toEqual({ refusal: BRIDGE_CLOSE.codeInvalid })
    })

    it('refuses no credential, a wrong code, a proof from another socket and a version 1 hello', () => {
      const admission = codeBridge('code')
      const who = bridgeIdentity()
      expect(admission.admit(who.id, coded(who), check())).toEqual({ refusal: BRIDGE_CLOSE.codeRequired })
      expect(admission.admit(who.id, coded(who, { code: 'Wrong_code-0123456789' }), check())).toEqual({ refusal: BRIDGE_CLOSE.codeInvalid })
      expect(admission.admit(who.id, coded(who, { code: CODE, nonce: 'mine', proofNonce: 'seen-elsewhere' }), check('mine'))).toEqual({ refusal: BRIDGE_CLOSE.codeInvalid })
      expect(admission.admit(who.id, { version: 2, key: who.key, signature: coded(who).signature, code: 'not base64url!' }, check())).toEqual({ refusal: BRIDGE_CLOSE.codeInvalid })
      expect(admission.admit(who.id, { version: 1, secret: 's'.repeat(40) }, check())).toEqual({ refusal: BRIDGE_CLOSE.codeRequired })
      expect(admission.records.size).toBe(0)
    })

    it('takes an invitation in code mode, which names the computer, and refuses an invalid one even beside the code', () => {
      const admission = codeBridge('code')
      const issuer = bridgeIdentity()
      admission.addIssuer(issuer.key, undefined, true)
      const token = invitation(issuer)
      const who = bridgeIdentity()
      expect(admission.admit(who.id, coded(who, { token: 'not-a-token', code: CODE }), check())).toEqual({ refusal: BRIDGE_CLOSE.tokenInvalid })
      expect(admission.admit(who.id, coded(who, { token }), check())).toMatchObject({ record: { label: 'studio', source: 'token', invite: 'Invitation_1' } })
    })

    it('in token mode, takes the code beside invitations once one is set, and in open mode changes nothing', () => {
      const token = codeBridge('token')
      expect(token.accepts()).toEqual(['code'])
      const who = bridgeIdentity()
      expect(token.admit(who.id, coded(who), check())).toEqual({ refusal: BRIDGE_CLOSE.tokenRequired })
      expect(token.admit(who.id, coded(who, { code: 'Wrong_code-0123456789' }), check())).toEqual({ refusal: BRIDGE_CLOSE.codeInvalid })
      expect(token.admit(who.id, coded(who, { code: CODE }), check())).toMatchObject({ record: { source: 'code' } })
      token.setMode('open')
      token.clearCode()
      expect(new BridgeAdmission({ now: () => NOW, config: { mode: 'token' } }).accepts()).toEqual([])
      const open = codeBridge('open')
      expect(open.accepts()).toEqual([])
      const other = bridgeIdentity()
      expect(open.admit(other.id, coded(other, { code: 'Wrong_code-0123456789' }), check())).toMatchObject({ record: { source: 'open' } })
    })

    it('lets a pass win over the code', () => {
      const issuer = bridgeIdentity()
      const admission = codeBridge('code')
      admission.addIssuer(issuer.key)
      expect(admission.accepts()).toEqual(['code', 'pass'])
      const who = bridgeIdentity()
      const pass = signPass({ key: who.key, name: 'u-abcdef', iat: NOW / 1000, exp: NOW / 1000 + 3600 }, issuer.privateKey)
      expect(admission.admit(who.id, { ...coded(who, { code: 'Wrong_code-0123456789' }), pass }, check())).toMatchObject({ record: { source: 'pass' } })
    })

    it('moves a version 1 computer to its key in code mode only with the code', () => {
      const secret = 's'.repeat(40)
      const hash = createHash('sha256').update(secret).digest('base64')
      const admission = new BridgeAdmission({ now: () => NOW, records: { [LEGACY]: { hash, seenAt: NOW } } })
      admission.setCode(CODE)
      admission.setMode('code')
      const who = bridgeIdentity()
      expect(admission.admit(LEGACY, coded(who, { id: LEGACY, secret }), check())).toEqual({ refusal: BRIDGE_CLOSE.codeRequired })
      expect(admission.admit(LEGACY, coded(who, { id: LEGACY, secret, code: CODE }), check())).toEqual({ record: { key: who.key, source: 'code', seenAt: NOW } })
    })

    it('refuses code mode without a code and clearing the code in code mode, and keeps only the code\'s key on disk', () => {
      const dir = dataDir()
      const admission = new BridgeAdmission({ now: () => NOW, persist: (file, state) => writeBridgeFile(dir, file, state) })
      expect(() => admission.setMode('code')).toThrow(expect.objectContaining({ code: 'invalid', message: expect.stringContaining('set a code first') }))
      expect(() => admission.setCode('short')).toThrow(expect.objectContaining({ code: 'invalid' }))
      const code = admission.generateCode()
      expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/)
      admission.setMode('code')
      expect(() => admission.clearCode()).toThrow(expect.objectContaining({ code: 'invalid' }))
      const who = bridgeIdentity()
      admission.admit(who.id, coded(who, { code }), check())
      for (const file of readdirSync(dir)) expect(readFileSync(path.join(dir, file), 'utf8')).not.toContain(code)
      const state = readBridgeState(dir, NOW)
      expect(state.config).toEqual({ mode: 'code', codeKey: bridgeCodeKey(code) })
      expect(state.records[who.id]).toMatchObject({ source: 'code' })
      const again = new BridgeAdmission({ ...state, now: () => NOW })
      const next = bridgeIdentity()
      expect(again.admit(next.id, coded(next, { code }), check())).toMatchObject({ record: { source: 'code' } })
      // Unnamed, it is forgotten after half a year like an open one.
      expect(readBridgeState(dir, NOW + 200 * DAY).records).toEqual({})
      // A config whose key went missing stays closed rather than opening up.
      writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ mode: 'code' }))
      expect(readBridgeState(dir, NOW).config).toEqual({ mode: 'token' })
    })
  })
})
