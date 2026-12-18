import { constants, generateKeyPairSync, verify } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { harmonyNotifyId, harmonyPushSender, readHarmonyPushAccount, type HarmonyNotice } from './harmony-push'

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const ACCOUNT = { project_id: '123456789012345678', key_id: 'key-1', sub_account: '1205', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }
const NOTICE: HarmonyNotice = { title: 'Fix the export', body: '在等你确认或回答', open: 'antumi://chat?c=K&id=c1', replaces: 7 }

describe('HarmonyOS push', () => {
  const dirs: string[] = []
  const accountFile = (fields: Record<string, unknown>): string => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-harmony-push-'))
    dirs.push(dir)
    const file = path.join(dir, 'harmony-push.json')
    writeFileSync(file, JSON.stringify(fields))
    return file
  }
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('reads a service account, and none that is not one', () => {
    expect(readHarmonyPushAccount(accountFile(ACCOUNT))).toMatchObject({ projectId: '123456789012345678', keyId: 'key-1', subAccount: '1205', category: 'MARKETING', testMessage: true })
    expect(readHarmonyPushAccount(accountFile({ ...ACCOUNT, category: 'WORK' }))).toMatchObject({ category: 'WORK', testMessage: false })
    expect(readHarmonyPushAccount(accountFile({ ...ACCOUNT, category: 'WORK', test_message: true }))).toMatchObject({ category: 'WORK', testMessage: true })
    expect(readHarmonyPushAccount(accountFile({ ...ACCOUNT, private_key: '' }))).toBeNull()
    expect(readHarmonyPushAccount(accountFile({ ...ACCOUNT, project_id: 'abc' }))).toBeNull()
    expect(readHarmonyPushAccount(path.join(os.tmpdir(), 'none-such.json'))).toBeNull()
  })

  it('sends a notice as Push Kit V3 takes it, signed with the account\'s key, and reuses the token for an hour', async () => {
    const account = readHarmonyPushAccount(accountFile(ACCOUNT))!
    const calls: Array<{ url: string; init: RequestInit }> = []
    let now = 1_800_000_000_000
    const send = harmonyPushSender(account, {
      now: () => now,
      fetch: async (url, init) => {
        calls.push({ url: String(url), init: init! })
        return new Response(JSON.stringify({ code: '80000000', msg: 'Success' }), { status: 200 })
      }
    })
    await expect(send('token-a', NOTICE)).resolves.toBe('sent')
    now += 30 * 60_000
    await send('token-a', { ...NOTICE, open: null })
    expect(calls.map((call) => call.url)).toEqual([
      'https://push-api.cloud.huawei.com/v3/123456789012345678/messages:send',
      'https://push-api.cloud.huawei.com/v3/123456789012345678/messages:send'
    ])
    const headers = calls[0]!.init.headers as Record<string, string>
    expect(headers['push-type']).toBe('0')
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      payload: {
        notification: {
          category: 'MARKETING', title: 'Fix the export', body: '在等你确认或回答', notifyId: 7, foregroundShow: false,
          clickAction: { actionType: 0, data: { open: 'antumi://chat?c=K&id=c1' } }
        }
      },
      target: { token: ['token-a'] },
      pushOptions: { testMessage: true, ttl: 86400 }
    })
    expect(JSON.parse(String(calls[1]!.init.body)).payload.notification.clickAction).toEqual({ actionType: 0 })
    // The app icon's number, within what Push Kit takes; none without one.
    expect(JSON.parse(String(calls[1]!.init.body)).payload.notification.badge).toBeUndefined()
    await send('token-a', { ...NOTICE, badge: 3 })
    await send('token-a', { ...NOTICE, badge: 250 })
    expect(calls.slice(2).map((call) => JSON.parse(String(call.init.body)).payload.notification.badge)).toEqual([{ setNum: 3 }, { setNum: 99 }])
    const jwt = headers.Authorization!.replace(/^Bearer /, '')
    const [head, claims, signature] = jwt.split('.')
    expect(JSON.parse(Buffer.from(head!, 'base64url').toString())).toEqual({ alg: 'PS256', typ: 'JWT', kid: 'key-1' })
    expect(JSON.parse(Buffer.from(claims!, 'base64url').toString())).toEqual({
      iss: '1205', aud: 'https://oauth-login.cloud.huawei.com/oauth2/v3/token', iat: 1_800_000_000, exp: 1_800_003_600
    })
    expect(verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, Buffer.from(signature!, 'base64url'))).toBe(true)
    // Within the hour the same token goes again.
    expect((calls[1]!.init.headers as Record<string, string>).Authorization).toBe(headers.Authorization)
  })

  it('tells a token Huawei will not take from a refusal, and signs again after a refused token', async () => {
    const account = readHarmonyPushAccount(accountFile(ACCOUNT))!
    const tokens: string[] = []
    let answer = new Response('', { status: 401 })
    let now = 1_800_000_000_000
    const send = harmonyPushSender(account, {
      now: () => now,
      fetch: async (_url, init) => {
        tokens.push((init!.headers as Record<string, string>).Authorization!)
        return answer
      }
    })
    await expect(send('t', NOTICE)).rejects.toThrow('HTTP 401')
    now += 1000
    answer = new Response(JSON.stringify({ code: '80200001', msg: 'Authentication Error' }), { status: 200 })
    await expect(send('t', NOTICE)).rejects.toThrow('code 80200001')
    expect(tokens[1]).not.toBe(tokens[0])
    answer = new Response(JSON.stringify({ code: '80300007', msg: '{"failure":1,"illegalTokens":{"tokenFormatError":["t"]}}' }), { status: 200 })
    await expect(send('t', NOTICE)).resolves.toBe('gone')
    // Refused for the account's rights: the token is not the phone's fault and stays.
    answer = new Response(JSON.stringify({ code: '80300007', msg: '{"failure":1,"illegalTokens":{"noRight":["t"]}}' }), { status: 200 })
    await expect(send('t', NOTICE)).rejects.toThrow('code 80300007')
  })

  it('keeps one notice per conversation', () => {
    const id = harmonyNotifyId('11111111-1111-4111-8111-111111111111')
    expect(id).toBe(harmonyNotifyId('11111111-1111-4111-8111-111111111111'))
    expect(id).not.toBe(harmonyNotifyId('22222222-2222-4222-8222-222222222222'))
    expect(id).toBeGreaterThanOrEqual(0)
    expect(id).toBeLessThanOrEqual(2 ** 31 - 1)
  })
})
