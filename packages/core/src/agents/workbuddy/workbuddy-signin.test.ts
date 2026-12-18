import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { renewalDue, sessionEnded, SignInError, SignInGone, type Session } from '../browser-sign-in'
import { beginSignIn, completeSignIn, renewSession, clientHeaders, type SignInSite } from './workbuddy-signin'

// WorkBuddy's plugin sign-in as its own client does it (device code: ask for a state, the user signs in in the browser, the client
// asks for the token by that state). Served here by a local stand-in: no account, no network to Tencent. None of this has been
// tried against the real service.
type Seen = { method: string | undefined; url: string | undefined; headers: IncomingMessage['headers'] }
let server: Server | null = null
const seen: Seen[] = []
const first = (): Seen => seen[0]!
type Reply = { status?: number; body: unknown }
async function serve(handler: (request: Seen, count: number) => Reply): Promise<SignInSite> {
  seen.length = 0
  const counts = new Map<string, number>()
  server = createServer((request, response) => {
    const entry = { method: request.method, url: request.url, headers: request.headers }
    seen.push(entry)
    const path = (request.url ?? '').split('?')[0] ?? ''
    const count = (counts.get(path) ?? 0) + 1
    counts.set(path, count)
    const reply = handler(entry, count)
    response.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply.body))
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  return { endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, platform: 'workbuddy', app: '5.9.3', cli: '2.165.0', appName: 'WorkBuddy' }
}
afterEach(async () => { await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())); server = null })

const jwt = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`
const instant = { sleep: async () => {}, now: () => 0 }
const TOKEN = { accessToken: 'acc-1', refreshToken: 'ref-1', expiresIn: 2_419_200, refreshExpiresIn: 2_592_000, domain: 'www.workbuddy.cn', tokenType: 'Bearer' }

describe('WorkBuddy browser sign-in', () => {
  it('asks for a state, and gives the sign-in page with the app’s own version on it', async () => {
    const site = await serve(() => ({ body: { code: 0, data: { state: 'st-1', authUrl: 'https://www.workbuddy.cn/login?state=st-1' } } }))
    const started = await beginSignIn(site)
    expect(first()).toMatchObject({ method: 'POST' })
    expect(first().url).toBe('/v2/plugin/auth/state?platform=workbuddy')
    expect(first().headers['x-no-authorization']).toBe('true')
    const url = new URL(started.url)
    expect(url.origin + url.pathname).toBe('https://www.workbuddy.cn/login')
    expect(url.searchParams.get('state')).toBe('st-1')
    expect(url.searchParams.get('version')).toBe('5.9.3')
    expect(url.searchParams.get('loginSessionId')).toMatch(/^[0-9a-f]{32}$/)
    expect(started.state).toBe('st-1')
  })

  it('refuses a sign-in page that is not https, and an answer with none', async () => {
    const plain = await serve(() => ({ body: { code: 0, data: { state: 's', authUrl: 'http://evil.example/login' } } }))
    await expect(beginSignIn(plain)).rejects.toThrow(/https/)
    await server!.close()
    const none = await serve(() => ({ body: { code: 0, data: {} } }))
    await expect(beginSignIn(none)).rejects.toThrow(/没有给出登录页/)
  })

  it('waits while the service says not yet (11217 for the token, 12151 for the account), then gives the session', async () => {
    const site = await serve((request, count) => {
      if (request.url?.startsWith('/v2/plugin/auth/token')) return count < 3 ? { status: 400, body: { code: 11217, msg: 'pending' } } : { body: { code: 0, data: TOKEN } }
      if (request.url?.startsWith('/v2/plugin/login/account')) return count < 2 ? { status: 400, body: { code: 12151, msg: 'pending' } } : { body: { code: 0, data: { uid: 'u-9', nickname: '小明', enterpriseId: '' } } }
      return { status: 404, body: {} }
    })
    const session = await completeSignIn(site, 'st 1', { ...instant, deadline: 60_000 })
    expect(session).toMatchObject({ access: 'acc-1', refresh: 'ref-1', uid: 'u-9', domain: 'www.workbuddy.cn', enterpriseId: '', name: '小明' })
    expect(session.expires).toBeGreaterThan(0)
    const tokenCalls = seen.filter((entry) => entry.url?.startsWith('/v2/plugin/auth/token'))
    expect(tokenCalls).toHaveLength(3)
    expect(tokenCalls[0]!.url).toBe('/v2/plugin/auth/token?state=st%201')
    const account = seen.find((entry) => entry.url?.startsWith('/v2/plugin/login/account'))!
    expect(account.headers.authorization).toBe('Bearer acc-1')
    expect(account.headers['x-domain']).toBe('www.workbuddy.cn')
  })

  it('gives up when the time is out, and on an answer that is a real error', async () => {
    const waiting = await serve(() => ({ status: 400, body: { code: 11217, msg: 'pending' } }))
    let clock = 0
    await expect(completeSignIn(waiting, 's', { sleep: async () => { clock += 1000 }, now: () => clock, deadline: 5000 })).rejects.toThrow(/超时/)
    await server!.close()
    const refused = await serve(() => ({ status: 400, body: { code: 40001, msg: 'state expired' } }))
    await expect(completeSignIn(refused, 's', { ...instant, deadline: 60_000 })).rejects.toThrow(/state expired/)
  })
})

describe('WorkBuddy sign-in renewal', () => {
  const session: Session = { access: 'acc-1', refresh: 'ref-1', expires: 10_000_000, refreshExpiresAt: 99_000_000, domain: 'www.workbuddy.cn', uid: 'u-9', enterpriseId: '', name: null }

  it('spends the refresh token once, and keeps what it gave', async () => {
    const site = await serve(() => ({ body: { code: 0, data: { accessToken: 'acc-2', refreshToken: 'ref-2', expiresIn: 100, refreshExpiresIn: 200 } } }))
    const next = await renewSession(site, session, 5_000)
    expect(seen).toHaveLength(1)
    expect(first()).toMatchObject({ method: 'POST', url: '/v2/plugin/auth/token/refresh' })
    expect(first().headers['x-refresh-token']).toBe('ref-1')
    expect(first().headers['x-auth-refresh-source']).toBe('plugin')
    expect(next).toMatchObject({ access: 'acc-2', refresh: 'ref-2', expires: 5_000 + 100_000, refreshExpiresAt: 5_000 + 200_000, uid: 'u-9' })
  })

  it('keeps the old refresh token when none comes back, and takes the new one’s end from its own claims when the answer gives none', async () => {
    const kept = await serve(() => ({ body: { code: 0, data: { accessToken: 'acc-2', expiresIn: 100 } } }))
    expect((await renewSession(kept, session, 0)).refresh).toBe('ref-1')
    await server!.close()
    const fresher = jwt({ exp: 4_000_000 })
    const own = await serve(() => ({ body: { code: 0, data: { accessToken: 'acc-3', refreshToken: fresher, expiresIn: 100 } } }))
    const next = await renewSession(own, session, 0)
    expect(next.refreshExpiresAt).toBe(4_000_000_000)
  })

  it('does not renew a session whose refresh token is gone, and says so', async () => {
    const site = await serve(() => ({ body: { code: 0, data: { accessToken: 'x' } } }))
    await expect(renewSession(site, { ...session, refresh: '' }, 0)).rejects.toThrow(/重新登录/)
    await expect(renewSession(site, { ...session, refreshExpiresAt: 1000 }, 2000)).rejects.toThrow(/重新登录/)
    expect(seen).toHaveLength(0)
  })

  it('says a refused refresh token as such', async () => {
    const site = await serve(() => ({ status: 401, body: { code: 401, msg: 'invalid_grant' } }))
    await expect(renewSession(site, session, 0)).rejects.toThrow(/invalid_grant/)
  })

  it('renews a long-lived session when 10 days are left or it is a day old, and not before', () => {
    const day = 86_400_000
    const issued = 1_000_000
    const long = (expires: number): Session => ({ ...session, access: jwt({ iat: issued / 1000, exp: (issued + 28 * day) / 1000 }), expires, refreshExpiresAt: issued + 60 * day })
    const start = issued
    expect(renewalDue(long(issued + 28 * day), start + 1000)).toBe(false)
    expect(renewalDue(long(issued + 28 * day), start + day + 1)).toBe(true)
    expect(renewalDue(long(issued + 9 * day), start + 1000)).toBe(true)
    // short-lived (not minted to live 20 days): only near its end
    const short: Session = { ...session, access: 'plain', expires: 100_000 }
    expect(renewalDue(short, 10_000)).toBe(false)
    expect(renewalDue(short, 100_000 - 30_000)).toBe(true)
    // refresh token ended or none: nothing to renew with
    expect(renewalDue({ ...long(issued + 9 * day), refresh: '' }, start)).toBe(false)
    expect(renewalDue({ ...long(issued + 9 * day), refreshExpiresAt: start - 1 }, start)).toBe(false)
  })
})

describe('when a sign-in has ended', () => {
  const base: Session = { access: 'a', refresh: 'r', expires: 1000, refreshExpiresAt: 5000, domain: 'd', uid: 'u', enterpriseId: '', name: null }

  it('is ended once its access token has run out and no refresh token is left to renew it with', () => {
    expect(sessionEnded(base, 500)).toBe(false)
    // The access token ran out but the refresh token still works: it is renewed, not ended.
    expect(sessionEnded(base, 2000)).toBe(false)
    expect(sessionEnded(base, 6000)).toBe(true)
    expect(sessionEnded({ ...base, refresh: '' }, 2000)).toBe(true)
    // An access token still good is not ended whatever the refresh token is.
    expect(sessionEnded({ ...base, refresh: '' }, 500)).toBe(false)
    // No end named for the access token: not known to have ended.
    expect(sessionEnded({ ...base, expires: 0, refresh: '' }, 9000)).toBe(false)
  })

  it('says a refresh token WorkBuddy refused, or one that has run out, as a sign-in that is gone', async () => {
    const refused = await serve(() => ({ status: 401, body: { code: 401, msg: 'invalid_grant' } }))
    const error = (await renewSession(refused, base, 0).then(() => null, (caught: unknown) => caught)) as SignInError
    expect(error).toBeInstanceOf(SignInError)
    expect(error.refused).toBe(true)
    await server!.close()
    const gone = (await renewSession(refused, { ...base, refreshExpiresAt: 10 }, 20).then(() => null, (caught: unknown) => caught)) as SignInGone
    expect(gone).toBeInstanceOf(SignInGone)
    expect(gone.refused).toBe(true)
    // A reply that is only a failure (the service down) is not the sign-in being gone.
    const down = await serve(() => ({ status: 503, body: { code: 0, msg: 'busy' } }))
    const failed = (await renewSession(down, base, 0).then(() => null, (caught: unknown) => caught)) as SignInError
    expect(failed.refused).toBe(false)
  })
})

describe('the headers of WorkBuddy’s own client', () => {
  it('names the app and its version, the domain and, for an enterprise, the enterprise', () => {
    const site: SignInSite = { endpoint: 'https://x', platform: 'workbuddy', app: '5.9.3', cli: '2.165.0', appName: 'WorkBuddy' }
    const personal = clientHeaders(site, { domain: 'www.workbuddy.cn', enterpriseId: '' })
    expect(personal).toMatchObject({ 'X-Product': 'SaaS', 'X-IDE-Type': 'WorkBuddy', 'X-IDE-Name': 'WorkBuddy', 'X-IDE-Version': '5.9.3', 'X-Requested-With': 'XMLHttpRequest', 'X-Domain': 'www.workbuddy.cn', 'User-Agent': 'WorkBuddy/5.9.3 WorkBuddy/5.9.3 CLI/2.165.0' })
    expect(personal['X-Enterprise-Id']).toBeUndefined()
    expect(clientHeaders(site, { domain: 'a.b', enterpriseId: 'ent-1' })).toMatchObject({ 'X-Enterprise-Id': 'ent-1', 'X-Tenant-Id': 'ent-1' })
  })
})
