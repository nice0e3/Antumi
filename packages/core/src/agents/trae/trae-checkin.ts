import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { fetchUsageJson, parseJson, UsageFetchError } from '../../usage-source'
import type { CheckinClaim, CheckinReading, CreditsAuth } from '../agent-adapter'
import { traeDefaultHome, traeSiteOf, traeStorageArgs } from './trae-account'

// TRAE's daily check-in, on its China site only: the calls its IDE makes (ug/checkin_credits), made with the access token of the
// account's own TRAE CLI sign-in, read from its cli/auth.json and never written or renewed (the CLI renews it as it runs). It is
// not an interface TRAE offers other programs. A claim is checked against the device it comes from: only the id the IDE's own
// telemetry registered passes (a made-up one, or the CLI's own, is refused with 9074), so Antumi claims with the China IDE's id
// on this computer and claims nothing where there is none. The IDE registers it the first time it opens, signed in or not.

const ORIGIN = 'https://api.trae.cn'
const STATUS = '/trae/api/v2/ug/checkin_credits/status'
const CLAIM = '/trae/api/v2/ug/checkin_credits/claim'
const DEVICE_HEADER = 'x-device-id'
// The service refuses a sign-in it does not take with HTTP 200 and a code: 1001 an expired or missing token, 4014 one of
// another site's.
const SIGNED_OUT = new Set([1001, 4014])
// The device already claimed today: the account's own day, or another account's on this computer.
const DEVICE_DONE = new Set([9004, 9095])
// "当前参与用户太多，请稍后再试": how the service turns a claim away, a device it does not accept included. Asking again soon
// keeps it turned away longer.
const BUSY = 9074
const BUSY_RETRY_MS = 60 * 60_000

const Envelope = z.looseObject({ code: z.number().optional(), message: z.string().optional() })
const Status = z.looseObject({ enable: z.boolean().optional(), checked_in: z.boolean().optional() })
const Claimed = z.looseObject({ data: z.looseObject({ points: z.number().optional() }).nullish() })

const headers = (auth: CreditsAuth): Record<string, string> => ({
  ...auth.client, Authorization: `Cloud-IDE-JWT ${auth.token}`, 'X-User-Region': 'CN', 'Content-Type': 'application/json', Accept: 'application/json'
})
const deviceOf = (auth: CreditsAuth): string | undefined => auth.client?.[DEVICE_HEADER]

function checkinError(code: number): UsageFetchError {
  // The service's own message is left out: it can name the account.
  const message = code === BUSY ? 'TRAE 暂时不让签到（当前参与用户太多），过一会儿再试' : `TRAE 签到接口错误码 ${code}`
  return new UsageFetchError('request-failed', message, Number.isSafeInteger(code) ? { serviceCode: code } : undefined)
}

async function post(auth: CreditsAuth, route: string): Promise<z.infer<typeof Envelope>> {
  const answer = Envelope.safeParse(await fetchUsageJson(`${auth.origin}${route}`, headers(auth), '{}', undefined, 'trae'))
  if (!answer.success) throw new UsageFetchError('request-failed', 'TRAE 的签到回答无法识别')
  const { code } = answer.data
  if (code !== undefined && SIGNED_OUT.has(code)) throw new UsageFetchError('auth-expired', `TRAE 不接受这个账号的登录（错误码 ${code}）`, { serviceCode: code })
  return answer.data
}

// A day open and unclaimed is one this computer cannot claim when it holds no device id the service accepts.
export async function traeCheckinStatus(auth: CreditsAuth): Promise<CheckinReading | null> {
  const answer = await post(auth, STATUS)
  if (answer.code !== undefined && answer.code !== 0) throw checkinError(answer.code)
  const status = Status.safeParse(answer).data
  if (status?.checked_in === undefined) return null
  const active = status.enable ?? null
  const blocked = active === true && !status.checked_in && !deviceOf(auth)
  return { active, checkedIn: status.checked_in, streakDays: null, ...(blocked ? { blocked: 'device-missing' as const } : {}) }
}

export async function traeClaimCheckin(auth: CreditsAuth): Promise<CheckinClaim> {
  if (!deviceOf(auth)) return { claimed: false, reason: 'device-missing' }
  const answer = await post(auth, CLAIM)
  if (answer.code === 0) {
    // The service answers 0 to a claim of a day already done as well: only the day read as done after it says the claim took.
    const after = await traeCheckinStatus(auth)
    if (after?.checkedIn !== true) throw new UsageFetchError('request-failed', 'TRAE 回答签到成功，但再查一次今天仍是没签')
    const points = Claimed.safeParse(answer).data?.data?.points
    return { claimed: true, credit: points ?? null, streakDays: null }
  }
  if (answer.code === undefined) throw new UsageFetchError('request-failed', 'TRAE 的签到回答无法识别')
  if (DEVICE_DONE.has(answer.code)) {
    // Which day it was: the account's own reads as checked in, another account's as not. Only a status that says either decides;
    // one that fails (a timeout, an HTTP error, a missing field) is a failure to try again, and an expired sign-in stays that.
    const status = await traeCheckinStatus(auth)
    if (status?.checkedIn === true) return { claimed: false, reason: 'already-claimed' }
    if (status?.checkedIn === false) return { claimed: false, reason: 'device-used' }
    throw new UsageFetchError('request-failed', 'TRAE 说这台设备今天已经签过，但再查一次读不到今天的状态', { serviceCode: answer.code })
  }
  throw checkinError(answer.code)
}

export function traeCheckinRetryAfter(error: unknown): number | undefined {
  return error instanceof UsageFetchError && error.details?.serviceCode === BUSY ? BUSY_RETRY_MS : undefined
}

// The China IDE's settings store on each platform (both of its editions), where it keeps the device id its telemetry registered
// as the name of a key: iCubeAuthInfo://icube-dc:<digits>. Only the name is read; the store is never written.
const IDE_APPS = ['Trae CN', 'TRAE SOLO CN']
const DEVICE_KEY = /^iCubeAuthInfo:\/\/icube-dc:(\d{8,20})$/

export function traeIdeStores(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = os.homedir()): string[] {
  const base = platform === 'darwin'
    ? path.join(home, 'Library', 'Application Support')
    : platform === 'win32' ? env.APPDATA || path.join(home, 'AppData', 'Roaming') : env.XDG_CONFIG_HOME || path.join(home, '.config')
  return IDE_APPS.map((app) => path.join(base, app, 'User', 'globalStorage', 'storage.json'))
}

export async function traeIdeDeviceId(stores: readonly string[] = traeIdeStores()): Promise<string | null> {
  for (const store of stores) {
    const parsed = parseJson(await readFile(store, 'utf8').catch(() => null))
    if (typeof parsed !== 'object' || parsed === null) continue
    for (const name of Object.keys(parsed)) {
      const id = DEVICE_KEY.exec(name)?.[1]
      if (id) return id
    }
  }
  return null
}

const Auth = z.looseObject({
  trae: z.looseObject({ access_token: z.unknown().optional(), user_id: z.unknown().optional(), region: z.unknown().optional() }).nullish()
})

// What reads and claims the check-in of the account signed in in `home` (the user's own where undefined): null where it is not
// signed in, 'unsupported' at a site outside China, 'unsupported-sign-in' for an encrypted sign-in.
export async function traeCheckinAuth(home: string | undefined, device: () => Promise<string | null> = traeIdeDeviceId): Promise<CreditsAuth | 'unsupported' | 'unsupported-sign-in' | null> {
  if ((await traeStorageArgs(home)).length) return 'unsupported-sign-in'
  const parsed = Auth.safeParse(parseJson(await readFile(path.join(home ?? traeDefaultHome(), 'cli', 'auth.json'), 'utf8').catch(() => null)))
  const user = parsed.success ? parsed.data.trae : null
  const token = typeof user?.access_token === 'string' ? user.access_token.trim() : ''
  if (!user || !token) return null
  if (traeSiteOf(user.region) !== 'cn') return 'unsupported'
  const id = await device()
  return { origin: ORIGIN, token, userId: typeof user.user_id === 'string' ? user.user_id : '', ...(id ? { client: { [DEVICE_HEADER]: id } } : {}) }
}
