import { AGENT_KINDS, DEFAULT_ACCOUNT, agentDescriptor, usageAccount, usageReadable, type AgentKind, type AgentUsage, type GlobalResets, type ResetCreditOutcome } from '@antumi/protocol'
import { replaceWindows, UsageFetchError, type ResetCreditUse, type UsageIdentity, type UsageReport, type UsageSource } from './usage-source'

const POLL_MS = 15 * 60_000
// Manual refreshes and session exits come in bursts, and the provider endpoints are rate-limited too.
const MIN_REFRESH_MS = 30_000

// The readings one client is sent: those in the window kinds it reads (`kinds`, kept per client and
// replaced by what it names), since an older client fails to parse a whole list over one it does not know.
export function readableUsage(kinds: Set<string>, named: readonly string[] | undefined, list: AgentUsage[]): AgentUsage[] {
  if (named) {
    kinds.clear()
    named.forEach((kind) => kinds.add(kind))
  }
  return list.filter((entry) => usageReadable(kinds, entry))
}

// An account whose usage is read: its folder, or undefined for the user's own. site and signedIn are
// what the account store already knows of it, handed to a source that asks the account's CLI.
// identify refreshes and returns that knowledge: a reading started for an account that has gone or
// changed since is not written.
export type UsageAccount = {
  agent: AgentKind
  id: string
  home: string | undefined
  site?: string | null
  signedIn?: boolean | null
  identify?: (readToken?: object) => Promise<UsageIdentity>
}

const keyOf = (agent: AgentKind, account: string) => `${agent}/${account}`

// The user's own account of each agent read: what there is without accounts.
const ownAccounts = (): UsageAccount[] => AGENT_KINDS.map((agent) => ({ agent, id: DEFAULT_ACCOUNT, home: undefined }))

// Each account's usage, by agent and account.
export class UsageService {
  private readonly usage = new Map<string, AgentUsage>()
  // What the reset tracker says, kept apart: it arrives on its own schedule, and rides each reading.
  private readonly globals = new Map<AgentKind, GlobalResets>()
  // The newest read of each slot, by a token taken before it first waits: a read writes only while
  // its token is still the slot's, so a later read wins even when an earlier one finishes after it,
  // and removing the token is all it takes to drop a read already under way.
  private readonly tokens = new Map<string, object>()
  // The identity each slot was last read as, so one that changed hands keeps nothing of the other's.
  private readonly identities = new Map<string, { identity: string | null; signedIn: boolean | null }>()
  // Reads that did not come from a poll, so stop can wait for them too.
  private readonly reads = new Set<Promise<void>>()
  private readonly manualRefreshListeners: Array<() => void> = []
  private inFlight: Promise<AgentUsage[]> | null = null
  private lastRefresh = Number.NEGATIVE_INFINITY
  private timer: ReturnType<typeof setInterval> | undefined
  private decorate: (entry: AgentUsage) => AgentUsage = (entry) => entry
  private stopped = false

  constructor(
    private readonly sources: Partial<Record<AgentKind, UsageSource>>,
    private readonly emit: (usage: AgentUsage) => void,
    private readonly now: () => number = Date.now,
    private readonly resets: Partial<Record<AgentKind, ResetCreditUse>> = {},
    private readonly accounts: () => UsageAccount[] = ownAccounts
  ) {}

  list(): AgentUsage[] {
    return [...this.usage.values()]
  }

  decorateWith(decorate: (entry: AgentUsage) => AgentUsage): void { this.decorate = decorate }

  start(): void {
    this.stopped = false
    void this.refresh()
    this.timer = setInterval(() => void this.refresh(), POLL_MS)
    this.timer.unref()
  }

  async stop(): Promise<void> {
    this.stopped = true
    clearInterval(this.timer)
    // A read already under way cleans up before we are done; none is started after this.
    await Promise.all([this.inFlight, ...this.reads])
  }

  // The user asked to refresh: the usage, and whatever else rides it.
  requestRefresh(): Promise<AgentUsage[]> {
    for (const listener of this.manualRefreshListeners) listener()
    return this.refresh()
  }

  onManualRefresh(listener: () => void): void {
    this.manualRefreshListeners.push(listener)
  }

  // What the reset tracker says about an agent's service, or null to show nothing.
  setGlobalResets(agent: AgentKind, resets: GlobalResets | null): void {
    if (resets) this.globals.set(agent, resets)
    else if (!this.globals.delete(agent)) return
    for (const current of this.list().filter((usage) => usage.agent === agent)) {
      const next = { ...current, globalResets: resets }
      this.usage.set(keyOf(agent, usageAccount(current)), next)
      this.emit(next)
    }
  }

  // A call within MIN_REFRESH_MS of the previous one answers with the numbers already held.
  refresh(): Promise<AgentUsage[]> {
    if (this.stopped) return Promise.resolve(this.list())
    if (this.inFlight) {
      return this.inFlight
    }
    if (this.now() - this.lastRefresh < MIN_REFRESH_MS) {
      return Promise.resolve(this.list())
    }
    this.lastRefresh = this.now()
    const accounts = this.accounts().filter((account) => this.sources[account.agent])
    // An account no longer kept is no longer shown, and a read already under way for it is dropped.
    const kept = new Set(accounts.map((account) => keyOf(account.agent, account.id)))
    for (const key of new Set([...this.usage.keys(), ...this.tokens.keys(), ...this.identities.keys()])) if (!kept.has(key)) this.dropSlot(key)
    this.inFlight = Promise.all(accounts.map((account) => this.track(this.refreshAccount(account))))
      .then(() => this.list())
      .finally(() => {
        this.inFlight = null
      })
    return this.inFlight
  }

  // Spends one of the agent's resets, then reads its usage again at once, rate limit or not: what
  // was cleared and what is left are the point. A refresh already under way read from before.
  async useResetCredit(agent: AgentKind, requestId: string, creditId?: string, account = DEFAULT_ACCOUNT): Promise<ResetCreditOutcome> {
    const use = this.resets[agent]
    // A reset's source may be the agent's own app rather than its usage source, so the account is
    // found in the full list; only reading it again waits on a source.
    const target = this.accounts().find((each) => each.agent === agent && each.id === account)
    if (!target) throw new Error('没有这个账号')
    if (!use) {
      throw new Error(`${agentDescriptor(agent).label} 的重置卡只能在它自己的应用里使用`)
    }
    try {
      return await use(requestId, creditId, target.home)
    } catch (error) {
      if (error instanceof UsageFetchError) {
        throw new Error(
          error.code === 'auth-expired'
            ? `登录凭据已过期，运行一次 ${agentDescriptor(agent).cli} 刷新后再试`
            : `没有连上 ${agentDescriptor(agent).label} 的服务（${error.message}），可以重试，同一次使用不会重复扣卡`
        )
      }
      throw error
    } finally {
      await this.inFlight
      if (this.sources[agent]) await this.track(this.refreshAccount(target))
    }
  }

  // Reads one account now, whatever was read lately: it was just signed in.
  async readAccount(agent: AgentKind, id: string): Promise<void> {
    if (this.stopped) return
    const accounts = this.accounts().filter((each) => this.sources[each.agent])
    const account = accounts.find((each) => each.agent === agent && each.id === id)
    if (account) await this.track(this.refreshAccount(account))
  }

  // An account removed: its numbers go, and a read still under way for it reports nothing.
  forget(agent: AgentKind, id: string): void {
    this.dropSlot(keyOf(agent, id))
  }

  invalidateIdentity(agent: AgentKind, id: string, signedIn: boolean, readToken?: object): void {
    if (!this.sources[agent]) return
    const key = keyOf(agent, id)
    // The read that found the change is still identifying and will query the new owner.
    if (this.tokens.get(key) !== readToken) this.tokens.delete(key)
    this.identities.delete(key)
    this.publishCleared({ agent, id }, signedIn)
  }

  // A running agent's own word on its limits. Only the windows it names change; until a poll has
  // signed the agent in, the report is all there is to show. One older than the reading held, as a
  // stage replayed from its log reports what was true then, changes nothing and asks for nothing.
  report(agent: AgentKind, account: string, report: UsageReport): void {
    const previous = this.usage.get(keyOf(agent, account))
    if (previous && report.at < previous.updatedAt) {
      return
    }
    if (report.windows.length > 0) {
      const next: AgentUsage = this.decorate({
        agent,
        account,
        status: 'ok',
        windows: replaceWindows(previous?.windows ?? [], report.windows),
        plan: report.plan ?? previous?.plan ?? null,
        error: null,
        updatedAt: report.at,
        resetCredits: previous?.resetCredits ?? null,
        ...(previous?.wallet !== undefined ? { wallet: previous.wallet } : {}),
        ...(previous?.subscription !== undefined ? { subscription: previous.subscription } : {}),
        globalResets: this.globals.get(agent) ?? null
      })
      this.usage.set(keyOf(agent, account), next)
      this.emit(next)
    }
    if (report.refresh) {
      void this.refresh()
    }
  }

  private track(work: Promise<void>): Promise<void> {
    this.reads.add(work)
    const done = () => { this.reads.delete(work) }
    work.then(done, done)
    return work
  }

  private async refreshAccount(account: UsageAccount): Promise<void> {
    if (this.stopped) return
    const key = keyOf(account.agent, account.id)
    // Taken before anything waits: whatever answer comes back later belongs to this read alone.
    const token = {}
    this.tokens.set(key, token)
    // Both checked, because the list can lose the slot without this read being forgotten first.
    const mine = () => this.tokens.get(key) === token
    const present = () => this.accounts().some((each) => each.agent === account.agent && each.id === account.id)
    // The store's latest word, refetched so a sign-in or sign-out that just happened is seen before
    // this read: an account that has gone is dropped, and one signed in as someone else keeps nothing
    // of the old identity's wallet or subscription.
    const snapshot = await account.identify?.(token).catch(() => undefined)
    if (!mine()) return
    if (!present() || (snapshot && !snapshot.exists)) {
      this.dropSlot(key)
      return
    }
    if (snapshot) this.rememberIdentity(account, snapshot)
    // A newer read wins over this one; the slot going away takes its data and token with it.
    if (!mine()) return
    if (!present()) { this.dropSlot(key); return }
    const context = snapshot && snapshot.signedIn !== null ? { ...account, signedIn: snapshot.signedIn } : account
    const next = this.decorate({ ...(await this.read(context)), globalResets: this.globals.get(account.agent) ?? null })
    if (!mine()) return
    if (!present()) { this.dropSlot(key); return }
    this.usage.set(key, next)
    this.emit(next)
  }

  // The slot's new identity, after the store said who it is now. A different stable identity, or a
  // sign-out, is a change of hands: the old wallet and subscription go. A name that is only unknown
  // again says nothing, so the last identity stands and a temporary failure still shows it stale.
  private rememberIdentity(account: UsageAccount, snapshot: UsageIdentity): void {
    const key = keyOf(account.agent, account.id)
    const previous = this.identities.get(key)
    const known = snapshot.identity !== null && snapshot.identity !== undefined
    const changed =
      (known && previous?.identity != null && snapshot.identity !== previous.identity) ||
      (snapshot.signedIn === false && previous?.signedIn === true)
    this.identities.set(key, {
      identity: snapshot.identity ?? previous?.identity ?? null,
      signedIn: snapshot.signedIn ?? previous?.signedIn ?? null
    })
    if (!changed) return
    this.usage.delete(key)
    // A different person is not the old reading overdue: what the service reported for them is gone
    // before the next answer comes. A sign-out is told by the signed-out entry that follows.
    if (snapshot.signedIn !== false) this.publishCleared(account)
  }

  private publishCleared(account: Pick<UsageAccount, 'agent' | 'id'>, signedIn = true): void {
    const cleared = this.decorate({
      agent: account.agent,
      account: account.id,
      status: signedIn ? 'ok' : 'signed-out',
      windows: [],
      plan: null,
      error: null,
      updatedAt: this.now(),
      resetCredits: null,
      globalResets: this.globals.get(account.agent) ?? null
    })
    this.usage.set(keyOf(account.agent, account.id), cleared)
    this.emit(cleared)
  }

  private dropSlot(key: string): void {
    this.usage.delete(key)
    this.identities.delete(key)
    // Dropping the token is what stops a read that already started, with no marker kept for a slot
    // that may never come back.
    this.tokens.delete(key)
  }

  private async read(context: UsageAccount): Promise<AgentUsage> {
    const { agent, id: account, home } = context
    try {
      const source = this.sources[agent]
      if (!source) throw new Error(`no usage source for ${agent}`)
      const reading = await source(home, { id: account, site: context.site ?? null, signedIn: context.signedIn ?? null })
      return reading.signedIn
        ? {
            agent,
            account,
            status: 'ok',
            windows: reading.windows,
            plan: reading.plan,
            error: null,
            updatedAt: this.now(),
            resetCredits: reading.resetCredits ? { ...reading.resetCredits, usable: this.resets[agent] !== undefined } : null,
            ...(reading.wallet !== undefined ? { wallet: reading.wallet } : {}),
            ...(reading.subscription !== undefined ? { subscription: reading.subscription } : {})
          }
        : { agent, account, status: 'signed-out', windows: [], plan: null, error: null, updatedAt: this.now(), resetCredits: null }
    } catch (error) {
      console.error(`[antumi-core] ${agent} usage refresh failed:`, error instanceof Error ? error.message : error)
      const previous = this.usage.get(keyOf(agent, account))
      return {
        agent,
        account,
        status: 'error',
        windows: previous?.windows ?? [],
        plan: previous?.plan ?? null,
        error: error instanceof UsageFetchError ? error.code : 'request-failed',
        // Keep when the windows were really read, so the UI can tell how stale they are.
        updatedAt: previous?.updatedAt ?? this.now(),
        resetCredits: previous?.resetCredits ?? null,
        ...(previous?.wallet !== undefined ? { wallet: previous.wallet } : {}),
        ...(previous?.subscription !== undefined ? { subscription: previous.subscription } : {})
      }
    }
  }
}
