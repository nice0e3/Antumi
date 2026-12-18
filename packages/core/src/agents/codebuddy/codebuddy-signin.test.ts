import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { beginSignIn, browserSignInFlow, completeSignIn, renewSession } from '../browser-sign-in'
import { codebuddyAccounts } from './codebuddy-account'
import { CODEBUDDY_SIGN_IN_SITES, codebuddyBrowserSignIn, codebuddySignInSite } from './codebuddy-signin'

// CodeBuddy's sign-in as its CLI does it, served by a local stand-in of the four calls: no account, no network to Tencent.
type Seen = { method: string | undefined; url: string | undefined; headers: IncomingMessage['headers'] }
let server: Server | null = null
const seen: Seen[] = []
afterEach(async () => { await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())); server = null; seen.length = 0 })

async function serve(): Promise<string> {
  let polls = 0
  server = createServer((request, response) => {
    seen.push({ method: request.method, url: request.url, headers: request.headers })
    const path = (request.url ?? '').split('?')[0]
    const reply = (status: number, body: unknown) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
    if (path === '/v2/plugin/auth/state') return reply(200, { code: 0, data: { state: 'st-9', authUrl: 'https://www.codebuddy.ai/login?state=st-9' } })
    if (path === '/v2/plugin/auth/token') return ++polls < 2 ? reply(400, { code: 11217, msg: 'pending' }) : reply(200, { code: 0, data: { accessToken: 'acc-1', refreshToken: 'ref-1', expiresIn: 3600, refreshExpiresIn: 86400, domain: 'www.codebuddy.ai' } })
    if (path === '/v2/plugin/login/account') return reply(200, { code: 0, data: { uid: 'cb-7', nickname: '小红', enterpriseId: 'ent-3' } })
    if (path === '/v2/plugin/auth/token/refresh') return reply(200, { code: 0, data: { accessToken: 'acc-2', refreshToken: 'ref-2', expiresIn: 3600 } })
    reply(404, {})
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

describe('CodeBuddy browser sign-in', () => {
  it('signs in at its two sites as its CLI, platform CLI', () => {
    expect(CODEBUDDY_SIGN_IN_SITES.international).toMatchObject({ endpoint: 'https://www.codebuddy.ai', platform: 'CLI', name: 'CodeBuddy' })
    expect(CODEBUDDY_SIGN_IN_SITES.china).toMatchObject({ endpoint: 'https://copilot.tencent.com', platform: 'CLI' })
    expect(CODEBUDDY_SIGN_IN_SITES.ioa).toBeUndefined()
    expect(CODEBUDDY_SIGN_IN_SITES.international!.userAgent).toMatch(/^CLI\/[\d.]+ CodeBuddy\/[\d.]+$/)
    expect(codebuddyAccounts.browserSignIn).toBe(codebuddyBrowserSignIn)
  })

  it('goes through state, token, account and renewal against a stand-in, with none of WorkBuddy’s client headers', async () => {
    const site = codebuddySignInSite(await serve())
    const started = await beginSignIn(site)
    expect(started).toEqual({ url: 'https://www.codebuddy.ai/login?state=st-9', state: 'st-9' })
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/v2/plugin/auth/state?platform=CLI' })
    const session = await completeSignIn(site, started.state, { sleep: async () => {} })
    expect(session).toMatchObject({ access: 'acc-1', refresh: 'ref-1', uid: 'cb-7', enterpriseId: 'ent-3', name: '小红', domain: 'www.codebuddy.ai' })
    expect(seen.find((each) => each.url?.startsWith('/v2/plugin/login/account'))!.headers.authorization).toBe('Bearer acc-1')
    const renewed = await renewSession(site, session)
    expect(renewed).toMatchObject({ access: 'acc-2', refresh: 'ref-2', uid: 'cb-7' })
    const refresh = seen.find((each) => each.url === '/v2/plugin/auth/token/refresh')!
    expect(refresh.headers).toMatchObject({ 'x-refresh-token': 'ref-1', 'x-auth-refresh-source': 'plugin', 'x-enterprise-id': 'ent-3' })
    for (const each of seen) {
      expect(each.headers['user-agent']).toMatch(/^CLI\//)
      expect(Object.keys(each.headers).some((name) => name.startsWith('x-ide-'))).toBe(false)
    }
  })

  it('says an unknown edition and a failure in its own name', async () => {
    const flow = browserSignInFlow('CodeBuddy', { international: codebuddySignInSite(await serve()) })
    expect(() => flow.begin('ioa')).toThrow('CodeBuddy 没有 ioa 这个版本')
    await expect(renewSession(codebuddySignInSite('http://127.0.0.1:1'), { access: 'a', refresh: '', expires: 0, refreshExpiresAt: 0, domain: '', uid: '', enterpriseId: '', name: null })).rejects.toThrow('这个 CodeBuddy 账号的登录已失效')
  })

  it('runs the CLI on the login: the auth token, no key, the edition, and who it is', () => {
    const env = codebuddyAccounts.loginToken!('acc-1', 'china', { 'X-User-Id': 'cb-7', 'X-Enterprise-Id': 'ent-3', 'User-Agent': 'x', 'X-IDE-Type': 'y' })
    expect(env).toEqual({
      CODEBUDDY_AUTH_TOKEN: 'acc-1',
      CODEBUDDY_API_KEY: '',
      CODEBUDDY_API_KEY_DISABLED: '1',
      CODEBUDDY_INTERNET_ENVIRONMENT: 'internal',
      CODEBUDDY_CUSTOM_HEADERS: 'X-User-Id: cb-7\nX-Enterprise-Id: ent-3'
    })
    expect(codebuddyAccounts.loginToken!('acc-1', 'international', {}).CODEBUDDY_INTERNET_ENVIRONMENT).toBe('')
  })
})
