import { AGENT_KINDS, agentDescriptor, type AgentKind } from '@antumi/protocol'
import { UsageFetchError } from './usage-source'
import { adapterOf } from './agents'
import type { CheckinClaim, CheckinReading, CreditsAuth } from './agents/agent-adapter'
import type { AgentAccountStore } from './agent-accounts'

// The accounts the user turned the day's check-in on for, claimed once a day each. It does what the service's own button does,
// with what the account reads it with (a token the user gave it, or its own sign-in): asks the service whether the day is open
// and unclaimed, and claims only then.

// auth identifies the opted-in account before checking whether its user is due, and is read again
// before claiming because the sign-in or the user's choice can change during the status request.
export type CheckinAccount = { id: string; claims: boolean; auth(): Promise<CreditsAuth | null> }

export type CheckinDeps = {
  accounts(): readonly CheckinAccount[]
  status(auth: CreditsAuth): Promise<CheckinReading | null>
  claim(auth: CreditsAuth): Promise<CheckinClaim>
  // What happened, for the account's row to say; changed: the account's balance may have changed with it.
  note(account: string, text: string, changed: boolean): void
  // What the service said of the account's day, for the account page to show without asking again.
  seen?(account: string, auth: CreditsAuth, seen: { reading: CheckinReading | null } | { claim: CheckinClaim }): void
  now(): number
  // The service's day: the one a China account's check-in is counted in.
  timezone: string
  // What is said, once, when the service refuses what the account claims with.
  expired: string
  // How long a failure that is not the sign-in's waits before the account is tried again, where not the usual ten minutes.
  retryAfter?(error: unknown): number | undefined
  // In [0, 1): where in the spread after midnight the next day's round falls. Math.random where not given.
  random?(): number
}

const RETRY_AFTER_MS = 10 * 60_000
// An account that cannot be claimed for until its sign-in changes outside core (signed out, or refused) is looked at again this
// often: reading its sign-in is local.
const SIGN_IN_RECHECK_MS = 60 * 60_000
// Timers stand still while the computer sleeps, so none waits longer than this: on waking it compares the clock and sleeps again.
const MAX_SLEEP_MS = 60 * 60_000
// The next day's round falls somewhere in this spread after the service's midnight, so not every user claims at 00:00.
const NEXT_DAY_SPREAD_MS = 15 * 60_000
// Reading a sign-in is local but may stall; a round must end so the next one is ever scheduled.
const AUTH_TIMEOUT_MS = 30_000

// Only while the check-in is known to run, today's is known not to be claimed, and this computer can claim it.
export function checkinDue(status: CheckinReading | null): boolean {
  return status !== null && status.active === true && status.checkedIn === false && !status.blocked
}

export function claimNote(claim: CheckinClaim): string {
  if (claim.claimed) {
    const credit = claim.credit === null ? '' : `，得 ${claim.credit} 积分`
    const streak = claim.streakDays === null ? '' : `，连续 ${claim.streakDays} 天`
    return `已签到${credit}${streak}`
  }
  switch (claim.reason) {
    case 'already-claimed': return '今天已经签到过了'
    case 'event-ended': return '签到活动已结束'
    case 'not-eligible': return '这个账号不在签到活动范围内'
    case 'device-missing': return '这台电脑没有服务认可的设备号，没有签到'
    case 'device-used': return '服务说这台电脑今天已经签过到了，这个账号今天没有签到'
  }
}

export class AccountCheckins {
  // A day settled for a user stays settled even if their token renews.
  private readonly settled = new Map<string, { userId: string; day: string }>()
  // An account whose sign-in was refused, with its token: not tried again until it holds another.
  private readonly refused = new Map<string, string>()
  // When an account that failed may be tried again.
  private readonly retryAt = new Map<string, { userId: string; at: number }>()
  // The round under way. A run asked meanwhile (the user turned an account on) does not start a second round, which could claim
  // twice, but has this one go round again once it ends, since it may have passed that account already.
  private running: Promise<void> | null = null
  private again = false
  // Started: rounds schedule the next. The wall-clock time the next round is due, and the timer waiting for it.
  private started = false
  private dueAt: number | null = null
  private timer: NodeJS.Timeout | null = null

  constructor(private readonly deps: CheckinDeps) {}

  private day(): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: this.deps.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(this.deps.now())
  }

  // The first round after `after`; from then on each round schedules the next by when an account is due, and none while no
  // account has its check-in on.
  start(after: number): void {
    this.started = true
    this.schedule(this.deps.now() + after)
  }

  // Something that may make an account due changed (its check-in turned on, a new token): a round now.
  wake(): void {
    if (this.started) void this.run().catch((error: unknown) => console.error('[antumi-core] check-in failed', error))
  }

  run(): Promise<void> {
    if (this.running) {
      this.again = true
      return this.running
    }
    this.clear()
    this.running = (async () => {
      let next: number | null
      do {
        this.again = false
        next = await this.round()
      } while (this.again)
      return next
    })().then((next) => { if (this.started) this.schedule(next) }, (error: unknown) => {
      if (this.started) this.schedule(this.deps.now() + RETRY_AFTER_MS)
      throw error
    }).finally(() => { this.running = null })
    return this.running
  }

  private clear(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.dueAt = null
  }

  private schedule(at: number | null): void {
    this.clear()
    if (at === null) return
    this.dueAt = at
    this.timer = setTimeout(() => this.tick(), Math.min(Math.max(0, at - this.deps.now()), MAX_SLEEP_MS))
    this.timer.unref()
  }

  private tick(): void {
    this.timer = null
    if (this.dueAt === null) return
    if (this.deps.now() < this.dueAt) this.schedule(this.dueAt)
    else this.wake()
  }

  // When the next round is due: the earliest any account turned on is, or null when none is on.
  private async round(): Promise<number | null> {
    const today = this.day()
    let next: number | null = null
    for (const account of this.deps.accounts()) {
      if (!account.claims) continue
      const auth = await signIn(account)
      if (auth && this.refused.get(account.id) !== auth.token) {
        const settled = this.settled.get(account.id)
        const retry = this.retryAt.get(account.id)
        const done = settled?.userId === auth.userId && settled.day === today
        if (!done && !(retry?.userId === auth.userId && this.deps.now() < retry.at)) await this.one(account, auth, today)
      }
      const due = this.dueOf(account.id, auth, today)
      next = next === null ? due : Math.min(next, due)
    }
    return next
  }

  private dueOf(id: string, auth: CreditsAuth | null, today: string): number {
    const now = this.deps.now()
    if (!auth || this.refused.get(id) === auth.token) return now + SIGN_IN_RECHECK_MS
    const settled = this.settled.get(id)
    if (settled?.userId === auth.userId && settled.day === today) return this.nextDay(now)
    const retry = this.retryAt.get(id)
    if (retry?.userId === auth.userId && now < retry.at) return retry.at
    // Not running yet, or the sign-in changed while it was read: the day may open, so it is asked again soon.
    return now + RETRY_AFTER_MS
  }

  // Somewhere in the spread after the service's next midnight.
  private nextDay(now: number): number {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: this.deps.timezone, hourCycle: 'h23', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(now)
    const part = (type: string) => Number(parts.find((each) => each.type === type)?.value ?? 0)
    const intoDay = ((part('hour') * 60 + part('minute')) * 60 + part('second')) * 1000 + now % 1000
    return now - intoDay + 24 * 60 * 60_000 + Math.floor((this.deps.random ?? Math.random)() * NEXT_DAY_SPREAD_MS)
  }

  private async one(account: CheckinAccount, auth: CreditsAuth, today: string): Promise<void> {
    const { id } = account
    const settled = { userId: auth.userId, day: today }
    try {
      const status = await this.deps.status(auth)
      this.deps.seen?.(id, auth, { reading: status })
      if (!checkinDue(status)) {
        // Done already today, open but not this computer's to claim, or not running: nothing to claim. The first two settle the
        // day; one that is not running is asked again at the next run, since it may open.
        if (status?.checkedIn) this.settled.set(id, settled)
        else if (status?.blocked) {
          this.settled.set(id, settled)
          this.deps.note(id, claimNote({ claimed: false, reason: status.blocked }), false)
        }
        this.retryAt.delete(id)
        return
      }
      // Still the same sign-in, still turned on: the status took a while, and the user may have switched or turned it off.
      const now = await signIn(account)
      if (!now || now.token !== auth.token || now.userId !== auth.userId) return
      const claim = await this.deps.claim(auth)
      this.deps.seen?.(id, auth, { claim })
      this.retryAt.delete(id)
      // Claimed, or an answer that settles the day: done already, not open, or not this computer's to claim.
      this.settled.set(id, settled)
      this.deps.note(id, claimNote(claim), claim.claimed || claim.reason === 'already-claimed')
    } catch (error) {
      if (error instanceof UsageFetchError && error.code === 'auth-expired') {
        if (this.refused.get(id) !== auth.token) this.deps.note(id, this.deps.expired, false)
        this.refused.set(id, auth.token)
        return
      }
      this.retryAt.set(id, { userId: auth.userId, at: this.deps.now() + (this.deps.retryAfter?.(error) ?? RETRY_AFTER_MS) })
    }
  }
}

const CHECKIN_AFTER_MS = 30_000

// The day's check-in of each agent whose accounts claim it with their own sign-in (descriptor accountCheckin), for the accounts
// the user turned it on for: asked a little after start, then when an account is next due (see AccountCheckins). What it gives
// back wakes an agent's check-in when one of its accounts is turned on.
export function startSignInCheckins(deps: {
  // Asked late: the account store is made after what this is given to.
  accounts(): Pick<AgentAccountStore, 'list' | 'claimsCheckin' | 'checkinClaimAuth' | 'recordCheckin'>
  balanceChanged(agent: AgentKind, account: string): void
}): (agent: AgentKind) => void {
  const started = new Map<AgentKind, AccountCheckins>()
  for (const agent of AGENT_KINDS) {
    const checkin = adapterOf(agent).accounts?.checkin
    if (!agentDescriptor(agent).accountCheckin || !checkin) continue
    const checkins = new AccountCheckins({
      accounts: () => deps.accounts().list().accounts.filter((account) => account.agent === agent).map((account) => ({
        id: account.id,
        claims: deps.accounts().claimsCheckin(agent, account.id),
        auth: () => deps.accounts().checkinClaimAuth(agent, account.id)
      })),
      status: checkin.status,
      claim: checkin.claim,
      seen: (id, auth, seen) => deps.accounts().recordCheckin(agent, id, auth, seen),
      note: (id, text, changed) => {
        console.log(`[antumi-core] ${agent} check-in ${id}: ${text}`)
        if (changed) deps.balanceChanged(agent, id)
      },
      now: Date.now,
      timezone: checkin.timezone,
      expired: '登录已过期，没有签到：请重新登录这个账号',
      retryAfter: checkin.retryAfter
    })
    checkins.start(CHECKIN_AFTER_MS)
    started.set(agent, checkins)
  }
  return (agent) => started.get(agent)?.wake()
}

function signIn(account: CheckinAccount): Promise<CreditsAuth | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), AUTH_TIMEOUT_MS)
    timer.unref()
    account.auth().then(resolve, () => resolve(null)).finally(() => clearTimeout(timer))
  })
}
