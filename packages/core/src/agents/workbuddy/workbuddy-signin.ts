import { randomBytes } from 'node:crypto'
import { beginSignIn as begin, browserSignInFlow, completeSignIn as complete, renewSession as renew, type Clock, type Session, type SignInClient, type SignInStart } from '../browser-sign-in'

// WorkBuddy's browser sign-in (browser-sign-in.ts), done as the app's own client does it. It goes out as the official client: the
// app's name and version in the headers and on the sign-in page; docs/WORKBUDDY.md says what that risks.
// Written from the app's and Magpie's plugin's code; none of it has been tried against the real service.

export type SignInSite = { endpoint: string; platform: string; app: string; cli: string; appName: string }

// The two sites, as the app's product.json names them. The version is the app's own, which the sign-in page asks for.
export const SIGN_IN_SITES: Record<string, SignInSite> = {
  china: { endpoint: 'https://copilot.tencent.com', platform: 'workbuddy', app: '5.9.3', cli: '2.165.0', appName: 'WorkBuddy' },
  international: { endpoint: 'https://www.workbuddy.ai', platform: 'workbuddy-ai', app: '5.9.3', cli: '2.165.0', appName: 'workbuddy-ai' }
}

// The headers the app's own client puts on its calls.
export function clientHeaders(site: SignInSite, session: { domain: string; enterpriseId: string }): Record<string, string> {
  return {
    'X-Product': 'SaaS',
    'X-IDE-Type': 'WorkBuddy',
    'X-IDE-Name': 'WorkBuddy',
    'X-IDE-Version': site.app,
    'X-Requested-With': 'XMLHttpRequest',
    'X-Domain': session.domain || new URL(site.endpoint).host,
    'User-Agent': `WorkBuddy/${site.app} ${site.appName}/${site.app} CLI/${site.cli}`,
    ...(session.enterpriseId ? { 'X-Enterprise-Id': session.enterpriseId, 'X-Tenant-Id': session.enterpriseId } : {})
  }
}

function client(site: SignInSite): SignInClient {
  return {
    name: 'WorkBuddy',
    endpoint: site.endpoint,
    platform: site.platform,
    userAgent: `WorkBuddy/${site.app}`,
    // As the app opens it: its own version (the China page hides some sign-in ways below 5.8.0) and a session id.
    page: () => ({ version: site.app, loginSessionId: randomBytes(16).toString('hex') }),
    headers: (session) => clientHeaders(site, session)
  }
}

export const beginSignIn = (site: SignInSite): Promise<SignInStart> => begin(client(site))
export const completeSignIn = (site: SignInSite, state: string, options?: Partial<Clock> & { deadline?: number }): Promise<Session> => complete(client(site), state, options)
export const renewSession = (site: SignInSite, session: Session, now?: number): Promise<Session> => renew(client(site), session, now)

export const workbuddyBrowserSignIn = browserSignInFlow('WorkBuddy', Object.fromEntries(Object.entries(SIGN_IN_SITES).map(([edition, site]) => [edition, client(site)])))
