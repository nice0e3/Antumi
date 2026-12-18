import { fetchWithAgentProxy } from './agent-proxy'
import type { AgentKind, ResetCreditOutcome, ResetCredits, UsageSubscription, UsageWallet, UsageWindow } from '@antumi/protocol'

// What a source is told of the account whose reading it makes: the site it signed in at, and whether
// it is signed in at all (what the account store already knows, without reading its credentials).
// null says the store cannot tell.
export type UsageAccountContext = { id: string; site: string | null; signedIn: boolean | null }

// What the account store says of an account before its usage is read: whether it is still kept, and
// who and whether it is signed in as. `identity` is the name its sign-in holds, null when not known.
export type UsageIdentity = { exists: boolean; identity: string | null; signedIn: boolean | null }

export type UsageReading =
  | { signedIn: false }
  | {
      signedIn: true
      windows: UsageWindow[]
      plan: string | null
      resetCredits?: ResetCredits | null
      // Beside the windows, for a service that reports a wallet or a subscription of its own.
      wallet?: UsageWallet | null
      subscription?: UsageSubscription | null
    }

// home: an account's own folder (AccountSupport); without one, the user's.
export type UsageSource = (home?: string, account?: UsageAccountContext) => Promise<UsageReading>

// Spends one usage reset, the one `creditId` names if given, under an id the service uses to spend
// it at most once.
export type ResetCreditUse = (requestId: string, creditId?: string, home?: string) => Promise<ResetCreditOutcome>

// What a running agent said about its limits, and when: the frame's time as it came in, which a
// stage replayed from its log keeps. The windows it named (the rest unchanged), and whether the full
// reading is worth fetching again now.
export type UsageReport = { at: number; windows: UsageWindow[]; plan?: string | null; refresh?: boolean }

// The later windows over the earlier, each in the place it had: a report names only some windows,
// and moving those to the end would reorder the rows a client shows. New ones go last.
export function replaceWindows(earlier: readonly UsageWindow[], later: readonly UsageWindow[]): UsageWindow[] {
  const same = (a: UsageWindow, b: UsageWindow) => a.kind === b.kind && a.model === b.model
  return [...earlier.map((old) => later.find((window) => same(window, old)) ?? old), ...later.filter((window) => !earlier.some((old) => same(old, window)))]
}

// Two reports a driver saw before the host took them, the later winning window by window.
export function mergeUsageReports(earlier: UsageReport | null, later: UsageReport): UsageReport {
  return {
    at: Math.max(earlier?.at ?? later.at, later.at),
    windows: replaceWindows(earlier?.windows ?? [], later.windows),
    plan: later.plan ?? earlier?.plan,
    refresh: Boolean(earlier?.refresh || later.refresh)
  }
}

export type UsageFailure = 'auth-expired' | 'request-failed'

export class UsageFetchError extends Error {
  constructor(
    readonly code: UsageFailure,
    message: string,
    readonly details?: { httpStatus?: number; serviceCode?: number }
  ) {
    super(message)
  }
}

const TIMEOUT_MS = 10_000

// A body makes it a POST, as an RPC-style endpoint wants.
export async function fetchUsageJson(url: string, headers: Record<string, string>, body?: string, timeoutMs = TIMEOUT_MS, agent?: AgentKind): Promise<unknown> {
  let response: Awaited<ReturnType<typeof fetchWithAgentProxy>>
  try {
    response = await (agent ? fetchWithAgentProxy.bind(null, agent) : fetch)(url, { headers, signal: AbortSignal.timeout(timeoutMs), ...(body === undefined ? {} : { method: 'POST', body }) })
  } catch (error) {
    throw new UsageFetchError('request-failed', error instanceof Error ? error.message : String(error))
  }
  // Access tokens expire between agent runs; the agent's own CLI refreshes them, Antumi never writes credentials.
  if (response.status === 401 || response.status === 403) {
    throw new UsageFetchError('auth-expired', `${url} answered ${response.status}`, { httpStatus: response.status })
  }
  if (!response.ok) {
    throw new UsageFetchError('request-failed', `${url} answered ${response.status}`, { httpStatus: response.status })
  }
  return response.json()
}

export function parseJson(raw: string | null): unknown {
  if (raw === null) {
    return null
  }
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}
