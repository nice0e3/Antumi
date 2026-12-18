import { describe, expect, it } from 'vitest'
import type { AccountCheckin } from '@antumi/protocol'
import { canClaimCheckin, canRetryCheckin, checkinOutcomeText, checkinStatusText, todayIn } from './account-checkin'

const now = Date.parse('2026-12-08T16:30:00Z')
const status = (overrides: Partial<AccountCheckin>): AccountCheckin => ({
  state: 'available', day: '2026-12-09', timezone: 'Asia/Shanghai', streakDays: null, error: null, checkedAt: now, ...overrides
})

describe('the account page’s check-in words', () => {
  it('names the service’s own day', () => {
    expect(todayIn('Asia/Shanghai', now)).toBe('2026-12-09')
    expect(todayIn('UTC', now)).toBe('2026-12-08')
  })
  it('says done, open, ineligible, ended, unsupported, missing and failed as themselves', () => {
    expect(checkinStatusText(status({ state: 'checked-in', streakDays: 4 }), now)).toBe('今日已签到 · 连续 4 天')
    expect(checkinStatusText(status({ state: 'checked-in' }), now)).toBe('今日已签到')
    expect(checkinStatusText(status({ state: 'available' }), now)).toBe('今日未签到')
    expect(checkinStatusText(status({ state: 'not-eligible' }), now)).toBe('这个账号不在签到活动范围内')
    expect(checkinStatusText(status({ state: 'ended' }), now)).toBe('签到活动未进行或已结束')
    expect(checkinStatusText(status({ state: 'unsupported', day: null }), now)).toBe('这个版本没有每日签到')
    expect(checkinStatusText(status({ state: 'unsupported', day: null, unsupported: 'sign-in' }), now, 'trae')).toBe('加密登录的账号暂不支持每日签到')
    expect(checkinStatusText(status({ state: 'missing', day: null }), now)).toBe('填写令牌后可以查询签到')
    expect(checkinStatusText(status({ state: 'error', day: null, error: 'auth-expired' }), now)).toBe('登录已过期，请重新登录或填写令牌后再查')
    expect(checkinStatusText(status({ state: 'error', day: null, error: 'request-failed' }), now)).toBe('签到状态查询失败，可重试')
  })
  it('never shows yesterday’s answer as today’s', () => {
    expect(checkinStatusText(status({ state: 'checked-in', day: '2026-12-08' }), now)).toBe('正在查询签到状态…')
    expect(canClaimCheckin(status({ state: 'available', day: '2026-12-08' }), now)).toBe(false)
  })
  it('says an open day this computer cannot claim, and why, as the agent says it, and offers no claim for it', () => {
    const missing = status({ state: 'available', blocked: 'device-missing' })
    expect(checkinStatusText(missing, now, 'trae')).toBe('今日未签到 · 要先在这台电脑上安装并打开一次 TRAE 国内版 IDE 才能签到')
    expect(checkinStatusText(missing, now)).toBe('今日未签到 · 这台电脑签不了')
    expect(checkinStatusText(status({ state: 'available', blocked: 'device-used' }), now, 'trae')).toBe('今日未签到 · 这台电脑今天已经给别的账号签过到了')
    expect(canClaimCheckin(missing, now)).toBe(false)
    expect(checkinOutcomeText({ outcome: 'device-used', credit: null, status: status({ blocked: 'device-used' }) }, 'trae')).toBe('这台电脑今天已经给别的账号签过到了')
    expect(checkinOutcomeText({ outcome: 'device-missing', credit: null, status: missing }, 'trae')).toBe('要先在这台电脑上安装并打开一次 TRAE 国内版 IDE 才能签到')
  })
  it('asks an account that checks in with its own sign-in to sign in, never for a token', () => {
    expect(checkinStatusText(status({ state: 'missing', day: null }), now, 'trae')).toBe('登录后可以查询签到')
    const refused = status({ state: 'error', day: null, error: 'auth-expired', serviceCode: 1001 })
    expect(checkinStatusText(refused, now, 'trae')).toBe('登录已过期，请重新登录这个账号后再查（服务错误码 1001）')
    expect(checkinOutcomeText({ outcome: 'failed', credit: null, status: refused }, 'trae')).toBe('签到失败：登录已过期，请重新登录这个账号（服务错误码 1001）')
    expect(checkinStatusText(status({ state: 'missing', day: null }), now, 'workbuddy')).toBe('填写令牌后可以查询签到')
  })
  it('offers a claim only on an open day, and a retry only after a failed read', () => {
    expect(canClaimCheckin(status({ state: 'available' }), now)).toBe(true)
    expect(canClaimCheckin(status({ state: 'checked-in' }), now)).toBe(false)
    expect(canRetryCheckin(status({ state: 'error', day: null, error: 'request-failed' }), now)).toBe(true)
    expect(canRetryCheckin(null, now)).toBe(true)
    expect(canRetryCheckin(undefined, now)).toBe(false)
    expect(canRetryCheckin(status({ state: 'available' }), now)).toBe(false)
  })
  it('tells what a claim did, naming the credit only where the service did', () => {
    expect(checkinOutcomeText({ outcome: 'claimed', credit: 100, status: status({ state: 'checked-in' }) })).toBe('签到成功，得 100 积分')
    expect(checkinOutcomeText({ outcome: 'claimed', credit: null, status: status({ state: 'checked-in' }) })).toBe('签到成功')
    expect(checkinOutcomeText({ outcome: 'already-claimed', credit: null, status: status({ state: 'checked-in' }) })).toBe('今天已经签到过了')
    expect(checkinOutcomeText({ outcome: 'event-ended', credit: null, status: status({ state: 'ended' }) })).toBe('签到活动未进行或已结束')
    expect(checkinOutcomeText({ outcome: 'not-eligible', credit: null, status: status({ state: 'not-eligible' }) })).toBe('这个账号不在签到活动范围内')
  })
  it('distinguishes claim failures and status failures and shows their safe codes', () => {
    const refused = status({ state: 'error', day: null, error: 'auth-expired', httpStatus: 401 })
    expect(checkinStatusText(refused, now)).toBe('登录已过期，请重新登录或填写令牌后再查（HTTP 401）')
    expect(checkinOutcomeText({ outcome: 'failed', credit: null, status: refused })).toBe('签到失败：登录已过期，请重新登录或填写令牌（HTTP 401）')
    const failed = status({ state: 'error', day: null, error: 'request-failed', serviceCode: 5000 })
    expect(checkinStatusText(failed, now)).toBe('签到状态查询失败，可重试（服务错误码 5000）')
    expect(checkinOutcomeText({ outcome: 'failed', credit: null, status: failed })).toBe('签到失败，可重试（服务错误码 5000）')
    expect(checkinOutcomeText(null)).toBe('签到失败，可重试')
  })
})
