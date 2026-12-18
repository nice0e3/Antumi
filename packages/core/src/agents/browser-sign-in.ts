import type { AccountSession } from './agent-adapter'

// The browser sign-in Tencent's coding services share (WorkBuddy's, CodeBuddy's): the device-code flow of their plugin API. Ask for a
// state, the user signs in at the page it names, then ask for the token by that state; the token is renewed with its refresh token.
// Each agent says which client it signs in as (its site, its platform, its headers); the flow is the same.

// One site of a service, and the client a sign-in there goes out as.
export type SignInClient = {
  // The service's name, in what the user is told.
  name: string
  endpoint: string
  platform: string
  // On every call; a renewal sends `headers` over it.
  userAgent: string
  // Added to the sign-in page, as the client opens it.
  page(): Record<string, string>
  // The client's headers once signed in, sent with a renewal.
  headers(session: { domain: string; enterpriseId: string }): Record<string, string>
}

// What a sign-in leaves, kept as the account's credential: the tokens, when each ends (ms), and who it is.
export type Session = AccountSession

// What the account store signs in and renews with, by the edition (site) of the account. `headers`: the client's, for the calls
// an account's session goes out with.
export type BrowserSignInFlow = {
  begin(edition: string): Promise<{ url: string; state: string }>
  complete(edition: string, state: string): Promise<Session>
  renew(edition: string, session: Session, now: number): Promise<Session>
  headers(edition: string, session: Session): Record<string, string>
}

// A flow over a table of sites, one per edition.
export function browserSignInFlow(name: string, sites: Readonly<Record<string, SignInClient>>): BrowserSignInFlow {
  const site = (edition: string) => {
    const found = sites[edition]
    if (!found) throw new Error(`${name} 没有 ${edition} 这个版本`)
    return found
  }
  return {
    begin: (edition) => beginSignIn(site(edition)),
    complete: (edition, state) => completeSignIn(site(edition), state),
    renew: (edition, session, now) => renewSession(site(edition), session, now),
    headers: (edition, session) => site(edition).headers(session)
  }
}

export class SignInError extends Error {
  constructor(message: string, readonly code: number, readonly status: number) {
    super(message)
  }
  // The service saying the sign-in is gone, rather than being out of reach.
  get refused(): boolean {
    return this.status === 401 || /invalid_grant|invalid_token/i.test(this.message)
  }
}

// The sign-in is gone, not merely out of reach: no refresh token is left (none was given, or it has run out), which is not an error of
// the service but a state of the account.
export class SignInGone extends Error {
  readonly refused = true
}

const SIGN_IN_MS = 5 * 60_000
const POLL_MS = 1000
const EARLY_MS = 60_000
// A sign-in minted to live this long is renewed before it nears its end, and once a day old, as the apps renew their own at each
// start: each renewal gives a new refresh token with a new window, so a session in use never runs out.
const AHEAD_MS = 10 * 86_400_000
const LONG_MS = 2 * AHEAD_MS
const AGED_MS = 86_400_000

type Envelope = { code?: unknown; msg?: unknown; message?: unknown; data?: unknown }

async function call(client: SignInClient, method: 'GET' | 'POST', path: string, headers: Record<string, string> = {}): Promise<unknown> {
  const response = await fetch(client.endpoint + path, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': client.userAgent, ...headers },
    body: method === 'POST' ? '{}' : undefined,
    signal: AbortSignal.timeout(30_000)
  })
  const text = await response.text()
  let envelope: Envelope = {}
  try { envelope = JSON.parse(text) as Envelope } catch { /* not JSON: said by the status below */ }
  const code = Number.parseInt(String(envelope.code ?? 0), 10) || 0
  const said = typeof envelope.msg === 'string' && envelope.msg ? envelope.msg : typeof envelope.message === 'string' ? envelope.message : ''
  if (!response.ok || code !== 0) throw new SignInError(`${client.name}：${said || text.slice(0, 120) || response.statusText}（${response.status}${code ? `，错误码 ${code}` : ''}）`, code, response.status)
  return envelope.data
}

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {})
const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const positive = (value: unknown): number => (typeof value === 'number' && value > 0 ? value : 0)

export type SignInStart = { url: string; state: string }

export async function beginSignIn(client: SignInClient): Promise<SignInStart> {
  const data = record(await call(client, 'POST', `/v2/plugin/auth/state?platform=${encodeURIComponent(client.platform)}`, { 'X-No-Authorization': 'true', 'X-No-User-Id': 'true', 'X-No-Enterprise-Id': 'true', 'X-No-Department-Info': 'true' }))
  const state = text(data.state)
  const page = text(data.authUrl)
  if (!state || !page) throw new Error(`${client.name} 没有给出登录页`)
  const url = new URL(page)
  if (url.protocol !== 'https:') throw new Error(`${client.name} 给出的登录页不是 https，已拒绝`)
  for (const [name, value] of Object.entries(client.page())) url.searchParams.set(name, value)
  return { url: url.toString(), state }
}

export type Clock = { sleep(ms: number): Promise<void>; now(): number }
const REAL: Clock = { sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now: Date.now }

// Asks until the service answers with data: the codes that mean "not yet" are waited out, any other is an error.
async function poll(client: SignInClient, path: string, headers: Record<string, string>, notYet: number, until: number, clock: Clock): Promise<Record<string, unknown>> {
  for (;;) {
    if (clock.now() > until) throw new Error(`${client.name} 登录超时，请重新开始`)
    try {
      const data = record(await call(client, 'GET', path, headers))
      if (Object.keys(data).length) return data
    } catch (error) {
      if (!(error instanceof SignInError && (error.code === notYet || error.status === 408 || error.status === 429))) throw error
    }
    await clock.sleep(POLL_MS)
  }
}

// What the service gave (a sign-in's or a renewal's), put over the session: times given as an instant or as seconds from now.
function merge(session: Partial<Session>, got: Record<string, unknown>, now: number): Session {
  const access = text(got.accessToken)
  const out: Session = { access, refresh: session.refresh ?? '', expires: session.expires ?? 0, refreshExpiresAt: session.refreshExpiresAt ?? 0, domain: session.domain ?? '', uid: session.uid ?? '', enterpriseId: session.enterpriseId ?? '', name: session.name ?? null }
  const refresh = text(got.refreshToken)
  if (refresh) out.refresh = refresh
  if (text(got.domain)) out.domain = text(got.domain)
  if (positive(got.expiresAt)) out.expires = positive(got.expiresAt)
  else if (positive(got.expiresIn)) out.expires = now + positive(got.expiresIn) * 1000
  if (positive(got.refreshExpiresAt)) out.refreshExpiresAt = positive(got.refreshExpiresAt)
  else if (positive(got.refreshExpiresIn)) out.refreshExpiresAt = now + positive(got.refreshExpiresIn) * 1000
  else if (refresh) {
    // A new refresh token whose end is not stated ends when its own claims say, else is unknown: never the old one's end.
    const exp = positive(claimsOf(refresh)?.exp)
    out.refreshExpiresAt = exp ? exp * 1000 : 0
  }
  return out
}

export async function completeSignIn(client: SignInClient, state: string, options: Partial<Clock> & { deadline?: number } = {}): Promise<Session> {
  const clock: Clock = { sleep: options.sleep ?? REAL.sleep, now: options.now ?? REAL.now }
  const until = clock.now() + (options.deadline ?? SIGN_IN_MS)
  const query = encodeURIComponent(state)
  const token = await poll(client, `/v2/plugin/auth/token?state=${query}`, {}, 11217, until, clock)
  if (!text(token.accessToken)) throw new Error(`${client.name} 没有送回令牌`)
  const session = merge({}, token, clock.now())
  const who = await poll(client, `/v2/plugin/login/account?state=${query}`, { Authorization: `Bearer ${session.access}`, 'X-Domain': session.domain || new URL(client.endpoint).host, 'X-No-User-Id': 'true', 'X-No-Enterprise-Id': 'true' }, 12151, until, clock)
  return { ...session, uid: text(who.uid), enterpriseId: text(who.enterpriseId).trim(), name: text(who.nickname) || text(who.phoneNumber) || text(who.uid) || null }
}

function claimsOf(token: string): Record<string, unknown> | null {
  const segment = token.split('.')[1]
  if (!segment) return null
  try {
    return record(JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')))
  } catch {
    return null
  }
}

export function refreshable(session: Session, now: number): boolean {
  return Boolean(session.refresh) && !(session.refreshExpiresAt > 0 && now >= session.refreshExpiresAt)
}

// Whether the sign-in has ended for good: its access token has run out and no refresh token is left to renew it with. One whose
// access token names no end is not known to have ended.
export function sessionEnded(session: Session, now: number): boolean {
  return session.expires > 0 && now >= session.expires && !refreshable(session, now)
}

// Whether to spend the refresh token now: the access token is about to end, or it was minted to live long and is near its end
// (10 days) or a day old. Never without a refresh token that still works.
export function renewalDue(session: Session, now: number): boolean {
  if (!refreshable(session, now)) return false
  if (session.expires > 0 && now >= session.expires - EARLY_MS) return true
  const claims = claimsOf(session.access)
  const issued = positive(claims?.iat)
  const ends = positive(claims?.exp)
  const life = issued && ends > issued ? (ends - issued) * 1000 : 0
  if (life < LONG_MS || session.expires <= 0) return false
  return session.expires - now <= AHEAD_MS || now - issued * 1000 >= AGED_MS
}

// Spends the refresh token once and gives the session it made. Whoever calls it must keep the result: the old refresh token is
// spent, and a second renewal with it is refused.
export async function renewSession(client: SignInClient, session: Session, now = Date.now()): Promise<Session> {
  if (!refreshable(session, now)) throw new SignInGone(`这个 ${client.name} 账号的登录已失效，请重新登录`)
  const data = record(await call(client, 'POST', '/v2/plugin/auth/token/refresh', { ...client.headers(session), 'X-Refresh-Token': session.refresh, 'X-Auth-Refresh-Source': 'plugin' }))
  if (!text(data.accessToken)) throw new Error(`${client.name} 没有给出新的令牌`)
  return merge(session, data, now)
}
