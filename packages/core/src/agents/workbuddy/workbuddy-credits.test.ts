import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { pickAccount, quotaVerdict, rankAgents, type AgentAccount, type AgentUsage } from '@antumi/protocol'
import { afterEach, describe, expect, it } from 'vitest'
import { UsageFetchError } from '../../usage-source'
import { checkinDue } from '../../account-checkins'
import { checkinStatus, claimCheckin, creditsReading, extraCredits, parseSummary, workbuddyOrigin, workbuddyUsage } from './workbuddy-credits'
// A China account's real answers (2026-12-17), its ids masked: the summary (CreditGroups of every kind, Packages one line per code with
// the count of its packages, no ResourceId), the paid list empty, and three of the free list's 24 packages: one in use and one used up
// of the 23 check-in rewards (007) the benefit group adds up, and the free month (008), CapacityType 4 with no SlicePeriodUsageDetails.
import REAL from './fixtures/workbuddy-credits-china.json' with { type: 'json' }

// The answers as WorkBuddy's own app parses them (billing/meter): Packages with Cycle{Total,Remain,Used}Capacity, and the
// check-in's code, credit and streak. Served here by a local stand-in: no account, no network to Tencent.
type Reply = { status: number; body: unknown }
let server: Server | null = null
const seen: Array<{ method: string | undefined; url: string | undefined; headers: IncomingMessage['headers']; body: string }> = []
// A reply, or one made from what was asked (a list's page).
async function serve(replies: Record<string, Reply | ((asked: Record<string, unknown>) => Reply)>): Promise<string> {
  seen.length = 0
  server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => { body += chunk })
    request.on('end', () => {
      seen.push({ method: request.method, url: request.url, headers: request.headers, body })
      const found = replies[request.url ?? '']
      const reply = (typeof found === 'function' ? found(JSON.parse(body || '{}')) : found) ?? { status: 404, body: { error_msg: '404 Route Not Found' } }
      response.writeHead(reply.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply.body))
    })
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}
afterEach(async () => { await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())); server = null })

const SUMMARY = { code: 0, data: { SubscriptionPackageName: 'Pro', IsPaidUser: true, Packages: [
  { PackageCode: 'TCACA_code_002_AkiJS3ZHF5', CycleTotalCapacity: 1000, CycleRemainCapacity: 640, CycleUsedCapacity: 360 },
  { PackageCode: 'TCACA_code_006_DbXS0lrypC', CycleTotalCapacity: 200, CycleRemainCapacity: 200, CycleUsedCapacity: 0 }
] } }

describe('WorkBuddy credits, read with a token the user gave', () => {
  it('names each site’s origin', () => {
    expect(workbuddyOrigin('china')).toBe('https://copilot.tencent.com')
    expect(workbuddyOrigin('international')).toBe('https://www.workbuddy.ai')
    expect(workbuddyOrigin('ioa')).toBeNull()
  })

  it('adds up the packages’ cycle capacity into one balance, and a spent account as a full window', () => {
    expect(parseSummary(SUMMARY.data)).toEqual({ plan: 'Pro', total: 1200, left: 840, used: 360, bags: 0, prepaid: 0, extra: 200,
      codes: ['TCACA_code_002_AkiJS3ZHF5', 'TCACA_code_006_DbXS0lrypC'] })
    // Negative or missing counts are no capacity; nothing there is no reading rather than a zero balance.
    expect(parseSummary({ Packages: [{ PackageCode: 'x', CycleTotalCapacity: -1, CycleRemainCapacity: -5 }] })).toBeNull()
    expect(parseSummary({})).toBeNull()
    expect(parseSummary(null)).toBeNull()
    // A capacity the service did send as zero is a balance of zero, not a field it left out.
    expect(parseSummary({ Packages: [{ PackageCode: 'x', CycleTotalCapacity: 0, CycleUsedCapacity: 0, CycleRemainCapacity: 0 }] }))
      .toEqual({ plan: null, total: 0, left: 0, used: 0, bags: 0, prepaid: 0, extra: 0, codes: ['x'] })
  })

  it('tells the plan’s own credits from the extra ones as WorkBuddy’s usage panel does', () => {
    // By the groups' kind where the summary has them.
    expect(parseSummary({ Packages: [], CreditGroups: [{ Kind: 'plan_base', CycleTotalCapacity: 300 }, { Kind: 'plan_bonus', CycleTotalCapacity: 40 }, { Kind: 'benefit', CycleTotalCapacity: '10' }] }))
      .toMatchObject({ total: 350, extra: 50 })
    // Else by the package's code, or the subscription the summary names.
    expect(parseSummary({ SubscriptionPackageCode: 'sub-1', Packages: [{ PackageCode: 'sub-1', CycleTotalCapacity: 300 }, { PackageCode: 'TCACA_code_009_0XmEQc2xOf', CycleTotalCapacity: 200 }] }))
      .toMatchObject({ total: 500, extra: 200 })
    // The free month is the plan's on the China site and an extra on the international one.
    const month = { Packages: [{ PackageCode: 'TCACA_code_008_cfWoLwvjU4', CycleTotalCapacity: 500 }] }
    expect(parseSummary(month, 'china')).toMatchObject({ extra: 0 })
    expect(parseSummary(month, 'international')).toMatchObject({ extra: 500 })
  })

  it('counts the extra credits only the packages’ lists hold, as WorkBuddy’s own panel does, so a spent plan with extra left is not out', async () => {
    // 01:30 on the 13th in Shanghai, the service's day.
    const now = Date.parse('2026-12-12T17:30:00Z')
    const plan = { code: 0, data: { SubscriptionPackageName: 'Free', SubscriptionPackageCode: 'TCACA_code_008_cfWoLwvjU4', Packages: [
      { PackageCode: 'TCACA_code_008_cfWoLwvjU4', CycleTotalCapacity: 500, CycleRemainCapacity: 0, CycleUsedCapacity: 500 }
    ] } }
    const paid = { code: 0, data: { TotalCount: 2, Accounts: [
      { ResourceId: 'r1', PackageCode: 'TCACA_code_009_0XmEQc2xOf', CycleCapacitySizePrecise: '1000', CycleCapacityRemainPrecise: '600.5', DeductionEndTime: now + 86_400_000 },
      // Ended at midnight in Shanghai: its credits are gone.
      { ResourceId: 'r2', PackageCode: 'TCACA_code_038_OhvqZtiPKr', CycleCapacitySizePrecise: 300, CycleCapacityRemainPrecise: 300, ExpiredTime: '2026-12-13 00:00:00' }
    ] } }
    const free = { code: 0, data: { TotalCount: 3, Accounts: [
      // Never more left than its size; and the same package twice, as a list read while it moved, is one.
      { ResourceId: 'r3', PackageCode: 'TCACA_code_007_nzdH5h4Nl0', CycleCapacitySizePrecise: 50, CycleCapacityRemainPrecise: 80, ExpiredTime: '2026-12-31 23:59:59' },
      { ResourceId: 'r3', PackageCode: 'TCACA_code_007_nzdH5h4Nl0', CycleCapacitySizePrecise: 50, CycleCapacityRemainPrecise: 80, ExpiredTime: '2026-12-31 23:59:59' },
      // A daily package counts its day's slice.
      { ResourceId: 'r4', PackageCode: 'TCACA_code_028_NtpWi0jzXs', CapacityType: 4, CycleCapacitySizePrecise: 9999, CycleCapacityRemainPrecise: 9999,
        SlicePeriodUsageDetails: [{ SlicePeriodCapacitySizePrecise: '20', SlicePeriodCapacityRemainPrecise: '5' }] }
    ] } }
    const origin = await serve({
      '/billing/meter/get-user-resource-summary': { status: 200, body: plan },
      '/billing/meter/get-user-resource-paid-packages': { status: 200, body: paid },
      '/billing/meter/get-user-resource-free-packages': { status: 200, body: free }
    })
    const reading = await creditsReading({ origin, token: 't', userId: 'u' }, now)
    expect(reading).toEqual({ signedIn: true, plan: 'Free', total: 1570, left: 655.5, windows: [{ kind: 'monthly', model: null, usedPercent: 58.2, windowMinutes: 43200, resetsAt: null }] })
    expect(quotaVerdict({ ...reading, status: 'ok', updatedAt: now }, now).state).not.toBe('exhausted')
    // Asked as the app asks: the kinds of extra credits each list keeps, in use or used up, the free one for the service's day.
    const asked = (url: string) => JSON.parse(seen.find((each) => each.url === url)!.body)
    expect(asked('/billing/meter/get-user-resource-paid-packages')).toEqual({ PageNumber: 1, PageSize: 200, Status: [0, 3], NeedRenewInfo: true,
      PackageCodes: ['TCACA_code_009_0XmEQc2xOf', 'TCACA_code_038_OhvqZtiPKr', 'TCACA_code_036_lupO5WgNdG'] })
    expect(asked('/billing/meter/get-user-resource-free-packages')).toEqual({ PageNumber: 1, PageSize: 200, Status: [0, 3],
      PackageCodes: ['TCACA_code_028_NtpWi0jzXs', 'TCACA_code_037_WxOD3MpI2o', 'TCACA_code_007_nzdH5h4Nl0', 'TCACA_code_029_6wCGEWquYy', 'TCACA_code_030_BjSt89qTvr'],
      SlicePeriodStartTime: '2026-12-13 00:00:00', SlicePeriodEndTime: '2026-12-13 23:59:59' })
    expect(seen.every((each) => each.headers.authorization === 'Bearer t' && each.headers['x-user-id'] === 'u')).toBe(true)
  })

  it('reads a list’s next page while the service says there are more', async () => {
    const row = (n: number) => ({ ResourceId: `r${n}`, PackageCode: 'TCACA_code_007_nzdH5h4Nl0', CycleCapacitySizePrecise: 1, CycleCapacityRemainPrecise: 1 })
    const origin = await serve({
      '/billing/meter/get-user-resource-summary': { status: 200, body: { code: 0, data: { Packages: [{ PackageCode: 'TCACA_code_002_AkiJS3ZHF5', CycleTotalCapacity: 100, CycleUsedCapacity: 100 }] } } },
      '/billing/meter/get-user-resource-paid-packages': { status: 200, body: { code: 0, data: { TotalCount: 0, Accounts: [] } } },
      '/billing/meter/get-user-resource-free-packages': (asked) => ({ status: 200, body: { code: 0, data: { TotalCount: 201,
        Accounts: asked.PageNumber === 1 ? Array.from({ length: 200 }, (_, n) => row(n)) : [row(200)] } } })
    })
    expect(await creditsReading({ origin, token: 't', userId: 'u' })).toMatchObject({ total: 301, left: 201, windows: [{ usedPercent: 33.2 }] })
    expect(seen.filter((each) => each.url === '/billing/meter/get-user-resource-free-packages').map((each) => JSON.parse(each.body).PageNumber)).toEqual([1, 2])
  })

  it('takes a list longer than the pages it reads as one it could not read, and keeps the summary’s numbers', async () => {
    const row = (n: number) => ({ ResourceId: `r${n}`, PackageCode: 'TCACA_code_007_nzdH5h4Nl0', CycleCapacitySizePrecise: 1, CycleCapacityRemainPrecise: 1 })
    const origin = await serve({
      '/billing/meter/get-user-resource-summary': { status: 200, body: { code: 0, data: { Packages: [{ PackageCode: 'TCACA_code_002_AkiJS3ZHF5', CycleTotalCapacity: 100, CycleUsedCapacity: 100 }] } } },
      '/billing/meter/get-user-resource-paid-packages': { status: 200, body: { code: 0, data: { TotalCount: 0, Accounts: [] } } },
      '/billing/meter/get-user-resource-free-packages': (asked) => ({ status: 200, body: { code: 0, data: { TotalCount: 2001,
        Accounts: Array.from({ length: 200 }, (_, n) => row((Number(asked.PageNumber) - 1) * 200 + n)) } } })
    })
    expect(await creditsReading({ origin, token: 't', userId: 'u' })).toMatchObject({ total: 100, left: 0, windows: [{ usedPercent: 100 }] })
    expect(seen.filter((each) => each.url === '/billing/meter/get-user-resource-free-packages')).toHaveLength(10)
  })

  it('keeps an account with one credit left short of 100%, and calls it spent only at none', async () => {
    const summary = (remain: number) => ({ code: 0, data: { Packages: [{ PackageCode: 'TCACA_code_002_AkiJS3ZHF5', CycleTotalCapacity: 10100, CycleRemainCapacity: remain, CycleUsedCapacity: 10100 - remain }] } })
    const lists = {
      '/billing/meter/get-user-resource-paid-packages': { status: 200, body: { code: 0, data: { TotalCount: 0, Accounts: [] } } },
      '/billing/meter/get-user-resource-free-packages': { status: 200, body: { code: 0, data: { TotalCount: 0, Accounts: [] } } }
    }
    let origin = await serve({ '/billing/meter/get-user-resource-summary': { status: 200, body: summary(1) }, ...lists })
    const one = await creditsReading({ origin, token: 't', userId: 'u' })
    expect(one).toMatchObject({ total: 10100, left: 1, windows: [{ usedPercent: 99.9 }] })
    expect(quotaVerdict({ status: 'ok', windows: one.windows, updatedAt: Date.now() }, Date.now()).state).not.toBe('exhausted')
    await server!.close()
    origin = await serve({ '/billing/meter/get-user-resource-summary': { status: 200, body: summary(0) }, ...lists })
    const none = await creditsReading({ origin, token: 't', userId: 'u' })
    expect(none).toMatchObject({ total: 10100, left: 0, windows: [{ usedPercent: 100 }] })
    expect(quotaVerdict({ status: 'ok', windows: none.windows, updatedAt: Date.now() }, Date.now()).state).toBe('exhausted')
  })

  it('leaves the summary’s numbers when the lists cannot be read, and asks no list when the summary counts every extra kind', async () => {
    const spent = { code: 0, data: { Packages: [{ PackageCode: 'TCACA_code_002_AkiJS3ZHF5', CycleTotalCapacity: 500, CycleRemainCapacity: 0, CycleUsedCapacity: 500 }] } }
    for (const failing of [{ status: 500, body: {} }, { status: 200, body: { code: 10001, msg: 'PackageCodes required' } }]) {
      const origin = await serve({
        '/billing/meter/get-user-resource-summary': { status: 200, body: spent },
        '/billing/meter/get-user-resource-paid-packages': failing,
        '/billing/meter/get-user-resource-free-packages': { status: 200, body: { code: 0, data: { TotalCount: 1, Accounts: [{ PackageCode: 'TCACA_code_007_nzdH5h4Nl0', CycleCapacitySizePrecise: 50, CycleCapacityRemainPrecise: 50 }] } } }
      })
      expect(await creditsReading({ origin, token: 't', userId: 'u' })).toMatchObject({ total: 500, left: 0, windows: [{ usedPercent: 100 }] })
      await server!.close()
    }
    const every = { code: 0, data: { Packages: [], CreditGroups: ['plan_base', 'plan_bonus', 'addon', 'benefit'].map((Kind) => ({ Kind, CycleTotalCapacity: '100', CycleUsedCapacity: '0' })) } }
    const origin = await serve({ '/billing/meter/get-user-resource-summary': { status: 200, body: every } })
    expect(await creditsReading({ origin, token: 't', userId: 'u' })).toMatchObject({ total: 400, left: 400 })
    expect(seen.map((each) => each.url)).toEqual(['/billing/meter/get-user-resource-summary'])
  })

  it('counts a prepaid remainder beside a plan as credits not used yet, never as more than all of them', async () => {
    const origin = await serve({
      '/billing/meter/get-user-resource-summary': { status: 200, body: { code: 0, data: { Packages: [
        { PackageCode: 'TCACA_code_002_AkiJS3ZHF5', CycleTotalCapacity: 100, CycleRemainCapacity: 0, CycleUsedCapacity: 100 },
        { PackageCode: 'wallet', CycleRemainCapacity: '500' }
      ] } } },
      '/billing/meter/get-user-resource-paid-packages': { status: 200, body: { code: 0, data: { TotalCount: 0, Accounts: [] } } },
      '/billing/meter/get-user-resource-free-packages': { status: 200, body: { code: 0, data: { TotalCount: 0, Accounts: [] } } }
    })
    // 100 used of 600: not the -400% the plan's total alone gave, which no client could read.
    expect(await creditsReading({ origin, token: 't', userId: 'u' })).toMatchObject({ total: 100, left: 500, windows: [{ usedPercent: 16.7 }] })
  })

  it('counts a list’s package only when it is an extra kind of the site the summary does not list', () => {
    const now = Date.parse('2026-12-12T00:00:00Z')
    const of = (code: string) => ({ PackageCode: code, CycleCapacitySizePrecise: 10, CycleCapacityRemainPrecise: 4 })
    const packages = [of('TCACA_code_009_0XmEQc2xOf'), of('TCACA_code_006_DbXS0lrypC'), of('TCACA_code_008_cfWoLwvjU4'), of('TCACA_code_002_AkiJS3ZHF5')]
    // Gifts and the free month are extra on the international site only; a plan's code never is.
    expect(extraCredits(packages, 'china', new Set(), now)).toEqual({ total: 10, left: 4 })
    expect(extraCredits(packages, 'international', new Set(), now)).toEqual({ total: 30, left: 12 })
    // One the summary lists is counted there already.
    expect(extraCredits(packages, 'international', new Set(['TCACA_code_009_0XmEQc2xOf']), now)).toEqual({ total: 20, left: 8 })
  })

  describe('on the structure a real account answers', () => {
    const now = Date.parse('2026-12-17T03:00:00Z')
    const checkin = REAL.free.data.Accounts[0]!
    const month = REAL.free.data.Accounts[2]!
    // A pack bought, in the shape of the real list's packages.
    const pack = { ...checkin, ResourceId: 'res-pack', PackageCode: 'TCACA_code_009_0XmEQc2xOf', CycleCapacitySizePrecise: '1000', CycleCapacityRemainPrecise: '400', DeductionEndTime: now + 30 * 86_400_000 }
    const paid = (accounts: unknown[]) => ({ status: 200, body: { code: 0, msg: 'OK', data: { Accounts: accounts, TotalCount: accounts.length } } })
    const lists = (paidReply: Reply) => ({
      '/billing/meter/get-user-resource-paid-packages': paidReply,
      '/billing/meter/get-user-resource-free-packages': { status: 200, body: REAL.free }
    })

    it('reads the real answers as the summary has them: its check-in rewards are counted once, not again from the free list', async () => {
      const origin = await serve({ '/billing/meter/get-user-resource-summary': { status: 200, body: REAL.summary }, ...lists({ status: 200, body: REAL.paidEmpty }) })
      expect(await creditsReading({ origin, token: 't', userId: 'u' }, now)).toEqual({ signedIn: true, plan: '体验版', total: 2885, left: 2673.22000032,
        windows: [{ kind: 'monthly', model: null, usedPercent: 7.3, windowMinutes: 43200, resetsAt: null }] })
    })

    it('adds a pack bought that the summary leaves out although it counts other extra credits', async () => {
      // The summary's benefit group counts the rewards, its addon group nothing: the pack in the paid list is not in it.
      const origin = await serve({ '/billing/meter/get-user-resource-summary': { status: 200, body: REAL.summary }, ...lists(paid([pack])) })
      expect(await creditsReading({ origin, token: 't', userId: 'u' }, now)).toMatchObject({ total: 3885, left: 3073.22000032, windows: [{ usedPercent: 20.9 }] })
    })

    it('does not let a code the summary lists without a capacity keep the list’s packages of it out', async () => {
      const summary = { code: 0, data: { ...REAL.summary.data, Packages: [...REAL.summary.data.Packages, { PackageCode: 'TCACA_code_009_0XmEQc2xOf' }] } }
      const origin = await serve({ '/billing/meter/get-user-resource-summary': { status: 200, body: summary }, ...lists(paid([pack])) })
      expect(await creditsReading({ origin, token: 't', userId: 'u' }, now)).toMatchObject({ total: 3885, left: 3073.22000032 })
    })

    it('adds a package of a kind whose group the summary’s lines add up to, when its code is not one of those lines', async () => {
      // The benefit group (2385) is the check-in rewards' line (007) and nothing more: a 029 reward in the free list is not in it.
      const reward = { ...checkin, ResourceId: 'res-reward', PackageCode: 'TCACA_code_029_6wCGEWquYy', CycleCapacitySizePrecise: '50', CycleCapacityRemainPrecise: '50' }
      const free = { ...REAL.free, data: { ...REAL.free.data, Accounts: [...REAL.free.data.Accounts, reward], TotalCount: REAL.free.data.Accounts.length + 1 } }
      const origin = await serve({ '/billing/meter/get-user-resource-summary': { status: 200, body: REAL.summary },
        '/billing/meter/get-user-resource-paid-packages': { status: 200, body: REAL.paidEmpty },
        '/billing/meter/get-user-resource-free-packages': { status: 200, body: free } })
      expect(await creditsReading({ origin, token: 't', userId: 'u' }, now)).toMatchObject({ total: 2935, left: 2723.22000032 })
    })

    it('adds nothing of a kind the summary’s groups already count, though it lists none of its packages', async () => {
      const groups = REAL.summary.data.CreditGroups.map((group) => (group.Kind === 'addon' ? { ...group, CycleTotalCapacity: '1000', CycleRemainCapacity: '400', CycleUsedCapacity: '600', TotalCount: 1 } : group))
      const origin = await serve({ '/billing/meter/get-user-resource-summary': { status: 200, body: { code: 0, data: { ...REAL.summary.data, CreditGroups: groups } } }, ...lists(paid([pack])) })
      expect(await creditsReading({ origin, token: 't', userId: 'u' }, now)).toMatchObject({ total: 3885, left: 2673.22000032 + 400 })
    })

    it('counts nothing of a package handed out by slices (CapacityType 4) that has no slice, rather than its whole cycle', () => {
      // The real free month has no SlicePeriodUsageDetails at all, asked for today or not; an empty list of slices is the same.
      expect(month.CapacityType).toBe(4)
      expect('SlicePeriodUsageDetails' in month).toBe(false)
      expect(extraCredits([month], 'international', new Set(), now)).toEqual({ total: 0, left: 0 })
      expect(extraCredits([{ ...month, SlicePeriodUsageDetails: [] }], 'international', new Set(), now)).toEqual({ total: 0, left: 0 })
      expect(extraCredits([{ ...month, SlicePeriodUsageDetails: [{ SlicePeriodCapacitySizePrecise: '20', SlicePeriodCapacityRemainPrecise: '5' }] }], 'international', new Set(), now))
        .toEqual({ total: 20, left: 5 })
    })

    it('takes a list answered without Accounts as one it could not read, and keeps the summary’s numbers', async () => {
      // An empty list is answered as {"Accounts":[],"TotalCount":0}; one with no Accounts is not that.
      expect(REAL.paidEmpty.data).toEqual({ Accounts: [], TotalCount: 0 })
      const spent = { code: 0, data: { Packages: [{ PackageCode: 'TCACA_code_002_AkiJS3ZHF5', CycleTotalCapacity: 500, CycleRemainCapacity: 0, CycleUsedCapacity: 500 }] } }
      const origin = await serve({ '/billing/meter/get-user-resource-summary': { status: 200, body: spent }, ...lists({ status: 200, body: { code: 0, msg: 'OK', data: { TotalCount: 0 } } }) })
      expect(await creditsReading({ origin, token: 't', userId: 'u' }, now)).toMatchObject({ total: 500, left: 0, windows: [{ usedPercent: 100 }] })
    })
  })

  it('reads capacities the service sends as strings, as it does ("438.88"), and refuses one that is not a number', () => {
    const strings = { SubscriptionPackageName: 'Free', Packages: [
      { PackageCode: 'a', CycleTotalCapacity: '500', CycleRemainCapacity: '438.88', CycleUsedCapacity: '61.12' },
      { PackageCode: 'b', CycleTotalCapacity: '', CycleRemainCapacity: '10.5' }
    ] }
    const read = parseSummary(strings)!
    expect(read.total).toBe(500)
    expect(read.used).toBeCloseTo(61.12)
    expect(read.left).toBeCloseTo(449.38)
    // A word where a number should be is no capacity, not a NaN that turns the balance into nothing.
    expect(parseSummary({ Packages: [{ PackageCode: 'a', CycleTotalCapacity: 'lots', CycleRemainCapacity: 'some' }] })).toBeNull()
  })

  it('never counts more left than a package’s total, whatever its remainder says', () => {
    expect(parseSummary({ Packages: [{ PackageCode: 'a', CycleTotalCapacity: '100', CycleRemainCapacity: '250', CycleUsedCapacity: '0' }] })).toMatchObject({ total: 100, left: 100 })
  })

  it('reads the credit groups when the summary has them, and does not add its packages to them again', () => {
    const grouped = { Packages: [{ PackageCode: 'a', CycleTotalCapacity: 1000, CycleUsedCapacity: 400 }], CreditGroups: [
      { Kind: 'plan_base', CycleTotalCapacity: '300', CycleUsedCapacity: '100' },
      { Kind: 'addon', CycleTotalCapacity: '50', CycleUsedCapacity: '0' }
    ] }
    expect(parseSummary(grouped)).toMatchObject({ total: 350, used: 100, left: 250 })
  })

  it('takes a remainder-only package as a balance without a usage window, and one with nothing left as spent', async () => {
    const only = { code: 0, data: { Packages: [{ PackageCode: 'wallet', CycleRemainCapacity: '120' }] } }
    expect(parseSummary(only.data)).toMatchObject({ total: 0, left: 120, bags: 1 })
    const origin = await serve({ '/billing/meter/get-user-resource-summary': { status: 200, body: only } })
    expect(await creditsReading({ origin, token: 't', userId: 'u' })).toMatchObject({ signedIn: true, left: 120, windows: [] })
    await server!.close()
    const none = await serve({ '/billing/meter/get-user-resource-summary': { status: 200, body: { code: 0, data: { Packages: [{ PackageCode: 'wallet', CycleRemainCapacity: '0' }] } } } })
    expect(await creditsReading({ origin: none, token: 't', userId: 'u' })).toMatchObject({ left: 0, windows: [{ usedPercent: 100 }] })
  })

  it('says what shape the service answered when it holds no credits to read, so a mismatch can be seen rather than guessed', async () => {
    const odd = await serve({ '/billing/meter/get-user-resource-summary': { status: 200, body: { code: 0, data: { TotalCredits: 5, Packages: [{ PackageCode: 'x', Weird: 1 }] } } } })
    const error = (await creditsReading({ origin: odd, token: 'secret-token-123', userId: 'u' }).then(() => null, (caught: unknown) => caught)) as Error
    expect(error).toBeInstanceOf(UsageFetchError)
    expect(error.message).toContain('Packages')
    expect(error.message).toContain('Weird')
    expect(error.message).not.toContain('secret-token-123')
  })

  it('takes a status that says today was claimed (1001) as done', async () => {
    const origin = await serve({ '/v2/billing/meter/checkin-activity-status': { status: 200, body: { code: 1001, msg: 'already' } } })
    // The code says the day is done; it says nothing of the streak, which stays unknown rather than 0.
    expect(await checkinStatus({ origin, token: 't', userId: 'u' })).toEqual({ active: null, checkedIn: true, streakDays: null })
  })

  it('reads the balance with the bearer token and the user id, as a monthly window of credits used', async () => {
    const origin = await serve({ '/billing/meter/get-user-resource-summary': { status: 200, body: SUMMARY } })
    const reading = await creditsReading({ origin, token: 'tok-1', userId: 'u-9' })
    // The lists, not served here, leave the summary's numbers.
    expect(reading).toEqual({ signedIn: true, plan: 'Pro', left: 840, total: 1200, windows: [{ kind: 'monthly', model: null, usedPercent: 30, windowMinutes: 43200, resetsAt: null }] })
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/billing/meter/get-user-resource-summary', body: '{}' })
    expect(seen.every((each) => each.headers.authorization === 'Bearer tok-1' && each.headers['x-user-id'] === 'u-9')).toBe(true)
  })

  it('reads an account with nothing left as used up, so core can move off it', async () => {
    const spent = { code: 0, data: { Packages: [{ PackageCode: 'p', CycleTotalCapacity: 500, CycleRemainCapacity: 0, CycleUsedCapacity: 500 }] } }
    const origin = await serve({ '/billing/meter/get-user-resource-summary': { status: 200, body: spent } })
    expect(await creditsReading({ origin, token: 't', userId: 'u' })).toMatchObject({ left: 0, windows: [{ usedPercent: 100 }] })
  })

  it('shows zero balance and ranks an account without a positive total as unknown quota', async () => {
    const empty = { code: 0, data: { Packages: [{ PackageCode: 'p', CycleTotalCapacity: 0, CycleRemainCapacity: 0, CycleUsedCapacity: 0 }] } }
    const origin = await serve({ '/billing/meter/get-user-resource-summary': { status: 200, body: empty } })
    const source = workbuddyUsage(() => ({ origin, token: 't', userId: 'u' }))
    const reading = await source('/home')
    expect(reading).toMatchObject({ signedIn: true, wallet: { balance: '0', hasCredits: false, unlimited: false }, windows: [] })
    if (!reading.signedIn) throw new Error('Expected a signed-in reading')
    const now = Date.now()
    const zero: AgentUsage = { ...reading, agent: 'workbuddy', account: 'zero', status: 'ok', updatedAt: now, error: null, resetCredits: null }
    const account = (id: string): AgentAccount => ({ id, agent: 'workbuddy', label: null, email: null, plan: null, signedIn: true, createdAt: 0 })
    const known: AgentUsage = { ...zero, account: 'known', windows: [{ kind: 'monthly', model: null, usedPercent: 80, windowMinutes: 43200, resetsAt: null }] }
    const accounts = [account('zero'), account('known')]
    expect(quotaVerdict(zero, now)).toEqual({ state: 'unknown', window: null, stale: false })
    expect(pickAccount(accounts, [zero, known], 'workbuddy', null, now)?.id).toBe('known')
    expect(pickAccount(accounts, [zero, known], 'workbuddy', 'known', now)?.id).toBe('zero')
    const exhausted: AgentUsage = { ...known, agent: 'codex', windows: known.windows.map((window) => ({ ...window, usedPercent: 100 })) }
    expect(rankAgents([exhausted, zero], ['codex', 'workbuddy'], now)).toEqual(['workbuddy', 'codex'])
  })

  it('says the token expired on a 401, and that the service did not answer on anything else, rather than a balance', async () => {
    const expired = await serve({ '/billing/meter/get-user-resource-summary': { status: 401, body: { error: 'invalid_token', data: { msg: '登录态已失效，请重新登录' } } } })
    await expect(creditsReading({ origin: expired, token: 'old', userId: 'u' })).rejects.toMatchObject({ code: 'auth-expired' })
    await server!.close()
    const down = await serve({ '/billing/meter/get-user-resource-summary': { status: 500, body: {} } })
    await expect(creditsReading({ origin: down, token: 't', userId: 'u' })).rejects.toBeInstanceOf(UsageFetchError)
    await server!.close()
    // A body it cannot read is an error too, not a balance of zero.
    const odd = await serve({ '/billing/meter/get-user-resource-summary': { status: 200, body: { code: 0, data: { unexpected: true } } } })
    await expect(creditsReading({ origin: odd, token: 't', userId: 'u' })).rejects.toMatchObject({ code: 'request-failed' })
  })

  it('reads whether today is checked in, and claims it once', async () => {
    const origin = await serve({
      '/v2/billing/meter/checkin-activity-status': { status: 200, body: { code: 0, data: { active: true, today_checked_in: false, streak_days: 3, daily_credit: 10 } } },
      '/v2/billing/meter/daily-checkin': { status: 200, body: { code: 0, data: { credit: 10, streak_days: 4, is_streak_day: false } } }
    })
    const auth = { origin, token: 'tok', userId: 'u' }
    expect(await checkinStatus(auth)).toEqual({ active: true, checkedIn: false, streakDays: 3 })
    expect(checkinDue({ active: true, checkedIn: false, streakDays: 3 })).toBe(true)
    expect(checkinDue({ active: true, checkedIn: true, streakDays: 3 })).toBe(false)
    expect(checkinDue({ active: false, checkedIn: false, streakDays: 0 })).toBe(false)
    expect(checkinDue(null)).toBe(false)
    expect(await claimCheckin(auth)).toEqual({ claimed: true, credit: 10, streakDays: 4 })
    expect(seen.map((each) => `${each.method} ${each.url}`)).toEqual(['POST /v2/billing/meter/checkin-activity-status', 'POST /v2/billing/meter/daily-checkin'])
  })

  it('does not read a status answer that leaves out today as “not checked in”', async () => {
    const origin = await serve({ '/v2/billing/meter/checkin-activity-status': { status: 200, body: { code: 0, data: { active: true, streak_days: 3 } } } })
    expect(await checkinStatus({ origin, token: 't', userId: 'u' })).toBeNull()
    await server!.close()
    const claims = await serve({ '/v2/billing/meter/daily-checkin': { status: 200, body: { code: 0, data: {} } } })
    expect(await claimCheckin({ origin: claims, token: 't', userId: 'u' })).toEqual({ claimed: true, credit: null, streakDays: null })
  })

  it('takes the codes for already claimed, not eligible and ended as no claim, and any other code as an error', async () => {
    for (const [code, reason] of [[1001, 'already-claimed'], [1002, 'not-eligible'], [1003, 'event-ended']] as const) {
      const origin = await serve({ '/v2/billing/meter/daily-checkin': { status: 200, body: { code, msg: 'x' } } })
      expect(await claimCheckin({ origin, token: 't', userId: 'u' }), String(code)).toEqual({ claimed: false, reason })
      await server!.close()
    }
    const odd = await serve({ '/v2/billing/meter/daily-checkin': { status: 200, body: { code: 5000, msg: 'secret-token', data: { userId: 'private-id' } } } })
    const error = await claimCheckin({ origin: odd, token: 'secret-token', userId: 'private-id' }).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'request-failed', details: { serviceCode: 5000 } })
    expect(String(error)).not.toMatch(/secret-token|private-id/)
  })

  it('keeps a check-in HTTP status without reading the error body', async () => {
    const origin = await serve({ '/v2/billing/meter/checkin-activity-status': { status: 401, body: { msg: 'secret-token' } } })
    const error = await checkinStatus({ origin, token: 'secret-token', userId: 'u' }).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'auth-expired', details: { httpStatus: 401 } })
    expect(String(error)).not.toContain('secret-token')
  })
  it('is the agent’s usage source: an account’s own balance, nothing for one with no token, and not the user’s own', async () => {
    const origin = await serve({ '/billing/meter/get-user-resource-summary': { status: 200, body: SUMMARY } })
    const auths: Record<string, { origin: string; token: string; userId: string } | null> = { '/homes/a': { origin, token: 't-a', userId: 'u-a' }, '/homes/b': null }
    const source = workbuddyUsage((home) => (home === undefined ? 'own' : auths[home] ?? null))
    // With a token: the balance as both a wallet and a window.
    expect(await source('/homes/a')).toMatchObject({ signedIn: true, plan: 'Pro', windows: [{ kind: 'monthly', usedPercent: 30 }], wallet: { balance: '840', hasCredits: true, unlimited: false } })
    expect(seen.map((each) => each.url).sort()).toEqual(['/billing/meter/get-user-resource-free-packages', '/billing/meter/get-user-resource-paid-packages', '/billing/meter/get-user-resource-summary'])
    // A key account with no token has no reading to make: signed in, nothing to show, and no request.
    seen.length = 0
    expect(await source('/homes/b')).toEqual({ signedIn: true, windows: [], plan: null })
    expect(seen).toHaveLength(0)
    // The user's own account holds no key at all: not signed in.
    expect(await source(undefined)).toEqual({ signedIn: false })
  })
})
