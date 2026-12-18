import { existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TRAE_SITES, hasTraeCredentials, traeAccounts, traeSiteEnv } from './trae-account'
import { traeInstallation } from './trae-cli'
import { traeUsageLimit } from './trae-dialect'

describe('TRAE accounts', () => {
  let root: string
  let own: string
  let home: string
  const saved = process.env.TRAE_HOME
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-trae-account-'))
    own = path.join(root, 'own')
    home = path.join(root, 'accounts', 'second')
    mkdirSync(path.join(own, 'cli', 'sessions'), { recursive: true })
    mkdirSync(path.join(own, 'skills'), { recursive: true })
    for (const name of ['traecli.toml']) writeFileSync(path.join(own, name), '')
    for (const name of ['auth.json', 'auth.json.lock', 'installation_id', 'state_5.sqlite', 'state_5.sqlite-wal', 'models_cache.json']) writeFileSync(path.join(own, 'cli', name), '')
    process.env.TRAE_HOME = own
  })
  afterEach(() => {
    if (saved === undefined) delete process.env.TRAE_HOME
    else process.env.TRAE_HOME = saved
    rmSync(root, { recursive: true, force: true })
  })

  it('points the process at the account’s folder through TRAE_HOME', () => {
    expect(traeAccounts.env('/x/second')).toEqual({ TRAE_HOME: '/x/second' })
  })

  it('signs in as a personal account, not at the enterprise SSO page a bare `traecli login` opens', () => {
    // The switch is on the command line, so nothing is written to the account's traecli.toml.
    expect(traeAccounts.login).toEqual(['--enable', 'personal_user_login', 'login', '--personal'])
    expect(traeAccounts.login).not.toContain('--enterprise')
    expect(traeAccounts.logout).toEqual(['logout'])
  })

  it('signs in at trae.cn by default and at trae.ai for the international site', () => {
    // A saved site owns both variables: it clears whatever Antumi's process had, so the China site
    // falls back to the CLI's own default and the international one sets its own.
    expect(traeAccounts.site?.('cn')).toEqual({ env: {}, unsetEnv: ['TRAECLI_LOGIN_URL', 'TRAECLI_ACCOUNT_API_HOST'] })
    // Both, or the page signs in at trae.ai and the code is taken to the China API, which refuses it.
    expect(traeAccounts.site?.('intl')).toEqual({
      env: { TRAECLI_LOGIN_URL: 'https://www.trae.ai', TRAECLI_ACCOUNT_API_HOST: 'https://api-sg-central.trae.ai' },
      unsetEnv: ['TRAECLI_LOGIN_URL', 'TRAECLI_ACCOUNT_API_HOST']
    })
    // An id the descriptor does not name adds nothing: core refuses it before it gets here.
    expect(traeAccounts.site?.('mars')).toEqual({ env: {}, unsetEnv: ['TRAECLI_LOGIN_URL', 'TRAECLI_ACCOUNT_API_HOST'] })
    // The user's own folder has no saved site: it keeps the environment it was started with.
    expect(traeSiteEnv(null)).toEqual({ env: {}, unsetEnv: [] })
    expect(Object.keys(TRAE_SITES)).toEqual(['cn', 'intl'])
  })

  it('shares the user’s config, skills and history, but never the sign-in, its lock or a database’s journal', async () => {
    await traeAccounts.prepare(home)
    const linked = (...parts: string[]) => lstatSync(path.join(home, ...parts)).isSymbolicLink()
    expect(linked('traecli.toml')).toBe(true)
    expect(linked('skills')).toBe(true)
    expect(linked('cli', 'models_cache.json')).toBe(true)
    expect(linked('cli', 'state_5.sqlite')).toBe(true)
    expect(readlinkSync(path.join(home, 'cli', 'state_5.sqlite'))).toBe(path.join(own, 'cli', 'state_5.sqlite'))
    for (const name of ['auth.json', 'auth.json.lock', 'installation_id', 'state_5.sqlite-wal']) expect(existsSync(path.join(home, 'cli', name))).toBe(false)
  })

  it('detaches an old shared secrets directory and preserves both private stores', async () => {
    const local = path.join(own, 'cli', 'secrets')
    const scoped = path.join(home, 'cli', 'secrets')
    mkdirSync(local)
    writeFileSync(path.join(local, 'traecli_auth.age'), 'fixture')
    mkdirSync(path.dirname(scoped), { recursive: true })
    symlinkSync(local, scoped, 'junction')
    expect(await traeAccounts.authCommand?.('logout', home)).toEqual({ command: 'traecli', args: ['logout'] })
    expect(existsSync(scoped)).toBe(false)
    expect(existsSync(path.join(local, 'traecli_auth.age'))).toBe(true)
    mkdirSync(scoped)
    await traeAccounts.prepare(home)
    expect(lstatSync(scoped).isSymbolicLink()).toBe(false)
  })

  it('is signed in only where auth.json holds a sign-in with a refresh token', async () => {
    const dir = path.join(root, 'check')
    mkdirSync(path.join(dir, 'cli'), { recursive: true })
    expect(await hasTraeCredentials(dir)).toBe(false)
    writeFileSync(path.join(dir, 'cli', 'auth.json'), JSON.stringify({ trae: null }))
    expect(await hasTraeCredentials(dir)).toBe(false)
    writeFileSync(path.join(dir, 'cli', 'auth.json'), JSON.stringify({ trae: { refresh_token: '' } }))
    expect(await hasTraeCredentials(dir)).toBe(false)
    writeFileSync(path.join(dir, 'cli', 'auth.json'), JSON.stringify({ trae: { refresh_token: 'r', user_name: 'me' } }))
    expect(await hasTraeCredentials(dir)).toBe(true)
  })

  it('uses the CLI identity in an encrypted slot and keeps the slot if the store is unreadable', async () => {
    const secrets = path.join(home, 'cli', 'secrets')
    mkdirSync(secrets, { recursive: true })
    writeFileSync(path.join(secrets, 'traecli_auth.age'), 'fixture')
    const usage = await import('./trae-usage')
    const read = vi.spyOn(usage, 'readTraeAccount')
    try {
      read.mockResolvedValueOnce({ type: 'trae', userId: 'second-user' })
      expect(await traeAccounts.checkIdentity?.(home)).toEqual({ signedIn: true, identity: 'second-user', email: null })
      expect(read).toHaveBeenCalledWith(home)
      read.mockRejectedValueOnce(new Error('unreadable'))
      expect((await traeAccounts.checkIdentity?.(home))?.signedIn).toBeNull()
      read.mockResolvedValueOnce(null)
      expect((await traeAccounts.checkIdentity?.(home))?.signedIn).toBe(false)
    } finally { read.mockRestore() }
  })

  it('reads the display name and stable identity from the verified sign-in', async () => {
    const auth = path.join(own, 'cli', 'auth.json')
    writeFileSync(auth, JSON.stringify({ trae: { user_name: ' me@work.com ', user_id: ' stable-id ', refresh_token: 'fixture-token' } }))
    expect(await traeAccounts.checkIdentity?.(own)).toEqual({ email: 'me@work.com', identity: 'stable-id', signedIn: true, site: null })
    // The site, by the region it names: China's, or else the international one.
    for (const [region, site] of [['CN', 'cn'], ['cn', 'cn'], ['SG', 'intl'], ['US', 'intl']] as const) {
      writeFileSync(auth, JSON.stringify({ trae: { user_name: 'me', refresh_token: 'fixture-token', region } }))
      expect(await traeAccounts.checkIdentity?.(own)).toMatchObject({ signedIn: true, site })
    }
    writeFileSync(auth, JSON.stringify({ trae: { user_name: 'old name', user_id: 'stable-id' } }))
    expect(await traeAccounts.checkIdentity?.(own)).toEqual({ email: null, identity: null, signedIn: false })
  })
})

describe('traeUsageLimit', () => {
  it('knows the words 0.218.0 stops a turn with when the account’s allowance is spent', () => {
    expect(traeUsageLimit('You have exceeded your usage quota for this period. Learn more about usage limits')).toEqual({ resetsAt: null })
    expect(traeUsageLimit('model quota exceeded')).toEqual({ resetsAt: null })
    expect(traeUsageLimit('Quota exceeded')).toEqual({ resetsAt: null })
  })
  it('leaves a rate limit and an administrator’s billing switch as ordinary failures', () => {
    expect(traeUsageLimit('Too many requests were sent in a short period. Please retry later.')).toBeNull()
    expect(traeUsageLimit('Pay-as-you-go billing is not enabled for your organization. Contact your administrator to enable it, then try again.')).toBeNull()
    expect(traeUsageLimit('Disc quota exceeded')).toBeNull()
    expect(traeUsageLimit('')).toBeNull()
  })
})

describe('traeInstallation', () => {
  it('has a one-click install on every platform, Windows by its PowerShell script', () => {
    expect(traeInstallation('darwin')).toMatchObject({ agent: 'trae', shell: 'bash', command: expect.stringContaining('install_v2.sh') })
    expect(traeInstallation('linux')).toMatchObject({ shell: 'bash' })
    expect(traeInstallation('win32')).toEqual({ agent: 'trae', shell: 'powershell', command: 'irm https://trae.cn/trae-cli/install_v2.ps1 | iex' })
  })
})
