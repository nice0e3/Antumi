import { z } from 'zod'
import { AgentKind } from './agent'
import { agentDescriptor } from './agents'
import { quotaVerdict, type AgentUsage, type QuotaState } from './usage'

// Accounts an agent signs in to (Settings → Agent → 账号): each runs in a config folder of its own,
// which core points the agent's process at. The default account is the user's own folder, as the
// agent finds it without Antumi; it is always there and cannot be removed.

export const DEFAULT_ACCOUNT = 'default'

// Never renamed: a stage keeps the account it ran on, and the folder is named after it.
export const AgentAccountId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/)
export type AgentAccountId = z.infer<typeof AgentAccountId>

// Verification state of an account's sign-in: 'checking' while core's initial check is still running,
// 'signed-in' / 'signed-out' once confirmed, or 'failed' when the probe could not tell.
export const ACCOUNT_AUTH_STATES = ['checking', 'signed-in', 'signed-out', 'failed'] as const
export const AccountAuthState = z.enum(ACCOUNT_AUTH_STATES)
export type AccountAuthState = z.infer<typeof AccountAuthState>

// label: the user's name for it; email and plan: what its sign-in says, where it says. edition:
// for an account signed in with an API key rather than in a terminal (its descriptor's
// accountKeys), the edition of the service the key is for. Older cores leave it out.
export const AgentAccount = z.object({
  id: AgentAccountId,
  agent: AgentKind,
  label: z.string().trim().max(60).nullable(),
  email: z.string().nullable(),
  plan: z.string().nullable(),
  signedIn: z.boolean(),
  // Optional for compatibility with older cores, which report only `signedIn`.
  authState: AccountAuthState.optional(),
  createdAt: z.number(),
  edition: z.string().max(40).nullable().optional(),
  // For an agent whose sign-in has more than one site (its descriptor's accountSites): the one this
  // account signed in at; for the user's own, which Antumi did not sign in, the one its sign-in says,
  // where it says. Older cores leave it out, and never set it on the user's own.
  site: z.string().max(20).nullable().optional(),
  // For an agent that reads the credits of an account with a token the user gave it (WorkBuddy's): whether it holds one,
  // and whether it claims the day's check-in by itself. Never the token. Older cores leave both out.
  credits: z.boolean().optional(),
  // Where the token came from: a sign-in in the browser (renewed by Antumi), or one the user gave. Also set, alone, on an account of
  // an agent that signs in in the browser without reading credits (its descriptor's accountBrowserSignIn).
  creditsFrom: z.enum(['browser', 'token']).optional(),
  // When the token it reads credits with was last changed (its credential's update time): a page drops a reading of the token it
  // replaced. Not the token, and older cores leave it out.
  creditsUpdatedAt: z.number().optional(),
  // Of a browser sign-in: 'ended' when the service says it is gone (sign in again), else why its last renewal failed. Absent when well.
  loginNote: z.string().max(300).optional(),
  // Whether it claims the day's check-in by itself: with its token (accountCredits), or with its own sign-in (accountCheckin).
  checkin: z.boolean().optional()
})
export type AgentAccount = z.infer<typeof AgentAccount>

// What the user gives such an account: the token its service signed them in with, and the id that names them to it. Never
// sent back.
export const AccountCredits = z.object({ token: z.string().trim().min(1).max(8000), userId: z.string().trim().min(1).max(200) })
export type AccountCredits = z.infer<typeof AccountCredits>

// A missing or ambiguous service response never makes check-in available.
export const ACCOUNT_CHECKIN_STATES = ['checked-in', 'available', 'not-eligible', 'ended', 'unsupported', 'missing', 'error'] as const
export const AccountCheckinState = z.enum(ACCOUNT_CHECKIN_STATES)
export type AccountCheckinState = z.infer<typeof AccountCheckinState>

export const AccountCheckin = z.object({
  state: AccountCheckinState,
  // The service's own day the answer is for (YYYY-MM-DD), and the zone it counts days in; null where nothing was read.
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  timezone: z.string().max(64).nullable(),
  // The service's streak, where it said one; null where it did not.
  streakDays: z.number().int().nonnegative().nullable(),
  error: z.enum(['auth-expired', 'request-failed']).nullable(),
  httpStatus: z.int().min(300).max(599).optional(),
  serviceCode: z.int().optional(),
  checkedAt: z.number(),
  // Of an available day this computer cannot claim, for a service that checks the device a claim comes from (TRAE's): it holds
  // no device id the service accepts, or its id already claimed a day today (another account's). Absent when it can.
  blocked: z.enum(['device-missing', 'device-used']).optional(),
  // Of an unsupported one: its sign-in, not its site, has none to read (accountCheckin.signInUnsupported). Absent otherwise.
  unsupported: z.enum(['sign-in']).optional()
})
export type AccountCheckin = z.infer<typeof AccountCheckin>

// device-missing / device-used: this computer cannot claim it (AccountCheckin.blocked), said before asking or by the service.
export const AccountCheckinClaim = z.object({
  outcome: z.enum(['claimed', 'already-claimed', 'not-eligible', 'event-ended', 'device-missing', 'device-used', 'failed']),
  credit: z.number().nullable(),
  status: AccountCheckin
})
export type AccountCheckinClaim = z.infer<typeof AccountCheckinClaim>

// Where an account's browser sign-in stands: none begun, waiting for the user to finish in the browser, done, or failed (error says why).
export const BrowserSignInState = z.object({ state: z.enum(['none', 'waiting', 'done', 'failed']), error: z.string().nullable() })
export type BrowserSignInState = z.infer<typeof BrowserSignInState>

// What an account that signs in with an API key is given: the key, never sent back, and the
// edition of the service it is for, one its descriptor's accountKeys names.
export const AccountKey = z.object({ apiKey: z.string().trim().min(1).max(4000), edition: z.string().min(1).max(40) })
export type AccountKey = z.infer<typeof AccountKey>

// active: the account each agent's next process starts on, the default where none is named.
// autoSwitch: a turn that runs into a usage limit moves its agent to the next account with quota.
export const AgentAccounts = z.object({
  accounts: z.array(AgentAccount),
  active: z.partialRecord(AgentKind, AgentAccountId),
  autoSwitch: z.boolean(),
  // The agents whose accounts' own-sign-in check-in (descriptor accountCheckin) the user turned on: until then nothing reads
  // their sign-in for it or asks the service. Older cores leave it out (account-own-checkin).
  checkinAgents: z.array(AgentKind).optional()
})
export type AgentAccounts = z.infer<typeof AgentAccounts>

export function accountsSupported(agent: AgentKind): boolean {
  return agentDescriptor(agent).capabilities.accounts
}

// Effective sign-in verification state; older cores without `authState` rely on `signedIn`.
export function accountAuthState(account: Pick<AgentAccount, 'signedIn' | 'authState'>): AccountAuthState {
  return account.authState ?? (account.signedIn ? 'signed-in' : 'signed-out')
}

export function activeAccount(state: Pick<AgentAccounts, 'active'> | null | undefined, agent: AgentKind): AgentAccountId {
  return state?.active[agent] ?? DEFAULT_ACCOUNT
}

// A reading's account: an older core's reading, without one, is the default account's.
export function usageAccount(usage: Pick<AgentUsage, 'account'>): AgentAccountId {
  return usage.account ?? DEFAULT_ACCOUNT
}

export function accountUsage(list: readonly AgentUsage[], agent: AgentKind, account: AgentAccountId): AgentUsage | undefined {
  return list.find((usage) => usage.agent === agent && usageAccount(usage) === account)
}

// The reading the agent's next process spends: its active account's.
export function activeUsage(list: readonly AgentUsage[], state: Pick<AgentAccounts, 'active'> | null | undefined, agent: AgentKind): AgentUsage | undefined {
  return accountUsage(list, agent, activeAccount(state, agent))
}

const STATE_ORDER: Record<QuotaState, number> = { ok: 0, tight: 1, unknown: 2, exhausted: 3 }

// The account an agent moves to when `exclude` runs out: a signed-in one with quota, those with room
// before those near a cap or without a reading, then the least used; null when none has any.
export function pickAccount(accounts: readonly AgentAccount[], usage: readonly AgentUsage[], agent: AgentKind, exclude: AgentAccountId | null, now: number): AgentAccount | null {
  const ranked = accounts
    .filter((account) => account.agent === agent && account.signedIn && account.id !== exclude)
    .map((account, index) => {
      const verdict = quotaVerdict(accountUsage(usage, agent, account.id), now)
      return { account, index, state: verdict.state, used: verdict.window?.usedPercent ?? 0 }
    })
    .filter((entry) => entry.state !== 'exhausted')
  ranked.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.used - b.used || a.index - b.index)
  return ranked[0]?.account ?? null
}
