import { browserSignInFlow, type SignInClient } from '../browser-sign-in'

// CodeBuddy's browser sign-in (browser-sign-in.ts), as its CLI's own terminal sign-in does it: platform `CLI` on the site of each
// edition, as its product.json (international) and product.internal.json (China) name them. Written from the CLI's code; none of it
// has been tried against the real service. iOA signs in through its company's own login, so it stays an API key.

const CLI_VERSION = '2.191.0'

export function codebuddySignInSite(endpoint: string): SignInClient {
  return {
    name: 'CodeBuddy',
    endpoint,
    platform: 'CLI',
    // The CLI's own: its platform and its product, each with its version.
    userAgent: `CLI/${CLI_VERSION} CodeBuddy/${CLI_VERSION}`,
    page: () => ({}),
    // What the CLI adds to its renewal beside the refresh token: the enterprise the account belongs to, if any.
    headers: (session): Record<string, string> => (session.enterpriseId ? { 'X-Enterprise-Id': session.enterpriseId, 'X-Tenant-Id': session.enterpriseId } : {})
  }
}

export const CODEBUDDY_SIGN_IN_SITES: Record<string, SignInClient> = {
  international: codebuddySignInSite('https://www.codebuddy.ai'),
  china: codebuddySignInSite('https://copilot.tencent.com')
}

export const codebuddyBrowserSignIn = browserSignInFlow('CodeBuddy', CODEBUDDY_SIGN_IN_SITES)
