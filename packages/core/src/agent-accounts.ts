import { applyActiveAgentProxy, buildActiveAgentChildEnv, refreshActiveAgentProxy } from './agent-proxy'
import { agentCliAccess } from './agent-cli-access'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { lstat, mkdir, readdir, rm, unlink } from 'node:fs/promises'
import path from 'node:path'
import type { AccountAuthCommand } from './agent-command'
import { z } from 'zod'
import {
  AGENT_KINDS, AgentAccountId, AgentKind, DEFAULT_ACCOUNT, accountsSupported, activeAccount, agentDescriptor, pickAccount, quotaVerdict, accountUsage,
  type AccountAuthState, type AccountCheckin, type AccountCheckinClaim, type AccountCredits, type AccountKey, type AgentAccount, type AgentAccounts, type AgentUsage, type BrowserSignInState, type Terminal
} from '@antumi/protocol'
import { planLaunch, readJsonIfExists, writePrivateJson } from '@antumi/protocol/node'
import { adapterOf } from './agents'
import type { AccountSession as Session, AccountSupport, CheckinClaim, CheckinReading, CreditsAuth } from './agents/agent-adapter'
import { renewalDue, sessionEnded, type BrowserSignInFlow } from './agents/browser-sign-in'
import type { CredentialStore } from './credential-store'
import { Rejection } from './rejection'
import { UsageFetchError, type UsageIdentity } from './usage-source'

// What the file keeps of an account; whether it is signed in is read again at each load.
const Saved = z.object({
  id: AgentAccountId,
  agent: AgentKind,
  label: z.string().nullable(),
  email: z.string().nullable(),
  plan: z.string().nullable(),
  createdAt: z.number(),
  // An account that signs in with an API key, for this edition; its key is in the credential store.
  edition: z.string().nullable().optional(),
  // Where its sign-in was done, for an agent with several sites (its descriptor's accountSites).
  site: z.string().nullable().optional(),
  // Claims the day's check-in by itself (agent's descriptor accountCredits or accountCheckin): the user's choice, off until they
  // make it.
  checkin: z.boolean().optional(),
  // Of one that claims it with its own sign-in: the user that sign-in was of when the choice was made. The choice is that user's:
  // another signed in to the account claims nothing.
  checkinUser: z.string().optional()
})
type Saved = z.infer<typeof Saved>
const SavedFile = z.object({
  version: z.literal(1),
  accounts: z.array(Saved),
  active: z.partialRecord(AgentKind, AgentAccountId),
  autoSwitch: z.boolean(),
  // The agents whose own-sign-in check-in (descriptor accountCheckin) the user turned on.
  checkinAgents: z.array(AgentKind).optional()
})

const LOGOUT_TIMEOUT_MS = 30_000

export type AccountDeps = {
  // Signs in, in a terminal the user follows.
  signIn(argv: AccountAuthCommand, env: Record<string, string>, title: string, agent?: AgentKind, cwd?: string, unsetEnv?: readonly string[]): Promise<Terminal>
  waitForExit(terminalId: string): Promise<number | null>
  // An account was signed in, or out, or removed: its usage is worth reading now, or no more.
  accountChanged(agent: AgentKind, id: string, removed: boolean): void
  // A committed identity transition invalidates usage synchronously, before the account is announced.
  usageIdentityChanged?(agent: AgentKind, id: string, signedIn: boolean, readToken?: object): void
  // A deferred auto-switch succeeded once initial verification settled; wake waiting resume runs.
  quotaRestored?(agent: AgentKind): void
  changed(accounts: AgentAccounts): void
  // A sign-in that was meant to add an account signed in as the one `same` already is, and was dropped.
  duplicate?(agent: AgentKind, same: string): void
  // Where an account's own-sign-in check-in stands, read or claimed by the page or the daily claim, for pages already open.
  checkinChanged?(agent: AgentKind, id: string, status: AccountCheckin): void
  // An account's daily check-in was turned on, or given a new token: worth trying now rather than when next due.
  checkinWanted?(agent: AgentKind): void
  inUse?(agent: AgentKind, id: string): boolean
  // Stops idle conversations still holding a process on this account before logout and archiving.
  releaseIdle?(agent: AgentKind, id: string): Promise<void>
  newId?(): string
  // Runs the CLI's sign-out to its end, whatever it says.
  signOut?(command: string, args: readonly string[], env: Record<string, string>, unsetEnv?: readonly string[]): Promise<void>
  // The agent sessions an account's stages ran, for a folder that moves where its sessions are kept (WorkBuddy's).
  accountSessions?(agent: AgentKind, id: string): readonly string[]
  // Where an account's API key is kept, never in the accounts file.
  credentials?: Pick<CredentialStore, 'get' | 'set' | 'delete'>
  // The browser sign-in of each agent whose service has one (its adapter's accounts.browserSignIn), by the edition of the account:
  // asks for the page to open, waits for the user to finish there, renews a session, and gives the headers of the client it was made as.
  browserSignIn?: Partial<Record<AgentKind, BrowserSignInFlow>>
}

const KEY_CREDENTIAL = 'agent-account'
// A token the user gave an account to read its credits with, apart from the API key it runs on.
const CREDITS_CREDENTIAL = 'agent-account-credits'
const keyInstance = (agent: AgentKind, id: string) => `${agent}/${id}`

// A browser sign-in's session as the credential keeps it (strings only): `source` tells it from a token the user gave.
function payloadOf(session: Session): Record<string, string> {
  return { source: 'browser', token: session.access, userId: session.uid, refresh: session.refresh, expires: String(session.expires), refreshExpiresAt: String(session.refreshExpiresAt), domain: session.domain, enterpriseId: session.enterpriseId, name: session.name ?? '' }
}
function sessionOf(payload: Record<string, string>): Session {
  return { access: payload.token ?? '', refresh: payload.refresh ?? '', expires: Number(payload.expires) || 0, refreshExpiresAt: Number(payload.refreshExpiresAt) || 0, domain: payload.domain ?? '', uid: payload.userId ?? '', enterpriseId: payload.enterpriseId ?? '', name: payload.name || null }
}

// What an agent's process starts on: the account, and the variables pointing it at its folder
// (none for the user's own).
export type AccountLaunch = { id: string; env: Record<string, string> | null }

// Another account of the same agent that is signed in as the same person, by the name each sign-in says.
// A browser that still holds one account's session signs a new sign-in in as that account, so the account
// added for it is a second slot for the first.
function sameSignIn(all: readonly Saved[], account: Saved, signedIn: ReadonlyMap<string, boolean>): string | null {
  if (!account.email) return null
  return all.find((each) => each.agent === account.agent && each.id !== account.id && each.email === account.email && signedIn.get(key(each.agent, each.id)))?.id ?? null
}
// The site an account signs in at, as the agent's descriptor names it; the first (its default) when none is
// given, and none for an agent with a single site.
function siteOf(agent: AgentKind, site: string | undefined): string | null {
  const sites = agentDescriptor(agent).accountSites
  if (!sites?.length) return null
  if (site === undefined) return sites[0]!.id
  if (!sites.some((each) => each.id === site)) throw new Rejection('account-site-unknown', `${agentDescriptor(agent).label} 没有这个登录站点：${site}`)
  return site
}
// The edition a key is for, as the agent's descriptor names it.
function keyEdition(agent: AgentKind, edition: string): string {
  const editions = agentDescriptor(agent).accountKeys?.editions ?? []
  if (!editions.some((each) => each.id === edition)) throw new Rejection('account-key-unsupported', `${agentDescriptor(agent).label} 没有这个版本：${edition}`)
  return edition
}

// Whether accounts of this edition may sign in in the browser, as the agent's descriptor says.
function signsInInBrowser(agent: AgentKind, edition: string | null | undefined): boolean {
  return Boolean(edition) && (agentDescriptor(agent).accountBrowserSignIn?.editions ?? []).includes(edition!)
}

function support(agent: AgentKind): AccountSupport {
  const accounts = adapterOf(agent).accounts
  if (!accountsSupported(agent) || !accounts) throw new Rejection('account-unsupported', `${agentDescriptor(agent).label} 不支持多账号`)
  return accounts
}

// One account as usage polling sees it: its folder, what the store already knows of its sign-in, and
// a way to read that again before a reading, so a slot that changed hands does not keep old numbers.
export type AccountUsageHome = {
  agent: AgentKind
  id: string
  home: string | undefined
  site: string | null
  signedIn: boolean | null
  identify?: (readToken?: object) => Promise<UsageIdentity>
}

// The agents' accounts (Settings → Agent → 账号): the list in one file, each account but the user's
// own in a folder under `root`, named by its id and never moved, since Claude Code keys its sign-in
// by the folder's exact path. Changes run one at a time.
export class AgentAccountStore {
  private saved: Saved[] = []
  private active: Partial<Record<AgentKind, string>> = {}
  private autoSwitch = true
  // Each entry represents one enabling of the feature, including across a quick off/on.
  private readonly checkinAgents = new Map<AgentKind, object>()
  private readonly signedIn = new Map<string, boolean>()
  private readonly authStates = new Map<string, AccountAuthState>()
  private readonly stableIdentities = new Map<string, string>()
  // The site each signed-in account's own sign-in says it is at (checkIdentity), for one with none saved: shown, and never what
  // it signs in or reads usage with.
  private readonly signedInSites = new Map<string, string>()
  // The newest check of each slot's sign-in: a check that comes back after a newer one, or after the
  // slot was signed out or removed, must not write the name or sign-in it read before.
  private readonly checkTokens = new Map<string, object>()
  // Tracks only the initial startup verification pass so startup callers (UsageService,
  // EnvironmentService) can share its in-flight CLI probes, while explicit refreshes always run
  // fresh with a newer check token.
  private readonly initialInFlight = new Map<string, { token: object; promise: Promise<boolean | null>; readTokens: Set<object> }>()
  private loadGeneration = 0
  private initialCheckPromise: Promise<void> | null = null
  private initialCheckSettled: Promise<void> = Promise.resolve()
  private resolveInitialCheck: (() => void) | null = null
  private readonly agentInitialChecks = new Map<AgentKind, Promise<void>>()
  private readonly agentInitialResolvers = new Map<AgentKind, () => void>()
  private readonly pendingSwitchFrom = new Map<AgentKind, { spent: string; now: number }>()
  private readonly activeLogins = new Set<string>()
  // The terminal each running sign-in is in, for the address it printed.
  private readonly loginTerminals = new Map<string, string>()
  // When each account last ran out, kept in memory. Among accounts that tie on what a reading says
  // (an agent that reports none, TRAE, ties them all), the one that ran out longest ago goes first,
  // so three accounts take turns instead of the first two passing the limit back and forth.
  private readonly spentAt = new Map<string, number>()
  private chain: Promise<unknown> = Promise.resolve()
  private readonly browserSignIns = new Map<string, BrowserSignInState>()
  private readonly renewals = new Map<string, Promise<void>>()
  private readonly renewalErrors = new Map<string, string>()
  // Browser sign-ins the service said are gone: signed out until signed in again, and not asked to renew again.
  private readonly ended = new Set<string>()
  // The day's check-in each account last read successfully, by its token and the service's day: not carried into another
  // account's slot, another token, or another day.
  private readonly checkins = new Map<string, { creditsUpdatedAt: number; day: string; at: number; read: AccountCheckin }>()
  // The same, for an account that reads it with its own sign-in: by the token that sign-in held.
  private readonly ownCheckins = new Map<string, { token: string; userId: string; day: string; at: number; read: AccountCheckin }>()
  private lastCreditsStamp = 0

  constructor(
    private readonly file: string,
    private readonly root: string,
    private readonly deps: AccountDeps
  ) {}

  async load(): Promise<void> {
    try {
      const raw = await readJsonIfExists(this.file)
      const parsed = raw === undefined ? null : SavedFile.safeParse(raw)
      if (parsed && !parsed.success) console.error(`[antumi-core] ${this.file} is not a list of accounts; ignoring it until one is saved`)
      if (parsed?.success) {
        const { accounts, active, autoSwitch, checkinAgents = [] } = parsed.data
        this.saved = accounts
        this.active = active
        this.autoSwitch = autoSwitch
        this.checkinAgents.clear()
        for (const agent of checkinAgents) this.checkinAgents.set(agent, {})
      }
    } catch (error) {
      console.error(`[antumi-core] cannot read ${this.file}:`, error instanceof Error ? error.message : error)
    }
    this.loadGeneration += 1
    this.signedIn.clear()
    this.authStates.clear()
    this.stableIdentities.clear()
    this.signedInSites.clear()
    this.checkTokens.clear()
    this.initialInFlight.clear()
    this.pendingSwitchFrom.clear()
    this.initialCheckPromise = null
    this.resolveInitialCheck?.()
    this.resolveInitialCheck = null
    for (const resolve of this.agentInitialResolvers.values()) resolve()
    this.agentInitialResolvers.clear()
    this.agentInitialChecks.clear()

    const checkingAgents = new Set<AgentKind>()
    for (const account of this.allSlots()) {
      const slot = key(account.agent, account.id)
      const adapter = adapterOf(account.agent)
      if (account.edition) {
        const signedIn = Boolean(this.deps.credentials?.get(KEY_CREDENTIAL, keyInstance(account.agent, account.id))) || this.browserLoginGood(account.agent, account.id)
        this.signedIn.set(slot, signedIn)
        this.authStates.set(slot, signedIn ? 'signed-in' : 'signed-out')
      } else if ((account.id === DEFAULT_ACCOUNT && adapter.accounts?.own === false) || (!adapter.accounts?.checkIdentity && !adapter.signedIn)) {
        this.signedIn.set(slot, false)
        this.authStates.set(slot, 'signed-out')
      } else {
        this.authStates.set(slot, 'checking')
        checkingAgents.add(account.agent)
      }
    }
    for (const agent of checkingAgents) {
      let resolveAgent: (() => void) | null = null
      this.agentInitialChecks.set(agent, new Promise<void>((resolve) => { resolveAgent = resolve }))
      if (resolveAgent) this.agentInitialResolvers.set(agent, resolveAgent)
    }
    if (checkingAgents.size > 0) {
      this.initialCheckSettled = new Promise<void>((resolve) => { this.resolveInitialCheck = resolve })
    } else {
      this.initialCheckSettled = Promise.resolve()
    }
  }

  // Runs the first sign-in verification pass in the background after core publishes its endpoint.
  // Safe to call more than once: concurrent or repeated calls share the same pass.
  startInitialCheck(): Promise<void> {
    if (this.initialCheckPromise) return this.initialCheckPromise
    const generation = this.loadGeneration
    const resolveAll = this.resolveInitialCheck
    const pending = this.allSlots().filter((account) => this.authStates.get(key(account.agent, account.id)) === 'checking')
    const byAgent = new Map<AgentKind, Saved[]>()
    for (const account of pending) {
      const group = byAgent.get(account.agent) ?? []
      group.push(account)
      byAgent.set(account.agent, group)
    }
    const resolveAgent = (agent: AgentKind) => {
      const resolver = this.agentInitialResolvers.get(agent)
      if (resolver && this.loadGeneration === generation) {
        this.agentInitialResolvers.delete(agent)
        resolver()
      }
    }
    const pass = (async () => {
      await Promise.allSettled([...byAgent.entries()].map(async ([agent, slots]) => {
        try {
          await Promise.allSettled(slots.map((account) => this.check(account.agent, account.id, undefined, 'initial')))
          // If an explicit refresh superseded an initial probe while a slot was still 'checking',
          // wait for that newer check before finalizing fallback state or waking waiters.
          while (this.loadGeneration === generation) {
            const superseded = slots
              .map((account) => this.initialInFlight.get(key(account.agent, account.id)))
              .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
            if (superseded.length === 0) break
            await Promise.allSettled(superseded.map((entry) => entry.promise))
          }
          if (this.loadGeneration !== generation) return
          let transitioned = false
          for (const account of slots) {
            const slot = key(account.agent, account.id)
            if (this.authStates.get(slot) === 'checking' && !this.signedIn.has(slot) && !this.initialInFlight.has(slot)) {
              this.signedIn.set(slot, false)
              this.authStates.set(slot, 'failed')
              transitioned = true
            }
          }
          if (transitioned) this.deps.changed(this.list())
        } finally {
          resolveAgent(agent)
        }
      }))
    })().finally(() => {
      if (this.loadGeneration === generation) {
        for (const agent of [...this.agentInitialResolvers.keys()]) resolveAgent(agent)
        this.resolveInitialCheck = null
      }
      resolveAll?.()
    })
    this.initialCheckPromise = pass
    return pass
  }

  // Resolves once the initial background verification pass has settled (for one agent or all).
  whenInitialCheckSettled(agent?: AgentKind): Promise<void> {
    if (agent) return this.agentInitialChecks.get(agent) ?? Promise.resolve()
    return this.initialCheckSettled
  }

  private allSlots(): Saved[] {
    return AGENT_KINDS.filter(accountsSupported).flatMap((agent) => {
      const own = this.saved.find((each) => each.agent === agent && each.id === DEFAULT_ACCOUNT)
      return [own ?? { id: DEFAULT_ACCOUNT, agent, label: null, email: null, plan: null, createdAt: 0 }, ...this.saved.filter((each) => each.agent === agent && each.id !== DEFAULT_ACCOUNT)]
    })
  }

  list(): AgentAccounts {
    const accounts = this.allSlots()
    return {
      accounts: accounts.map((account): AgentAccount => {
        const slot = key(account.agent, account.id)
        const reads = Boolean(agentDescriptor(account.agent).accountCredits)
        const browser = Boolean(agentDescriptor(account.agent).accountBrowserSignIn)
        const ownCheckin = this.ownCheckinSite(account.agent, account.id)
        const { checkin, checkinUser: _user, ...rest } = account
        // One with no site saved (the user's own) shows the one its sign-in says, where it says.
        const site = account.site ?? this.signedInSites.get(slot)
        const auth = reads ? this.creditsAuth(account.agent, account.id) : null
        const from = this.creditsFrom(account.agent, account.id)
        const note = this.loginNote(account.agent, account.id)
        const updatedAt = auth ? this.creditsUpdatedAt(account.agent, account.id) : undefined
        const signedIn = this.signedIn.get(slot) ?? false
        const authState = this.authStates.get(slot) ?? (signedIn ? 'signed-in' : 'signed-out')
        return {
          ...rest,
          ...(site ? { site } : {}),
          signedIn,
          authState,
          ...(reads ? { credits: auth !== null, ...(from ? { creditsFrom: from } : {}), ...(auth && updatedAt !== undefined ? { creditsUpdatedAt: updatedAt } : {}), ...(note ? { loginNote: note } : {}), checkin: Boolean(checkin) && auth !== null }
            : browser ? { ...(from ? { creditsFrom: from } : {}), ...(note ? { loginNote: note } : {}) } : {}),
          ...(ownCheckin ? { checkin: this.ownClaims(account.agent, account.id) } : {})
        }
      }),
      active: Object.fromEntries(AGENT_KINDS.filter(accountsSupported).map((agent) => [agent, this.activeOf(agent)])),
      autoSwitch: this.autoSwitch,
      checkinAgents: [...this.checkinAgents.keys()]
    }
  }

  autoSwitching(): boolean {
    return this.autoSwitch
  }

  activeOf(agent: AgentKind): string {
    const id = activeAccount({ active: this.active }, agent)
    return this.find(agent, id) ? id : DEFAULT_ACCOUNT
  }

  // The folder an account runs in; undefined for the user's own.
  home(agent: AgentKind, id: string): string | undefined {
    return id === DEFAULT_ACCOUNT ? undefined : path.join(this.root, agent, id)
  }

  // Whether the active account has credentials to run with: stored key for a key account, else the adapter's check.
  async activeSignedIn(agent: AgentKind, defaultSignedIn?: boolean | null): Promise<boolean | null> {
    const adapter = adapterOf(agent)
    if (accountsSupported(agent)) {
      const id = this.activeOf(agent)
      const slot = key(agent, id)
      if (this.find(agent, id)?.edition) return Boolean(this.deps.credentials?.get(KEY_CREDENTIAL, keyInstance(agent, id))) || this.browserLoginGood(agent, id)
      // Reuse environment detection's default-home result only when the adapter declares that
      // detect() and signedIn(undefined) read the exact same login state; never short-circuit
      // managed non-default accounts or adapters with distinct auth sources (such as TRAE).
      if (id === DEFAULT_ACCOUNT && defaultSignedIn != null && adapter.detectChecksDefaultSignIn) return defaultSignedIn
      const running = this.initialInFlight.get(slot)
      if (running && this.checkTokens.get(slot) === running.token) return running.promise
      if (this.authStates.get(slot) === 'checking') return this.check(agent, id, undefined, 'initial')
      return adapter.signedIn ? adapter.signedIn(this.home(agent, id)) : null
    }
    if (defaultSignedIn != null && adapter.detectChecksDefaultSignIn) return defaultSignedIn
    return adapter.signedIn ? adapter.signedIn(undefined) : null
  }

  // Where the agent's next process runs, its folder readied; null for an agent without accounts.
  async launch(agent: AgentKind, picked?: string): Promise<AccountLaunch | null> {
    const accounts = adapterOf(agent).accounts
    if (!accountsSupported(agent) || !accounts) return null
    const id = picked ?? this.activeOf(agent)
    this.require(agent, id)
    const home = this.home(agent, id)
    if (!home) {
      if (accounts.own === false) throw new Rejection('account-missing', `还没有可用的 ${agentDescriptor(agent).label} 账号，请在设置 → 账号里添加并登录`)
      return { id, env: null }
    }
    await accounts.prepare(home, this.prepared(agent, id))
    // A login due for renewal is renewed before the agent starts on it: its token is the one it runs on for the whole run.
    await this.renewCredits(agent, id)
    return { id, env: { ...accounts.env(home), ...this.keyEnv(agent, id, accounts) } }
  }

  // An API key account's variables; nothing for one signed in in a terminal.
  private keyEnv(agent: AgentKind, id: string, accounts: AccountSupport): Record<string, string> {
    const edition = this.find(agent, id)?.edition
    if (!edition) return {}
    const apiKey = this.deps.credentials?.get(KEY_CREDENTIAL, keyInstance(agent, id))?.payload.apiKey
    if (!apiKey && this.browserLoginGood(agent, id)) {
      // Signed in in the browser: the agent runs on that login, as the service's own client does, and so spends the account's own plan.
      const session = sessionOf(this.deps.credentials?.get(CREDITS_CREDENTIAL, keyInstance(agent, id))?.payload ?? {})
      const flow = this.deps.browserSignIn?.[agent]
      if (accounts.loginToken && flow) // The CLI names the user `anonymous` unless told: the service counts the use to the id the login was made as.
      return accounts.loginToken(session.access, edition, { ...flow.headers(edition, session), 'X-User-Id': encodeURIComponent(session.uid) })
    }
    if (!apiKey || !accounts.keys) throw new Rejection('account-key-missing', this.creditsFrom(agent, id) === 'browser' ? '这个账号的登录已失效，请在设置 → 账号里重新在浏览器里登录' : signsInInBrowser(agent, edition) ? '这个账号还没有登录，请在设置 → 账号里点「在浏览器里登录」' : '这个账号没有 API Key，请在设置 → 账号里重新填写')
    return accounts.keys(apiKey, edition)
  }

  // What an account folder's preparation is told of the account: the site it is on, and the sessions it ran.
  private prepared(agent: AgentKind, id: string): { edition: string | null; sessions: () => readonly string[] } {
    return { edition: this.find(agent, id)?.edition ?? null, sessions: () => this.deps.accountSessions?.(agent, id) ?? [] }
  }

  // Whether it is one of the agent's accounts: a conversation may keep one that was removed since.
  exists(agent: AgentKind, id: string): boolean {
    return this.find(agent, id) !== null
  }

  // Usage also reads the user's own login for agents without managed accounts. site and signedIn
  // are what the accounts store already knows, for a usage source that asks the account's own CLI:
  // the site saved for it, since one with none keeps the environment Antumi started in.
  homes(): AccountUsageHome[] {
    const accounts = this.list().accounts
    // An agent without accounts has no sign-in of its own kept here: null leaves that judgement to
    // its usage source rather than calling the user's own login signed out.
    return AGENT_KINDS.flatMap((agent): AccountUsageHome[] => accountsSupported(agent)
      ? accounts.filter((account) => account.agent === agent).map((account) => ({
          agent,
          id: account.id,
          home: this.home(agent, account.id),
          site: this.find(agent, account.id)?.site ?? null,
          signedIn: account.authState === 'checking' ? null : account.signedIn,
          identify: (readToken) => this.usageIdentity(agent, account.id, readToken)
        }))
      : [{ agent, id: DEFAULT_ACCOUNT, home: undefined, site: null, signedIn: null }])
  }

  // The account now, for a usage reading: whether it is still kept, and who and whether it is signed
  // in as. Reading it again is what refreshes the accounts file's idea of a sign-in that just changed.
  private async usageIdentity(agent: AgentKind, id: string, readToken?: object): Promise<UsageIdentity> {
    if (!accountsSupported(agent)) return { exists: true, identity: null, signedIn: null }
    if (!this.find(agent, id)) return { exists: false, identity: null, signedIn: null }
    await this.check(agent, id, readToken, 'reuse-initial')
    const current = this.find(agent, id)
    if (!current) return { exists: false, identity: null, signedIn: null }
    const accounts = adapterOf(agent).accounts
    const slot = key(agent, id)
    const identity = accounts?.checkIdentity ? this.stableIdentities.get(slot) ?? null : current.email
    return { exists: true, identity, signedIn: this.signedIn.get(slot) ?? null }
  }

  async refreshIdentity(agent: AgentKind, id: string): Promise<void> {
    // Usage also polls the user's own login of agents without accounts, which has no identity to refresh.
    if (!accountsSupported(agent)) return
    this.require(agent, id)
    await this.check(agent, id)
  }

  // With a key, signed in with it at once; without, in a terminal, unless the agent takes only keys.
  // With `browserEdition` instead of a key, for an agent whose service has a sign-in in the browser (accountBrowserSignIn): the account is
  // made signed out, for beginBrowserSignIn to sign in; no terminal.
  async add(agent: AgentKind, label: string | null, given?: AccountKey, site?: string, browserEdition?: string): Promise<{ account: AgentAccount; terminal?: Terminal }> {
    const accounts = support(agent)
    const chosenSite = siteOf(agent, site)
    const keys = agentDescriptor(agent).accountKeys
    if (given && !(keys && accounts.keys)) throw new Rejection('account-key-unsupported', `${agentDescriptor(agent).label} 不支持 API Key 账号`)
    const browser = !given && browserEdition !== undefined && Boolean(this.deps.browserSignIn?.[agent])
    if (!given && !browser && keys?.only) throw new Rejection('account-key-required', `${agentDescriptor(agent).label} 的其他账号要用 API Key 添加`)
    const edition = given ? keyEdition(agent, given.edition) : browser ? keyEdition(agent, browserEdition!) : null
    if (browser && !signsInInBrowser(agent, edition)) throw new Rejection('account-browser-unsupported', `${agentDescriptor(agent).label} 的这个版本不能在浏览器里登录，请用 API Key 添加`)
    const flags = !given && !browser && accounts.loginFlags ? await agentCliAccess.use(agent, accounts.loginFlags) : []
    return this.serially(async () => {
      const id = this.deps.newId?.() ?? randomBytes(4).toString('hex')
      const home = this.home(agent, id)!
      // Not yet saved, so told its site here: a new account has run no sessions.
      await accounts.prepare(home, { edition, sessions: () => [] })
      if (given) await this.saveKey(agent, id, given.apiKey)
      // An agent with no account of the user's own runs as its first account that can start (a key's; a browser sign-in's once it ends well).
      if (given && accounts.own === false && this.activeOf(agent) === DEFAULT_ACCOUNT) this.active = { ...this.active, [agent]: id }
      await this.write([...this.saved, { id, agent, label: label || null, email: null, plan: null, createdAt: Date.now(), ...(edition ? { edition } : {}), ...(chosenSite ? { site: chosenSite } : {}) }])
      if (given || browser) {
        this.signedIn.set(key(agent, id), Boolean(given))
        this.authStates.set(key(agent, id), given ? 'signed-in' : 'signed-out')
        this.deps.changed(this.list())
        this.deps.accountChanged(agent, id, false)
        return { account: this.require(agent, id) }
      }
      const terminal = await this.signIn(agent, id, true, flags)
      return { account: this.require(agent, id), terminal }
    })
  }

  async setKey(agent: AgentKind, id: string, given: AccountKey): Promise<AgentAccount> {
    support(agent)
    const edition = keyEdition(agent, given.edition)
    return this.serially(async () => {
      const current = this.require(agent, id)
      // A new key is a new sign-in: a check that read the old one must not write it back.
      this.checkTokens.delete(key(agent, id))
      if (!current.edition) throw new Rejection('account-key-unsupported', '这个账号在终端里登录，不用 API Key')
      await this.saveKey(agent, id, given.apiKey)
      this.signedIn.set(key(agent, id), true)
      this.authStates.set(key(agent, id), 'signed-in')
      await this.write(this.upsert({ ...this.find(agent, id)!, edition }))
      this.deps.accountChanged(agent, id, false)
      return this.require(agent, id)
    })
  }

  // What reads an account's credits: the service its edition lives on, and the token and user id the user gave. Null where the
  // agent reads none, the account is not one with a key of a service that has them, or none was given.
  creditsAuth(agent: AgentKind, id: string): CreditsAuth | null {
    if (!agentDescriptor(agent).accountCredits) return null
    const origin = adapterOf(agent).accounts?.credits?.origin(this.find(agent, id)?.edition) ?? null
    const payload = this.deps.credentials?.get(CREDITS_CREDENTIAL, keyInstance(agent, id))?.payload
    if (!origin || !payload?.token || !payload.userId) return null
    const edition = this.find(agent, id)?.edition
    const session = payload.source === 'browser' ? sessionOf(payload) : null
    const flow = this.deps.browserSignIn?.[agent]
    return { origin, token: payload.token, userId: payload.userId, ...(session && edition && flow ? { client: flow.headers(edition, session) } : {}) }
  }

  // The sign-in a WorkBuddy account draws with, renewed first if it is due: the account's own, never another's, and only a browser
  // sign-in (a token the user gave by hand has no client headers and is not renewed, so it is not used to spend credits). Null where
  // the account has none.
  async drawAuth(agent: AgentKind, id: string): Promise<CreditsAuth | null> {
    if (!agentDescriptor(agent).accountCredits || this.creditsFrom(agent, id) !== 'browser') return null
    await this.renewCredits(agent, id)
    return this.creditsAuth(agent, id)
  }

  // Whether an account holds a browser sign-in that can still be used: not said to be gone, and not run out with nothing to renew it.
  private browserLoginGood(agent: AgentKind, id: string): boolean {
    if (this.creditsFrom(agent, id) !== 'browser' || this.ended.has(key(agent, id))) return false
    const payload = this.deps.credentials?.get(CREDITS_CREDENTIAL, keyInstance(agent, id))?.payload
    return !payload || !sessionEnded(sessionOf(payload), Date.now())
  }

  private creditsUpdatedAt(agent: AgentKind, id: string): number | undefined {
    return this.deps.credentials?.get(CREDITS_CREDENTIAL, keyInstance(agent, id))?.updatedAt
  }

  // Distinguish credential changes even in the same millisecond.
  private creditsStamp(agent: AgentKind, id: string): number {
    const previous = this.creditsUpdatedAt(agent, id) ?? 0
    this.lastCreditsStamp = Math.max(Date.now(), previous + 1, this.lastCreditsStamp + 1)
    return this.lastCreditsStamp
  }

  // Where the token an account reads its credits with came from: a sign-in in the browser, which Antumi renews, or one the user gave.
  creditsFrom(agent: AgentKind, id: string): 'browser' | 'token' | null {
    const payload = this.deps.credentials?.get(CREDITS_CREDENTIAL, keyInstance(agent, id))?.payload
    return !payload?.token ? null : payload.source === 'browser' ? 'browser' : 'token'
  }

  // How an account's browser sign-in stands.
  browserSignInState(agent: AgentKind, id: string): BrowserSignInState {
    return this.browserSignIns.get(key(agent, id)) ?? { state: 'none', error: null }
  }

  // What is wrong with an account's browser sign-in, for its row: 'ended' when WorkBuddy said it is gone, else why the last renewal failed.
  private loginNote(agent: AgentKind, id: string): string | null {
    return this.ended.has(key(agent, id)) ? 'ended' : this.renewalErrors.get(key(agent, id)) ?? null
  }

  // Why the last renewal of an account's browser sign-in failed, null when it did not (or none was tried).
  renewalError(agent: AgentKind, id: string): string | null {
    return this.renewalErrors.get(key(agent, id)) ?? null
  }

  // Begins the browser sign-in as the service's own client does it: the page for the user to open is returned at once, and the session
  // is kept when the user has finished there. A newer sign-in takes the place of one still waiting.
  async beginBrowserSignIn(agent: AgentKind, id: string): Promise<{ url: string }> {
    support(agent)
    const flow = this.deps.browserSignIn?.[agent]
    const edition = this.find(agent, id)?.edition
    if (!edition) throw new Rejection('account-credits-unsupported', `${agentDescriptor(agent).label} 的这个账号不能在浏览器里登录`)
    if (!flow || !signsInInBrowser(agent, edition) || !this.deps.credentials) throw new Rejection('account-credits-unsupported', '这个版本不能在浏览器里登录')
    const started = await flow.begin(edition)
    const mine: BrowserSignInState = { state: 'waiting', error: null }
    this.browserSignIns.set(key(agent, id), mine)
    void flow.complete(edition, started.state).then(
      async (session) => {
        if (this.browserSignIns.get(key(agent, id)) !== mine) return
        if (!session.uid) throw new Error(`${agentDescriptor(agent).label} 没有给出账号 ID，登录没有保存`)
        await this.keepSession(agent, id, session)
        // An agent whose own account holds no login (WorkBuddy's) cannot run on it: the first account signed in becomes the one it
        // runs as, rather than leaving it on one that cannot start. One the user chose, or a later one, is left as it is.
        if (support(agent).own === false && this.activeOf(agent) === DEFAULT_ACCOUNT) await this.setActive(agent, id)
        if (this.browserSignIns.get(key(agent, id)) === mine) this.browserSignIns.set(key(agent, id), { state: 'done', error: null })
      }
    ).catch((error: unknown) => {
      if (this.browserSignIns.get(key(agent, id)) === mine) this.browserSignIns.set(key(agent, id), { state: 'failed', error: error instanceof Error ? error.message : String(error) })
    })
    return { url: started.url }
  }

  // Spends the refresh token of a browser sign-in that is due for it, once however many ask at the same time, and keeps what it gave.
  // A failure leaves the session as it was, and is said by renewalError; a token the user gave is never renewed. Any agent's sign-in,
  // whether or not it reads credits.
  async renewCredits(agent: AgentKind, id: string, now = Date.now()): Promise<void> {
    const flow = this.deps.browserSignIn?.[agent]
    const edition = this.find(agent, id)?.edition
    const payload = this.deps.credentials?.get(CREDITS_CREDENTIAL, keyInstance(agent, id))?.payload
    const session = payload?.source === 'browser' ? sessionOf(payload) : null
    if (!flow || !edition || !session || this.ended.has(key(agent, id)) || !renewalDue(session, now)) return
    const running = this.renewals.get(key(agent, id))
    if (running) return running
    const work = (async () => {
      try {
        await this.keepSession(agent, id, await flow.renew(edition, session, now))
        this.renewalErrors.delete(key(agent, id))
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        // The service refusing the refresh token is the sign-in being gone: the account is signed out until it is signed in again, so
        // nothing runs on a login that cannot work and auto-switching moves off it. Any other failure leaves it as it is.
        if ((error as { refused?: boolean } | null)?.refused === true && !this.sessionStillGood(session, now)) {
          this.ended.add(key(agent, id))
          this.renewalErrors.delete(key(agent, id))
          this.signedIn.set(key(agent, id), false)
          this.authStates.set(key(agent, id), 'signed-out')
          this.deps.changed(this.list())
        } else this.renewalErrors.set(key(agent, id), message)
      } finally {
        this.renewals.delete(key(agent, id))
      }
    })()
    this.renewals.set(key(agent, id), work)
    return work
  }

  // A refused refresh does not end a login whose access token still works: it can be used until it runs out.
  private sessionStillGood(session: Session, now: number): boolean {
    return session.expires > 0 && now < session.expires
  }

  private keepSession(agent: AgentKind, id: string, session: Session): Promise<void> {
    return this.serially(async () => {
      this.checkTokens.delete(key(agent, id))
      await this.deps.credentials?.set(CREDITS_CREDENTIAL, keyInstance(agent, id), { kind: 'credits-token', payload: payloadOf(session), account: null, updatedAt: this.creditsStamp(agent, id) })
      this.ended.delete(key(agent, id))
      this.renewalErrors.delete(key(agent, id))
      this.checkins.delete(key(agent, id))
      this.signedIn.set(key(agent, id), true)
      this.authStates.set(key(agent, id), 'signed-in')
      this.deps.accountChanged(agent, id, false)
      this.deps.changed(this.list())
    })
  }

  // Renews every browser sign-in that is due, of every agent: run in the background, so one nobody uses for a while does not run out
  // its refresh token.
  async renewSignIns(now = Date.now()): Promise<void> {
    for (const account of this.saved) if (account.edition && this.deps.browserSignIn?.[account.agent]) await this.renewCredits(account.agent, account.id, now)
  }

  // Whether the account claims each day's check-in by itself: on the service that has one, with what it claims with, and the
  // user's say. One that claims with its own sign-in is asked for it when the day is due (checkinAuth).
  claimsCheckin(agent: AgentKind, id: string): boolean {
    const saved = this.find(agent, id)
    if (!saved?.checkin) return false
    if (agentDescriptor(agent).accountCheckin) return this.ownClaims(agent, id)
    return this.creditsAuth(agent, id) !== null && (agentDescriptor(agent).accountCredits?.checkinEditions ?? []).includes(saved.edition ?? '')
  }

  // Whether the user turned on the check-in of an agent whose accounts claim it with their own sign-in: until then nothing reads
  // their sign-in for it.
  private checkinEnabled(agent: AgentKind): boolean {
    return this.checkinAgents.has(agent)
  }

  // An own-sign-in account's daily claim: turned on, at a site with a check-in, for the user it was turned on for. The user its
  // sign-in is of now is the one its last check read, where it read one; checkinClaimAuth reads the sign-in itself.
  private ownClaims(agent: AgentKind, id: string): boolean {
    const saved = this.find(agent, id)
    if (!saved?.checkin || !saved.checkinUser || !this.checkinEnabled(agent) || !this.ownCheckinSite(agent, id)) return false
    const identity = this.stableIdentities.get(key(agent, id))
    return identity === undefined || identity === saved.checkinUser
  }

  // What the daily claim of an own-sign-in account claims with now: read from its sign-in, and only while the choice stands for the
  // user signed in. Asked again just before it claims, so a switch turned off or another user signed in meanwhile claims nothing.
  async checkinClaimAuth(agent: AgentKind, id: string): Promise<CreditsAuth | null> {
    if (!this.ownClaims(agent, id)) return null
    const permission = this.checkinAgents.get(agent)
    const auth = await this.checkinAuth(agent, id)
    if (this.checkinAgents.get(agent) !== permission) return null
    if (!auth || typeof auth === 'string' || auth.userId !== this.find(agent, id)?.checkinUser) return null
    return this.ownClaims(agent, id) ? auth : null
  }

  // Whether an account claims its check-in with its own sign-in (descriptor accountCheckin) at a site that has one. The user's own
  // account has no saved site: its sign-in says which (checkinAuth).
  private ownCheckinSite(agent: AgentKind, id: string): boolean {
    const own = agentDescriptor(agent).accountCheckin
    const saved = this.find(agent, id)
    if (!own || !saved || !adapterOf(agent).accounts?.checkinAuth) return false
    return saved.site == null || own.sites.includes(saved.site)
  }

  // What reads and claims the check-in of an account that claims it with its own sign-in: read from that sign-in each time,
  // never kept. Null where it is not signed in or claims with a token; 'unsupported' where its site has no check-in,
  // 'unsupported-sign-in' where its kind of sign-in has none to read.
  async checkinAuth(agent: AgentKind, id: string): Promise<CreditsAuth | 'unsupported' | 'unsupported-sign-in' | null> {
    const read = adapterOf(agent).accounts?.checkinAuth
    if (!agentDescriptor(agent).accountCheckin || !read || !this.find(agent, id) || !this.checkinEnabled(agent)) return null
    if (!this.ownCheckinSite(agent, id)) return 'unsupported'
    return read(this.home(agent, id)).catch(() => null)
  }

  async setCredits(agent: AgentKind, id: string, given: AccountCredits): Promise<AgentAccount> {
    this.creditsSupported(agent, id)
    return this.serially(async () => {
      if (!this.deps.credentials) throw new Rejection('account-credits-unsupported', '无法保存令牌')
      await this.deps.credentials.set(CREDITS_CREDENTIAL, keyInstance(agent, id), { kind: 'credits-token', payload: { token: given.token, userId: given.userId }, account: null, updatedAt: this.creditsStamp(agent, id) })
      this.checkins.delete(key(agent, id))
      this.deps.accountChanged(agent, id, false)
      this.deps.changed(this.list())
      if (this.find(agent, id)?.checkin) this.deps.checkinWanted?.(agent)
      return this.require(agent, id)
    })
  }

  async clearCredits(agent: AgentKind, id: string): Promise<AgentAccount> {
    this.creditsSupported(agent, id)
    return this.serially(async () => {
      // Taking the token is a sign-out: a check that read the old one must not sign it back in.
      this.checkTokens.delete(key(agent, id))
      this.lastCreditsStamp = Math.max(this.lastCreditsStamp, this.creditsUpdatedAt(agent, id) ?? 0)
      await this.deps.credentials?.delete(CREDITS_CREDENTIAL, keyInstance(agent, id))
      this.browserSignIns.delete(key(agent, id))
      this.renewalErrors.delete(key(agent, id))
      this.ended.delete(key(agent, id))
      this.checkins.delete(key(agent, id))
      // A login taken away leaves a key-less account signed out; one with a key goes on running on it.
      if (!this.deps.credentials?.get(KEY_CREDENTIAL, keyInstance(agent, id))) {
        this.signedIn.set(key(agent, id), false)
        this.authStates.set(key(agent, id), 'signed-out')
      }
      // No token, no check-in: the choice is kept off with it, so a token given later does not start claiming unasked.
      await this.write(this.upsert({ ...this.find(agent, id)!, checkin: false }))
      this.deps.accountChanged(agent, id, false)
      this.deps.changed(this.list())
      return this.require(agent, id)
    })
  }

  // The user's choice to have the day's check-in claimed. Only an account with a token, on a service that has a check-in, or one
  // that claims it with its own sign-in at a site that has one.
  async setCheckin(agent: AgentKind, id: string, checkin: boolean): Promise<AgentAccount> {
    if (agentDescriptor(agent).accountCheckin) {
      support(agent)
      return this.serially(async () => {
        const saved = this.find(agent, id)
        if (!saved) throw new Rejection('account-unknown', '没有这个账号')
        if (!checkin) {
          await this.write(this.upsert({ ...saved, checkin: false, checkinUser: undefined }))
          return this.require(agent, id)
        }
        this.requireCheckinEnabled(agent)
        // The user's own account has no saved site: its sign-in says whether its site has one.
        const auth = this.ownCheckinSite(agent, id) ? await this.checkinAuth(agent, id) : 'unsupported'
        if (auth === 'unsupported') throw new Rejection('account-checkin-unsupported', '这个账号所在的站点没有每日签到')
        if (auth === 'unsupported-sign-in') throw new Rejection('account-checkin-unsupported', agentDescriptor(agent).accountCheckin?.signInUnsupported ?? '这个账号的登录方式暂不支持每日签到')
        if (!auth?.userId) throw new Rejection('account-checkin-user-unknown', '读不到这个账号登录的是哪个用户，请先登录再打开')
        // Kept with the user signed in now: the choice is theirs, not the account slot's.
        await this.write(this.upsert({ ...saved, checkin: true, checkinUser: auth.userId }))
        this.deps.checkinWanted?.(agent)
        return this.require(agent, id)
      })
    }
    this.creditsSupported(agent, id)
    return this.serially(async () => {
      const saved = this.find(agent, id)!
      if (checkin && !(agentDescriptor(agent).accountCredits?.checkinEditions ?? []).includes(saved.edition ?? '')) throw new Rejection('account-checkin-unsupported', '这个账号所在的站点没有每日签到')
      if (checkin && this.creditsAuth(agent, id) === null) throw new Rejection('account-credits-missing', '先给这个账号填上令牌，才能自动签到')
      await this.write(this.upsert({ ...saved, checkin }))
      this.deps.changed(this.list())
      if (checkin) this.deps.checkinWanted?.(agent)
      return this.require(agent, id)
    })
  }

  // Turns an own-sign-in check-in on or off for the agent. Off takes every account's daily claim with it, so turning it on again
  // starts claiming nothing unasked, and drops what was read with their sign-in.
  async setCheckinEnabled(agent: AgentKind, enabled: boolean): Promise<AgentAccounts> {
    if (!agentDescriptor(agent).accountCheckin) throw new Rejection('account-checkin-unsupported', `${agentDescriptor(agent).label} 没有每日签到`)
    support(agent)
    return this.serially(async () => {
      const previous = this.checkinAgents.get(agent)
      if (enabled === Boolean(previous)) return this.list()
      if (enabled) this.checkinAgents.set(agent, {})
      else {
        this.checkinAgents.delete(agent)
        for (const slot of this.ownCheckins.keys()) if (slot.startsWith(`${agent}/`)) this.ownCheckins.delete(slot)
      }
      try {
        await this.write(enabled ? this.saved : this.saved.map((each) => each.agent === agent && each.checkin ? { ...each, checkin: false, checkinUser: undefined } : each))
      } catch (error) {
        if (previous) this.checkinAgents.set(agent, previous)
        else this.checkinAgents.delete(agent)
        throw error
      }
      return this.list()
    })
  }

  private requireCheckinEnabled(agent: AgentKind, permission?: object): void {
    const own = agentDescriptor(agent).accountCheckin
    if (own && !this.checkinEnabled(agent)) throw new Rejection('account-checkin-disabled', `先在账号页打开「${own.enable.label}」`)
    if (permission && permission !== this.checkinAgents.get(agent)) throw new Rejection('account-checkin-disabled', '签到设置已更改，请重试')
  }

  // What the daily claim read or claimed for an own-sign-in account, kept as the page's reading is, and said to open pages.
  recordCheckin(agent: AgentKind, id: string, auth: CreditsAuth, seen: { reading: CheckinReading | null } | { claim: CheckinClaim }): void {
    const checkin = adapterOf(agent).accounts?.checkin
    if (!checkin || !this.ownClaims(agent, id) || this.find(agent, id)?.checkinUser !== auth.userId) return
    const now = Date.now()
    const day = dayIn(checkin.timezone, now)
    const status = 'reading' in seen
      ? checkinFrom(seen.reading, day, checkin.timezone, now)
      : seen.claim.claimed ? { ...checkinState('checked-in', day, checkin.timezone, now), streakDays: seen.claim.streakDays } : claimedState(seen.claim.reason, day, checkin.timezone, now)
    if (status.state !== 'error') this.rememberOwnCheckin(agent, id, auth, day, status)
  }

  private rememberOwnCheckin(agent: AgentKind, id: string, auth: CreditsAuth, day: string, status: AccountCheckin): AccountCheckin {
    const slot = key(agent, id)
    const previous = this.ownCheckins.get(slot)
    const sameUser = previous && (previous.token === auth.token || (auth.userId && previous.userId === auth.userId))
    if (sameUser && previous.day === day && previous.read.state === 'checked-in' && status.state !== 'checked-in') return previous.read
    this.ownCheckins.set(slot, { token: auth.token, userId: auth.userId, day, at: status.checkedAt, read: status })
    this.deps.checkinChanged?.(agent, id, status)
    return status
  }

  // The check-in service of an account's edition, where its descriptor says that edition has one.
  private checkinOf(agent: AgentKind, id: string): NonNullable<AccountSupport['checkin']> | null {
    const editions = agentDescriptor(agent).accountCredits?.checkinEditions ?? []
    const edition = this.find(agent, id)?.edition
    const checkin = adapterOf(agent).accounts?.checkin
    return edition && checkin && editions.includes(edition) ? checkin : null
  }

  async checkinStatus(agent: AgentKind, id: string): Promise<AccountCheckin> {
    this.require(agent, id)
    if (agentDescriptor(agent).accountCheckin) {
      this.requireCheckinEnabled(agent)
      return this.ownCheckinStatus(agent, id)
    }
    const now = Date.now()
    const checkin = this.checkinOf(agent, id)
    const timezone = adapterOf(agent).accounts?.checkin?.timezone ?? null
    if (!checkin) return checkinState('unsupported', null, timezone, now)
    await this.renewCredits(agent, id)
    const auth = this.creditsAuth(agent, id)
    const creditsUpdatedAt = this.creditsUpdatedAt(agent, id)
    if (!auth || creditsUpdatedAt === undefined) return checkinState('missing', null, timezone, now)
    const day = dayIn(checkin.timezone, now)
    const slot = key(agent, id)
    const held = this.checkins.get(slot)
    // Settled results last for the day. Availability is cached briefly.
    const settled = held?.read.state === 'checked-in' || held?.read.state === 'not-eligible' || held?.read.state === 'ended'
    if (held && held.creditsUpdatedAt === creditsUpdatedAt && held.day === day && (settled || now - held.at < CHECKIN_FRESH_MS)) return held.read
    try {
      const read = checkinFrom(await checkin.status(auth), day, checkin.timezone, now)
      if (read.state !== 'error' && this.creditsUpdatedAt(agent, id) === creditsUpdatedAt && this.checkins.get(slot) === held) {
        this.checkins.set(slot, { creditsUpdatedAt, day, at: now, read })
      }
      return read
    } catch (error) {
      return checkinFailure(error, timezone, now)
    }
  }

  // Manual check-in claims directly. The caller refreshes the balance after a claim.
  async claimCheckin(agent: AgentKind, id: string): Promise<AccountCheckinClaim> {
    this.require(agent, id)
    if (agentDescriptor(agent).accountCheckin) {
      this.requireCheckinEnabled(agent)
      return this.ownCheckinClaim(agent, id)
    }
    const now = Date.now()
    const checkin = this.checkinOf(agent, id)
    const timezone = adapterOf(agent).accounts?.checkin?.timezone ?? null
    if (!checkin) return { outcome: 'failed', credit: null, status: checkinState('unsupported', null, timezone, now) }
    await this.renewCredits(agent, id)
    const auth = this.creditsAuth(agent, id)
    const creditsUpdatedAt = this.creditsUpdatedAt(agent, id)
    if (!auth || creditsUpdatedAt === undefined) return { outcome: 'failed', credit: null, status: checkinState('missing', null, timezone, now) }
    const day = dayIn(checkin.timezone, now)
    try {
      const claim = await checkin.claim(auth)
      if (claim.claimed) {
        // A failed follow-up cannot undo the claim. Use the same credentials for both calls.
        const read = this.creditsUpdatedAt(agent, id) === creditsUpdatedAt ? await checkin.status(auth).catch(() => null) : null
        const at = Date.now()
        const status: AccountCheckin = { state: 'checked-in', day, timezone, streakDays: read?.checkedIn ? read.streakDays ?? claim.streakDays : claim.streakDays, error: null, checkedAt: at }
        if (this.creditsUpdatedAt(agent, id) === creditsUpdatedAt) this.checkins.set(key(agent, id), { creditsUpdatedAt, day, at, read: status })
        return { outcome: 'claimed', credit: claim.credit, status }
      }
      const status = claimedState(claim.reason, day, timezone, now)
      if (this.creditsUpdatedAt(agent, id) === creditsUpdatedAt) this.checkins.set(key(agent, id), { creditsUpdatedAt, day, at: now, read: status })
      return { outcome: claim.reason, credit: null, status }
    } catch (error) {
      return { outcome: 'failed', credit: null, status: checkinFailure(error, timezone, now) }
    }
  }

  // Today's check-in of an account that reads it with its own sign-in, read again from that sign-in each time (it changes when
  // its CLI renews it): a settled day is kept for the day, under the token it was read with.
  private async ownCheckinStatus(agent: AgentKind, id: string): Promise<AccountCheckin> {
    const now = Date.now()
    const checkin = adapterOf(agent).accounts?.checkin
    const timezone = checkin?.timezone ?? null
    if (!checkin) return checkinState('unsupported', null, timezone, now)
    const permission = this.checkinAgents.get(agent)
    const auth = await this.checkinAuth(agent, id)
    this.requireCheckinEnabled(agent, permission)
    if (auth === 'unsupported') return checkinState('unsupported', null, timezone, now)
    if (auth === 'unsupported-sign-in') return { ...checkinState('unsupported', null, timezone, now), unsupported: 'sign-in' }
    if (!auth) return checkinState('missing', null, timezone, now)
    const day = dayIn(checkin.timezone, now)
    const slot = key(agent, id)
    const held = this.ownCheckins.get(slot)
    // A device the service said already claimed today stays so for the day, as a day done does.
    const settled = held?.read.state === 'checked-in' || held?.read.state === 'not-eligible' || held?.read.state === 'ended' || held?.read.blocked === 'device-used'
    if (held && held.token === auth.token && held.day === day && (settled || now - held.at < CHECKIN_FRESH_MS)) return held.read
    const read = await checkin.status(auth).then(
      (status) => checkinFrom(status, day, checkin.timezone, now),
      (error: unknown) => checkinFailure(error, timezone, now)
    )
    this.requireCheckinEnabled(agent, permission)
    const latest = this.ownCheckins.get(slot)
    if (latest && latest.day === day && latest !== held && read.state !== 'checked-in' &&
        (latest.token === auth.token || (auth.userId && latest.userId === auth.userId))) return latest.read
    if (read.state !== 'error' && (latest === held || (latest?.token === auth.token && latest.day === day))) {
      return this.rememberOwnCheckin(agent, id, auth, day, read)
    }
    return read
  }

  private async ownCheckinClaim(agent: AgentKind, id: string): Promise<AccountCheckinClaim> {
    const now = Date.now()
    const checkin = adapterOf(agent).accounts?.checkin
    const timezone = checkin?.timezone ?? null
    if (!checkin) return { outcome: 'failed', credit: null, status: checkinState('unsupported', null, timezone, now) }
    const permission = this.checkinAgents.get(agent)
    const auth = await this.checkinAuth(agent, id)
    this.requireCheckinEnabled(agent, permission)
    if (auth === 'unsupported-sign-in') return { outcome: 'failed', credit: null, status: { ...checkinState('unsupported', null, timezone, now), unsupported: 'sign-in' } }
    if (!auth || auth === 'unsupported') return { outcome: 'failed', credit: null, status: checkinState(auth ? 'unsupported' : 'missing', null, timezone, now) }
    const day = dayIn(checkin.timezone, now)
    try {
      const claim = await checkin.claim(auth)
      if (claim.claimed) {
        const read = this.checkinAgents.get(agent) === permission ? await checkin.status(auth).catch(() => null) : null
        const at = Date.now()
        const status: AccountCheckin = { state: 'checked-in', day, timezone, streakDays: read?.checkedIn ? read.streakDays ?? claim.streakDays : claim.streakDays, error: null, checkedAt: at }
        if (this.checkinAgents.get(agent) === permission) this.rememberOwnCheckin(agent, id, auth, day, status)
        return { outcome: 'claimed', credit: claim.credit, status }
      }
      let status = claimedState(claim.reason, day, timezone, now)
      if (this.checkinAgents.get(agent) === permission) status = this.rememberOwnCheckin(agent, id, auth, day, status)
      return { outcome: claim.reason, credit: null, status }
    } catch (error) {
      return { outcome: 'failed', credit: null, status: checkinFailure(error, timezone, now) }
    }
  }

  // Only a key account of an agent that reads credits takes a token: not another agent's, and not the user's own, which has none.
  private creditsSupported(agent: AgentKind, id: string): void {
    support(agent)
    if (!agentDescriptor(agent).accountCredits || !this.find(agent, id)?.edition) throw new Rejection('account-credits-unsupported', `${agentDescriptor(agent).label} 的这个账号不能填令牌`)
  }

  private async saveKey(agent: AgentKind, id: string, apiKey: string): Promise<void> {
    if (!this.deps.credentials) throw new Rejection('account-key-unsupported', '无法保存 API Key')
    await this.deps.credentials.set(KEY_CREDENTIAL, keyInstance(agent, id), { kind: 'api-key', payload: { apiKey }, account: null, updatedAt: Date.now() })
  }

  async login(agent: AgentKind, id: string): Promise<Terminal> {
    const loginFlags = adapterOf(agent).accounts?.loginFlags
    const flags = loginFlags ? await agentCliAccess.use(agent, loginFlags) : []
    const home = this.home(agent, id)
    if (home) {
      const accounts = support(agent)
      this.require(agent, id)
      await accounts.prepare(home, this.prepared(agent, id))
    }
    return this.signIn(agent, id, false, flags)
  }

  // Drops an account that was added and never signed in, or signed in as an account another already is
  // (duplicate): its entry, its links and its folder. A duplicate's sign-in is a copy of the other's, so
  // there is no history to archive; its folder only held the copy. Never the user's own account, never one
  // that is otherwise signed in, and never one a conversation is running on.
  private async discard(agent: AgentKind, id: string, duplicate = false): Promise<boolean> {
    if (id === DEFAULT_ACCOUNT) return false
    return this.serially(async () => {
      if (!this.saved.some((each) => each.agent === agent && each.id === id)) return false
      // A check still waiting must not write a name into a slot that is about to go.
      this.checkTokens.delete(key(agent, id))
      if ((this.signedIn.get(key(agent, id)) && !duplicate) || this.activeLogins.has(key(agent, id)) || this.deps.inUse?.(agent, id)) return false
      const home = this.home(agent, id)!
      if (this.active[agent] === id || this.pendingSwitchFrom.get(agent)?.spent === id) this.pendingSwitchFrom.delete(agent)
      if (this.active[agent] === id) this.active = Object.fromEntries(Object.entries(this.active).filter(([kind]) => kind !== agent))
      await this.write(this.saved.filter((each) => !(each.agent === agent && each.id === id)))
      for (const name of await readdir(home).catch(() => [])) {
        const entry = path.join(home, name)
        if ((await lstat(entry).catch(() => null))?.isSymbolicLink()) await unlink(entry).catch(() => {})
      }
      await rm(home, { recursive: true, force: true })
      this.signedIn.delete(key(agent, id))
      this.authStates.delete(key(agent, id))
      this.stableIdentities.delete(key(agent, id))
      this.signedInSites.delete(key(agent, id))
      this.ownCheckins.delete(key(agent, id))
      this.deps.accountChanged(agent, id, true)
      return true
    })
  }

  // The terminal of this account's running sign-in, or null when none runs.
  loginTerminal(agent: AgentKind, id: string): string | null {
    return this.activeLogins.has(key(agent, id)) ? this.loginTerminals.get(key(agent, id)) ?? null : null
  }

  async rename(agent: AgentKind, id: string, label: string | null): Promise<AgentAccount> {
    support(agent)
    return this.serially(async () => {
      this.require(agent, id)
      // What the file keeps of it, not what the list shows (a site its sign-in says, which it never signs in with).
      await this.write(this.upsert({ ...this.find(agent, id)!, label: label || null }))
      return this.require(agent, id)
    })
  }

  // Signs it out, so its keychain item goes too, then drops its folder: its links first, which
  // lead into the user's own folder.
  async remove(agent: AgentKind, id: string): Promise<void> {
    const accounts = support(agent)
    if (id === DEFAULT_ACCOUNT) throw new Rejection('account-default', '本机账号不能删除')
    return this.serially(async () => {
      this.require(agent, id)
      if (this.activeLogins.has(key(agent, id))) throw new Rejection('account-login-running', '该账号正在登录中，请先关闭登录终端后再删除账号')
      if (this.deps.inUse?.(agent, id)) throw new Rejection('account-in-use', '该账号仍有正在执行中的会话，请先停止相关会话后再删除账号')
      await this.deps.releaseIdle?.(agent, id)
      if (this.deps.inUse?.(agent, id)) throw new Rejection('account-in-use', '该账号仍有正在执行中的会话，请先停止相关会话后再删除账号')
      // Whatever a check read before the removal is no longer this slot's to write.
      this.checkTokens.delete(key(agent, id))
      this.initialInFlight.delete(key(agent, id))
      const home = this.home(agent, id)!
      // A key account has nothing signed in to sign out of: its key goes instead.
      if (this.find(agent, id)?.edition) {
        await this.deps.credentials?.delete(KEY_CREDENTIAL, keyInstance(agent, id))
        await this.deps.credentials?.delete(CREDITS_CREDENTIAL, keyInstance(agent, id))
        this.browserSignIns.delete(key(agent, id))
        this.renewalErrors.delete(key(agent, id))
        this.ended.delete(key(agent, id))
        this.checkins.delete(key(agent, id))
      }
      else await agentCliAccess.use(agent, async () => {
        const command = await accounts.authCommand?.('logout', home) ?? { command: agentDescriptor(agent).cli, args: [...accounts.logout] }
        const env = { ...accounts.env(home), ...command.env }
        if (this.deps.signOut) {
          await refreshActiveAgentProxy()
          const proxy = applyActiveAgentProxy(agent, env, command.unsetEnv)
          await this.deps.signOut(command.command, command.args, proxy.env, proxy.unsetEnv)
        } else await runQuietly(agent, command.command, command.args, env, command.unsetEnv)
      })
      await accounts.beforeRemove?.(home)
      const active = { ...this.active }
      if (active[agent] === id || this.pendingSwitchFrom.get(agent)?.spent === id) this.pendingSwitchFrom.delete(agent)
      if (active[agent] === id) delete active[agent]
      this.active = active
      await this.write(this.saved.filter((each) => !(each.agent === agent && each.id === id)))
      for (const name of await readdir(home).catch(() => [])) {
        const entry = path.join(home, name)
        if ((await lstat(entry)).isSymbolicLink()) await unlink(entry)
      }
      await rm(home, { recursive: true, force: true })
      this.signedIn.delete(key(agent, id))
      this.authStates.delete(key(agent, id))
      this.stableIdentities.delete(key(agent, id))
      this.signedInSites.delete(key(agent, id))
      this.ownCheckins.delete(key(agent, id))
      this.deps.accountChanged(agent, id, true)
    })
  }

  async activate(agent: AgentKind, id: string): Promise<AgentAccounts> {
    support(agent)
    this.require(agent, id)
    await this.setActive(agent, id)
    return this.list()
  }

  // Takes effect at once, for whatever starts next; the file follows.
  private setActive(agent: AgentKind, id: string): Promise<void> {
    // Clear any deferred auto-switch synchronously before persistence so an in-flight write
    // cannot erase a newer limit event recorded on the newly activated account.
    this.pendingSwitchFrom.delete(agent)
    if (this.activeOf(agent) === id) return Promise.resolve()
    this.active = { ...this.active, [agent]: id }
    return this.serially(() => this.write(this.saved))
  }

  async setAutoSwitch(autoSwitch: boolean): Promise<AgentAccounts> {
    return this.serially(async () => {
      this.autoSwitch = autoSwitch
      if (!autoSwitch) this.pendingSwitchFrom.clear()
      await this.write(this.saved)
      return this.list()
    })
  }

  private hasCheckingAccounts(agent: AgentKind): boolean {
    return this.allSlots().some((account) => account.agent === agent && this.authStates.get(key(account.agent, account.id)) === 'checking')
  }

  // An account ran out: with auto-switch on, the agent moves to the next with quota, unless it has
  // moved off that account already. The account it is on afterwards, or null where it stays.
  switchFrom(agent: AgentKind, spent: string, usage: readonly AgentUsage[], now: number): string | null {
    if (!this.autoSwitch || !accountsSupported(agent)) return null
    const current = this.activeOf(agent)
    if (current !== spent && quotaVerdict(accountUsage(usage, agent, current), now).state !== 'exhausted') {
      const pending = this.pendingSwitchFrom.get(agent)
      if (pending && pending.spent !== current) this.pendingSwitchFrom.delete(agent)
      return current
    }
    this.spentAt.set(key(agent, spent), now)
    const longestRested = this.list().accounts.slice().sort((a, b) => (this.spentAt.get(key(a.agent, a.id)) ?? 0) - (this.spentAt.get(key(b.agent, b.id)) ?? 0))
    const next = pickAccount(longestRested, usage, agent, spent, now)
    if (!next) {
      // Remember the limit event if other slots are still verifying so observeUsage() can switch
      // as soon as their initial check completes. Only record it when the limit hit belonged to
      // the currently active account: a late event for an older account must not fabricate a
      // pending switch on `current` if `current`'s quota recovers before checking finishes.
      if (this.hasCheckingAccounts(agent)) {
        if (current === spent) this.pendingSwitchFrom.set(agent, { spent, now })
        else if (this.pendingSwitchFrom.get(agent)?.spent !== current) this.pendingSwitchFrom.delete(agent)
      } else {
        this.pendingSwitchFrom.delete(agent)
      }
      return null
    }
    this.setActive(agent, next.id).catch((error: unknown) => console.error('[antumi-core] cannot save the active account', error))
    return next.id
  }

  // A reading came in: an active account found spent moves its agent on, as a limit hit would.
  observeUsage(usage: readonly AgentUsage[], now: number): void {
    if (!this.autoSwitch) return
    for (const agent of AGENT_KINDS.filter(accountsSupported)) {
      const current = this.activeOf(agent)
      const pending = this.pendingSwitchFrom.get(agent)
      if (pending) {
        if (pending.spent !== current) {
          this.pendingSwitchFrom.delete(agent)
        } else if (this.switchFrom(agent, pending.spent, usage, now)) {
          this.deps.quotaRestored?.(agent)
          continue
        }
      }
      if (quotaVerdict(accountUsage(usage, agent, current), now).state === 'exhausted') {
        this.switchFrom(agent, current, usage, now)
      }
    }
  }

  // The plan a reading names, kept for when the account is not being read.
  notePlan(agent: AgentKind, id: string, plan: string | null): void {
    void this.serially(async () => {
      const current = this.find(agent, id)
      if (!current || !plan || current.plan === plan) return
      // Into the record as it stands: a rename or removal made meanwhile is kept, not undone.
      await this.write(this.saved.map((each) => (each.agent === agent && each.id === id ? { ...each, plan } : each)))
    }).catch(() => {})
  }

  // added: this is the sign-in an account was just added for. If it ends without the account signed in (the
  // user closed the terminal or the browser page, or it failed), the account is dropped again rather than left
  // as a name nobody signed in to. Signing in again to an account that exists keeps it whatever happens.
  private async signIn(agent: AgentKind, id: string, added: boolean, flags: string[]): Promise<Terminal> {
    const nativeLogin = id === DEFAULT_ACCOUNT ? adapterOf(agent).nativeAccountLogin : undefined
    const accounts = nativeLogin ? null : support(agent)
    const name = accounts ? this.require(agent, id) : null
    if (name?.edition) throw new Rejection('account-key-unsupported', '这个账号用 API Key 登录，请在设置 → 账号里更换 Key')
    const slot = key(agent, id)
    if (this.activeLogins.has(slot)) throw new Rejection('account-login-running', '该账号正在登录中，请先完成或关闭当前登录终端')
    // A check that started before this sign-in must not put the previous owner's name back after it.
    this.checkTokens.delete(slot)
    this.activeLogins.add(slot)
    try {
      const home = this.home(agent, id)
      const title = `登录 ${agentDescriptor(agent).label}${name?.label ? `（${name.label}）` : ''}`
      const folder = accounts?.signInFolder ? path.join(this.root, agent, '.sign-in') : undefined
      if (folder) await mkdir(folder, { recursive: true, mode: 0o700 })
      const { terminal, loginBackend } = await agentCliAccess.use(agent, async () => {
        const command: AccountAuthCommand = nativeLogin ? await nativeLogin() :
          await accounts?.authCommand?.('login', home) ?? { command: agentDescriptor(agent).cli, args: [...(accounts?.login ?? [])] }
        if (flags.length) command.args = [...flags, ...command.args]
        const loginBackend = command.backend
        await refreshActiveAgentProxy()
        // The site saved for it, not the one shown: one with none (the user's own) signs in as its CLI would without Antumi.
        const saved = this.find(agent, id)?.site
        const site = saved && accounts?.site ? accounts.site(saved) : { env: {}, unsetEnv: [] }
        const proxy = applyActiveAgentProxy(agent, { ...(home && accounts ? accounts.env(home) : {}), ...site.env, ...command.env }, [...site.unsetEnv, ...(command.unsetEnv ?? [])])
        const terminal = await this.deps.signIn(command, proxy.env, title, agent, folder, proxy.unsetEnv)
        this.loginTerminals.set(slot, terminal.id)
        return { terminal, loginBackend }
      })
      void this.deps.waitForExit(terminal.id).then(async (exitCode) => {
        try {
          if (exitCode === 0) await accounts?.afterLogin?.(home, loginBackend).catch((error: unknown) => console.error('[antumi-core] post-login sync failed', error))
          const reading = accounts ? await this.check(agent, id) : null
          if (added) {
            const same = this.signedIn.get(key(agent, id)) ? sameSignIn(this.list().accounts, this.require(agent, id), this.signedIn) : null
            // Only a reading that says it is not signed in drops it: one that could not tell (its CLI being
            // updated, a check that failed) may have missed a sign-in that went well.
            if (same || reading === false) {
              this.activeLogins.delete(slot)
              if (await this.discard(agent, id, same !== null)) {
                if (same) this.deps.duplicate?.(agent, same)
                return
              }
            }
          }
          this.deps.accountChanged(agent, id, false)
        } finally {
          this.activeLogins.delete(slot)
          this.loginTerminals.delete(slot)
        }
      }).catch(() => { this.activeLogins.delete(slot); this.loginTerminals.delete(slot) })
      return terminal
    } catch (error) {
      this.activeLogins.delete(slot)
      throw error
    }
  }

  async refresh(agent: AgentKind): Promise<void> {
    await Promise.all(this.list().accounts.filter((account) => account.agent === agent).map((account) => this.check(agent, account.id)))
  }

  // Reads again whether the account is signed in and as whom: what the reading said, or null where
  // it could not tell. Startup callers ('initial' / 'reuse-initial') share the running initial
  // probe; explicit refreshes ('fresh') always start a newer check token and supersede older ones.
  private async check(agent: AgentKind, id: string, readToken?: object, mode: 'initial' | 'reuse-initial' | 'fresh' = 'fresh'): Promise<boolean | null> {
    const slot = key(agent, id)
    if (agentCliAccess.blocked(agent)) {
      if (this.authStates.get(slot) === 'checking' && !this.signedIn.has(slot)) {
        this.signedIn.set(slot, false)
        this.authStates.set(slot, 'failed')
        this.deps.changed(this.list())
      }
      return null
    }
    const existing = this.initialInFlight.get(slot)
    if (mode !== 'fresh' && existing && this.checkTokens.get(slot) === existing.token) {
      if (readToken) existing.readTokens.add(readToken)
      return existing.promise
    }
    const trackInFlight = mode === 'initial' || this.authStates.get(slot) === 'checking'
    if (mode === 'fresh') this.initialInFlight.delete(slot)
    // Taken before any wait: a check that comes back after a newer one, a sign-in or a removal no
    // longer owns this slot and drops what it read.
    const token = {}
    const readTokens = new Set<object>(readToken ? [readToken] : [])
    this.checkTokens.set(slot, token)
    const promise = agentCliAccess
      .use(agent, () => this.checkIdentity(agent, id, token, readTokens, mode))
      .catch(() => this.markCheckFailed(agent, id, token))
      .finally(() => {
        if (this.initialInFlight.get(slot)?.token === token) this.initialInFlight.delete(slot)
      })
    if (trackInFlight) this.initialInFlight.set(slot, { token, promise, readTokens })
    return promise
  }

  private markCheckFailed(agent: AgentKind, id: string, token: object): null {
    const slot = key(agent, id)
    if (this.checkTokens.get(slot) !== token || !this.find(agent, id)) return null
    const previousAuth = this.authStates.get(slot)
    if (previousAuth !== 'signed-in' && previousAuth !== 'signed-out') {
      this.signedIn.set(slot, false)
      if (previousAuth !== 'failed') {
        this.authStates.set(slot, 'failed')
        this.deps.changed(this.list())
      }
    }
    return null
  }

  private async checkIdentity(agent: AgentKind, id: string, token: object, readTokens: Set<object>, mode: 'initial' | 'reuse-initial' | 'fresh'): Promise<boolean | null> {
    const slot = key(agent, id)
    const adapter = adapterOf(agent)
    const home = this.home(agent, id)
    if (adapter.accounts?.checkIdentity) {
      const snapshot = await adapter.accounts.checkIdentity(home, { fresh: mode === 'fresh', initial: mode === 'initial' }).catch(() => null)
      if (snapshot?.signedIn == null) {
        return this.serially(async () => this.markCheckFailed(agent, id, token))
      }
      const { signedIn, identity, email } = snapshot
      const site = signedIn ? snapshot.site ?? null : null
      return this.serially(async () => {
        const current = this.find(agent, id)
        if (this.checkTokens.get(slot) !== token || !current) return null
        const previous = this.signedIn.get(slot)
        const previousAuth = this.authStates.get(slot)
        const nextAuth: AccountAuthState = signedIn ? 'signed-in' : 'signed-out'
        const owner = this.stableIdentities.get(slot)
        const replaced = (previous !== undefined && previous !== signedIn) ||
          (owner !== undefined && identity !== null && owner !== identity)
        const moved = (this.signedInSites.get(slot) ?? null) !== site
        this.signedIn.set(slot, signedIn)
        this.authStates.set(slot, nextAuth)
        if (site) this.signedInSites.set(slot, site)
        else this.signedInSites.delete(slot)
        if (!signedIn) this.stableIdentities.delete(slot)
        else if (identity !== null) this.stableIdentities.set(slot, identity)
        if (replaced) this.deps.usageIdentityChanged?.(agent, id, signedIn, [...readTokens].at(-1))
        if (email && current.email !== email) {
          try {
            await this.write(this.upsert({ ...current, email }))
            return signedIn
          } catch { /* The verified sign-in is still current when saving its display name fails. */ }
        }
        if (previous !== signedIn || previousAuth !== nextAuth || replaced || moved) this.deps.changed(this.list())
        return signedIn
      })
    }
    // Unknown keeps what was last known: a failed check is no sign-out.
    const keyed = this.find(agent, id)?.edition
    const reading = keyed ? Boolean(this.deps.credentials?.get(KEY_CREDENTIAL, keyInstance(agent, id))) || this.browserLoginGood(agent, id) : adapter.signedIn ? await adapter.signedIn(home).catch(() => null) : false
    const { email } = await adapter.accounts?.identity(home).catch(() => ({ email: null })) ?? { email: null }
    if (this.checkTokens.get(slot) !== token) return reading
    // The slot may have been removed while the check waited: it must not be put back, nor its
    // sign-in written over the newer state.
    const current = this.find(agent, id)
    if (!current) return reading
    if (reading === null) {
      return this.markCheckFailed(agent, id, token)
    }
    const previousAuth = this.authStates.get(slot)
    const nextAuth: AccountAuthState = reading ? 'signed-in' : 'signed-out'
    const changed = this.signedIn.get(slot) !== reading || previousAuth !== nextAuth
    this.signedIn.set(slot, reading)
    this.authStates.set(slot, nextAuth)
    if (email && current.email !== email) {
      let written = false
      await this.serially(async () => {
        if (this.checkTokens.get(slot) !== token) return
        const latest = this.find(agent, id)
        // Only the name changes, into the record as it stands: a rename made meanwhile stays, a
        // record removed meanwhile is not brought back, and the user's own account, never kept
        // before, is kept from now on.
        if (!latest || latest.email === email) return
        await this.write(this.upsert({ ...latest, email }))
        written = true
      }).catch(() => {})
      if (!written && changed && this.checkTokens.get(slot) === token) this.deps.changed(this.list())
    } else if (changed) {
      this.deps.changed(this.list())
    }
    return reading
  }

  private find(agent: AgentKind, id: string): Saved | null {
    if (!accountsSupported(agent)) return null
    return this.saved.find((each) => each.agent === agent && each.id === id) ??
      (id === DEFAULT_ACCOUNT ? { id, agent, label: null, email: null, plan: null, createdAt: 0 } : null)
  }

  private require(agent: AgentKind, id: string): AgentAccount {
    if (!this.find(agent, id)) throw new Rejection('account-unknown', '没有这个账号')
    return this.list().accounts.find((each) => each.agent === agent && each.id === id)!
  }

  // The list with this account in, the user's own included once something is kept of it.
  private upsert(account: Saved): Saved[] {
    const known = this.saved.some((each) => each.agent === account.agent && each.id === account.id)
    return known ? this.saved.map((each) => (each.agent === account.agent && each.id === account.id ? account : each)) : [account, ...this.saved]
  }

  private serially<T>(action: () => Promise<T>): Promise<T> {
    const result = this.chain.catch(() => {}).then(action)
    this.chain = result
    return result
  }

  private async write(accounts: Saved[]): Promise<void> {
    await writePrivateJson(this.file, { version: 1, accounts, active: this.active, autoSwitch: this.autoSwitch, checkinAgents: [...this.checkinAgents.keys()] })
    this.saved = accounts
    this.deps.changed(this.list())
  }
}

const CHECKIN_FRESH_MS = 30_000

// The service's own day, as it counts days, not this computer's.
function dayIn(timeZone: string, at: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)
}

// A state core knows without asking the service: no token, no check-in on this edition, or no account of its own.
function checkinState(state: AccountCheckin['state'], day: string | null, timezone: string | null, at: number): AccountCheckin {
  return { state, day, timezone, streakDays: null, error: null, checkedAt: at }
}

// Availability requires both an open activity and an unclaimed day; this computer may still be unable to claim it (blocked).
function checkinFrom(reading: CheckinReading | null, day: string, timezone: string, at: number): AccountCheckin {
  const state = reading?.checkedIn === true
    ? 'checked-in'
    : reading?.checkedIn === false
      ? reading.active === true ? 'available' : reading.active === false ? 'ended' : 'error'
      : 'error'
  return state === 'error'
    ? { state, day: null, timezone, streakDays: null, error: 'request-failed', checkedAt: at }
    : { state, day, timezone, streakDays: reading?.streakDays ?? null, error: null, checkedAt: at, ...(state === 'available' && reading?.blocked ? { blocked: reading.blocked } : {}) }
}

// Where today stands after the service answered a claim without claiming it.
function claimedState(reason: Extract<CheckinClaim, { claimed: false }>['reason'], day: string, timezone: string | null, at: number): AccountCheckin {
  switch (reason) {
    case 'already-claimed': return checkinState('checked-in', day, timezone, at)
    case 'not-eligible': return checkinState('not-eligible', day, timezone, at)
    case 'event-ended': return checkinState('ended', day, timezone, at)
    case 'device-missing':
    case 'device-used': return { ...checkinState('available', day, timezone, at), blocked: reason }
  }
}

function checkinFailure(error: unknown, timezone: string | null, at: number): AccountCheckin {
  const failure = error instanceof UsageFetchError ? error : null
  return { ...checkinState('error', null, timezone, at), error: failure?.code ?? 'request-failed', ...failure?.details }
}

function key(agent: AgentKind, id: string): string {
  return `${agent}/${id}`
}

// The CLI's sign-out, which may find nothing to sign out of: whatever it says, the folder goes.
async function runQuietly(agent: AgentKind, command: string, args: readonly string[], env: Record<string, string>, unsetEnv?: readonly string[]): Promise<void> {
  await refreshActiveAgentProxy()
  return new Promise((resolve) => {
    try {
      const launch = planLaunch(command, [...args], process.cwd(), buildActiveAgentChildEnv(agent, env, unsetEnv))
      execFile(launch.file, launch.args, { env: launch.env, timeout: LOGOUT_TIMEOUT_MS, windowsHide: true }, () => resolve())
    } catch {
      resolve()
    }
  })
}
