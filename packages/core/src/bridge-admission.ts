import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  BRIDGE_CLOSE, BRIDGE_INVITATION_MAX, BRIDGE_PASS_MAX, base64url, bridgeCodeKey, bridgeCodeProof, bridgeHelloSecret, bridgeKeyId, bridgeSignedText, ed25519Verifies,
  fromBase64url, isBridgeCode, isBridgeKey, bridgeNodes, parsedBridgeMessage, validAddress, validLabel, type BridgeControl, type BridgeMode, type BridgeNode, type BridgeRefusal
} from './bridge-protocol'
import { isInvitationId, verifyInvitation, verifyPass, type VerifiedPass } from './bridge-pass'

// Who the bridge lets in (docs/MOBILE.md). The bridge asks only `admit`; where a computer's right to
// be here comes from (first come in open mode, an invitation in token mode, the shared code in code
// mode, an issuer's pass) is decided here alone.

export type BridgeSource = 'open' | 'legacy' | 'token' | 'pass' | 'code'

// A version 1 computer is known by its secret's hash, a version 2 one by its key. `removed` is a
// tombstone: neither the id nor the key comes back.
export type BridgeRecord = {
  hash?: string
  key?: string
  label?: string
  source?: BridgeSource
  seenAt: number
  addedAt?: number
  removed?: number
  // In place of the bridge's defaults (bridge-meter.ts): bytes a second, bytes a period; 0 for none.
  limit?: { rate?: number; monthly?: number }
  usage?: BridgeUsage
  // A computer let in by a pass: whose, and until when (ms). It needs a valid pass every time it connects.
  issuer?: string
  passExp?: number
  // The id of the invitation it joined with.
  invite?: string
}

// Bytes carried in the period that began at `since`.
export type BridgeUsage = { since: number; bytes: number }

// `address` is how computers reach this bridge: what the owner's tools write into invitations and
// `code generate` into its string; admission never reads it.
// `limits` are each computer's unless set for it, `cap` the whole bridge's (bridge-meter.ts).
export type BridgeConfig = {
  mode: BridgeMode
  address?: string
  limits?: { rate?: number; monthly?: number; slowRate?: number }
  cap?: { monthly?: number; resetDay?: number; rate?: number; phones?: number }
  // Public keys whose passes let a computer in (bridge-pass.ts), and whose invitations too where
  // `invites` is set.
  issuers?: BridgeIssuer[]
  // The shared code's key (bridgeCodeKey); the code itself is never kept.
  codeKey?: string
}

// Inviting is its own permission: a node trusts its sponsor's key for passes, and an invitation
// would let a computer settle there for good.
export type BridgeIssuer = { key: string; name?: string; invites?: true }

// What the owner hands a computer through this bridge (its home bridge): a pass and the bridges
// to use it at. This bridge passes the pass on unread; it may not trust its issuer itself.
export type BridgeGrant = { pass: string; exp: number; nodes: BridgeNode[] }

export type BridgeState = {
  records: Record<string, BridgeRecord>
  // Invitation ids spent (or revoked), each until the invitation runs out (ms).
  invites: Record<string, number>
  config: BridgeConfig
  usage?: BridgeUsage
  grants?: Record<string, BridgeGrant>
}

export type BridgeStateFile = 'computers' | 'invites' | 'config' | 'usage' | 'grants'

export type ParsedHello =
  | { version: 1; secret: string }
  | { version: 2; key: string; signature: string; token?: string; secret?: string; pass?: string; code?: string }

// `draining`: the bridge is near its monthly cap and takes no computer it does not know yet.
export type HelloCheck = { host: string; nonce: string; purpose: string; draining?: boolean }

export class BridgeAdminError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
  }
}

const EXPIRE_MS = 180 * 86_400_000
const DAY_MS = 86_400_000
// As far ahead as an invitation can run.
const INVITE_MAX_MS = 30 * DAY_MS
const MAX_ISSUERS = 8

export function readHello(text: string): ParsedHello | null {
  const message = parsedBridgeMessage(text)
  if (!message) return null
  if (message.type !== 'hello') {
    const secret = bridgeHelloSecret(text)
    return secret ? { version: 1, secret } : null
  }
  const { key, signature, token, secret, pass, code } = message
  if (!isBridgeKey(key)) return null
  if (typeof signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(signature)) return null
  if (pass !== undefined && (typeof pass !== 'string' || pass.length > BRIDGE_PASS_MAX)) return null
  if (code !== undefined && (typeof code !== 'string' || code.length > 64)) return null
  const hello: ParsedHello = { version: 2, key, signature }
  if (pass) hello.pass = pass
  if (code) hello.code = code
  if (typeof token === 'string' && token.length > 0 && token.length <= BRIDGE_INVITATION_MAX) hello.token = token
  if (typeof secret === 'string' && secret.length >= 32 && secret.length <= 100) hello.secret = secret
  return hello
}

function secretHash(secret: string): Buffer {
  return createHash('sha256').update(secret).digest()
}

export type BridgeAdmissionOptions = Partial<BridgeState> & {
  now?: () => number
  // Told which file to write when its contents change.
  persist?: (file: BridgeStateFile, state: BridgeState) => void
  maxComputers?: number
}

export class BridgeAdmission {
  readonly records: Map<string, BridgeRecord>
  readonly invites: Map<string, number>
  readonly config: BridgeConfig
  readonly grants: Map<string, BridgeGrant>
  // The whole bridge's use this period; bridge-meter.ts keeps it.
  usage: BridgeUsage | undefined
  private readonly keys = new Map<string, string>()
  private readonly now: () => number

  constructor(private readonly options: BridgeAdmissionOptions = {}) {
    this.now = options.now ?? Date.now
    this.records = new Map(Object.entries(options.records ?? {}))
    this.invites = new Map(Object.entries(options.invites ?? {}))
    this.config = { mode: 'open', ...options.config }
    this.grants = new Map(Object.entries(options.grants ?? {}))
    this.usage = options.usage
    for (const [id, record] of this.records) if (record.key) this.keys.set(record.key, id)
  }

  get mode(): BridgeMode {
    return this.config.mode
  }

  // What a challenge offers: invitations only once an issuer may invite, the code only where a
  // credential is needed and one is set, passes only once an issuer is trusted.
  accepts(): string[] {
    return [
      ...(this.issuerKeys(true).length ? ['token'] : []), ...(this.config.codeKey && this.mode !== 'open' ? ['code'] : []),
      ...(this.issuerKeys().length ? ['pass'] : [])
    ]
  }

  // The record the computer may use, or why it may not. Only a control socket (`computer`) adds or
  // changes a record; an accept socket must match one as it stands.
  admit(id: string, hello: ParsedHello, check: HelloCheck): { record: BridgeRecord } | { refusal: BridgeRefusal } {
    const record = this.records.get(id)
    if (record?.removed) return { refusal: BRIDGE_CLOSE.removed }
    const creating = check.purpose === 'computer'
    if (hello.version === 1) {
      // Without a key there is nothing an invitation or a code could be bound to.
      if (this.mode !== 'open') return { refusal: this.mode === 'code' ? BRIDGE_CLOSE.codeRequired : BRIDGE_CLOSE.tokenRequired }
      if (record) return this.secretMatches(record, hello.secret) ? { record: this.seen(record) } : { refusal: BRIDGE_CLOSE.wrongSecret }
      if (!creating) return { refusal: BRIDGE_CLOSE.wrongSecret }
      if (check.draining) return { refusal: BRIDGE_CLOSE.draining }
      if (this.full()) return { refusal: BRIDGE_CLOSE.full }
      return this.add(id, { hash: secretHash(hello.secret).toString('base64'), source: 'legacy' })
    }
    const signed = bridgeSignedText(check.host, id, check.nonce, check.purpose)
    if (!ed25519Verifies(hello.key, signed, hello.signature)) return { refusal: BRIDGE_CLOSE.badSignature }
    const owner = this.keys.get(hello.key)
    if (owner !== undefined && this.records.get(owner)?.removed) return { refusal: BRIDGE_CLOSE.removed }
    if (record?.key) {
      if (record.key !== hello.key) return { refusal: BRIDGE_CLOSE.keyMismatch }
      if (record.source !== 'pass') return { record: this.seen(record) }
      // A pass computer shows a pass each time it connects; its other sockets ride on the last one.
      if (!creating) return this.passExpired(record) ? { refusal: BRIDGE_CLOSE.passExpired } : { record: this.seen(record) }
      const verified = this.pass(hello.pass, hello.key)
      if ('refusal' in verified) return verified
      this.renewed(record, verified)
      record.seenAt = this.now()
      return { record }
    }
    if (owner !== undefined) return { refusal: BRIDGE_CLOSE.keyMismatch }
    if (record) {
      // A version 1 computer moving to a key proves the id with its secret, this once.
      if (!hello.secret || !this.secretMatches(record, hello.secret)) return { refusal: BRIDGE_CLOSE.wrongSecret }
      if (!creating) return { record: this.seen(record) }
      const credential = this.credential(hello, signed)
      if ('refusal' in credential) return credential
      delete record.hash
      record.key = hello.key
      Object.assign(record, credential)
      this.keys.set(hello.key, id)
      record.seenAt = this.now()
      this.save('computers')
      return { record }
    }
    if (!creating) return { refusal: BRIDGE_CLOSE.wrongSecret }
    if (id !== bridgeKeyId(fromBase64url(hello.key))) return { refusal: BRIDGE_CLOSE.keyMismatch }
    // Before an invitation is spent on it.
    if (check.draining) return { refusal: BRIDGE_CLOSE.draining }
    if (this.full()) return { refusal: BRIDGE_CLOSE.full }
    // Tried before an invitation, which an invalid pass leaves unspent. A bridge that trusts no issuer
    // ignores passes, as it always did.
    if (hello.pass && this.issuerKeys().length) {
      const verified = this.pass(hello.pass, hello.key)
      if ('refusal' in verified) return verified
      return this.add(id, { key: hello.key, label: verified.name, source: 'pass', issuer: verified.issuer, passExp: verified.exp })
    }
    const credential = this.credential(hello, signed)
    if ('refusal' in credential) return credential
    return this.add(id, { key: hello.key, source: 'open', ...credential })
  }

  // What lets a new computer in, past a pass. An invitation is tried when given, and in open mode,
  // where none is needed; else the code's proof, where a code is set and the mode needs a credential.
  private credential(hello: Extract<ParsedHello, { version: 2 }>, signed: string): Pick<BridgeRecord, 'label' | 'source' | 'invite'> | { refusal: BridgeRefusal } {
    if (this.mode === 'open' || hello.token) return this.invitation(hello.token)
    const { codeKey } = this.config
    if (hello.code && codeKey) {
      const proof = fromBase64url(hello.code)
      const expected = fromBase64url(bridgeCodeProof(codeKey, signed))
      return proof.length === expected.length && timingSafeEqual(proof, expected) ? { source: 'code' } : { refusal: BRIDGE_CLOSE.codeInvalid }
    }
    return { refusal: this.mode === 'code' ? BRIDGE_CLOSE.codeRequired : BRIDGE_CLOSE.tokenRequired }
  }

  private issuerKeys(inviting = false): string[] {
    return (this.config.issuers ?? []).filter((issuer) => !inviting || issuer.invites).map((issuer) => issuer.key)
  }

  private pass(pass: string | undefined, key: string): VerifiedPass | { refusal: BridgeRefusal } {
    return pass ? verifyPass(pass, key, this.issuerKeys(), this.now()) : { refusal: BRIDGE_CLOSE.passInvalid }
  }

  private renewed(record: BridgeRecord, verified: VerifiedPass): void {
    Object.assign(record, { label: verified.name, issuer: verified.issuer, passExp: verified.exp })
    this.save('computers')
  }

  passExpired(record: BridgeRecord): boolean {
    return record.source === 'pass' && (record.passExp ?? 0) <= this.now()
  }

  // A newer pass sent on a connected computer's control socket; one that is not valid is ignored.
  renew(id: string, pass: string): boolean {
    const record = this.records.get(id)
    if (!record?.key || record.removed || record.source !== 'pass') return false
    const verified = verifyPass(pass, record.key, this.issuerKeys(), this.now())
    if ('refusal' in verified) return false
    this.renewed(record, verified)
    return true
  }

  issuers(): BridgeIssuer[] {
    return (this.config.issuers ?? []).map((issuer) => ({ ...issuer }))
  }

  // Adding a known key renames it when a name is given, and gives or takes the right to invite when
  // `invites` is given.
  addIssuer(key: string, name?: string, invites?: boolean): void {
    if (!isBridgeKey(key) || fromBase64url(key).length !== 32) throw new BridgeAdminError('invalid', 'an issuer is its public key: 43 characters of base64url')
    if (name !== undefined && !validLabel(name)) throw new BridgeAdminError('invalid', 'a name is 1 to 64 characters, without control characters or surrounding spaces')
    const issuers = this.config.issuers ?? []
    const known = issuers.find((issuer) => issuer.key === key)
    if (!known && issuers.length >= MAX_ISSUERS) throw new BridgeAdminError('invalid', `at most ${MAX_ISSUERS} issuers`)
    if (known) {
      if (name !== undefined) known.name = name
      if (invites === true) known.invites = true
      else if (invites === false) delete known.invites
    } else {
      issuers.push({ key, ...(name === undefined ? {} : { name }), ...(invites ? { invites: true } : {}) })
    }
    this.config.issuers = issuers
    this.save('config')
  }

  // By key or name; returns the key, whose computers the bridge then cuts off.
  removeIssuer(target: string): string {
    const issuers = this.config.issuers ?? []
    const matches = issuers.filter((issuer) => issuer.key === target || issuer.name === target)
    if (matches.length > 1) throw new BridgeAdminError('ambiguous', `more than one issuer is named "${target}"; use its key`)
    if (!matches[0]) throw new BridgeAdminError('not-found', `no issuer "${target}"`)
    const { key } = matches[0]
    const left = issuers.filter((issuer) => issuer.key !== key)
    if (left.length) this.config.issuers = left
    else delete this.config.issuers
    this.save('config')
    return key
  }

  // In token and code mode an invitation given must be valid; in open mode one is used when valid and
  // otherwise ignored, so a stale one left in a client never locks it out of an open bridge. Only an
  // issuer that may invite counts. Spent as it is taken: callers admit the computer right after.
  private invitation(token: string | undefined): Pick<BridgeRecord, 'label' | 'source' | 'invite'> | { refusal: BridgeRefusal } {
    const required = this.mode !== 'open'
    if (!token) return required ? { refusal: BRIDGE_CLOSE.tokenRequired } : {}
    const verified = verifyInvitation(token, this.issuerKeys(true), this.now())
    if ('refusal' in verified) return required ? verified : {}
    if (this.spent(verified.id)) return required ? { refusal: BRIDGE_CLOSE.tokenInvalid } : {}
    this.invites.set(verified.id, verified.exp)
    this.save('invites')
    return { label: verified.name, source: 'token', invite: verified.id }
  }

  private spent(id: string): boolean {
    return (this.invites.get(id) ?? 0) > this.now()
  }

  // An invitation not used yet stops working: its id counts as spent until `exp`, when the
  // invitation would have run out anyway.
  revokeInvite(id: unknown, exp: unknown): { id: string } {
    if (!isInvitationId(id)) throw new BridgeAdminError('invalid', 'an invitation id is 12 characters of base64url')
    const now = this.now()
    if (typeof exp !== 'number' || !Number.isSafeInteger(exp) || exp <= now || exp > now + INVITE_MAX_MS) {
      throw new BridgeAdminError('invalid', 'exp is when the invitation runs out, in ms, later than now and at most 30 days ahead')
    }
    const joined = [...this.records].find(([, record]) => record.invite === id)
    if (joined) throw new BridgeAdminError('conflict', `${joined[1].label ?? joined[0]} (${joined[0]}) already joined with invitation ${id}`)
    if ((this.invites.get(id) ?? 0) < exp) {
      this.invites.set(id, exp)
      this.save('invites')
    }
    return { id }
  }

  private full(): boolean {
    return this.records.size >= (this.options.maxComputers ?? 10_000)
  }

  private add(id: string, fields: Omit<BridgeRecord, 'seenAt'>): { record: BridgeRecord } {
    const record: BridgeRecord = { ...fields, seenAt: this.now(), addedAt: this.now() }
    this.records.set(id, record)
    if (record.key) this.keys.set(record.key, id)
    this.save('computers')
    return { record }
  }

  private secretMatches(record: BridgeRecord, secret: string): boolean {
    return record.hash !== undefined && timingSafeEqual(Buffer.from(record.hash, 'base64'), secretHash(secret))
  }

  private seen(record: BridgeRecord): BridgeRecord {
    if (this.now() - record.seenAt > DAY_MS) {
      record.seenAt = this.now()
      this.save('computers')
    }
    return record
  }

  setMode(mode: BridgeMode): void {
    if (mode === 'code' && !this.config.codeKey) throw new BridgeAdminError('invalid', 'set a code first: antumi-bridge code generate, or code set <code>')
    if (this.config.mode === mode) return
    this.config.mode = mode
    this.save('config')
  }

  setAddress(address: string | null): void {
    if (address !== null && !validAddress(address)) throw new BridgeAdminError('invalid', 'an address is host or host:port')
    if ((this.config.address ?? null) === address) return
    if (address === null) delete this.config.address
    else this.config.address = address
    this.save('config')
  }

  hasCode(): boolean {
    return this.config.codeKey !== undefined
  }

  // Changing or clearing the code leaves the computers that joined with it as they are: each is
  // known by its key from then on.
  setCode(code: unknown): void {
    if (!isBridgeCode(code)) throw new BridgeAdminError('invalid', 'a code is 16 to 128 letters, digits, - or _')
    this.config.codeKey = bridgeCodeKey(code)
    this.save('config')
  }

  // The only time the code is seen: the bridge keeps its key alone.
  generateCode(): string {
    const code = base64url(randomBytes(32))
    this.setCode(code)
    return code
  }

  clearCode(): void {
    if (this.mode === 'code') throw new BridgeAdminError('invalid', 'the bridge is in code mode: switch to open or token mode first')
    if (this.config.codeKey === undefined) return
    delete this.config.codeKey
    this.save('config')
  }

  // A computer by id, or by name among those not removed.
  find(target: string): string {
    if (this.records.has(target)) return target
    const named = [...this.records].filter(([, record]) => !record.removed && record.label === target)
    if (named.length > 1) throw new BridgeAdminError('ambiguous', `more than one computer is named "${target}"; use its id`)
    if (!named[0]) throw new BridgeAdminError('not-found', `no computer "${target}"`)
    return named[0][0]
  }

  remove(target: string): { id: string; label: string | null } {
    const id = this.find(target)
    const record = this.records.get(id)!
    if (!record.removed) {
      record.removed = this.now()
      this.save('computers')
    }
    if (this.grants.delete(id)) this.save('grants')
    return { id, label: record.label ?? null }
  }

  rename(target: string, label: string): { id: string; label: string } {
    if (!validLabel(label)) throw new BridgeAdminError('invalid', 'a name is 1 to 64 characters, without control characters or surrounding spaces')
    const id = this.find(target)
    const record = this.records.get(id)!
    if (record.label !== label) {
      this.labelFree(label)
      record.label = label
      this.save('computers')
    }
    return { id, label }
  }

  // A computer not removed, for a grant.
  private granted(target: string): string {
    const id = this.find(target)
    if (this.records.get(id)?.removed) throw new BridgeAdminError('not-found', `no computer "${target}"`)
    return id
  }

  setGrant(target: string, grant: { pass: unknown; exp: unknown; nodes: unknown }): { id: string; exp: number } {
    const id = this.granted(target)
    const { pass, exp } = grant
    const nodes = bridgeNodes(grant.nodes)
    if (typeof pass !== 'string' || !pass || pass.length > BRIDGE_PASS_MAX) throw new BridgeAdminError('invalid', `a pass is 1 to ${BRIDGE_PASS_MAX} characters`)
    if (typeof exp !== 'number' || !Number.isSafeInteger(exp) || exp <= this.now()) throw new BridgeAdminError('invalid', 'exp is when the grant ends, in ms, later than now')
    if (!nodes?.length) throw new BridgeAdminError('invalid', 'nodes are 1 to 8 of {address: host:port, name?}')
    this.grants.set(id, { pass, exp, nodes })
    this.save('grants')
    return { id, exp }
  }

  clearGrant(target: string): { id: string } {
    const id = this.granted(target)
    if (this.grants.delete(id)) this.save('grants')
    return { id }
  }

  // What to tell the computer of its grant: nothing if it never had one, a withdrawal once it ran out.
  grantMessage(id: string): BridgeControl | null {
    const grant = this.grants.get(id)
    if (!grant) return null
    return grant.exp > this.now() ? { type: 'grant', ...grant } : { type: 'grant', nodes: [] }
  }

  grantList(): { id: string; exp: number; nodes: number }[] {
    return [...this.grants].map(([id, grant]) => ({ id, exp: grant.exp, nodes: grant.nodes.length }))
  }

  private labelFree(label: string): void {
    const taken = [...this.records.values()].some((record) => !record.removed && record.label === label)
    if (taken) throw new BridgeAdminError('label-taken', `the name "${label}" is in use`)
  }

  state(): BridgeState {
    const now = this.now()
    return {
      records: Object.fromEntries(this.records), config: this.config, usage: this.usage,
      // A spent id is forgotten once its invitation could no longer be used anyway.
      invites: Object.fromEntries([...this.invites].filter(([, exp]) => exp > now)),
      // A grant that ran out is dropped as the file is next written.
      grants: Object.fromEntries([...this.grants].filter(([, grant]) => grant.exp > now))
    }
  }

  save(file: BridgeStateFile): void {
    this.options.persist?.(file, this.state())
  }
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

function entries(value: unknown): [string, unknown][] {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.entries(value) : []
}

// Version 1 wrote `{hash, seenAt}`; later fields are optional, so both read the same way.
export function readRecord(value: unknown): BridgeRecord | null {
  const fields = Object.fromEntries(entries(value))
  const { hash, key, label, source, seenAt, addedAt, removed, limit, usage, issuer, passExp, invite } = fields
  if (typeof seenAt !== 'number') return null
  if (typeof hash !== 'string' && typeof key !== 'string') return null
  const record: BridgeRecord = { seenAt }
  if (typeof hash === 'string') record.hash = hash
  if (typeof key === 'string') record.key = key
  if (validLabel(label)) record.label = label
  record.source = source === 'open' || source === 'token' || source === 'pass' || source === 'code' ? source : 'legacy'
  if (isBridgeKey(issuer)) record.issuer = issuer
  if (typeof passExp === 'number') record.passExp = passExp
  if (isInvitationId(invite)) record.invite = invite
  if (typeof addedAt === 'number') record.addedAt = addedAt
  if (typeof removed === 'number') record.removed = removed
  const limits = amounts(limit, ['rate', 'monthly'])
  if (limits) record.limit = limits
  const used = readUsage(usage)
  if (used) record.usage = used
  return record
}

function readUsage(value: unknown): BridgeUsage | undefined {
  const { since, bytes } = Object.fromEntries(entries(value))
  return typeof since === 'number' && typeof bytes === 'number' && bytes >= 0 ? { since, bytes } : undefined
}

// The fields of `value` named in `names` that are whole numbers of 0 or more, if there are any.
function amounts<K extends string>(value: unknown, names: K[]): Partial<Record<K, number>> | undefined {
  const fields = Object.fromEntries(entries(value))
  const found: Partial<Record<K, number>> = {}
  for (const name of names) {
    const amount = fields[name]
    if (typeof amount === 'number' && Number.isSafeInteger(amount) && amount >= 0) found[name] = amount
  }
  return Object.keys(found).length ? found : undefined
}

function readGrant(value: unknown): BridgeGrant | null {
  const { pass, exp, nodes } = Object.fromEntries(entries(value))
  const read = bridgeNodes(nodes)
  return typeof pass === 'string' && typeof exp === 'number' && read ? { pass, exp, nodes: read } : null
}

export function readConfig(value: unknown): BridgeConfig {
  const { mode, address, limits, cap, issuers, codeKey } = Object.fromEntries(entries(value))
  const hasCode = typeof codeKey === 'string' && /^[A-Za-z0-9_-]{43}$/.test(codeKey)
  // Code mode with its key gone stays closed to newcomers, as token mode.
  const config: BridgeConfig = { mode: mode === 'token' || (mode === 'code' && !hasCode) ? 'token' : mode === 'code' ? 'code' : 'open' }
  if (hasCode) config.codeKey = codeKey
  if (validAddress(address)) config.address = address
  const defaults = amounts(limits, ['rate', 'monthly', 'slowRate'])
  if (defaults) config.limits = defaults
  const whole = amounts(cap, ['monthly', 'rate', 'resetDay', 'phones'])
  if (whole && whole.resetDay !== undefined && (whole.resetDay < 1 || whole.resetDay > 28)) delete whole.resetDay
  if (whole) config.cap = whole
  const trusted = (Array.isArray(issuers) ? issuers : []).flatMap((entry) => {
    const { key, name, invites } = Object.fromEntries(entries(entry))
    return isBridgeKey(key) ? [{ key, ...(validLabel(name) ? { name } : {}), ...(invites === true ? { invites: true as const } : {}) }] : []
  }).slice(0, MAX_ISSUERS)
  if (trusted.length) config.issuers = trusted
  return config
}

// What the data directory holds. A computer not seen for half a year is forgotten and taken as new
// if it comes back, unless the owner named it or removed it: those are kept until the owner acts. A
// pass computer's name is its issuer's, so it is forgotten like an unnamed one.
export function readBridgeState(dir: string, now = Date.now()): BridgeState {
  const records: Record<string, BridgeRecord> = {}
  for (const [id, value] of entries(readJson(path.join(dir, 'computers.json')))) {
    const record = readRecord(value)
    const kept = record && (record.removed !== undefined || (record.label !== undefined && record.source !== 'pass') || now - record.seenAt < EXPIRE_MS)
    if (record && kept) records[id] = record
  }
  const invites: Record<string, number> = {}
  for (const [id, exp] of entries(readJson(path.join(dir, 'invites.json')))) {
    if (isInvitationId(id) && typeof exp === 'number' && exp > now) invites[id] = exp
  }
  const grants: Record<string, BridgeGrant> = {}
  for (const [id, value] of entries(readJson(path.join(dir, 'grants.json')))) {
    const grant = readGrant(value)
    if (grant && records[id] && !records[id].removed) grants[id] = grant
  }
  const usage = readUsage(readJson(path.join(dir, 'usage.json')))
  return { records, invites, config: readConfig(readJson(path.join(dir, 'config.json'))), grants, ...(usage ? { usage } : {}) }
}

export function writeBridgeFile(dir: string, file: BridgeStateFile, state: BridgeState): void {
  const target = path.join(dir, `${file}.json`)
  const content = file === 'computers' ? state.records : file === 'invites' ? state.invites : file === 'config' ? state.config
    : file === 'grants' ? state.grants ?? {} : state.usage ?? null
  mkdirSync(dir, { recursive: true })
  writeFileSync(`${target}.partial`, JSON.stringify(content), { mode: 0o600 })
  renameSync(`${target}.partial`, target)
}
