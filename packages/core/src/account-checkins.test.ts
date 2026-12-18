import { afterEach, describe, expect, it, vi } from 'vitest'
import { UsageFetchError } from './usage-source'
import { AccountCheckins, checkinDue, type CheckinAccount } from './account-checkins'
import type { CheckinClaim, CheckinReading, CreditsAuth } from './agents/agent-adapter'

const auth = (id: string): CreditsAuth => ({ origin: 'https://www.workbuddy.cn', token: `t-${id}`, userId: `u-${id}` })
const DAY = 24 * 60 * 60_000
const at = (day: number, hour = 9) => Date.UTC(2026, 11, day, hour, 0, 0)

function harness(accounts: CheckinAccount[], statuses: Record<string, CheckinReading | null | Error> = {}, claims: Record<string, CheckinClaim | Error> = {}, retryAfter?: (error: unknown) => number | undefined) {
  const log: string[] = []
  const notes: Array<[string, string]> = []
  const changed: string[] = []
  let now = at(2)
  const checkins = new AccountCheckins({
    accounts: () => accounts,
    status: async (a) => { log.push(`status ${a.token}`); const r = statuses[a.token] ?? { active: true, checkedIn: false, streakDays: 1 }; if (r instanceof Error) throw r; return r },
    claim: async (a) => { log.push(`claim ${a.token}`); const r = claims[a.token] ?? { claimed: true as const, credit: 10, streakDays: 2 }; if (r instanceof Error) throw r; return r },
    note: (id, text, balance) => { notes.push([id, text]); if (balance) changed.push(id) },
    now: () => now,
    // Local midnight is the service's day for a China account: its day, as Asia/Shanghai counts it.
    timezone: 'Asia/Shanghai',
    expired: '令牌已过期，没有签到：请在设置 → 账号里重新填写',
    retryAfter,
    random: () => 0.5
  })
  return { checkins, log, notes, changed, setNow: (value: number) => { now = value } }
}
const holding = (id: string, given: CreditsAuth | null, claims = true): CheckinAccount => ({ id, claims, auth: async () => given })
const on = (id: string): CheckinAccount => holding(id, auth(id))

describe('the daily check-in, claimed for accounts the user turned it on for', () => {
  it('reuses a settled day across token renewal and checks another user in the same slot', async () => {
    let signedIn = auth('a')
    const accounts: CheckinAccount[] = [{ id: 'default', claims: true, auth: async () => signedIn }]
    const h = harness(accounts, { 't-a': { active: true, checkedIn: true, streakDays: null } })
    await h.checkins.run()
    signedIn = { ...signedIn, token: 'renewed' }
    await h.checkins.run()
    expect(h.log).toEqual(['status t-a'])
    signedIn = auth('b')
    await h.checkins.run()
    expect(h.log).toEqual(['status t-a', 'status t-b', 'claim t-b'])
  })

  it('claims an account’s day once, and does not ask again that day', async () => {
    const h = harness([on('a')])
    await h.checkins.run()
    expect(h.log).toEqual(['status t-a', 'claim t-a'])
    expect(h.notes).toEqual([['a', '已签到，得 10 积分，连续 2 天']])
    expect(h.changed).toEqual(['a'])
    h.log.length = 0
    await h.checkins.run()
    await h.checkins.run()
    expect(h.log).toEqual([])
    // The next day it claims again.
    h.setNow(at(2) + DAY)
    await h.checkins.run()
    expect(h.log).toEqual(['status t-a', 'claim t-a'])
  })

  it('claims nothing this round when, while the status was read, the choice went off or another user signed in', async () => {
    const statuses: Record<string, CheckinReading> = {}
    for (const [after, why] of [[null, 'turned off'], [{ ...auth('a'), token: 't-b', userId: 'u-b' }, 'another user']] as const) {
      let asked = 0
      // The first ask is before the status; the second, just before the claim, sees what changed meanwhile.
      const changing: CheckinAccount = { id: 'a', claims: true, auth: async () => (asked++ === 0 ? auth('a') : after) }
      const h = harness([changing], statuses)
      await h.checkins.run()
      expect(h.log, why).toEqual(['status t-a'])
      expect(h.notes, why).toEqual([])
    }
    // The same sign-in, still on: claimed.
    const h = harness([on('a')], statuses)
    await h.checkins.run()
    expect(h.log).toEqual(['status t-a', 'claim t-a'])
  })

  it('hands what it read and claimed to the account page', async () => {
    const seen: string[] = []
    const checkins = new AccountCheckins({
      accounts: () => [on('a')],
      status: async () => ({ active: true, checkedIn: false, streakDays: 1 }),
      claim: async () => ({ claimed: true, credit: 10, streakDays: 2 }),
      note: () => {},
      seen: (id, given, what) => seen.push(`${id} ${given.token} ${'claim' in what ? 'claim' : 'reading'}`),
      now: () => at(2),
      timezone: 'Asia/Shanghai',
      expired: ''
    })
    await checkins.run()
    expect(seen).toEqual(['a t-a reading', 'a t-a claim'])
  })

  it('claims once when a round is asked for while another is still under way', async () => {
    const claims: string[] = []
    const answers: Array<() => void> = []
    const checkins = new AccountCheckins({
      accounts: () => [on('a')],
      // The service is slow: the timer fires again before the first round has its answer.
      status: () => new Promise((resolve) => { answers.push(() => resolve({ active: true, checkedIn: false, streakDays: 1 })) }),
      claim: async (given) => { claims.push(given.token); return { claimed: true, credit: 10, streakDays: 2 } },
      note: () => {},
      now: () => at(2),
      timezone: 'Asia/Shanghai',
      expired: ''
    })
    const first = checkins.run()
    const second = checkins.run()
    // Both rounds would be waiting on the service by now, had the second started one.
    await new Promise((resolve) => setTimeout(resolve, 10))
    answers.forEach((answer) => answer())
    await Promise.all([first, second])
    expect(answers).toHaveLength(1)
    expect(claims).toEqual(['t-a'])
    // Once it is over, the next run is a round of its own (the day is settled, so it claims nothing).
    await checkins.run()
    expect(claims).toEqual(['t-a'])
  })

  it('touches no account the user did not turn it on for, or that holds nothing to claim with, and asks only those due for what they hold', async () => {
    let asked = 0
    const off: CheckinAccount = { id: 'off', claims: false, auth: async () => { asked++; return auth('off') } }
    const h = harness([off, holding('none', null), on('yes')])
    await h.checkins.run()
    expect(h.log).toEqual(['status t-yes', 'claim t-yes'])
    expect(asked).toBe(0)
  })

  it('claims only when the status says it is due: not when the day is already done or the activity is not running', async () => {
    const h = harness([on('done'), on('idle')], { 't-done': { active: true, checkedIn: true, streakDays: 5 }, 't-idle': { active: false, checkedIn: false, streakDays: 0 } })
    await h.checkins.run()
    expect(h.log).toEqual(['status t-done', 'status t-idle'])
    // A day already done is the day done: not asked again.
    h.log.length = 0
    await h.checkins.run()
    expect(h.log).toEqual(['status t-idle'])
  })

  it('does not claim a day this computer cannot claim, says why once, and asks again the next day', async () => {
    const h = harness([on('a')], { 't-a': { active: true, checkedIn: false, streakDays: null, blocked: 'device-missing' } })
    expect(checkinDue({ active: true, checkedIn: false, streakDays: null, blocked: 'device-missing' })).toBe(false)
    await h.checkins.run()
    await h.checkins.run()
    expect(h.log).toEqual(['status t-a'])
    expect(h.notes).toEqual([['a', '这台电脑没有服务认可的设备号，没有签到']])
    expect(h.changed).toEqual([])
    h.setNow(at(2) + DAY)
    await h.checkins.run()
    expect(h.log).toEqual(['status t-a', 'status t-a'])
  })

  it('takes a claim the service turns away for this computer as the day settled, without reading the balance again', async () => {
    const h = harness([on('a')], {}, { 't-a': { claimed: false, reason: 'device-used' } })
    await h.checkins.run()
    await h.checkins.run()
    expect(h.log).toEqual(['status t-a', 'claim t-a'])
    expect(h.notes).toEqual([['a', '服务说这台电脑今天已经签过到了，这个账号今天没有签到']])
    expect(h.changed).toEqual([])
  })

  it('says a sign-in that was refused, once, and does not hammer the service with it', async () => {
    const h = harness([on('a')], { 't-a': new UsageFetchError('auth-expired', 'x') })
    await h.checkins.run()
    await h.checkins.run()
    await h.checkins.run()
    expect(h.log).toEqual(['status t-a'])
    expect(h.notes).toEqual([['a', '令牌已过期，没有签到：请在设置 → 账号里重新填写']])
    // The same account given a token that is refused too says so again, once: it is a new token, a new thing to tell.
    let given = auth('a')
    const twice = harness([{ id: 'a', claims: true, auth: async () => given }], { 't-a': new UsageFetchError('auth-expired', 'x'), 't-a2': new UsageFetchError('auth-expired', 'x') })
    await twice.checkins.run()
    await twice.checkins.run()
    given = auth('a2')
    await twice.checkins.run()
    await twice.checkins.run()
    expect(twice.notes).toHaveLength(2)
    expect(twice.log).toEqual(['status t-a', 'status t-a2'])
    // A token given again is another token: it is tried.
    const again = harness([on('a2')])
    await again.checkins.run()
    expect(again.log).toEqual(['status t-a2', 'claim t-a2'])
  })

  it('counts the day in the service’s zone, not the machine’s: 23:00 and 00:30 in Shanghai are two days, 90 minutes apart', async () => {
    // 15:00 UTC on the 2nd is 23:00 on the 2nd in Shanghai; 16:00 UTC is 00:00 on the 3rd there, though still the 2nd in UTC.
    const late = Date.UTC(2026, 11, 2, 15, 0, 0)
    const h = harness([on('a')])
    h.setNow(late)
    await h.checkins.run()
    expect(h.log).toEqual(['status t-a', 'claim t-a'])
    // 23:30 there: the same day, so nothing is asked.
    h.log.length = 0
    h.setNow(late + 30 * 60_000)
    await h.checkins.run()
    expect(h.log).toEqual([])
    // 00:30 there, the 3rd: a new day, though the machine on UTC still reads the 2nd.
    h.setNow(late + 90 * 60_000)
    await h.checkins.run()
    expect(h.log).toEqual(['status t-a', 'claim t-a'])
  })

  it('tries again later after a failure that is not the sign-in’s, but not within the same few minutes', async () => {
    const h = harness([on('a')], { 't-a': new UsageFetchError('request-failed', 'down') })
    await h.checkins.run()
    await h.checkins.run()
    expect(h.log).toEqual(['status t-a'])
    h.setNow(at(2) + 11 * 60_000)
    await h.checkins.run()
    expect(h.log).toEqual(['status t-a', 'status t-a'])
  })

  it('waits as long as the service asks after a failure it names, before claiming again', async () => {
    const busy = new UsageFetchError('request-failed', 'busy', { serviceCode: 9074 })
    const h = harness([on('a')], {}, { 't-a': busy }, (error) => error === busy ? 60 * 60_000 : undefined)
    await h.checkins.run()
    expect(h.log).toEqual(['status t-a', 'claim t-a'])
    h.log.length = 0
    h.setNow(at(2) + 30 * 60_000)
    await h.checkins.run()
    expect(h.log).toEqual([])
    h.setNow(at(2) + 61 * 60_000)
    await h.checkins.run()
    expect(h.log).toEqual(['status t-a', 'claim t-a'])
  })

  it('takes a claim the service says is already done or not open as the day settled, not as a failure', async () => {
    const h = harness([on('a')], {}, { 't-a': { claimed: false, reason: 'already-claimed' } })
    await h.checkins.run()
    h.log.length = 0
    await h.checkins.run()
    expect(h.log).toEqual([])
    expect(h.notes).toEqual([['a', '今天已经签到过了']])
  })

  it('asks the service again after a restart, which says the day is done, so a day is never claimed twice', async () => {
    const first = harness([on('a')])
    await first.checkins.run()
    const second = harness([on('a')], { 't-a': { active: true, checkedIn: true, streakDays: 2 } })
    await second.checkins.run()
    expect(second.log).toEqual(['status t-a'])
  })

  describe('scheduled by when an account is next due', () => {
    afterEach(() => { vi.useRealTimers() })
    // 00:00 in Shanghai is 16:00 UTC the day before.
    const shanghaiMidnight = (day: number) => Date.UTC(2026, 11, day - 1, 16, 0, 0)

    it('sets no timer while no account has its check-in on, and runs at once when one is turned on', async () => {
      vi.useFakeTimers()
      const accounts: CheckinAccount[] = [holding('a', auth('a'), false)]
      const h = harness(accounts)
      h.checkins.start(30_000)
      h.setNow(at(2) + 30_000)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(vi.getTimerCount()).toBe(0)
      accounts[0] = on('a')
      h.checkins.wake()
      await vi.advanceTimersByTimeAsync(0)
      expect(h.log).toEqual(['status t-a', 'claim t-a'])
    })

    it('after claiming, sleeps until after the service’s next midnight, an hour at a time so a sleeping computer catches up', async () => {
      vi.useFakeTimers()
      const h = harness([on('a')])
      h.checkins.start(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(h.log).toEqual(['status t-a', 'claim t-a'])
      // Awake hours pass with only the clock compared.
      for (let hour = 1; hour <= 3; hour++) {
        h.setNow(at(2) + hour * 60 * 60_000)
        await vi.advanceTimersByTimeAsync(60 * 60_000)
      }
      expect(h.log).toHaveLength(2)
      // The computer slept past midnight: the next timer to fire finds the day due, and claims it.
      h.setNow(shanghaiMidnight(4) + 8 * 60_000)
      await vi.advanceTimersByTimeAsync(60 * 60_000)
      expect(h.log).toEqual(['status t-a', 'claim t-a', 'status t-a', 'claim t-a'])
      expect(vi.getTimerCount()).toBe(1)
    })

    it('claims the next day a few minutes after midnight, not at it', async () => {
      vi.useFakeTimers()
      const h = harness([on('a')])
      h.checkins.start(0)
      await vi.advanceTimersByTimeAsync(0)
      // The spread puts it 7.5 minutes after midnight (random 0.5 of 15 minutes).
      h.setNow(shanghaiMidnight(3) + 7 * 60_000)
      await vi.advanceTimersByTimeAsync(60 * 60_000)
      expect(h.log).toHaveLength(2)
      h.setNow(shanghaiMidnight(3) + 8 * 60_000)
      await vi.advanceTimersByTimeAsync(60 * 60_000)
      expect(h.log).toEqual(['status t-a', 'claim t-a', 'status t-a', 'claim t-a'])
    })

    it('goes round again for an account turned on while a round was under way, once that round ends', async () => {
      const answers: Array<() => void> = []
      const accounts: CheckinAccount[] = [on('a'), holding('b', auth('b'), false)]
      const claims: string[] = []
      const checkins = new AccountCheckins({
        accounts: () => accounts,
        status: () => new Promise((resolve) => { answers.push(() => resolve({ active: true, checkedIn: false, streakDays: 1 })) }),
        claim: async (given) => { claims.push(given.token); return { claimed: true, credit: 10, streakDays: 2 } },
        note: () => {},
        now: () => at(2),
        timezone: 'Asia/Shanghai',
        expired: ''
      })
      const first = checkins.run()
      await new Promise((resolve) => setTimeout(resolve, 0))
      // 'a' is being read; 'b' was passed over before it was turned on.
      accounts[1] = on('b')
      const second = checkins.run()
      answers.shift()!()
      await vi.waitFor(() => expect(answers).toHaveLength(1))
      answers.shift()!()
      await Promise.all([first, second])
      expect(claims).toEqual(['t-a', 't-b'])
    })

    it('ends a round whose sign-in read stalls, so the next one is still scheduled', async () => {
      vi.useFakeTimers()
      const h = harness([{ id: 'a', claims: true, auth: () => new Promise(() => {}) }])
      h.checkins.start(0)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(h.log).toEqual([])
      // Looked at again within the hour, as a signed-out account is.
      expect(vi.getTimerCount()).toBe(1)
    })
  })
})
