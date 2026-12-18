import { readFileSync } from 'node:fs'
import { constants, createPrivateKey, sign, type KeyObject } from 'node:crypto'

// Pushes to HarmonyOS phones through Huawei's Push Kit (docs/MOBILE.md, 鸿蒙推送). A HarmonyOS app
// cannot take UnifiedPush: the system shows only what Huawei's servers deliver. Core signs in as
// the user's own service account, a JSON file from their AppGallery Connect project kept in
// <home>/mobile/harmony-push.json, never in settings or the app.

const AUDIENCE = 'https://oauth-login.cloud.huawei.com/oauth2/v3/token'
const SEND_URL = 'https://push-api.cloud.huawei.com/v3'
// A signed token lasts an hour; one is made again a minute before.
const TOKEN_MS = 60 * 60_000
const RENEW_MS = 60_000

export type HarmonyPushAccount = {
  projectId: string
  keyId: string
  subAccount: string
  key: KeyObject
  // WORK once Huawei granted the app that notice class (it rings and shows a banner); MARKETING,
  // all an app may send before, is shown silently among the less important notices.
  category: 'WORK' | 'MARKETING'
  // Test messages skip the cap of two to five MARKETING notices a day on each phone, within a
  // thousand a day for the whole project; by default sent while the category is MARKETING.
  testMessage: boolean
}

// The service account file, or null when there is none or it cannot be used.
export function readHarmonyPushAccount(file: string): HarmonyPushAccount | null {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object') return null
  const fields = raw as Record<string, unknown>
  const { project_id: projectId, key_id: keyId, sub_account: subAccount, private_key: privateKey } = fields
  if (typeof projectId !== 'string' || !/^\d+$/.test(projectId)) return null
  if (typeof keyId !== 'string' || !keyId || typeof subAccount !== 'string' || !subAccount || typeof privateKey !== 'string') return null
  try {
    const key = createPrivateKey(privateKey)
    if (key.asymmetricKeyType !== 'rsa') return null
    const category = fields.category === 'WORK' ? 'WORK' : 'MARKETING'
    return { projectId, keyId, subAccount, key, category, testMessage: typeof fields.test_message === 'boolean' ? fields.test_message : category === 'MARKETING' }
  } catch {
    return null
  }
}

// title and body are shown as they are; open is the chat link handed to the app when tapped; a
// newer notice with the same replaces the older one on the phone. badge: what the app's icon
// counts once it arrives, the conversations waiting on the user; Push Kit takes 0 to 99.
export type HarmonyNotice = { title: string; body: string; open: string | null; replaces: number; badge?: number }

// 'gone': Huawei will never deliver to this token again (the app was removed or got a new one).
export type HarmonyPushSender = (token: string, notice: HarmonyNotice) => Promise<'sent' | 'gone'>

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')

export function harmonyPushSender(account: HarmonyPushAccount, options: { now?: () => number; fetch?: typeof fetch } = {}): HarmonyPushSender {
  const now = options.now ?? Date.now
  const send = options.fetch ?? fetch
  let token: { value: string; until: number } | null = null
  const bearer = (): string => {
    const at = now()
    if (token && at < token.until - RENEW_MS) return token.value
    const iat = Math.floor(at / 1000)
    const input = `${encode({ alg: 'PS256', typ: 'JWT', kid: account.keyId })}.${encode({ iss: account.subAccount, aud: AUDIENCE, iat, exp: iat + TOKEN_MS / 1000 })}`
    const signature = sign('sha256', Buffer.from(input), { key: account.key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }).toString('base64url')
    token = { value: `${input}.${signature}`, until: at + TOKEN_MS }
    return token.value
  }
  return async (phone, notice) => {
    const signed = bearer()
    const response = await send(`${SEND_URL}/${account.projectId}/messages:send`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${signed}`, 'Content-Type': 'application/json', 'push-type': '0' },
      body: JSON.stringify({
        payload: {
          notification: {
            category: account.category,
            title: notice.title,
            body: notice.body,
            notifyId: notice.replaces,
            // The app shows the computer's conversations live while in front.
            foregroundShow: false,
            clickAction: notice.open ? { actionType: 0, data: { open: notice.open } } : { actionType: 0 },
            ...(notice.badge !== undefined ? { badge: { setNum: Math.max(0, Math.min(99, Math.floor(notice.badge))) } } : {})
          }
        },
        target: { token: [phone] },
        pushOptions: { testMessage: account.testMessage, ttl: 86_400 }
      })
    })
    // A refused token is made again for the next push; this one is not sent twice.
    if (response.status === 401 && token?.value === signed) token = null
    const result = await response.json().catch(() => null) as { code?: unknown; msg?: unknown } | null
    const code = String(result?.code ?? '')
    if (response.ok && code === '80000000') return 'sent'
    // 80300007: every token refused. Only a malformed one, or one from another platform, is gone
    // for good; one refused for the account's rights is not the phone's fault.
    if (response.ok && code === '80300007' && /tokenFormatError|tokenPlatformNotSupport/.test(String(result?.msg ?? ''))) return 'gone'
    // The answer is not logged: it may echo the phone's token.
    throw new Error(`Huawei push refused (HTTP ${response.status}, code ${code})`)
  }
}

// A notice's replace key, from the conversation: one notice per conversation, as the Android app
// keeps. Push Kit takes 0 to 2^31 - 1.
export function harmonyNotifyId(conversationId: string): number {
  let hash = 0
  for (let index = 0; index < conversationId.length; index += 1) hash = (Math.imul(hash, 31) + conversationId.charCodeAt(index)) | 0
  return hash & 0x7fffffff
}
