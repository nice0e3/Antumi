import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UsageFetchError } from '../../usage-source'
import type { CreditsAuth } from '../agent-adapter'
import { traeCheckinAuth, traeCheckinRetryAfter, traeCheckinStatus, traeClaimCheckin, traeIdeDeviceId, traeIdeStores } from './trae-checkin'

// The answers as TRAE's check-in service gives them (ug/checkin_credits), the codes as its IDE's users report them. Served by a
// local stand-in: no account, no network to TRAE.
type Reply = { status: number; body: unknown }
let server: Server | null = null
let dir: string
const seen: Array<{ url: string | undefined; headers: IncomingMessage['headers']; body: string }> = []
async function serve(replies: Record<string, Reply | Reply[]>): Promise<string> {
  seen.length = 0
  server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => { body += chunk })
    request.on('end', () => {
      seen.push({ url: request.url, headers: request.headers, body })
      const queued = replies[request.url ?? '']
      const reply = Array.isArray(queued) ? queued.shift() : queued
      response.writeHead(reply?.status ?? 404, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply?.body ?? {}))
    })
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}
beforeEach(() => { dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-trae-checkin-')) })
afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
  server = null
  rmSync(dir, { recursive: true, force: true })
})

const STATUS = '/trae/api/v2/ug/checkin_credits/status'
const CLAIM = '/trae/api/v2/ug/checkin_credits/claim'
const open = { status: 200, body: { code: 0, message: 'success', enable: true, checked_in: false, did_checked_in: false, credits: 100, extra_credits: 100 } }
const done = { status: 200, body: { code: 0, message: 'success', enable: true, checked_in: true, did_checked_in: true, credits: 100, extra_credits: 100 } }
const withDevice = (origin: string): CreditsAuth => ({ origin, token: 'jwt-1', userId: 'u-1', client: { 'x-device-id': '7311111111111111' } })
const withoutDevice = (origin: string): CreditsAuth => ({ origin, token: 'jwt-1', userId: 'u-1' })

describe('TRAE’s daily check-in', () => {
  it('reads the day with the sign-in’s own token, the China region and the device, and an empty body', async () => {
    const origin = await serve({ [STATUS]: open })
    expect(await traeCheckinStatus(withDevice(origin))).toEqual({ active: true, checkedIn: false, streakDays: null })
    expect(seen[0]).toMatchObject({ url: STATUS, body: '{}', headers: { authorization: 'Cloud-IDE-JWT jwt-1', 'x-user-region': 'CN', 'x-device-id': '7311111111111111' } })
  })

  it('says an open day cannot be claimed here without a device id, rather than offering it', async () => {
    const origin = await serve({ [STATUS]: open })
    expect(await traeCheckinStatus(withoutDevice(origin))).toEqual({ active: true, checkedIn: false, streakDays: null, blocked: 'device-missing' })
    expect(seen[0]?.headers['x-device-id']).toBeUndefined()
  })

  it('takes a day done or an activity off as itself, and an answer without the day as no answer', async () => {
    const origin = await serve({ [STATUS]: [done, { status: 200, body: { code: 0, enable: false, checked_in: false } }, { status: 200, body: { code: 0 } }] })
    expect(await traeCheckinStatus(withoutDevice(origin))).toEqual({ active: true, checkedIn: true, streakDays: null })
    expect(await traeCheckinStatus(withoutDevice(origin))).toEqual({ active: false, checkedIn: false, streakDays: null })
    expect(await traeCheckinStatus(withoutDevice(origin))).toBeNull()
  })

  it('takes the service’s refusal of a sign-in, said as HTTP 200, as the sign-in expired and not as the activity off', async () => {
    // What the service answers a missing or expired token, and a sign-in of the international site.
    const origin = await serve({ [STATUS]: [
      { status: 200, body: { code: 1001, message: 'unauthorized', enable: false, checked_in: false } },
      { status: 200, body: { code: 4014, message: 'We’re sorry, but we are not able to authenticate you.', enable: false, checked_in: false } }
    ] })
    for (const code of [1001, 4014]) {
      const error = await traeCheckinStatus(withDevice(origin)).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(UsageFetchError)
      expect(error).toMatchObject({ code: 'auth-expired', details: { serviceCode: code } })
    }
  })

  it('claims with the device id, takes the claim only once the day reads as done, and names the credits only where the claim did', async () => {
    // As the service answered a claim on 2026-12-12: a bare success, no credits named.
    const origin = await serve({ [CLAIM]: [{ status: 200, body: { code: 0, message: 'success' } }, { status: 200, body: { code: 0, message: 'success', data: { points: 100 } } }], [STATUS]: [done, done] })
    expect(await traeClaimCheckin(withDevice(origin))).toEqual({ claimed: true, credit: null, streakDays: null })
    expect(seen.map((each) => each.url)).toEqual([CLAIM, STATUS])
    expect(seen[0]).toMatchObject({ body: '{}', headers: { 'x-device-id': '7311111111111111' } })
    expect(await traeClaimCheckin(withDevice(origin))).toEqual({ claimed: true, credit: 100, streakDays: null })
  })

  it('does not take the success the service also answers for a day it did not claim as a claim', async () => {
    const origin = await serve({ [CLAIM]: { status: 200, body: { code: 0, message: 'success' } }, [STATUS]: open })
    await expect(traeClaimCheckin(withDevice(origin))).rejects.toMatchObject({ code: 'request-failed' })
  })

  it('claims nothing without a device id: no request leaves', async () => {
    const origin = await serve({ [CLAIM]: { status: 200, body: { code: 0 } } })
    expect(await traeClaimCheckin(withoutDevice(origin))).toEqual({ claimed: false, reason: 'device-missing' })
    expect(seen).toHaveLength(0)
  })

  it('tells the account’s own day already done from this computer’s used on another account', async () => {
    const origin = await serve({
      [CLAIM]: [{ status: 200, body: { code: 9004, message: 'x' } }, { status: 200, body: { code: 9095, message: 'x' } }],
      [STATUS]: [done, open]
    })
    expect(await traeClaimCheckin(withDevice(origin))).toEqual({ claimed: false, reason: 'already-claimed' })
    expect(await traeClaimCheckin(withDevice(origin))).toEqual({ claimed: false, reason: 'device-used' })
  })

  it('takes 9004 or 9095 as the device used only when the status says the day is still open, and as a failure when it says neither', async () => {
    const used = { status: 200, body: { code: 9095, message: 'x' } }
    // A status that fails (an HTTP error, an answer without the day) decides nothing: a failure to try again, not "device used".
    for (const after of [{ status: 500, body: {} }, { status: 200, body: { code: 0, enable: true } }]) {
      const origin = await serve({ [CLAIM]: used, [STATUS]: after })
      const error = await traeClaimCheckin(withDevice(origin)).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(UsageFetchError)
      expect(error).toMatchObject({ code: 'request-failed' })
      await new Promise<void>((resolve) => server!.close(() => resolve()))
    }
    // A sign-in that expired meanwhile stays that.
    const origin = await serve({ [CLAIM]: used, [STATUS]: { status: 200, body: { code: 1001, message: 'unauthorized' } } })
    await expect(traeClaimCheckin(withDevice(origin))).rejects.toMatchObject({ code: 'auth-expired', details: { serviceCode: 1001 } })
  })

  it('takes a status that never answers after 9004 as a failure, not as the device used', async () => {
    let hold = () => {}
    server = createServer((request, response) => {
      if (request.url === CLAIM) response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 9004 }))
      // Never answers, until the test is done.
      else hold = () => response.end()
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    const short = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(50))
    try {
      await expect(traeClaimCheckin(withDevice(origin))).rejects.toMatchObject({ code: 'request-failed' })
    } finally {
      short.mockRestore()
      hold()
    }
  })

  it('fails a claim the service turns away as busy, without its message, and waits an hour before the daily claim asks again', async () => {
    const origin = await serve({ [CLAIM]: { status: 200, body: { code: 9074, message: '当前参与用户太多，请稍后再试' } } })
    const error = await traeClaimCheckin(withDevice(origin)).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'request-failed', details: { serviceCode: 9074 } })
    expect(traeCheckinRetryAfter(error)).toBe(60 * 60_000)
    expect(traeCheckinRetryAfter(new UsageFetchError('request-failed', 'down'))).toBeUndefined()
  })
})

describe('what a TRAE account checks in with', () => {
  const signIn = (home: string, trae: Record<string, unknown> | null) => {
    mkdirSync(path.join(home, 'cli'), { recursive: true })
    writeFileSync(path.join(home, 'cli', 'auth.json'), JSON.stringify({ auth_mode: 'trae', trae }))
  }

  it('is the access token of its own CLI sign-in at the China site, with this computer’s IDE device id where there is one', async () => {
    const home = path.join(dir, 'account')
    signIn(home, { access_token: 'jwt-cn', user_id: 'u-7', region: 'CN', refresh_token: 'r', personal_device: { device_id: 'uuid-like' } })
    expect(await traeCheckinAuth(home, async () => '7311111111111111')).toEqual({ origin: 'https://api.trae.cn', token: 'jwt-cn', userId: 'u-7', client: { 'x-device-id': '7311111111111111' } })
    expect(await traeCheckinAuth(home, async () => null)).toEqual({ origin: 'https://api.trae.cn', token: 'jwt-cn', userId: 'u-7' })
  })

  it('marks an encrypted account unsupported even if a previous login left auth.json', async () => {
    const secrets = path.join(dir, 'cli', 'secrets')
    mkdirSync(secrets, { recursive: true })
    writeFileSync(path.join(secrets, 'traecli_auth.age'), 'fixture')
    const device = vi.fn(async () => null)
    expect(await traeCheckinAuth(dir, device)).toBe('unsupported-sign-in')
    signIn(dir, { region: 'CN', access_token: 'old' })
    expect(await traeCheckinAuth(dir, device)).toBe('unsupported-sign-in')
    expect(device).not.toHaveBeenCalled()
  })

  it('is no check-in for a sign-in at another site, and nothing for an account not signed in', async () => {
    const abroad = path.join(dir, 'abroad')
    signIn(abroad, { access_token: 'jwt-sg', region: 'SG' })
    expect(await traeCheckinAuth(abroad, async () => '7311111111111111')).toBe('unsupported')
    const out = path.join(dir, 'out')
    signIn(out, null)
    expect(await traeCheckinAuth(out, async () => '1')).toBeNull()
    expect(await traeCheckinAuth(path.join(dir, 'never'), async () => '1')).toBeNull()
  })

  it('finds the device id the China IDE registered, by its key’s name alone, and none where its store holds none', async () => {
    const [cn, solo] = traeIdeStores({}, 'darwin', dir)
    expect(cn).toBe(path.join(dir, 'Library', 'Application Support', 'Trae CN', 'User', 'globalStorage', 'storage.json'))
    expect(traeIdeStores({ APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }, 'win32', dir)[0]).toBe(path.join('C:\\Users\\me\\AppData\\Roaming', 'Trae CN', 'User', 'globalStorage', 'storage.json'))
    expect(await traeIdeDeviceId([cn!, solo!])).toBeNull()
    mkdirSync(path.dirname(solo!), { recursive: true })
    writeFileSync(solo!, JSON.stringify({ 'telemetry.devDeviceId': 'abc', 'iCubeAuthInfo://icube-dc:7322222222222222': 'secret', 'iCubeAuthInfo://icube.cloudide': 'secret' }))
    expect(await traeIdeDeviceId([cn!, solo!])).toBe('7322222222222222')
    mkdirSync(path.dirname(cn!), { recursive: true })
    writeFileSync(cn!, '{ not json')
    expect(await traeIdeDeviceId([cn!, solo!])).toBe('7322222222222222')
  })
})
