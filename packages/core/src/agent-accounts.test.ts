import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_KINDS, accountUsage, connectRpc, coreUrl, PROTOCOL_VERSION, usageReadable, type AgentAccounts, type AgentUsage, type Terminal } from '@antumi/protocol'
import { AgentAccountStore, type AccountDeps } from './agent-accounts'
import { agentCliAccess } from './agent-cli-access'
import * as adapters from './agents'
import * as antigravityBackend from './agents/antigravity/antigravity-backend'
import { refreshHash, writePrivateJson } from './agents/antigravity/antigravity-credentials'
import type { CredentialRecord } from './credential-store'
import type { BrowserSignInFlow, Session } from './agents/browser-sign-in'
import type { CheckinClaim, CheckinReading, CreditsAuth } from './agents/agent-adapter'
import { readableUsage, UsageService } from './usage-service'
import { startRpcServer, type RpcHandlers, type RpcServer } from './rpc-server'
import { UsageFetchError, type UsageReading } from './usage-source'
import { requireTrae } from './agents/trae/trae-cli'
import { writeTestNodeCommand } from './test-node-command'

const originalAdapterOf = adapters.adapterOf
const NOW = 1_790_000_000_000

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

const usage = (account: string, usedPercent: number): AgentUsage => ({
  agent: 'claude', account, status: 'ok', plan: null, error: null, updatedAt: NOW, resetCredits: null,
  windows: [{ kind: 'session', model: null, usedPercent, windowMinutes: 300, resetsAt: NOW + 3_600_000 }]
})

describe('AgentAccountStore', () => {
  let root: string
  let own: string
  let signIns: Array<{ command: string; args: readonly string[]; env: Record<string, string> }>
  let exits: Array<() => void>
  let changes: AgentAccounts[]
  let touched: Array<[string, string, boolean]>
  let ids: string[]
  let bin: string
  const saved = { claude: process.env.CLAUDE_CONFIG_DIR, codex: process.env.CODEX_HOME }

  const store = (deps: Partial<AccountDeps> = {}) => new AgentAccountStore(path.join(root, 'agent-accounts.json'), path.join(root, 'agent-accounts'), {
    signIn: async (argv, env) => {
      signIns.push({ ...argv, env })
      return { id: `t${signIns.length}` } as unknown as Terminal
    },
    waitForExit: () => new Promise((resolve) => exits.push(() => resolve(0))),
    accountChanged: (agent, id, removed) => touched.push([agent, id, removed]),
    changed: (accounts) => changes.push(accounts),
    newId: () => ids.shift() ?? 'extra',
    signOut: async () => {},
    ...deps
  })

  // The saves switchFrom starts without waiting (the active account, kept in the file) are done, so
  // the folder can go: one still writing makes the removal fail when the suite is busy.
  const settled = async (accounts: AgentAccountStore) => {
    await accounts.setAutoSwitch(true)
  }
  // What a finished sign-in leaves for a Claude account: a first sign-in that ends without it is dropped.
  const claudeSignedIn = (id: string) => {
    mkdirSync(path.join(root, 'agent-accounts', 'claude', id), { recursive: true })
    writeFileSync(path.join(root, 'agent-accounts', 'claude', id, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 't' } }))
  }

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-accounts-'))
    own = path.join(root, 'own-claude')
    mkdirSync(own, { recursive: true })
    process.env.CLAUDE_CONFIG_DIR = own
    process.env.CODEX_HOME = path.join(root, 'own-codex')
    // No CLI of the machine's own speaks for an account here.
    bin = path.join(root, 'bin')
    mkdirSync(bin)
    vi.stubEnv('PATH', bin)
    vi.stubEnv('GEMINI_HOME', path.join(root, 'own-gemini'))
    vi.stubEnv('QODER_CLI_BIN', '')
    vi.stubEnv('QODERCN_CLI_BIN', '')
    vi.stubEnv('QODER_CONFIG_DIR', path.join(root, 'own-qoder'))
    vi.stubEnv('QODERCN_CONFIG_DIR', path.join(root, 'own-qodercn'))
    vi.spyOn(os, 'homedir').mockReturnValue(root)
    signIns = []
    exits = []
    changes = []
    touched = []
    ids = ['work', 'spare']
  })

  afterEach(() => {
    for (const [name, value] of [['CLAUDE_CONFIG_DIR', saved.claude], ['CODEX_HOME', saved.codex]] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  it('lists the user’s own account of each agent that has accounts, active until another is picked', async () => {
    const accounts = store()
    await accounts.load()
    expect(accounts.list()).toMatchObject({
      accounts: [{ id: 'default', agent: 'claude', signedIn: false }, { id: 'default', agent: 'codex', signedIn: false }, { id: 'default', agent: 'antigravity', signedIn: false }, { id: 'default', agent: 'codebuddy' }, { id: 'default', agent: 'trae' }, { id: 'default', agent: 'workbuddy', signedIn: false }, { id: 'default', agent: 'qoder', signedIn: false }, { id: 'default', agent: 'qodercn', signedIn: false }],
      active: { claude: 'default', codex: 'default', antigravity: 'default', codebuddy: 'default', trae: 'default', workbuddy: 'default', qoder: 'default', qodercn: 'default' },
      autoSwitch: true
    })
    expect(await accounts.launch('claude')).toEqual({ id: 'default', env: null })
    expect(await accounts.launch('cursor')).toBeNull()
  })

  it('starts Cursor’s own sign-in through the verified CLI and refreshes after it exits', async () => {
    writeTestNodeCommand(bin, 'cursor-agent', "console.log('grok 2.0.7')")
    const cursor = writeTestNodeCommand(bin, 'agent', "console.log(process.argv[2] === '--version' ? '2026.12.02-5c6ebdc' : process.argv[2] === 'acp' ? 'Usage: agent acp' : 'Cursor Agent CLI')")
    const accounts = store()
    await expect(accounts.login('cursor', 'other')).rejects.toMatchObject({ reason: 'account-unsupported' })
    const terminal = await accounts.login('cursor', 'default')
    expect(signIns).toEqual([expect.objectContaining({ command: cursor, args: ['login'] })])
    expect(accounts.loginTerminal('cursor', 'default')).toBe(terminal.id)
    await expect(accounts.login('cursor', 'default')).rejects.toMatchObject({ reason: 'account-login-running' })
    exits[0]!()
    await vi.waitFor(() => {
      expect(touched).toEqual([['cursor', 'default', false]])
      expect(accounts.loginTerminal('cursor', 'default')).toBeNull()
    })
  })

  it('keeps the native Antigravity email when the default account has no saved record', async () => {
    vi.spyOn(antigravityBackend, 'activeAntigravityBackend').mockResolvedValue('agy-cli')
    const accounts = store()
    await accounts.load()
    const defaultAccount = (source: AgentAccountStore) =>
      source.list().accounts.find((account) => account.agent === 'antigravity' && account.id === 'default')
    expect(defaultAccount(accounts)).toMatchObject({ signedIn: false, email: null })
    await writePrivateJson(antigravityBackend.agyCliTokenFile(), { token: { refresh_token: 'refresh' } })
    const email = 'agy@example.com'
    await writePrivateJson(antigravityBackend.antigravityMetaFile(), {
      version: 1, verified: { sub: 'google-id', email, refreshHash: refreshHash('refresh') }, updatedAt: NOW
    })

    await accounts.refreshIdentity('antigravity', 'default')
    expect(defaultAccount(accounts)).toMatchObject({ signedIn: true, email })
    expect(changes.at(-1)?.accounts).toContainEqual(expect.objectContaining({ agent: 'antigravity', id: 'default', email }))
    expect(JSON.parse(readFileSync(path.join(root, 'agent-accounts.json'), 'utf8'))).toMatchObject({
      accounts: expect.arrayContaining([expect.objectContaining({ agent: 'antigravity', id: 'default', email })])
    })

    const reloaded = store()
    await reloaded.load()
    await reloaded.startInitialCheck()
    expect(defaultAccount(reloaded)).toMatchObject({ signedIn: true, email })
  })

  it('moves off a WorkBuddy account that is out of credits to the other site\'s account, with no balance reading to go by', async () => {
    vi.stubEnv('CODEBUDDY_CONFIG_DIR', path.join(root, 'own-codebuddy'))
    const kept = new Map<string, CredentialRecord>()
    const credentials = {
      get: (provider: string, instance: string) => kept.get(`${provider}/${instance}`) ?? null,
      set: async (provider: string, instance: string, record: CredentialRecord) => { kept.set(`${provider}/${instance}`, record) },
      delete: async (provider: string, instance: string) => { kept.delete(`${provider}/${instance}`) }
    }
    const accounts = new AgentAccountStore(path.join(root, 'agent-accounts.json'), path.join(root, 'agent-accounts'), {
      signIn: async () => ({ id: 'sign-in' } as unknown as Terminal), waitForExit: async () => 0, accountChanged: () => {},
      changed: () => {}, newId: () => ids.shift() ?? 'extra', signOut: async () => {}, credentials
    })
    await accounts.load()
    const cn = (await accounts.add('workbuddy', '国内', { apiKey: 'cn-key', edition: 'china' })).account.id
    const intl = (await accounts.add('workbuddy', 'Intl', { apiKey: 'intl-key', edition: 'international' })).account.id
    const third = (await accounts.add('workbuddy', '国内备用', { apiKey: 'cn2-key', edition: 'china' })).account.id
    await accounts.activate('workbuddy', cn)
    // The CLI states no balance: the account that ran out has no reading, nor has the one it moves to. It goes to the one
    // that has rested longest, and never to the user's own, which holds no key.
    const first = accounts.switchFrom('workbuddy', cn, [], NOW)
    expect([intl, third]).toContain(first)
    expect(accounts.activeOf('workbuddy')).toBe(first)
    // The next one that runs out moves on again, and the account that ran out first is not asked again while another rests.
    const second = accounts.switchFrom('workbuddy', first!, [], NOW + 1)
    expect(second).not.toBe(first)
    expect(second).not.toBe('default')
    expect([cn, intl, third]).toContain(second)
    // A conversation that left the account itself keeps the account it is on.
    expect(accounts.switchFrom('workbuddy', cn, [], NOW + 2)).toBe(second)
    // Switching is the user's to turn off.
    await accounts.setAutoSwitch(false)
    expect(accounts.switchFrom('workbuddy', second!, [], NOW + 3)).toBeNull()
    await settled(accounts)
  })

  it('moves a WorkBuddy account on to the one with credits left once its balance is read as used up', async () => {
    vi.stubEnv('CODEBUDDY_CONFIG_DIR', path.join(root, 'own-codebuddy'))
    const kept = new Map<string, CredentialRecord>()
    const credentials = {
      get: (provider: string, instance: string) => kept.get(`${provider}/${instance}`) ?? null,
      set: async (provider: string, instance: string, record: CredentialRecord) => { kept.set(`${provider}/${instance}`, record) },
      delete: async (provider: string, instance: string) => { kept.delete(`${provider}/${instance}`) }
    }
    const accounts = new AgentAccountStore(path.join(root, 'agent-accounts.json'), path.join(root, 'agent-accounts'), {
      signIn: async () => ({ id: 'sign-in' } as unknown as Terminal), waitForExit: async () => 0, accountChanged: () => {},
      changed: () => {}, newId: () => ids.shift() ?? 'extra', signOut: async () => {}, credentials
    })
    await accounts.load()
    const spent = (await accounts.add('workbuddy', 'A', { apiKey: 'a-key', edition: 'china' })).account.id
    const empty = (await accounts.add('workbuddy', 'B', { apiKey: 'b-key', edition: 'china' })).account.id
    const full = (await accounts.add('workbuddy', 'C', { apiKey: 'c-key', edition: 'international' })).account.id
    await accounts.activate('workbuddy', spent)
    const credits = (account: string, usedPercent: number): AgentUsage => ({
      agent: 'workbuddy', account, status: 'ok', plan: 'Pro', error: null, updatedAt: NOW, resetCredits: null,
      windows: [{ kind: 'monthly', model: null, usedPercent, windowMinutes: 43200, resetsAt: null }]
    })
    // The balances read: one spent, one spent too, one with room. It goes to the one with room, and not to either spent account.
    const readings = [credits(spent, 100), credits(empty, 100), credits(full, 20)]
    expect(accounts.switchFrom('workbuddy', spent, readings, NOW)).toBe(full)
    expect(accounts.activeOf('workbuddy')).toBe(full)
    // All spent: it stays, and waits.
    expect(accounts.switchFrom('workbuddy', full, [credits(spent, 100), credits(empty, 100), credits(full, 100)], NOW)).toBeNull()
    // An account read as spent is moved off by the reading alone, with no turn having run into it.
    await accounts.activate('workbuddy', empty)
    accounts.observeUsage([credits(spent, 100), credits(empty, 100), credits(full, 10)], NOW)
    expect(accounts.activeOf('workbuddy')).toBe(full)
    await settled(accounts)
  })

  // The browser sign-in, with the service stood in for by what the test hands the store: no account, no network.
  describe('WorkBuddy browser sign-in', () => {
    const SITE_HEADERS = { 'X-Product': 'SaaS', 'X-IDE-Type': 'WorkBuddy', 'X-IDE-Version': '5.9.3' }
    const session = (n: number, over: Partial<Session> = {}): Session => ({ access: `acc-${n}`, refresh: `ref-${n}`, expires: Date.now() + 28 * 86_400_000, refreshExpiresAt: Date.now() + 30 * 86_400_000, domain: 'www.workbuddy.cn', uid: 'u-9', enterpriseId: '', name: '小明', ...over })
    const make = async (flow: Partial<BrowserSignInFlow> = {}) => {
      vi.stubEnv('CODEBUDDY_CONFIG_DIR', path.join(root, 'own-codebuddy'))
      const kept = new Map<string, CredentialRecord>()
      const credentials = {
        get: (provider: string, instance: string) => kept.get(`${provider}/${instance}`) ?? null,
        set: async (provider: string, instance: string, record: CredentialRecord) => { kept.set(`${provider}/${instance}`, record) },
        delete: async (provider: string, instance: string) => { kept.delete(`${provider}/${instance}`) }
      }
      const browserSignIn = { begin: vi.fn(async () => ({ url: 'https://www.workbuddy.cn/login?state=s1', state: 's1' })), complete: vi.fn(async () => session(1)), renew: vi.fn(async (_edition: string, current: Session) => session(Number(current.access.slice(4)) + 1)), headers: () => SITE_HEADERS, ...flow }
      const accounts = store({ credentials, browserSignIn: { workbuddy: browserSignIn } })
      await accounts.load()
      const cn = (await accounts.add('workbuddy', '国内', { apiKey: 'wb-key', edition: 'china' })).account.id
      return { accounts, kept, browserSignIn, cn }
    }
    const done = async (accounts: AgentAccountStore, id: string) => { for (let i = 0; i < 50 && accounts.browserSignInState('workbuddy', id).state === 'waiting'; i++) await new Promise((resolve) => setTimeout(resolve, 2)) }

    it('gives the page to open, and keeps the session it signs in as the account’s own, with the official client’s headers on its reads', async () => {
      const { accounts, kept, browserSignIn, cn } = await make()
      expect(await accounts.beginBrowserSignIn('workbuddy', cn)).toEqual({ url: 'https://www.workbuddy.cn/login?state=s1' })
      expect(browserSignIn.begin).toHaveBeenCalledWith('china')
      await done(accounts, cn)
      expect(accounts.browserSignInState('workbuddy', cn)).toEqual({ state: 'done', error: null })
      expect(accounts.creditsAuth('workbuddy', cn)).toEqual({ origin: 'https://copilot.tencent.com', token: 'acc-1', userId: 'u-9', client: SITE_HEADERS })
      expect(accounts.list().accounts.find((account) => account.id === cn)).toMatchObject({ credits: true, creditsFrom: 'browser' })
      expect(readFileSync(path.join(root, 'agent-accounts.json'), 'utf8')).not.toContain('acc-1')
      expect([...kept.values()].some((record) => record.payload.refresh === 'ref-1')).toBe(true)
    })

    it('says why a sign-in did not finish, and keeps nothing of it', async () => {
      const { accounts, kept, cn } = await make({ complete: async () => { throw new Error('WorkBuddy 登录超时，请重新开始') } })
      await accounts.beginBrowserSignIn('workbuddy', cn)
      await done(accounts, cn)
      expect(accounts.browserSignInState('workbuddy', cn)).toEqual({ state: 'failed', error: 'WorkBuddy 登录超时，请重新开始' })
      expect(accounts.creditsAuth('workbuddy', cn)).toBeNull()
      expect(kept.size).toBeGreaterThan(0) // the account's key only
      const withoutId = await make({ complete: async () => session(1, { uid: '' }) })
      await withoutId.accounts.beginBrowserSignIn('workbuddy', withoutId.cn)
      await done(withoutId.accounts, withoutId.cn)
      expect(withoutId.accounts.browserSignInState('workbuddy', withoutId.cn).state).toBe('failed')
      expect(withoutId.accounts.creditsAuth('workbuddy', withoutId.cn)).toBeNull()
    })

    it('lets a newer sign-in take the place of one still waiting, and lets only that one save', async () => {
      const finish: Array<(value: Session) => void> = []
      const { accounts, cn } = await make({ complete: () => new Promise<Session>((resolve) => finish.push(resolve)) })
      await accounts.beginBrowserSignIn('workbuddy', cn)
      await accounts.beginBrowserSignIn('workbuddy', cn)
      finish[0]!(session(1, { uid: 'old' }))
      await new Promise((resolve) => setTimeout(resolve, 5))
      expect(accounts.creditsAuth('workbuddy', cn)).toBeNull()
      expect(accounts.browserSignInState('workbuddy', cn).state).toBe('waiting')
      finish[1]!(session(2, { uid: 'new' }))
      await done(accounts, cn)
      expect(accounts.creditsAuth('workbuddy', cn)).toMatchObject({ token: 'acc-2', userId: 'new' })
    })

    it('renews a session once when it is due, and keeps the tokens the renewal gave', async () => {
      const { accounts, browserSignIn, cn } = await make()
      await accounts.beginBrowserSignIn('workbuddy', cn)
      await done(accounts, cn)
      await accounts.renewCredits('workbuddy', cn, Date.now())
      expect(browserSignIn.renew).not.toHaveBeenCalled()
      const late = Date.now() + 28 * 86_400_000
      await Promise.all([accounts.renewCredits('workbuddy', cn, late), accounts.renewCredits('workbuddy', cn, late)])
      expect(browserSignIn.renew).toHaveBeenCalledTimes(1)
      expect(vi.mocked(browserSignIn.renew).mock.calls[0]![1]).toMatchObject({ access: 'acc-1', refresh: 'ref-1', uid: 'u-9' })
      expect(accounts.creditsAuth('workbuddy', cn)).toMatchObject({ token: 'acc-2' })
    })

    it('signs the account out when WorkBuddy says its sign-in is gone, says so on the account, and does not ask again', async () => {
      const gone = Object.assign(new Error('WorkBuddy：invalid_grant（401）'), { refused: true })
      const renew = vi.fn(async (_edition: string, _session: Session, _now: number): Promise<Session> => { throw gone })
      const { accounts, cn } = await make({ renew })
      const id = (await accounts.add('workbuddy', null, undefined, undefined, 'china')).account.id
      await accounts.beginBrowserSignIn('workbuddy', id)
      await done(accounts, id)
      expect(accounts.list().accounts.find((account) => account.id === id)).toMatchObject({ signedIn: true })
      await accounts.renewCredits('workbuddy', id, Date.now() + 28 * 86_400_000)
      const after = accounts.list().accounts.find((account) => account.id === id)!
      expect(after).toMatchObject({ signedIn: false, loginNote: 'ended' })
      // Not asked again: the refresh token is spent on a refusal no more than once.
      await accounts.renewCredits('workbuddy', id, Date.now() + 29 * 86_400_000)
      expect(renew).toHaveBeenCalledTimes(1)
      // It cannot start the agent on a login that is gone, and says what to do.
      await expect(accounts.launch('workbuddy', id)).rejects.toMatchObject({ reason: 'account-key-missing', message: expect.stringContaining('失效') })
      // Signing in again makes it whole.
      await accounts.beginBrowserSignIn('workbuddy', id)
      await done(accounts, id)
      expect(accounts.list().accounts.find((account) => account.id === id)).toMatchObject({ signedIn: true })
      expect(accounts.list().accounts.find((account) => account.id === id)!.loginNote).toBeUndefined()
      expect(cn).toBeTruthy()
    })

    it('keeps a login signed in when its refresh token is refused but its access token still works, until that runs out', async () => {
      const gone = Object.assign(new Error('WorkBuddy：invalid_grant（401）'), { refused: true })
      const day = 86_400_000
      const issued = Date.now() - 25 * day
      const longLived = `h.${Buffer.from(JSON.stringify({ iat: Math.floor(issued / 1000), exp: Math.floor((issued + 28 * day) / 1000) })).toString('base64url')}.s`
      const renew = vi.fn(async (_edition: string, _session: Session, _now: number): Promise<Session> => { throw gone })
      const { accounts } = await make({ renew, complete: async () => session(1, { access: longLived, expires: issued + 28 * day }) })
      const id = (await accounts.add('workbuddy', null, undefined, undefined, 'china')).account.id
      await accounts.beginBrowserSignIn('workbuddy', id)
      await done(accounts, id)
      // Within the ten days a long login is renewed ahead: refused now, it still has days to run.
      await accounts.renewCredits('workbuddy', id, Date.now() + 1000)
      expect(renew).toHaveBeenCalledTimes(1)
      expect(accounts.list().accounts.find((account) => account.id === id)).toMatchObject({ signedIn: true })
    })

    it('says a renewal that failed for another reason on the account, and keeps it signed in', async () => {
      const { accounts, cn } = await make({ renew: async () => { throw new Error('WorkBuddy：busy（503）') } })
      await accounts.beginBrowserSignIn('workbuddy', cn)
      await done(accounts, cn)
      await accounts.renewCredits('workbuddy', cn, Date.now() + 28 * 86_400_000)
      expect(accounts.list().accounts.find((account) => account.id === cn)).toMatchObject({ signedIn: true, loginNote: 'WorkBuddy：busy（503）' })
    })

    it('reads a login whose tokens have both run out as signed out after a restart', async () => {
      const { accounts, kept } = await make({ complete: async () => session(1, { expires: 1000, refreshExpiresAt: 2000 }) })
      const id = (await accounts.add('workbuddy', null, undefined, undefined, 'china')).account.id
      await accounts.beginBrowserSignIn('workbuddy', id)
      await done(accounts, id)
      const credentials = {
        get: (provider: string, instance: string) => kept.get(`${provider}/${instance}`) ?? null,
        set: async (provider: string, instance: string, record: CredentialRecord) => { kept.set(`${provider}/${instance}`, record) },
        delete: async (provider: string, instance: string) => { kept.delete(`${provider}/${instance}`) }
      }
      const again = store({ credentials, browserSignIn: { workbuddy: { begin: async () => ({ url: '', state: '' }), complete: async () => session(1), renew: async () => session(2), headers: () => SITE_HEADERS } } })
      await again.load()
      expect(again.list().accounts.find((account) => account.id === id)).toMatchObject({ signedIn: false })
    })

    it('keeps the session it has when a renewal fails, and says so', async () => {
      const { accounts, cn } = await make({ renew: async () => { throw new Error('WorkBuddy：invalid_grant（401）') } })
      await accounts.beginBrowserSignIn('workbuddy', cn)
      await done(accounts, cn)
      await accounts.renewCredits('workbuddy', cn, Date.now() + 28 * 86_400_000)
      expect(accounts.creditsAuth('workbuddy', cn)).toMatchObject({ token: 'acc-1' })
      expect(accounts.renewalError('workbuddy', cn)).toBe('WorkBuddy：invalid_grant（401）')
    })

    it('never renews a token the user gave by hand, and only an account with a key and an edition signs in', async () => {
      const { accounts, browserSignIn, cn } = await make()
      await accounts.setCredits('workbuddy', cn, { token: 'tok', userId: 'u' })
      await accounts.renewCredits('workbuddy', cn, Date.now() + 90 * 86_400_000)
      expect(browserSignIn.renew).not.toHaveBeenCalled()
      expect(accounts.list().accounts.find((account) => account.id === cn)).toMatchObject({ creditsFrom: 'token' })
      await expect(accounts.beginBrowserSignIn('workbuddy', 'default')).rejects.toMatchObject({ reason: 'account-credits-unsupported' })
      await expect(accounts.beginBrowserSignIn('codebuddy', 'default')).rejects.toMatchObject({ reason: 'account-credits-unsupported' })
    })

    it('adds an account with no key, to be signed in in the browser, and only where the agent has that', async () => {
      const { accounts } = await make()
      const added = await accounts.add('workbuddy', '国内', undefined, undefined, 'china')
      expect(added.account).toMatchObject({ agent: 'workbuddy', edition: 'china', signedIn: false })
      expect(added.terminal).toBeUndefined()
      // Not signed in until it is: nothing to run it on yet.
      await expect(accounts.launch('workbuddy', added.account.id)).rejects.toMatchObject({ reason: 'account-key-missing' })
      await expect(accounts.add('workbuddy', null)).rejects.toMatchObject({ reason: 'account-key-required' })
      await expect(accounts.add('workbuddy', null, undefined, undefined, 'mars')).rejects.toMatchObject({ reason: 'account-key-unsupported' })
      await expect(accounts.add('codebuddy', null, undefined, undefined, 'china')).rejects.toMatchObject({ reason: 'account-key-required' })
    })

    it('is signed in once its browser sign-in is done, and runs the agent on that login rather than a key', async () => {
      const { accounts, browserSignIn } = await make()
      const id = (await accounts.add('workbuddy', '国内', undefined, undefined, 'china')).account.id
      await accounts.beginBrowserSignIn('workbuddy', id)
      await done(accounts, id)
      expect(accounts.list().accounts.find((account) => account.id === id)).toMatchObject({ signedIn: true, creditsFrom: 'browser' })
      const env = (await accounts.launch('workbuddy', id))?.env ?? {}
      expect(env).toMatchObject({ CODEBUDDY_AUTH_TOKEN: 'acc-1', CODEBUDDY_API_KEY: '', CODEBUDDY_INTERNET_ENVIRONMENT: 'internal' })
      const headers = (env.CODEBUDDY_CUSTOM_HEADERS ?? '').split('\n')
      expect(headers).toContain('X-IDE-Type: WorkBuddy')
      expect(headers).toContain('X-User-Id: u-9')
      expect(headers.some((line) => /^User-Agent:/i.test(line))).toBe(false)
      expect(JSON.stringify(env)).not.toContain('ref-1')
      expect(browserSignIn.renew).not.toHaveBeenCalled()
    })

    it('renews a login that is due before it starts the agent on it, and runs on the new token', async () => {
      const { accounts, browserSignIn } = await make({ complete: async () => session(1, { expires: Date.now() + 30_000, refreshExpiresAt: Date.now() + 30 * 86_400_000 }) })
      const id = (await accounts.add('workbuddy', null, undefined, undefined, 'international')).account.id
      await accounts.beginBrowserSignIn('workbuddy', id)
      await done(accounts, id)
      const env = (await accounts.launch('workbuddy', id))?.env ?? {}
      expect(browserSignIn.renew).toHaveBeenCalledTimes(1)
      expect(env.CODEBUDDY_AUTH_TOKEN).toBe('acc-2')
      expect(env.CODEBUDDY_INTERNET_ENVIRONMENT).toBe('public')
    })

    it('makes the first account signed in the one the agent runs as, when its own account holds no login, and leaves a later one alone', async () => {
      const { accounts, cn } = await make()
      // An account added with a key can start, so the agent runs as it at once; with it gone, the agent is back on no account.
      expect(accounts.activeOf('workbuddy')).toBe(cn)
      await accounts.remove('workbuddy', cn)
      expect(accounts.activeOf('workbuddy')).toBe('default')
      // WorkBuddy has no account of the user's own: nothing starts on it (the CLI would run on CodeBuddy's sign-in).
      await expect(accounts.launch('workbuddy')).rejects.toThrow(/还没有可用的 WorkBuddy 账号/)
      const first = (await accounts.add('workbuddy', '一', undefined, undefined, 'china')).account.id
      // Not signed in yet: nothing to run as, so nothing changes.
      expect(accounts.activeOf('workbuddy')).toBe('default')
      await accounts.beginBrowserSignIn('workbuddy', first)
      await done(accounts, first)
      expect(accounts.activeOf('workbuddy')).toBe(first)
      const second = (await accounts.add('workbuddy', '二', undefined, undefined, 'international')).account.id
      await accounts.beginBrowserSignIn('workbuddy', second)
      await done(accounts, second)
      expect(accounts.activeOf('workbuddy')).toBe(first)
    })

    it('does not take the active account from one the user chose, or from an agent whose own account is signed in', async () => {
      const { accounts } = await make()
      const picked = (await accounts.add('workbuddy', '选', undefined, undefined, 'china')).account.id
      const other = (await accounts.add('workbuddy', '它', undefined, undefined, 'china')).account.id
      await accounts.activate('workbuddy', picked)
      await accounts.beginBrowserSignIn('workbuddy', other)
      await done(accounts, other)
      expect(accounts.activeOf('workbuddy')).toBe(picked)
    })

    it('gives the sign-in to draw with only for a browser sign-in, renewed first, and never a token given by hand', async () => {
      const { accounts, browserSignIn, cn } = await make({ complete: async () => session(1, { expires: Date.now() + 30_000, refreshExpiresAt: Date.now() + 30 * 86_400_000 }) })
      expect(await accounts.drawAuth('workbuddy', cn)).toBeNull()
      await accounts.beginBrowserSignIn('workbuddy', cn)
      await done(accounts, cn)
      const auth = await accounts.drawAuth('workbuddy', cn)
      expect(browserSignIn.renew).toHaveBeenCalledTimes(1)
      expect(auth).toMatchObject({ token: 'acc-2', client: SITE_HEADERS })
      const byHand = await make()
      await byHand.accounts.setCredits('workbuddy', byHand.cn, { token: 'tok', userId: 'u' })
      expect(await byHand.accounts.drawAuth('workbuddy', byHand.cn)).toBeNull()
      expect(await byHand.accounts.drawAuth('codebuddy', 'default')).toBeNull()
    })

    it('is still signed in after a restart, from the login it holds', async () => {
      const { accounts, kept } = await make()
      const id = (await accounts.add('workbuddy', null, undefined, undefined, 'china')).account.id
      await accounts.beginBrowserSignIn('workbuddy', id)
      await done(accounts, id)
      const credentials = {
        get: (provider: string, instance: string) => kept.get(`${provider}/${instance}`) ?? null,
        set: async (provider: string, instance: string, record: CredentialRecord) => { kept.set(`${provider}/${instance}`, record) },
        delete: async (provider: string, instance: string) => { kept.delete(`${provider}/${instance}`) }
      }
      const again = store({ credentials, browserSignIn: { workbuddy: { begin: async () => ({ url: '', state: '' }), complete: async () => session(1), renew: async () => session(2), headers: () => SITE_HEADERS } } })
      await again.load()
      expect(again.list().accounts.find((account) => account.id === id)).toMatchObject({ signedIn: true, creditsFrom: 'browser' })
    })

    it('keeps running on its API key when it holds one beside a browser login', async () => {
      const { accounts, cn } = await make()
      await accounts.beginBrowserSignIn('workbuddy', cn)
      await done(accounts, cn)
      const env = (await accounts.launch('workbuddy', cn))?.env ?? {}
      expect(env).toMatchObject({ CODEBUDDY_API_KEY: 'wb-key' })
      expect(env.CODEBUDDY_AUTH_TOKEN).toBeUndefined()
    })

    it('signs the account out again when its login is taken away', async () => {
      const { accounts } = await make()
      const id = (await accounts.add('workbuddy', null, undefined, undefined, 'china')).account.id
      await accounts.beginBrowserSignIn('workbuddy', id)
      await done(accounts, id)
      await accounts.clearCredits('workbuddy', id)
      expect(accounts.list().accounts.find((account) => account.id === id)).toMatchObject({ signedIn: false })
      await expect(accounts.launch('workbuddy', id)).rejects.toMatchObject({ reason: 'account-key-missing' })
    })

    it('takes the session away with clearCredits, and with the account', async () => {
      const { accounts, kept, cn } = await make()
      await accounts.beginBrowserSignIn('workbuddy', cn)
      await done(accounts, cn)
      await accounts.clearCredits('workbuddy', cn)
      expect(accounts.creditsAuth('workbuddy', cn)).toBeNull()
      expect([...kept.values()].some((record) => record.payload.refresh === 'ref-1')).toBe(false)
      expect(accounts.browserSignInState('workbuddy', cn).state).toBe('none')
    })
  })

  // CodeBuddy signs in in the browser as its CLI does, with no credits: the same store, its own flow.
  describe('CodeBuddy browser sign-in', () => {
    const session = (n: number, over: Partial<Session> = {}): Session => ({ access: `acc-${n}`, refresh: `ref-${n}`, expires: Date.now() + 30_000, refreshExpiresAt: Date.now() + 30 * 86_400_000, domain: 'www.codebuddy.ai', uid: 'cb-7', enterpriseId: '', name: '小红', ...over })
    const make = async () => {
      vi.stubEnv('CODEBUDDY_CONFIG_DIR', path.join(root, 'own-codebuddy'))
      const kept = new Map<string, CredentialRecord>()
      const credentials = {
        get: (provider: string, instance: string) => kept.get(`${provider}/${instance}`) ?? null,
        set: async (provider: string, instance: string, record: CredentialRecord) => { kept.set(`${provider}/${instance}`, record) },
        delete: async (provider: string, instance: string) => { kept.delete(`${provider}/${instance}`) }
      }
      const flow = {
        begin: vi.fn(async () => ({ url: 'https://www.codebuddy.ai/login?state=s1', state: 's1' })),
        complete: vi.fn(async () => session(1)),
        renew: vi.fn(async (_edition: string, current: Session) => session(Number(current.access.slice(4)) + 1, { expires: Date.now() + 28 * 86_400_000 })),
        headers: () => ({})
      }
      const accounts = store({ credentials, browserSignIn: { codebuddy: flow } })
      await accounts.load()
      return { accounts, flow }
    }
    const done = async (accounts: AgentAccountStore, id: string) => { for (let i = 0; i < 50 && accounts.browserSignInState('codebuddy', id).state === 'waiting'; i++) await new Promise((resolve) => setTimeout(resolve, 2)) }

    it('adds an account by signing in in the browser, and runs the CLI on that login', async () => {
      const { accounts, flow } = await make()
      const id = (await accounts.add('codebuddy', '国际', undefined, undefined, 'international')).account.id
      expect(accounts.list().accounts.find((account) => account.id === id)).toMatchObject({ edition: 'international', signedIn: false })
      await expect(accounts.launch('codebuddy', id)).rejects.toThrow(/在浏览器里登录/)
      expect(await accounts.beginBrowserSignIn('codebuddy', id)).toEqual({ url: 'https://www.codebuddy.ai/login?state=s1' })
      expect(flow.begin).toHaveBeenCalledWith('international')
      await done(accounts, id)
      const listed = accounts.list().accounts.find((account) => account.id === id)!
      expect(listed).toMatchObject({ signedIn: true, creditsFrom: 'browser' })
      // No credits, no check-in: that is WorkBuddy's.
      expect(listed.credits).toBeUndefined()
      expect(listed.checkin).toBeUndefined()
      expect(accounts.creditsAuth('codebuddy', id)).toBeNull()
      expect(await accounts.activeSignedIn('codebuddy')).not.toBe(true)
      await accounts.activate('codebuddy', id)
      expect(await accounts.activeSignedIn('codebuddy')).toBe(true)
      // Its own account stays the terminal login.
      expect(accounts.list().accounts.some((account) => account.agent === 'codebuddy' && account.id === 'default')).toBe(true)
      const env = (await accounts.launch('codebuddy', id))?.env ?? {}
      // Due (the token was minted to live 30 s): renewed before the start, and run on the new token.
      expect(flow.renew).toHaveBeenCalledTimes(1)
      expect(env).toMatchObject({ CODEBUDDY_AUTH_TOKEN: 'acc-2', CODEBUDDY_API_KEY: '', CODEBUDDY_INTERNET_ENVIRONMENT: '', CODEBUDDY_CUSTOM_HEADERS: 'X-User-Id: cb-7' })
      expect(env.CODEBUDDY_CONFIG_DIR).toContain(id)
      expect(JSON.stringify(env)).not.toContain('ref-')
    })

    it('signs in on the China site, takes iOA by key only, and still takes keys', async () => {
      const { accounts, flow } = await make()
      const cn = (await accounts.add('codebuddy', null, undefined, undefined, 'china')).account.id
      await accounts.beginBrowserSignIn('codebuddy', cn)
      expect(flow.begin).toHaveBeenCalledWith('china')
      await done(accounts, cn)
      expect((await accounts.launch('codebuddy', cn))?.env).toMatchObject({ CODEBUDDY_INTERNET_ENVIRONMENT: 'internal' })
      await expect(accounts.add('codebuddy', null, undefined, undefined, 'ioa')).rejects.toMatchObject({ reason: 'account-browser-unsupported' })
      const ioa = (await accounts.add('codebuddy', null, { apiKey: 'ioa-key', edition: 'ioa' })).account.id
      await expect(accounts.beginBrowserSignIn('codebuddy', ioa)).rejects.toMatchObject({ reason: 'account-credits-unsupported' })
      expect((await accounts.launch('codebuddy', ioa))?.env).toMatchObject({ CODEBUDDY_API_KEY: 'ioa-key', CODEBUDDY_INTERNET_ENVIRONMENT: 'ioa' })
      await expect(accounts.beginBrowserSignIn('codebuddy', 'default')).rejects.toMatchObject({ reason: 'account-credits-unsupported' })
    })

    it('renews its sign-ins in the background with every agent’s, and signs one out the service says is gone', async () => {
      const { accounts, flow } = await make()
      const id = (await accounts.add('codebuddy', null, undefined, undefined, 'international')).account.id
      await accounts.beginBrowserSignIn('codebuddy', id)
      await done(accounts, id)
      await accounts.renewSignIns()
      expect(flow.renew).toHaveBeenCalledTimes(1)
      await accounts.renewSignIns()
      expect(flow.renew).toHaveBeenCalledTimes(1)
      flow.renew.mockImplementationOnce(async () => { throw Object.assign(new Error('CodeBuddy：invalid_grant（401）'), { refused: true }) })
      await accounts.renewSignIns(Date.now() + 29 * 86_400_000)
      expect(accounts.list().accounts.find((account) => account.id === id)).toMatchObject({ signedIn: false, loginNote: 'ended' })
    })
  })

  it('keeps a token the user gave a WorkBuddy account apart from its key, hands it only to what reads credits, and drops it with the account', async () => {
    vi.stubEnv('CODEBUDDY_CONFIG_DIR', path.join(root, 'own-codebuddy'))
    const kept = new Map<string, CredentialRecord>()
    const credentials = {
      get: (provider: string, instance: string) => kept.get(`${provider}/${instance}`) ?? null,
      set: async (provider: string, instance: string, record: CredentialRecord) => { kept.set(`${provider}/${instance}`, record) },
      delete: async (provider: string, instance: string) => { kept.delete(`${provider}/${instance}`) }
    }
    const accounts = new AgentAccountStore(path.join(root, 'agent-accounts.json'), path.join(root, 'agent-accounts'), {
      signIn: async () => ({ id: 'sign-in' } as unknown as Terminal), waitForExit: async () => 0, accountChanged: (agent, id, removed) => touched.push([agent, id, removed]),
      changed: (all) => changes.push(all), newId: () => ids.shift() ?? 'extra', signOut: async () => {}, credentials
    })
    await accounts.load()
    const cn = (await accounts.add('workbuddy', '国内', { apiKey: 'wb-cn-key', edition: 'china' })).account.id
    // None given yet: nothing to read credits with, and the account says so.
    expect(accounts.creditsAuth('workbuddy', cn)).toBeNull()
    expect(accounts.list().accounts.find((account) => account.id === cn)).toMatchObject({ credits: false, checkin: false })
    // The token and the user's id, kept as one credential of their own.
    await accounts.setCredits('workbuddy', cn, { token: 'tok-cn', userId: 'user-7' })
    expect(accounts.creditsAuth('workbuddy', cn)).toEqual({ origin: 'https://copilot.tencent.com', token: 'tok-cn', userId: 'user-7' })
    expect(accounts.list().accounts.find((account) => account.id === cn)).toMatchObject({ credits: true })
    const firstStamp = accounts.list().accounts.find((account) => account.id === cn)?.creditsUpdatedAt
    expect(firstStamp).toBeTypeOf('number')
    // Another user's token in the same slot is another identity, even within the same millisecond, so a page reading the old one
    // can tell it must ask again.
    await accounts.setCredits('workbuddy', cn, { token: 'tok-other', userId: 'user-9' })
    expect(accounts.list().accounts.find((account) => account.id === cn)?.creditsUpdatedAt).not.toBe(firstStamp)
    await accounts.setCredits('workbuddy', cn, { token: 'tok-cn', userId: 'user-7' })
    // Neither the token nor the id is in the accounts file, nor does it reach the agent's launch.
    const listed = readFileSync(path.join(root, 'agent-accounts.json'), 'utf8')
    expect(listed).not.toContain('tok-cn')
    expect(listed).not.toContain('user-7')
    expect(JSON.stringify(await accounts.launch('workbuddy', cn))).not.toContain('tok-cn')
    expect([...kept.keys()].filter((entry) => entry.includes('tok')).length).toBe(0)
    expect([...kept.values()].some((record) => record.payload.token === 'tok-cn')).toBe(true)
    // The API key is untouched, and an account's token is its own.
    expect((await accounts.launch('workbuddy', cn))?.env).toMatchObject({ CODEBUDDY_API_KEY: 'wb-cn-key' })
    const intl = (await accounts.add('workbuddy', 'Intl', { apiKey: 'wb-intl-key', edition: 'international' })).account.id
    expect(accounts.creditsAuth('workbuddy', intl)).toBeNull()
    await accounts.setCredits('workbuddy', intl, { token: 'tok-intl', userId: 'user-8' })
    expect(accounts.creditsAuth('workbuddy', intl)).toEqual({ origin: 'https://www.workbuddy.ai', token: 'tok-intl', userId: 'user-8' })
    // Only WorkBuddy's accounts take one; and not the one that holds no key.
    await expect(accounts.setCredits('codebuddy', 'default', { token: 't', userId: 'u' })).rejects.toMatchObject({ reason: 'account-credits-unsupported' })
    await expect(accounts.setCredits('workbuddy', 'default', { token: 't', userId: 'u' })).rejects.toMatchObject({ reason: 'account-credits-unsupported' })
    // Taken away, it reads nothing and nothing of it stays.
    await accounts.clearCredits('workbuddy', cn)
    expect(accounts.creditsAuth('workbuddy', cn)).toBeNull()
    expect(accounts.list().accounts.find((account) => account.id === cn)?.creditsUpdatedAt).toBeUndefined()
    expect([...kept.values()].some((record) => record.payload.token === 'tok-cn')).toBe(false)
    // Removing the account takes its token with it.
    await accounts.remove('workbuddy', intl)
    expect([...kept.values()].some((record) => record.payload.token === 'tok-intl')).toBe(false)
    await settled(accounts)
  })

  it('adds WorkBuddy’s accounts as API keys of its two sites, apart from CodeBuddy’s, each in a folder of its own', async () => {
    vi.stubEnv('CODEBUDDY_CONFIG_DIR', path.join(root, 'own-codebuddy'))
    const kept = new Map<string, CredentialRecord>()
    const credentials = {
      get: (provider: string, instance: string) => kept.get(`${provider}/${instance}`) ?? null,
      set: async (provider: string, instance: string, record: CredentialRecord) => { kept.set(`${provider}/${instance}`, record) },
      delete: async (provider: string, instance: string) => { kept.delete(`${provider}/${instance}`) }
    }
    const accounts = new AgentAccountStore(path.join(root, 'agent-accounts.json'), path.join(root, 'agent-accounts'), {
      signIn: async () => ({ id: 'sign-in' } as unknown as Terminal), waitForExit: async () => 0, accountChanged: (agent, id, removed) => touched.push([agent, id, removed]),
      changed: (all) => changes.push(all), newId: () => ids.shift() ?? 'extra', signOut: async () => {}, credentials
    })
    await accounts.load()
    // Only keys: its other accounts are not a sign-in in a terminal.
    await expect(accounts.add('workbuddy', 'CN', undefined)).rejects.toMatchObject({ reason: 'account-key-required' })
    // Its sites are its own; CodeBuddy's iOA edition is not one of them.
    await expect(accounts.add('workbuddy', 'x', { apiKey: 'k', edition: 'ioa' })).rejects.toMatchObject({ reason: 'account-key-unsupported' })
    const cn = await accounts.add('workbuddy', '国内', { apiKey: 'wb-cn-key', edition: 'china' })
    expect(cn.account).toMatchObject({ agent: 'workbuddy', label: '国内', edition: 'china', signedIn: true })
    const home = path.join(root, 'agent-accounts', 'workbuddy', cn.account.id)
    expect(await accounts.launch('workbuddy', cn.account.id)).toEqual({ id: cn.account.id, env: { CODEBUDDY_CONFIG_DIR: home, CODEBUDDY_API_KEY: 'wb-cn-key', CODEBUDDY_INTERNET_ENVIRONMENT: 'internal' } })
    const intl = await accounts.add('workbuddy', 'Intl', { apiKey: 'wb-intl-key', edition: 'international' })
    expect((await accounts.launch('workbuddy', intl.account.id))?.env).toMatchObject({ CODEBUDDY_API_KEY: 'wb-intl-key', CODEBUDDY_INTERNET_ENVIRONMENT: 'public' })
    // A key is kept for the agent it was made for: the same account id under CodeBuddy holds none of it.
    expect([...kept.keys()].every((entry) => entry.includes('workbuddy'))).toBe(true)
    await expect(accounts.launch('codebuddy', cn.account.id)).rejects.toBeTruthy()
    // Neither key is written to the account list.
    const listed = readFileSync(path.join(root, 'agent-accounts.json'), 'utf8')
    expect(listed).not.toContain('wb-cn-key')
    expect(listed).not.toContain('wb-intl-key')
    // The two sites are two accounts, each rotated to when the other has no credits left.
    expect(accounts.list().accounts.filter((account) => account.agent === 'workbuddy').map((account) => account.edition)).toEqual([undefined, 'china', 'international'])
  })

  it('adds CodeBuddy’s other accounts as API keys, kept in the credential store and run in a folder of their own', async () => {
    const codebuddyOwn = path.join(root, 'own-codebuddy')
    vi.stubEnv('CODEBUDDY_CONFIG_DIR', codebuddyOwn)
    vi.stubEnv('CODEBUDDY_INTERNET_ENVIRONMENT', 'internal')
    const kept = new Map<string, CredentialRecord>()
    const credentials = {
      get: (provider: string, instance: string) => kept.get(`${provider}/${instance}`) ?? null,
      set: async (provider: string, instance: string, record: CredentialRecord) => { kept.set(`${provider}/${instance}`, record) },
      delete: async (provider: string, instance: string) => { kept.delete(`${provider}/${instance}`) }
    }
    const signOuts: string[] = []
    const signInFolders: Array<[string, string | undefined]> = []
    const keyed = () => new AgentAccountStore(path.join(root, 'agent-accounts.json'), path.join(root, 'agent-accounts'), {
      signIn: async (argv, _env, _title, _agent, cwd) => { signInFolders.push([argv.command, cwd]); return { id: 'sign-in' } as unknown as Terminal }, waitForExit: async () => 0, accountChanged: (agent, id, removed) => touched.push([agent, id, removed]),
      changed: (accounts) => changes.push(accounts), newId: () => ids.shift() ?? 'extra', signOut: async (command) => { signOuts.push(command) }, credentials
    })
    const accounts = keyed()
    await accounts.load()
    await expect(accounts.add('codebuddy', 'CN', undefined)).rejects.toMatchObject({ reason: 'account-key-required' })
    await expect(accounts.add('claude', 'x', { apiKey: 'k', edition: 'china' })).rejects.toMatchObject({ reason: 'account-key-unsupported' })
    await expect(accounts.add('codebuddy', 'CN', { apiKey: 'k', edition: 'mars' })).rejects.toMatchObject({ reason: 'account-key-unsupported' })
    const added = await accounts.add('codebuddy', 'CN', { apiKey: 'cn-key', edition: 'china' })
    expect(added).toEqual({ account: expect.objectContaining({ id: 'work', agent: 'codebuddy', label: 'CN', edition: 'china', signedIn: true }) })
    expect(readFileSync(path.join(root, 'agent-accounts.json'), 'utf8')).not.toContain('cn-key')
    const home = path.join(root, 'agent-accounts', 'codebuddy', 'work')
    expect(await accounts.launch('codebuddy', 'work')).toEqual({ id: 'work', env: { CODEBUDDY_CONFIG_DIR: home, CODEBUDDY_API_KEY: 'cn-key', CODEBUDDY_INTERNET_ENVIRONMENT: 'internal' } })
    // Its sessions are the user's own, so a conversation moved to it resumes there.
    expect(existsSync(path.join(codebuddyOwn, 'projects'))).toBe(true)
    expect(realpathSync(path.join(home, 'projects'))).toBe(realpathSync(path.join(codebuddyOwn, 'projects')))
    // The international edition clears an edition the user's shell would otherwise pass on.
    await accounts.setKey('codebuddy', 'work', { apiKey: 'intl-key', edition: 'international' })
    expect((await accounts.launch('codebuddy', 'work'))?.env).toMatchObject({ CODEBUDDY_API_KEY: 'intl-key', CODEBUDDY_INTERNET_ENVIRONMENT: '' })
    await expect(accounts.login('codebuddy', 'work')).rejects.toMatchObject({ reason: 'account-key-unsupported' })
    // The user's own signs in in its CLI, started in an empty folder rather than the home one it warns of.
    await accounts.login('codebuddy', 'default')
    expect(signInFolders).toEqual([['codebuddy', path.join(root, 'agent-accounts', 'codebuddy', '.sign-in')]])
    expect(existsSync(path.join(root, 'agent-accounts', 'codebuddy', '.sign-in'))).toBe(true)
    await expect(accounts.setKey('codebuddy', 'default', { apiKey: 'k', edition: 'china' })).rejects.toMatchObject({ reason: 'account-key-unsupported' })
    const reloaded = keyed()
    await reloaded.load()
    expect(reloaded.list().accounts.find((account) => account.agent === 'codebuddy' && account.id === 'work')).toMatchObject({ signedIn: true, edition: 'international' })
    kept.clear()
    await expect(reloaded.launch('codebuddy', 'work')).rejects.toMatchObject({ reason: 'account-key-missing' })
    await reloaded.remove('codebuddy', 'work')
    expect(signOuts).toEqual([])
    expect(existsSync(home)).toBe(false)
    expect(existsSync(path.join(codebuddyOwn, 'projects'))).toBe(true)
  })

  it('keeps polling Cursor’s own usage alongside managed accounts and after one is removed', async () => {
    const accounts = store()
    await accounts.load()
    await accounts.startInitialCheck()
    await accounts.add('claude', 'Work')
    claudeSignedIn('work')
    let now = NOW
    const claude = vi.fn(async (_home?: string): Promise<UsageReading> => ({ signedIn: true, windows: [], plan: 'max' }))
    const cursor = vi.fn(async (): Promise<UsageReading> => ({
      signedIn: true, plan: 'Pro', windows: [{ kind: 'monthly', model: null, usedPercent: 42, windowMinutes: 43_200, resetsAt: null }]
    }))
    const service = new UsageService({ claude, cursor }, () => {}, () => now, {}, () => accounts.homes())
    await service.refresh()
    // Each is told which account it reads, for the sources (TRAE's) that ask the account's own CLI,
    // and the fresh sign-in the store just read: the work slot is signed in before this poll.
    expect(claude.mock.calls).toEqual([
      [undefined, { id: 'default', site: null, signedIn: false }],
      [path.join(root, 'agent-accounts', 'claude', 'work'), { id: 'work', site: null, signedIn: true }]
    ])
    expect(cursor).toHaveBeenCalledExactlyOnceWith(undefined, { id: 'default', site: null, signedIn: null })
    expect(service.list()).toEqual(expect.arrayContaining([
      expect.objectContaining({ agent: 'claude', account: 'default', status: 'ok' }),
      expect.objectContaining({ agent: 'claude', account: 'work', status: 'ok' }),
      expect.objectContaining({ agent: 'cursor', account: 'default', status: 'ok', windows: [expect.objectContaining({ kind: 'monthly', usedPercent: 42 })] })
    ]))
    expect(accounts.list().accounts.some((account) => account.agent === 'cursor')).toBe(false)

    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toEqual([['claude', 'work', false]]))
    await accounts.remove('claude', 'work')
    now += 30_000
    await service.refresh()
    expect(cursor).toHaveBeenCalledTimes(2)
    // Readings land in the order their sources finish; which account is one of them, not the order.
    expect(service.list().map((entry) => `${entry.agent}/${entry.account}`).sort()).toEqual(['claude/default', 'cursor/default'])
  })

  it('adds an account by signing in, in its own folder, and reads who signed in once the terminal ends', async () => {
    const accounts = store()
    await accounts.load()
    const { account } = await accounts.add('claude', 'Work')
    const home = path.join(root, 'agent-accounts', 'claude', 'work')
    expect(account).toMatchObject({ id: 'work', label: 'Work', signedIn: false })
    expect(signIns).toEqual([{ command: 'claude', args: ['auth', 'login'], env: { CLAUDE_CONFIG_DIR: home } }])
    expect(existsSync(path.join(home, 'projects'))).toBe(true)
    writeFileSync(path.join(home, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 't' } }))
    writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'me@work.com' } }))
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toEqual([['claude', 'work', false]]))
    expect(accounts.list().accounts.find((each) => each.id === 'work')).toMatchObject({ signedIn: true, email: 'me@work.com' })
  })

  it('rejects overlapping logins until the terminal exits and post-login sync completes', async () => {
    const adapter = adapters.adapterOf('claude')
    const accountSupport = adapter.accounts!
    let finishSync!: () => void
    const sync = new Promise<void>((resolve) => { finishSync = resolve })
    const afterLogin = vi.fn(() => sync)
    vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'claude' ? { ...adapter, accounts: { ...accountSupport, afterLogin } } : originalAdapterOf(agent))
    const accounts = store()
    await accounts.load()
    await accounts.add('claude', 'Work')
    claudeSignedIn('work')
    await expect(accounts.login('claude', 'work')).rejects.toMatchObject({ reason: 'account-login-running' })
    await expect(accounts.remove('claude', 'work')).rejects.toMatchObject({ reason: 'account-login-running' })
    expect(signIns).toHaveLength(1)
    exits.shift()?.()
    await vi.waitFor(() => expect(afterLogin).toHaveBeenCalledOnce())
    await expect(accounts.login('claude', 'work')).rejects.toMatchObject({ reason: 'account-login-running' })
    finishSync()
    await vi.waitFor(() => expect(touched).toEqual([['claude', 'work', false]]))
    await accounts.login('claude', 'work')
    expect(signIns).toHaveLength(2)
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toHaveLength(2))
  })

  it('rejects removal while in use and keeps the account and home when archival fails', async () => {
    const adapter = adapters.adapterOf('claude')
    const beforeRemove = vi.fn(async () => { throw new Error('archive failed') })
    vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'claude' ? { ...adapter, accounts: { ...adapter.accounts!, beforeRemove } } : originalAdapterOf(agent))
    let inUse = true
    const accounts = store({ inUse: (agent, id) => inUse && agent === 'claude' && id === 'work' })
    await accounts.load()
    await accounts.add('claude', 'Work')
    claudeSignedIn('work')
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toEqual([['claude', 'work', false]]))
    await accounts.activate('claude', 'work')
    const file = path.join(root, 'agent-accounts.json')
    const home = path.join(root, 'agent-accounts', 'claude', 'work')
    const saved = readFileSync(file, 'utf8')
    await expect(accounts.remove('claude', 'work')).rejects.toMatchObject({ reason: 'account-in-use' })
    expect(beforeRemove).not.toHaveBeenCalled()
    expect(readFileSync(file, 'utf8')).toBe(saved)
    inUse = false
    await expect(accounts.remove('claude', 'work')).rejects.toThrow('archive failed')
    expect(beforeRemove).toHaveBeenCalledExactlyOnceWith(home)
    expect(readFileSync(file, 'utf8')).toBe(saved)
    expect(accounts.exists('claude', 'work')).toBe(true)
    expect(accounts.activeOf('claude')).toBe('work')
    expect(existsSync(home)).toBe(true)
    expect(realpathSync(path.join(home, 'projects'))).toBe(realpathSync(path.join(own, 'projects')))
    expect(touched).toEqual([['claude', 'work', false]])
  })

  it('releases idle sessions before archiving and deleting an account', async () => {
    const order: string[] = []
    const adapter = adapters.adapterOf('claude')
    const beforeRemove = vi.fn(async () => { order.push('archive') })
    vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'claude' ? { ...adapter, accounts: { ...adapter.accounts!, beforeRemove } } : originalAdapterOf(agent))
    let busy = false
    const releaseIdle = vi.fn(async () => { order.push('releaseIdle') })
    const accounts = store({
      inUse: (agent, id) => busy && agent === 'claude' && id === 'work',
      releaseIdle
    })
    await accounts.load()
    await accounts.add('claude', 'Work')
    claudeSignedIn('work')
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toEqual([['claude', 'work', false]]))
    await accounts.remove('claude', 'work')
    expect(releaseIdle).toHaveBeenCalledExactlyOnceWith('claude', 'work')
    expect(order).toEqual(['releaseIdle', 'archive'])
    expect(accounts.exists('claude', 'work')).toBe(false)

    // Still refuses when a turn starts concurrently while idle sessions are stopping.
    const second = (await accounts.add('claude', 'Work2')).account
    claudeSignedIn(second.id)
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toHaveLength(3))
    const raced = store({
      inUse: (agent, id) => busy && agent === 'claude' && id === 'work',
      releaseIdle: async () => { busy = true }
    })
    await raced.load()
    const created = raced.list().accounts.find((each) => each.agent === 'claude' && each.id !== 'default')!
    busy = false
    const raced2 = store({
      inUse: (agent, id) => busy && agent === 'claude' && id === created.id,
      releaseIdle: async () => { busy = true }
    })
    await raced2.load()
    await expect(raced2.remove('claude', created.id)).rejects.toMatchObject({ reason: 'account-in-use' })
    expect(raced2.exists('claude', created.id)).toBe(true)
  })

  it('keeps a sign-in it cannot check, and drops one Claude Code says is gone', async () => {
    const accounts = store()
    await accounts.load()
    await accounts.add('claude', 'Work')
    const home = path.join(root, 'agent-accounts', 'claude', 'work')
    writeFileSync(path.join(home, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 't' } }))
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toEqual([['claude', 'work', false]]))
    const signedIn = () => accounts.list().accounts.find((each) => each.id === 'work')?.signedIn
    rmSync(path.join(home, '.credentials.json'))
    await accounts.refreshIdentity('claude', 'work')
    expect(signedIn()).toBe(true)
    writeTestNodeCommand(bin, 'claude', 'process.stdout.write(JSON.stringify({ loggedIn: false })); process.exit(1)')
    await accounts.refreshIdentity('claude', 'work')
    expect(signedIn()).toBe(false)
  })

  it('starts the agent in the active account’s folder, and keeps the pick across a restart', async () => {
    const accounts = store()
    await accounts.load()
    await accounts.add('claude', null)
    await accounts.activate('claude', 'work')
    const home = path.join(root, 'agent-accounts', 'claude', 'work')
    expect(await accounts.launch('claude')).toEqual({ id: 'work', env: { CLAUDE_CONFIG_DIR: home } })
    const again = store()
    await again.load()
    expect(again.activeOf('claude')).toBe('work')
    await expect(again.activate('claude', 'nope')).rejects.toMatchObject({ reason: 'account-unknown' })
  })

  it('moves an agent off a spent account to the one with the most room, and only once', async () => {
    const accounts = store()
    await accounts.load()
    await accounts.startInitialCheck()
    await accounts.add('claude', null)
    await accounts.add('claude', null)
    // Signed in, as a finished sign-in would find them.
    for (const id of ['work', 'spare']) writeFileSync(path.join(root, 'agent-accounts', 'claude', id, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 't' } }))
    exits.splice(0).forEach((exit) => exit())
    await vi.waitFor(() => expect(touched).toHaveLength(2))
    const readings = [usage('default', 100), usage('work', 70), usage('spare', 20)]
    expect(accounts.switchFrom('claude', 'default', readings, NOW)).toBe('spare')
    expect(accounts.activeOf('claude')).toBe('spare')
    // Another conversation hitting the same limit finds the agent moved already.
    expect(accounts.switchFrom('claude', 'default', readings, NOW)).toBe('spare')
    await accounts.setAutoSwitch(false)
    expect(accounts.switchFrom('claude', 'spare', [...readings, usage('spare', 100)], NOW)).toBeNull()
  })

  it('runs a TRAE account in a TRAE_HOME of its own, and moves off a spent one to another that is signed in, with no reading to go by', async () => {
    const traeOwn = path.join(root, 'own-trae')
    mkdirSync(path.join(traeOwn, 'cli'), { recursive: true })
    vi.stubEnv('TRAE_HOME', traeOwn)
    const accounts = store()
    await accounts.load()
    await accounts.startInitialCheck()
    await accounts.add('trae', null)
    await accounts.add('trae', null)
    const folder = (id: string) => path.join(root, 'agent-accounts', 'trae', id)
    // Signed in as a finished `traecli login` leaves it: auth.json under cli/.
    for (const id of ['work', 'spare']) {
      mkdirSync(path.join(folder(id), 'cli'), { recursive: true })
      writeFileSync(path.join(folder(id), 'cli', 'auth.json'), JSON.stringify({ trae: { refresh_token: 'r', user_name: `${id}@mail.com` } }))
    }
    exits.splice(0).forEach((exit) => exit())
    await vi.waitFor(() => expect(touched).toHaveLength(2))
    expect(accounts.list().accounts.filter((account) => account.agent === 'trae').map((account) => [account.id, account.signedIn, account.email])).toEqual([
      ['default', false, null], ['work', true, 'work@mail.com'], ['spare', true, 'spare@mail.com']
    ])
    await accounts.activate('trae', 'work')
    expect(await accounts.launch('trae')).toEqual({ id: 'work', env: { TRAE_HOME: folder('work') } })
    // TRAE reports no allowance: the account the limit hit has no reading, nor has the one it moves to.
    expect(accounts.switchFrom('trae', 'work', [], NOW)).toBe('spare')
    expect(accounts.activeOf('trae')).toBe('spare')
    // The user's own account is not signed in here, so it is never moved to.
    expect(accounts.switchFrom('trae', 'spare', [], NOW)).toBe('work')
    await settled(accounts)
  })

  it.skipIf(process.platform !== 'win32' || process.arch !== 'x64')('checks the installed TRAE build before either login and leaves no failed account', async () => {
    const accounts = store()
    await accounts.load()
    const version = (value: string) => writeTestNodeCommand(bin, 'traecli', `console.log('traecli ${value}\\ninstallation: public')`)
    version('0.221.0')
    await expect(accounts.add('trae', 'other')).rejects.toThrow('traecli update --version 0.219.0')
    await expect(accounts.login('trae', 'default')).rejects.toThrow('0.221.0')
    expect(signIns).toHaveLength(0)
    expect(accounts.list().accounts.filter((a) => a.agent === 'trae')).toHaveLength(1)
    const home = path.join(root, 'encrypted')
    const secrets = path.join(home, 'cli', 'secrets')
    mkdirSync(secrets, { recursive: true })
    await expect(requireTrae(home)).resolves.toMatchObject({ leadingArgs: [] })
    writeFileSync(path.join(secrets, 'traecli_auth.age'), 'fixture')
    await expect(requireTrae(home)).rejects.toThrow('traecli update --version 0.219.0')
    version('0.219.0')
    await accounts.add('trae', 'other')
    expect(signIns[0]?.args).toContain('features.secret_auth_storage=true')
    version('0.222.0')
    await expect(requireTrae(home)).resolves.toMatchObject({ leadingArgs: ['-c', 'features.secret_auth_storage=true'] })
    await accounts.login('trae', 'default')
    expect(signIns[1]?.args).toEqual(['--enable', 'personal_user_login', 'login', '--personal'])
  })

  it('signs a TRAE account in at the site it was added for, keeps that for a later sign-in, and refuses a site it does not have', async () => {
    const traeOwn = path.join(root, 'own-trae')
    mkdirSync(path.join(traeOwn, 'cli'), { recursive: true })
    vi.stubEnv('TRAE_HOME', traeOwn)
    const accounts = store()
    await accounts.load()
    // No site given: the first one, China.
    const china = (await accounts.add('trae', null)).account
    expect(signIns.at(-1)).toMatchObject({ command: 'traecli', args: ['--enable', 'personal_user_login', 'login', '--personal'] })
    expect(signIns.at(-1)!.env).toMatchObject({ TRAE_HOME: path.join(root, 'agent-accounts', 'trae', china.id) })
    expect(signIns.at(-1)!.env.TRAECLI_LOGIN_URL).toBeUndefined()
    expect(signIns.at(-1)!.env.TRAECLI_ACCOUNT_API_HOST).toBeUndefined()
    expect(china.site).toBe('cn')
    const abroad = (await accounts.add('trae', 'abroad', undefined, 'intl')).account
    expect(abroad.site).toBe('intl')
    expect(signIns.at(-1)!.env).toMatchObject({ TRAE_HOME: path.join(root, 'agent-accounts', 'trae', abroad.id), TRAECLI_LOGIN_URL: 'https://www.trae.ai', TRAECLI_ACCOUNT_API_HOST: 'https://api-sg-central.trae.ai' })
    // Both signed in, so neither is dropped when its terminal ends. Signing in again (its login lapsed) goes
    // to the same site without asking.
    for (const id of [china.id, abroad.id]) {
      mkdirSync(path.join(root, 'agent-accounts', 'trae', id, 'cli'), { recursive: true })
      writeFileSync(path.join(root, 'agent-accounts', 'trae', id, 'cli', 'auth.json'), JSON.stringify({ trae: { refresh_token: 'r', user_name: id } }))
    }
    exits.splice(0).forEach((exit) => exit())
    await vi.waitFor(() => expect(touched).toHaveLength(2))
    await accounts.login('trae', abroad.id)
    expect(signIns.at(-1)!.env).toMatchObject({ TRAECLI_LOGIN_URL: 'https://www.trae.ai', TRAECLI_ACCOUNT_API_HOST: 'https://api-sg-central.trae.ai' })
    await accounts.login('trae', china.id)
    expect(signIns.at(-1)!.env.TRAECLI_LOGIN_URL).toBeUndefined()
    expect(signIns.at(-1)!.env.TRAECLI_ACCOUNT_API_HOST).toBeUndefined()
    // Kept across a restart.
    exits.splice(0).forEach((exit) => exit())
    await vi.waitFor(() => expect(touched).toHaveLength(4))
    const again = store()
    await again.load()
    expect(again.list().accounts.find((account) => account.id === abroad.id)?.site).toBe('intl')
    await expect(accounts.add('trae', null, undefined, 'mars')).rejects.toMatchObject({ reason: 'account-site-unknown' })
    // An agent with one site takes none, and records none.
    const claude = (await accounts.add('claude', null)).account
    expect(claude.site ?? null).toBeNull()
    await settled(accounts)
  })

  it('shows the site the user’s own TRAE sign-in is at, but signs it in, reads its usage and saves it as before', async () => {
    const traeOwn = path.join(root, 'own-trae')
    const signIn = (region?: string) => {
      mkdirSync(path.join(traeOwn, 'cli'), { recursive: true })
      writeFileSync(path.join(traeOwn, 'cli', 'auth.json'), JSON.stringify({ trae: { refresh_token: 'r', user_name: 'me', ...(region ? { region } : {}) } }))
    }
    vi.stubEnv('TRAE_HOME', traeOwn)
    signIn('SG')
    const accounts = store()
    await accounts.load()
    await accounts.startInitialCheck()
    const own = () => accounts.list().accounts.find((account) => account.agent === 'trae' && account.id === 'default')!
    expect(own()).toMatchObject({ signedIn: true, site: 'intl' })
    // Signed in again at the other site: the list says so.
    signIn('CN')
    await accounts.refresh('trae')
    expect(own().site).toBe('cn')
    expect(changes.at(-1)!.accounts.find((account) => account.agent === 'trae' && account.id === 'default')?.site).toBe('cn')
    // Never what it signs in or reads usage with, nor kept: those stay as its CLI would be without Antumi.
    expect(accounts.homes().find((entry) => entry.agent === 'trae' && entry.id === 'default')?.site).toBeNull()
    await accounts.rename('trae', 'default', 'mine')
    expect(JSON.parse(readFileSync(path.join(root, 'agent-accounts.json'), 'utf8')).accounts.find((account: { agent: string }) => account.agent === 'trae').site).toBeUndefined()
    await accounts.login('trae', 'default')
    expect(signIns.at(-1)!.env.TRAECLI_LOGIN_URL).toBeUndefined()
    // A sign-in that names no region, or none at all, shows no site.
    signIn()
    await accounts.refresh('trae')
    expect(own().site).toBeUndefined()
    exits.splice(0).forEach((exit) => exit())
    await vi.waitFor(() => expect(touched).toHaveLength(1))
    await settled(accounts)
  })

  it('drops a TRAE account that signed in as the same person as another, since the browser still held that session, says so, and keeps a different one', async () => {
    const traeOwn = path.join(root, 'own-trae')
    mkdirSync(path.join(traeOwn, 'cli'), { recursive: true })
    vi.stubEnv('TRAE_HOME', traeOwn)
    const duplicates: Array<[string, string]> = []
    const accounts = store({ duplicate: (agent, same) => duplicates.push([agent, same]) })
    await accounts.load()
    const folder = (id: string) => path.join(root, 'agent-accounts', 'trae', id)
    const signInAs = (id: string, name: string) => {
      mkdirSync(path.join(folder(id), 'cli'), { recursive: true })
      writeFileSync(path.join(folder(id), 'cli', 'auth.json'), JSON.stringify({ trae: { refresh_token: 'r', user_name: name } }))
    }
    const ids = () => accounts.list().accounts.filter((account) => account.agent === 'trae').map((account) => account.id)
    const first = (await accounts.add('trae', null)).account
    signInAs(first.id, 'alice')
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toEqual([['trae', first.id, false]]))
    // The next sign-in was offered the browser's session of the first and took it: a second slot for alice.
    const second = (await accounts.add('trae', null)).account
    signInAs(second.id, 'alice')
    exits.shift()?.()
    await vi.waitFor(() => expect(duplicates).toEqual([['trae', first.id]]))
    expect(ids()).toEqual(['default', first.id])
    expect(existsSync(folder(second.id))).toBe(false)
    expect(touched).toEqual([['trae', first.id, false], ['trae', second.id, true]])
    // Someone else is kept, and says nothing.
    const third = (await accounts.add('trae', null)).account
    signInAs(third.id, 'bob')
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toHaveLength(3))
    expect(ids()).toEqual(['default', first.id, third.id])
    expect(duplicates).toHaveLength(1)
    // Signing in again to alice's own account, as alice, is not a duplicate of itself.
    await accounts.login('trae', first.id)
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toHaveLength(4))
    expect(ids()).toContain(first.id)
    expect(duplicates).toHaveLength(1)
    // Nor does an account that is another's twin only by a missing name count: no name, no match.
    const nameless = (await accounts.add('trae', null)).account
    mkdirSync(path.join(folder(nameless.id), 'cli'), { recursive: true })
    writeFileSync(path.join(folder(nameless.id), 'cli', 'auth.json'), JSON.stringify({ trae: { refresh_token: 'r' } }))
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toHaveLength(5))
    expect(ids()).toContain(nameless.id)
    expect(duplicates).toHaveLength(1)
    await settled(accounts)
  })

  it('drops an account whose first sign-in ended without it signed in, and keeps one that signed in or one signing in again', async () => {
    const traeOwn = path.join(root, 'own-trae')
    mkdirSync(path.join(traeOwn, 'cli'), { recursive: true })
    vi.stubEnv('TRAE_HOME', traeOwn)
    const accounts = store()
    await accounts.load()
    const folder = (id: string) => path.join(root, 'agent-accounts', 'trae', id)
    const trae = () => accounts.list().accounts.filter((account) => account.agent === 'trae').map((account) => account.id)
    const signInAs = (id: string) => {
      mkdirSync(path.join(folder(id), 'cli'), { recursive: true })
      writeFileSync(path.join(folder(id), 'cli', 'auth.json'), JSON.stringify({ trae: { refresh_token: 'r', user_name: id } }))
    }
    // Cancelled: the terminal ended and nothing was signed in. The name, its links and its folder go.
    const cancelled = (await accounts.add('trae', 'cancelled')).account
    expect(trae()).toContain(cancelled.id)
    expect(existsSync(folder(cancelled.id))).toBe(true)
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toEqual([['trae', cancelled.id, true]]))
    expect(trae()).toEqual(['default'])
    expect(existsSync(folder(cancelled.id))).toBe(false)
    // Signed in: kept.
    const kept = (await accounts.add('trae', 'kept')).account
    signInAs(kept.id)
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toHaveLength(2))
    expect(trae()).toEqual(['default', kept.id])
    // Signing in again to an account that exists never removes it, whatever happens.
    await accounts.login('trae', kept.id)
    rmSync(path.join(folder(kept.id), 'cli', 'auth.json'))
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toHaveLength(3))
    expect(trae()).toEqual(['default', kept.id])
    expect(existsSync(folder(kept.id))).toBe(true)
    // The user's own account is not the sign-in's to drop; the unsaved list entry for it stays.
    expect(trae()).toContain('default')
    // What the sign-in's links led to is untouched.
    expect(existsSync(traeOwn)).toBe(true)
    await settled(accounts)
  })

  it('keeps an account whose first sign-in could not be checked, as while its CLI is being updated', async () => {
    const traeOwn = path.join(root, 'own-trae')
    mkdirSync(path.join(traeOwn, 'cli'), { recursive: true })
    vi.stubEnv('TRAE_HOME', traeOwn)
    const accounts = store()
    await accounts.load()
    const added = (await accounts.add('trae', 'updating')).account
    const release = agentCliAccess.reserve('trae')
    try {
      exits.shift()?.()
      await vi.waitFor(() => expect(touched).toEqual([['trae', added.id, false]]))
    } finally {
      release()
    }
    expect(accounts.exists('trae', added.id)).toBe(true)
    expect(existsSync(path.join(root, 'agent-accounts', 'trae', added.id))).toBe(true)
    await settled(accounts)
  })

  it('does not drop an unsigned account that a conversation has come to run on, or that is being signed in to again, by the time its first sign-in is judged', async () => {
    const traeOwn = path.join(root, 'own-trae')
    mkdirSync(path.join(traeOwn, 'cli'), { recursive: true })
    vi.stubEnv('TRAE_HOME', traeOwn)
    let inUse = false
    const accounts = store({ inUse: (agent) => inUse && agent === 'trae' })
    await accounts.load()
    const folder = (id: string) => path.join(root, 'agent-accounts', 'trae', id)
    // A conversation is on the account when its first sign-in ends without it signed in: it stays.
    const busy = (await accounts.add('trae', 'busy')).account
    inUse = true
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toEqual([['trae', busy.id, false]]))
    expect(accounts.exists('trae', busy.id)).toBe(true)
    expect(existsSync(folder(busy.id))).toBe(true)
    // Another sign-in to it begins before the first one is judged: the first does not take the account from it.
    inUse = false
    const again = (await accounts.add('trae', 'again')).account
    const first = exits.shift()!
    // Its second sign-in is refused while the first is running, so the first is judged alone.
    await expect(accounts.login('trae', again.id)).rejects.toMatchObject({ reason: 'account-login-running' })
    first()
    await vi.waitFor(() => expect(touched).toEqual([['trae', busy.id, false], ['trae', again.id, true]]))
    expect(accounts.exists('trae', again.id)).toBe(false)
    expect(existsSync(folder(again.id))).toBe(false)
    await settled(accounts)
  })

  it('knows the terminal of an account\'s running sign-in, and of no other, nor once it is over', async () => {
    const traeOwn = path.join(root, 'own-trae')
    mkdirSync(path.join(traeOwn, 'cli'), { recursive: true })
    vi.stubEnv('TRAE_HOME', traeOwn)
    const accounts = store()
    await accounts.load()
    expect(accounts.loginTerminal('trae', 'default')).toBeNull()
    const added = (await accounts.add('trae', 'one')).account
    // The terminal the sign-in was started in (the store's test double names them t1, t2, ...).
    expect(accounts.loginTerminal('trae', added.id)).toBe('t1')
    expect(accounts.loginTerminal('trae', 'nobody')).toBeNull()
    expect(accounts.loginTerminal('claude', added.id)).toBeNull()
    // Over: signed in, so kept, and no terminal to ask for an address any more.
    mkdirSync(path.join(root, 'agent-accounts', 'trae', added.id, 'cli'), { recursive: true })
    writeFileSync(path.join(root, 'agent-accounts', 'trae', added.id, 'cli', 'auth.json'), JSON.stringify({ trae: { refresh_token: 'r', user_name: 'one' } }))
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toHaveLength(1))
    expect(accounts.loginTerminal('trae', added.id)).toBeNull()
    // Signing in again to it has its own terminal.
    await accounts.login('trae', added.id)
    expect(accounts.loginTerminal('trae', added.id)).toBe('t2')
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toHaveLength(2))
    expect(accounts.loginTerminal('trae', added.id)).toBeNull()
    await settled(accounts)
  })

  it('takes TRAE accounts in turn, the one that ran out longest ago first, when nothing says how much each has left', async () => {
    const traeOwn = path.join(root, 'own-trae')
    mkdirSync(path.join(traeOwn, 'cli'), { recursive: true })
    vi.stubEnv('TRAE_HOME', traeOwn)
    const accounts = store()
    await accounts.load()
    await accounts.startInitialCheck()
    for (let i = 0; i < 3; i++) await accounts.add('trae', null)
    const ids = ['work', 'spare', 'extra']
    for (const id of ids) {
      mkdirSync(path.join(root, 'agent-accounts', 'trae', id, 'cli'), { recursive: true })
      writeFileSync(path.join(root, 'agent-accounts', 'trae', id, 'cli', 'auth.json'), JSON.stringify({ trae: { refresh_token: 'r' } }))
    }
    exits.splice(0).forEach((exit) => exit())
    await vi.waitFor(() => expect(touched).toHaveLength(3))
    await accounts.activate('trae', 'work')
    expect(accounts.switchFrom('trae', 'work', [], NOW)).toBe('spare')
    // The first account is not handed back while a third has not been tried.
    expect(accounts.switchFrom('trae', 'spare', [], NOW + 1)).toBe('extra')
    expect(accounts.switchFrom('trae', 'extra', [], NOW + 2)).toBe('work')
    expect(accounts.switchFrom('trae', 'work', [], NOW + 3)).toBe('spare')
    await settled(accounts)
  })

  describe('usage identity of a slot checked while it changes hands', () => {
    const defer = <T,>() => {
      let resolve!: (value: T) => void
      let reject!: (error: unknown) => void
      const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
      return { promise, resolve, reject }
    }
    const trae = async (deps: Partial<AccountDeps> = {}) => {
      const traeOwn = path.join(root, 'own-trae')
      mkdirSync(path.join(traeOwn, 'cli'), { recursive: true })
      vi.stubEnv('TRAE_HOME', traeOwn)
      const accounts = store(deps)
      await accounts.load()
      await accounts.startInitialCheck()
      const added = (await accounts.add('trae', null)).account
      const folder = path.join(root, 'agent-accounts', 'trae', added.id)
      const auth = (user_name: string | null, user_id: string | null, signed = true) => {
        mkdirSync(path.join(folder, 'cli'), { recursive: true })
        writeFileSync(path.join(folder, 'cli', 'auth.json'), JSON.stringify({ trae: { ...(signed ? { refresh_token: 'r' } : {}), user_name, user_id } }))
      }
      auth('alice', 'id-1')
      exits.shift()?.()
      await vi.waitFor(() => expect(touched).toEqual([['trae', added.id, false]]))
      const slot = () => accounts.homes().find((entry) => entry.agent === 'trae' && entry.id === added.id)!
      return { accounts, added, folder, auth, slot }
    }

    const wallet = (balance: string): UsageReading => ({
      signedIn: true, windows: [], plan: null, wallet: { balance, hasCredits: true, unlimited: false }
    })

    it.each(['new owner', 'alice', null])('clears the cached wallet before announcing a change to %s', async (name) => {
      const next = defer<UsageReading>()
      const started = defer<void>()
      const source = vi.fn<() => Promise<UsageReading>>()
        .mockResolvedValueOnce(wallet('101'))
        .mockImplementationOnce(() => { started.resolve(); return next.promise })
      const events: Array<AgentUsage | AgentAccounts> = []
      const { accounts, added, auth } = await trae({
        usageIdentityChanged: (...args) => service.invalidateIdentity(...args),
        changed: (list) => events.push(list)
      })
      const service = new UsageService({ trae: source }, (entry) => events.push(entry), Date.now, {}, () => accounts.homes())
      const row = () => accountUsage(service.list(), 'trae', added.id)
      await service.readAccount('trae', added.id)
      expect(row()?.wallet?.balance).toBe('101')
      events.length = 0

      auth(name, 'id-2')
      await accounts.refresh('trae')
      expect(events).toEqual([
        expect.objectContaining({ agent: 'trae', account: added.id, windows: [], plan: null }),
        expect.objectContaining({ accounts: expect.arrayContaining([
          expect.objectContaining({ agent: 'trae', id: added.id, signedIn: true, email: name ?? 'alice' })
        ]) })
      ])
      expect(row()?.wallet).toBeUndefined()
      expect(source).toHaveBeenCalledTimes(1)

      const request = service.readAccount('trae', added.id)
      await started.promise
      expect(row()?.wallet).toBeUndefined()
      next.reject(new Error('fixture network failure'))
      await request
      expect(row()).toMatchObject({ status: 'error' })
      expect(row()?.wallet).toBeUndefined()
      const output = JSON.stringify(events) + readFileSync(path.join(root, 'agent-accounts.json'), 'utf8')
      expect(output).not.toMatch(/id-[12]/)
    })

    it('drops a late wallet from notifications and RPC replies after a background switch', async () => {
      const late = defer<UsageReading>()
      const started = defer<void>()
      let server: RpcServer | undefined
      const { accounts, added, auth } = await trae({
        usageIdentityChanged: (...args) => service.invalidateIdentity(...args),
        changed: (list) => server?.broadcast('accounts.changed', { accounts: list })
      })
      const service = new UsageService({
        trae: async (home) => {
          if (!home) return wallet('707')
          started.resolve()
          return late.promise
        }
      }, (entry) => server?.connections.forEach((connection) => {
        if (usageReadable(connection.usageKinds, entry)) connection.notify('usage.changed', { usage: entry })
      }), Date.now, {}, () => accounts.homes())
      const handlers: Pick<RpcHandlers, 'system.hello' | 'usage.list' | 'usage.refresh'> = {
        'system.hello': () => ({ protocolVersion: PROTOCOL_VERSION, serverVersion: 'test' }),
        'usage.list': ({ windowKinds }, connection) => readableUsage(connection.usageKinds, windowKinds, service.list()),
        'usage.refresh': async ({ windowKinds }, connection) => readableUsage(connection.usageKinds, windowKinds, await service.requestRefresh())
      }
      server = await startRpcServer({ port: 0, token: 'fixture', handlers: handlers as RpcHandlers })
      const client = await connectRpc(coreUrl({ port: server.port, token: 'fixture' }))
      try {
        const events: Array<AgentUsage | AgentAccounts> = []
        client.on('usage.changed', ({ usage }) => { if (usage.account === added.id) events.push(usage) })
        client.on('accounts.changed', ({ accounts }) => events.push(accounts))
        const refresh = client.call('usage.refresh', {})
        await started.promise
        auth('new owner', 'id-2')
        await accounts.refresh('trae')
        const during = await client.call('usage.list', {})
        late.resolve(wallet('101'))
        const after = await refresh
        for (const list of [during, after, await client.call('usage.list', {})]) {
          expect(accountUsage(list, 'trae', added.id)?.wallet).toBeUndefined()
          expect(accountUsage(list, 'trae', 'default')?.wallet?.balance).toBe('707')
        }
        expect(events).toEqual([
          expect.objectContaining({ agent: 'trae', account: added.id }),
          expect.objectContaining({ accounts: expect.arrayContaining([
            expect.objectContaining({ id: added.id, email: 'new owner' })
          ]) })
        ])
        expect(JSON.stringify([events, during, after])).not.toMatch(/id-[12]/)
      } finally {
        late.resolve(wallet('101'))
        await service.stop()
        client.close()
        await server.close()
      }
    })

    it('uses the new identity once when the usage read detects the switch itself', async () => {
      const source = vi.fn<() => Promise<UsageReading>>().mockResolvedValueOnce(wallet('101')).mockResolvedValueOnce(wallet('202'))
      const entries: AgentUsage[] = []
      const { accounts, added, auth } = await trae({
        usageIdentityChanged: (...args) => service.invalidateIdentity(...args)
      })
      const service = new UsageService({ trae: source }, (entry) => entries.push(entry), Date.now, {}, () => accounts.homes())
      await service.readAccount('trae', added.id)
      auth(null, 'id-2')
      await service.readAccount('trae', added.id)
      expect(entries.map((entry) => entry.wallet?.balance)).toEqual(['101', undefined, '202'])
      expect(source).toHaveBeenCalledTimes(2)
    })

    it('keeps stale usage through a rename or unreadable login, and clears it on confirmed logout', async () => {
      const events: Array<AgentUsage | AgentAccounts> = []
      const { accounts, added, auth, folder } = await trae({
        usageIdentityChanged: (...args) => service.invalidateIdentity(...args),
        changed: (list) => events.push(list)
      })
      const source = vi.fn().mockResolvedValueOnce(wallet('101')).mockRejectedValue(new Error('fixture network failure'))
      const service = new UsageService({ trae: source }, (entry) => events.push(entry), Date.now, {}, () => accounts.homes())
      const read = () => service.readAccount('trae', added.id)
      const row = () => accountUsage(service.list(), 'trae', added.id)
      await read()

      auth('renamed', 'id-1')
      await accounts.refresh('trae')
      expect(row()?.wallet?.balance).toBe('101')
      writeFileSync(path.join(folder, 'cli', 'auth.json'), '{')
      await accounts.refresh('trae')
      await read()
      expect(row()).toMatchObject({ status: 'error', wallet: { balance: '101' } })
      expect(accounts.list().accounts.find((account) => account.id === added.id)).toMatchObject({ signedIn: true, email: 'renamed' })

      events.length = 0
      auth(null, null, false)
      await accounts.refresh('trae')
      expect(events).toEqual([
        expect.objectContaining({ agent: 'trae', account: added.id, status: 'signed-out' }),
        expect.objectContaining({ accounts: expect.arrayContaining([
          expect.objectContaining({ id: added.id, signedIn: false })
        ]) })
      ])
      expect(row()?.wallet).toBeUndefined()
      expect(source).toHaveBeenCalledTimes(2)
    })

    it('keeps a removed account out of usage when its last query finishes late', async () => {
      const started = defer<void>()
      const result = defer<UsageReading>()
      const entries: AgentUsage[] = []
      let service: UsageService
      const { accounts, added } = await trae({
        usageIdentityChanged: (...args) => service.invalidateIdentity(...args),
        accountChanged: (agent, id, removed) => {
          touched.push([agent, id, removed])
          if (removed) service.forget(agent, id)
        }
      })
      const source = vi.fn<() => Promise<UsageReading>>()
        .mockResolvedValueOnce(wallet('101'))
        .mockImplementationOnce(() => { started.resolve(); return result.promise })
      service = new UsageService({ trae: source }, (entry) => entries.push(entry), Date.now, {}, () => accounts.homes())
      await service.readAccount('trae', added.id)
      const pending = service.readAccount('trae', added.id)
      await started.promise
      await accounts.remove('trae', added.id)
      result.resolve(wallet('102'))
      await pending
      expect(service.list()).toEqual([])
      expect(entries.map((entry) => entry.wallet?.balance)).toEqual(['101'])
    })
    // The display name is the account's label; the id its own file keeps is who it is, for the
    // store's usage comparison.
    it('compares by the sign-in’s user id, not by a display name that can be renamed or shared', async () => {
      const { accounts, added, auth, slot } = await trae()
      expect(await slot().identify!()).toMatchObject({ exists: true, identity: 'id-1', signedIn: true })
      auth('renamed', 'id-1')
      expect(await slot().identify!()).toMatchObject({ identity: 'id-1', signedIn: true })
      auth('alice-again', 'id-2')
      expect(await slot().identify!()).toMatchObject({ identity: 'id-2', signedIn: true })
      expect(accounts.list().accounts.find((account) => account.id === added.id)?.email).toBe('alice-again')
      await settled(accounts)
    })

    it('does not let an older identity check put back a sign-in or name a newer one has replaced', async () => {
      const usageIdentityChanged = vi.fn()
      const { accounts, added, auth, slot } = await trae({ usageIdentityChanged })
      const adapter = adapters.adapterOf('trae')
      const support = adapter.accounts!
      const original = support.checkIdentity!
      const held = defer<void>()
      const resume = defer<void>()
      let first = true
      vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'trae'
        ? { ...adapter, accounts: { ...support, checkIdentity: async (home) => {
            const result = await original(home)
            if (first) {
              first = false
              held.resolve()
              await resume.promise
            }
            return result
          } } }
        : originalAdapterOf(agent))
      const older = slot().identify!()
      await held.promise
      auth(null, null, false)
      expect(await slot().identify!()).toMatchObject({ exists: true, identity: null, signedIn: false })
      resume.resolve()
      await older
      expect(usageIdentityChanged).toHaveBeenCalledExactlyOnceWith('trae', added.id, false, undefined)
      expect(accounts.list().accounts.find((account) => account.id === added.id)).toMatchObject({ signedIn: false })
      expect(await slot().identify!()).toMatchObject({ signedIn: false })
      await settled(accounts)
    })

    it('keeps the name a newer check read when an older one was reading the previous sign-in', async () => {
      const usageIdentityChanged = vi.fn()
      const { accounts, added, auth, slot } = await trae({ usageIdentityChanged })
      const adapter = adapters.adapterOf('trae')
      const support = adapter.accounts!
      const original = support.checkIdentity!
      const held = defer<void>()
      const resume = defer<void>()
      let first = true
      vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'trae'
        ? { ...adapter, accounts: { ...support, checkIdentity: async (home) => {
            const result = await original(home)
            if (first) {
              first = false
              held.resolve()
              await resume.promise
            }
            return result
          } } }
        : originalAdapterOf(agent))
      const older = slot().identify!()
      await held.promise
      // The same slot signed in as someone else before the older check came back.
      auth('new-owner', 'id-2')
      expect(await slot().identify!()).toMatchObject({ identity: 'id-2', signedIn: true })
      resume.resolve()
      await older
      expect(usageIdentityChanged).toHaveBeenCalledExactlyOnceWith('trae', added.id, true, undefined)
      expect(accounts.list().accounts.find((account) => account.id === added.id)?.email).toBe('new-owner')
      expect(await slot().identify!()).toMatchObject({ identity: 'id-2' })
      await settled(accounts)
    })

    it('does not reinsert an account a check read before it was removed', async () => {
      const { accounts, added, folder, auth, slot } = await trae()
      const adapter = adapters.adapterOf('trae')
      const support = adapter.accounts!
      const original = support.checkIdentity!
      const held = defer<void>()
      const resume = defer<void>()
      vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'trae'
        ? { ...adapter, accounts: { ...support, checkIdentity: async (home) => {
            const result = await original(home)
            held.resolve()
            await resume.promise
            return result
          } } }
        : originalAdapterOf(agent))
      const check = slot().identify!()
      await held.promise
      auth('changed-during-remove', 'id-2')
      await accounts.remove('trae', added.id)
      resume.resolve()
      await check
      expect(accounts.exists('trae', added.id)).toBe(false)
      expect(JSON.parse(readFileSync(path.join(root, 'agent-accounts.json'), 'utf8')).accounts.some((account: { id: string }) => account.id === added.id)).toBe(false)
      expect(existsSync(folder)).toBe(false)
      await settled(accounts)
    })
  })

  it('removes an account, its links and folder, never what they lead to, and falls back to the user’s own', async () => {
    const accounts = store()
    await accounts.load()
    await accounts.add('claude', null)
    claudeSignedIn('work')
    await accounts.activate('claude', 'work')
    writeFileSync(path.join(own, 'projects', 'kept.jsonl'), '{}')
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toEqual([['claude', 'work', false]]))
    await accounts.remove('claude', 'work')
    expect(existsSync(path.join(root, 'agent-accounts', 'claude', 'work'))).toBe(false)
    expect(existsSync(path.join(own, 'projects', 'kept.jsonl'))).toBe(true)
    expect(accounts.activeOf('claude')).toBe('default')
    expect(touched.at(-1)).toEqual(['claude', 'work', true])
    await expect(accounts.remove('claude', 'default')).rejects.toMatchObject({ reason: 'account-default' })
  })

  it('reads today’s WorkBuddy check-in for the account, caches it for the day, and claims it once', async () => {
    vi.stubEnv('CODEBUDDY_CONFIG_DIR', path.join(root, 'own-codebuddy'))
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2026-12-08T16:30:00Z'))
    const kept = new Map<string, CredentialRecord>()
    const credentials = {
      get: (provider: string, instance: string) => kept.get(`${provider}/${instance}`) ?? null,
      set: async (provider: string, instance: string, record: CredentialRecord) => { kept.set(`${provider}/${instance}`, record) },
      delete: async (provider: string, instance: string) => { kept.delete(`${provider}/${instance}`) }
    }
    const adapter = adapters.adapterOf('workbuddy')
    let claimed = false
    const status = vi.fn(async () => ({ active: true, checkedIn: claimed, streakDays: claimed ? 4 : 3 }))
    const claimToday = vi.fn(async () => {
      claimed = true
      return { claimed: true as const, credit: 100, streakDays: 4 }
    })
    vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'workbuddy'
      ? {
          ...adapter,
          accounts: {
            ...adapter.accounts!,
            checkin: {
              timezone: 'Asia/Shanghai',
              status,
              claim: claimToday
            }
          }
        }
      : originalAdapterOf(agent))
    const accounts = new AgentAccountStore(path.join(root, 'agent-accounts.json'), path.join(root, 'agent-accounts'), {
      signIn: async () => ({ id: 'sign-in' } as unknown as Terminal), waitForExit: async () => 0, accountChanged: () => {},
      changed: () => {}, newId: () => ids.shift() ?? 'extra', signOut: async () => {}, credentials
    })
    await accounts.load()
    const cn = (await accounts.add('workbuddy', '国内', { apiKey: 'wb-cn-key', edition: 'china' })).account.id
    const intl = (await accounts.add('workbuddy', 'Intl', { apiKey: 'wb-intl-key', edition: 'international' })).account.id
    // No token: nothing to read, and the international site has no check-in at all.
    expect(await accounts.checkinStatus('workbuddy', cn)).toMatchObject({ state: 'missing', day: null, timezone: 'Asia/Shanghai' })
    expect(await accounts.checkinStatus('workbuddy', intl)).toMatchObject({ state: 'unsupported', day: null, timezone: 'Asia/Shanghai' })
    await accounts.setCredits('workbuddy', cn, { token: 'tok-cn', userId: 'user-7' })
    const today = await accounts.checkinStatus('workbuddy', cn)
    expect(today).toMatchObject({ state: 'available', day: '2026-12-09', timezone: 'Asia/Shanghai', streakDays: 3 })
    // The same day and token answers from the reading already held; a new token asks again.
    expect(await accounts.checkinStatus('workbuddy', cn)).toBe(today)
    expect(status).toHaveBeenCalledTimes(1)
    await accounts.setCredits('workbuddy', cn, { token: 'tok-cn-2', userId: 'user-7' })
    expect(await accounts.checkinStatus('workbuddy', cn)).toMatchObject({ state: 'available' })
    expect(status).toHaveBeenCalledTimes(2)
    claimToday.mockRejectedValueOnce(new UsageFetchError('request-failed', 'private-token', { serviceCode: 5000 }))
    const failed = await accounts.claimCheckin('workbuddy', cn)
    expect(failed).toMatchObject({ outcome: 'failed', status: { error: 'request-failed', serviceCode: 5000 } })
    expect(JSON.stringify(failed)).not.toContain('private-token')
    expect(status).toHaveBeenCalledTimes(2)
    const claim = await accounts.claimCheckin('workbuddy', cn)
    expect(claim).toMatchObject({ outcome: 'claimed', credit: 100, status: { state: 'checked-in', day: '2026-12-09', streakDays: 4 } })
    expect(await accounts.checkinStatus('workbuddy', cn)).toMatchObject({ state: 'checked-in' })

    // An old response must not refill the cache after the account's credentials change.
    await accounts.setCredits('workbuddy', cn, { token: 'tok-cn-2', userId: 'user-8' })
    let release = () => {}
    const started = new Promise<void>((resolve) => {
      status.mockImplementationOnce(async () => {
        await new Promise<void>((finish) => { release = finish; resolve() })
        return { active: true, checkedIn: true, streakDays: 99 }
      })
    })
    const oldRead = accounts.checkinStatus('workbuddy', cn)
    await started
    await accounts.setCredits('workbuddy', cn, { token: 'tok-cn-2', userId: 'user-9' })
    release()
    await oldRead
    status.mockResolvedValueOnce({ active: true, checkedIn: false, streakDays: 1 })
    expect(await accounts.checkinStatus('workbuddy', cn)).toMatchObject({ state: 'available', streakDays: 1 })
    const replacedAt = accounts.list().accounts.find((account) => account.id === cn)?.creditsUpdatedAt
    await accounts.clearCredits('workbuddy', cn)
    const restored = await accounts.setCredits('workbuddy', cn, { token: 'tok-cn-3', userId: 'user-10' })
    expect(restored.creditsUpdatedAt).not.toBe(replacedAt)
    await settled(accounts)
    vi.useRealTimers()
  })

  it('reads and claims a TRAE account’s check-in with its own sign-in, only at the China site, and keeps the switch off until turned on', async () => {
    const traeOwn = path.join(root, 'own-trae')
    vi.stubEnv('TRAE_HOME', traeOwn)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.parse('2026-12-08T16:30:00Z'))
    const signIn = (home: string, trae: Record<string, unknown>) => {
      mkdirSync(path.join(home, 'cli'), { recursive: true })
      writeFileSync(path.join(home, 'cli', 'auth.json'), JSON.stringify({ trae: { refresh_token: 'r', ...trae } }))
    }
    signIn(traeOwn, { access_token: 'jwt-own', region: 'CN', user_name: 'me', user_id: 'user-a' })
    const adapter = adapters.adapterOf('trae')
    let claimed = false
    const read: string[] = []
    const status = vi.fn(async (auth: { token: string }) => { read.push(auth.token); return { active: true, checkedIn: claimed, streakDays: null } })
    const claimToday = vi.fn(async (): Promise<CheckinClaim> => { claimed = true; return { claimed: true, credit: 100, streakDays: null } })
    vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'trae'
      ? { ...adapter, accounts: { ...adapter.accounts!, checkin: { timezone: 'Asia/Shanghai', status, claim: claimToday } } }
      : originalAdapterOf(agent))
    const told: Array<[string, string]> = []
    const accounts = store({ checkinChanged: (_agent, id, status) => told.push([id, status.state]) })
    await accounts.load()
    const abroad = (await accounts.add('trae', 'abroad', undefined, 'intl')).account.id
    signIn(path.join(root, 'agent-accounts', 'trae', abroad), { access_token: 'jwt-sg', region: 'SG' })
    exits.splice(0).forEach((exit) => exit())
    await vi.waitFor(() => expect(touched).toHaveLength(1))
    const own = accounts.list().accounts.find((account) => account.agent === 'trae' && account.id === 'default')!
    // Off until the user turns it on; an account of the international site has no switch to show.
    expect(own.checkin).toBe(false)
    expect(own.credits).toBeUndefined()
    expect(accounts.list().accounts.find((account) => account.id === abroad)?.checkin).toBeUndefined()
    expect(accounts.claimsCheckin('trae', 'default')).toBe(false)
    // Until the user turns TRAE's check-in on, nothing reads the sign-in for it or asks the service.
    expect(accounts.list().checkinAgents).toEqual([])
    await expect(accounts.checkinStatus('trae', 'default')).rejects.toMatchObject({ reason: 'account-checkin-disabled' })
    await expect(accounts.claimCheckin('trae', 'default')).rejects.toMatchObject({ reason: 'account-checkin-disabled' })
    await expect(accounts.setCheckin('trae', 'default', true)).rejects.toMatchObject({ reason: 'account-checkin-disabled' })
    expect(await accounts.checkinAuth('trae', 'default')).toBeNull()
    expect(read).toEqual([])
    expect((await accounts.setCheckinEnabled('trae', true)).checkinAgents).toEqual(['trae'])

    expect(await accounts.checkinStatus('trae', 'default')).toMatchObject({ state: 'available', day: '2026-12-09', timezone: 'Asia/Shanghai' })
    expect(read).toEqual(['jwt-own'])
    expect(told).toEqual([['default', 'available']])
    // Read again from the sign-in each time: the token its CLI renewed is the one asked with.
    signIn(traeOwn, { access_token: 'jwt-own-2', region: 'CN', user_name: 'me', user_id: 'user-a' })
    await accounts.checkinStatus('trae', 'default')
    expect(read).toEqual(['jwt-own', 'jwt-own-2'])
    expect(await accounts.checkinStatus('trae', abroad)).toMatchObject({ state: 'unsupported' })
    expect(await accounts.claimCheckin('trae', abroad)).toMatchObject({ outcome: 'failed', status: { state: 'unsupported' } })
    expect(read).toEqual(['jwt-own', 'jwt-own-2'])

    await expect(accounts.setCheckin('trae', abroad, true)).rejects.toMatchObject({ reason: 'account-checkin-unsupported' })
    expect((await accounts.setCheckin('trae', 'default', true)).checkin).toBe(true)
    expect(accounts.claimsCheckin('trae', 'default')).toBe(true)
    expect(await accounts.checkinAuth('trae', 'default')).toMatchObject({ origin: 'https://api.trae.cn', token: 'jwt-own-2' })
    expect(await accounts.checkinClaimAuth('trae', 'default')).toMatchObject({ token: 'jwt-own-2', userId: 'user-a' })

    const claim = await accounts.claimCheckin('trae', 'default')
    expect(claim).toMatchObject({ outcome: 'claimed', credit: 100, status: { state: 'checked-in', day: '2026-12-09' } })
    expect(await accounts.checkinStatus('trae', 'default')).toMatchObject({ state: 'checked-in' })
    expect(status).toHaveBeenCalledTimes(3)
    // The next day, a claim this computer cannot make is kept as an open day it cannot claim.
    vi.setSystemTime(Date.parse('2026-12-09T16:30:00Z'))
    claimed = false
    claimToday.mockResolvedValueOnce({ claimed: false, reason: 'device-missing' })
    signIn(traeOwn, { access_token: 'jwt-own-3', region: 'CN', user_name: 'me', user_id: 'user-a' })
    expect(await accounts.claimCheckin('trae', 'default')).toMatchObject({ outcome: 'device-missing', status: { state: 'available', blocked: 'device-missing' } })
    // Signed out: nothing to read with.
    signIn(traeOwn, { access_token: '', region: 'CN' })
    expect(await accounts.checkinStatus('trae', 'default')).toMatchObject({ state: 'missing' })
    // The user's own account has no saved site: signed in abroad, its sign-in says there is no check-in to turn on.
    signIn(traeOwn, { access_token: 'jwt-own-sg', region: 'SG' })
    expect(await accounts.checkinStatus('trae', 'default')).toMatchObject({ state: 'unsupported' })
    await expect(accounts.setCheckin('trae', 'default', true)).rejects.toMatchObject({ reason: 'account-checkin-unsupported' })
    // An encrypted sign-in has no token to read: it says so, not that its site has none.
    signIn(traeOwn, { access_token: 'jwt-own-4', region: 'CN', user_name: 'me', user_id: 'user-a' })
    mkdirSync(path.join(traeOwn, 'cli', 'secrets'), { recursive: true })
    writeFileSync(path.join(traeOwn, 'cli', 'secrets', 'traecli_auth.age'), 'fixture')
    expect(await accounts.checkinStatus('trae', 'default')).toMatchObject({ state: 'unsupported', unsupported: 'sign-in' })
    await expect(accounts.setCheckin('trae', 'default', true)).rejects.toThrow('加密登录的账号暂不支持每日签到')
    rmSync(path.join(traeOwn, 'cli', 'secrets'), { recursive: true })
    // Kept across a restart, off by the user's say.
    expect((await accounts.setCheckin('trae', 'default', false)).checkin).toBe(false)
    const again = store()
    await again.load()
    expect(again.list().accounts.find((account) => account.agent === 'trae' && account.id === 'default')?.checkin).toBe(false)
    expect(again.list().checkinAgents).toEqual(['trae'])
    await settled(accounts)
    vi.useRealTimers()
  })

  it.each([false, true])('drops a manual TRAE check-in if disabled during sign-in loading (re-enabled: %s)', async (reenabled) => {
    const adapter = adapters.adapterOf('trae')
    const started = deferred<void>()
    const auth = deferred<CreditsAuth>()
    const claim = vi.fn(async (): Promise<CheckinClaim> => ({ claimed: true, credit: 100, streakDays: null }))
    vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'trae'
      ? { ...adapter, accounts: {
        ...adapter.accounts!,
        checkinAuth: () => { started.resolve(); return auth.promise },
        checkin: { timezone: 'Asia/Shanghai', status: async () => null, claim }
      } }
      : originalAdapterOf(agent))
    const checkinChanged = vi.fn()
    const accounts = store({ checkinChanged })
    await accounts.setCheckinEnabled('trae', true)
    const pending = accounts.claimCheckin('trae', 'default')
    await started.promise
    await accounts.setCheckinEnabled('trae', false)
    if (reenabled) await accounts.setCheckinEnabled('trae', true)
    auth.resolve({ origin: 'https://example.invalid', token: 'test-token', userId: 'user-a' })

    await expect(pending).rejects.toMatchObject({ reason: 'account-checkin-disabled' })
    expect(claim).not.toHaveBeenCalled()
    expect(checkinChanged).not.toHaveBeenCalled()
  })

  it('keeps a completed TRAE check-in when older page and background readings come back unclaimed', async () => {
    const adapter = adapters.adapterOf('trae')
    const auth = { origin: 'https://example.invalid', token: 'test-token', userId: 'user-a' }
    let signedIn = auth
    const started = deferred<void>()
    const reading = deferred<CheckinReading>()
    const openDay = { active: true, checkedIn: false, streakDays: null }
    vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'trae'
      ? { ...adapter, accounts: {
        ...adapter.accounts!,
        checkinAuth: async () => signedIn,
        checkin: { timezone: 'Asia/Shanghai', status: () => { started.resolve(); return reading.promise }, claim: async () => ({ claimed: true, credit: 100, streakDays: null }) }
      } }
      : originalAdapterOf(agent))
    const checkinChanged = vi.fn()
    const accounts = store({ checkinChanged })
    await accounts.setCheckinEnabled('trae', true)
    await accounts.setCheckin('trae', 'default', true)
    const pending = accounts.checkinStatus('trae', 'default')
    await started.promise
    signedIn = { ...auth, token: 'renewed-token' }
    accounts.recordCheckin('trae', 'default', signedIn, { claim: { claimed: true, credit: 100, streakDays: null } })
    accounts.recordCheckin('trae', 'default', auth, { reading: openDay })
    reading.resolve(openDay)

    expect(await pending).toMatchObject({ state: 'checked-in' })
    expect(await accounts.checkinStatus('trae', 'default')).toMatchObject({ state: 'checked-in' })
    expect(checkinChanged).toHaveBeenCalledExactlyOnceWith('trae', 'default', expect.objectContaining({ state: 'checked-in' }))
  })

  it('keeps a TRAE account’s daily claim to the user it was turned on for, and drops every one with the check-in switch', async () => {
    const traeOwn = path.join(root, 'own-trae')
    vi.stubEnv('TRAE_HOME', traeOwn)
    const signIn = (trae: Record<string, unknown>) => {
      mkdirSync(path.join(traeOwn, 'cli'), { recursive: true })
      writeFileSync(path.join(traeOwn, 'cli', 'auth.json'), JSON.stringify({ trae: { refresh_token: 'r', region: 'CN', ...trae } }))
    }
    signIn({ access_token: 'jwt-a', user_id: 'user-a', user_name: 'a' })
    const adapter = adapters.adapterOf('trae')
    const status = vi.fn(async () => ({ active: true, checkedIn: false, streakDays: null }))
    vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'trae'
      ? { ...adapter, accounts: { ...adapter.accounts!, checkin: { timezone: 'Asia/Shanghai', status, claim: async () => ({ claimed: true, credit: 100, streakDays: null }) } } }
      : originalAdapterOf(agent))
    const told: Array<[string, string]> = []
    const accounts = store({ checkinChanged: (_agent, id, read) => told.push([id, read.state]) })
    await accounts.load()
    await accounts.setCheckinEnabled('trae', true)
    await accounts.setCheckin('trae', 'default', true)
    expect(accounts.claimsCheckin('trae', 'default')).toBe(true)
    expect(await accounts.checkinClaimAuth('trae', 'default')).toMatchObject({ token: 'jwt-a', userId: 'user-a' })
    // Kept with the user, not shown: the page sees only the switch.
    expect(JSON.stringify(accounts.list())).not.toContain('user-a')

    // B signs in to the same account: A's choice claims nothing for B, and the switch reads off until B turns it on.
    signIn({ access_token: 'jwt-b', user_id: 'user-b', user_name: 'b' })
    expect(await accounts.checkinClaimAuth('trae', 'default')).toBeNull()
    await accounts.refresh('trae')
    expect(accounts.claimsCheckin('trae', 'default')).toBe(false)
    expect(accounts.list().accounts.find((account) => account.agent === 'trae' && account.id === 'default')?.checkin).toBe(false)
    expect((await accounts.setCheckin('trae', 'default', true)).checkin).toBe(true)
    expect(await accounts.checkinClaimAuth('trae', 'default')).toMatchObject({ userId: 'user-b' })

    // What the daily claim read and claimed is kept as the page's reading and told to open pages.
    const auth = (await accounts.checkinClaimAuth('trae', 'default'))!
    accounts.recordCheckin('trae', 'default', auth, { claim: { claimed: true, credit: 100, streakDays: null } })
    expect(told.at(-1)).toEqual(['default', 'checked-in'])
    expect(await accounts.checkinStatus('trae', 'default')).toMatchObject({ state: 'checked-in' })
    expect(status).not.toHaveBeenCalled()

    // Off takes every account's daily claim with it; on again claims nothing until an account is turned on again.
    expect((await accounts.setCheckinEnabled('trae', false)).checkinAgents).toEqual([])
    expect(await accounts.checkinClaimAuth('trae', 'default')).toBeNull()
    await accounts.setCheckinEnabled('trae', true)
    expect(accounts.claimsCheckin('trae', 'default')).toBe(false)
    expect(await accounts.checkinClaimAuth('trae', 'default')).toBeNull()
    await settled(accounts)
  })

  describe('non-blocking background initial verification', () => {
    it('returns from load() without waiting for external CLI checks and verifies accounts in the background', async () => {
      const qoderGate = deferred<{ email: string | null; identity: string | null; signedIn: boolean | null }>()
      const qoderCheck = vi.fn(() => qoderGate.promise)
      const qodercnCheck = vi.fn(async (): Promise<{ email: string | null; identity: string | null; signedIn: boolean | null }> => ({
        email: null, identity: null, signedIn: null
      }))
      const qoderAdapter = originalAdapterOf('qoder')
      const qodercnAdapter = originalAdapterOf('qodercn')
      vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => {
        if (agent === 'qoder') return { ...qoderAdapter, accounts: { ...qoderAdapter.accounts!, checkIdentity: qoderCheck } }
        if (agent === 'qodercn') return { ...qodercnAdapter, accounts: { ...qodercnAdapter.accounts!, checkIdentity: qodercnCheck } }
        return originalAdapterOf(agent)
      })

      const accounts = store()
      await accounts.load()
      // load() must complete without invoking slow external CLI probes.
      expect(qoderCheck).not.toHaveBeenCalled()
      expect(accounts.list().accounts.find((a) => a.agent === 'qoder' && a.id === 'default')).toMatchObject({
        signedIn: false, authState: 'checking'
      })

      let settledFlag = false
      const waitSettled = accounts.whenInitialCheckSettled().then(() => { settledFlag = true })
      const bg = accounts.startInitialCheck()
      await vi.waitFor(() => expect(qoderCheck).toHaveBeenCalledTimes(1))
      // Concurrent startup callers (UsageService / EnvironmentService) coalesce onto the running initial check.
      const concurrentUsage = accounts.homes().find((h) => h.agent === 'qoder' && h.id === 'default')!.identify!()
      const concurrentEnv = accounts.activeSignedIn('qoder')
      expect(qoderCheck).toHaveBeenCalledTimes(1)
      expect(settledFlag).toBe(false)

      // Failed/timed-out probe transitions from 'checking' to 'failed' without staying stuck.
      await vi.waitFor(() => expect(accounts.list().accounts.find((a) => a.agent === 'qodercn' && a.id === 'default')?.authState).toBe('failed'))

      qoderGate.resolve({ email: 'fast@qoder.test', identity: 'fast@qoder.test', signedIn: true })
      await Promise.all([bg, waitSettled])
      expect(settledFlag).toBe(true)
      expect(await concurrentEnv).toBe(true)
      expect(await concurrentUsage).toMatchObject({ exists: true, identity: 'fast@qoder.test', signedIn: true })
      expect(accounts.list().accounts.find((a) => a.agent === 'qoder' && a.id === 'default')).toMatchObject({
        signedIn: true, authState: 'signed-in', email: 'fast@qoder.test'
      })
      expect(changes.at(-1)?.accounts).toContainEqual(expect.objectContaining({
        agent: 'qoder', id: 'default', signedIn: true, authState: 'signed-in', email: 'fast@qoder.test'
      }))
      await settled(accounts)
    })

    it('holds auto-switching while an agent still has checking accounts, then switches once verification settles', async () => {
      const gate = deferred<boolean | null>()
      const claudeAdapter = originalAdapterOf('claude')
      vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'claude'
        ? { ...claudeAdapter, signedIn: (home) => home ? gate.promise : Promise.resolve(true) }
        : originalAdapterOf(agent))
      writeFileSync(path.join(root, 'agent-accounts.json'), JSON.stringify({
        version: 1,
        accounts: [
          { id: 'default', agent: 'claude', label: null, email: 'a@test', plan: null, createdAt: 0 },
          { id: 'spare', agent: 'claude', label: 'Spare', email: 'b@test', plan: null, createdAt: 1 }
        ],
        active: { claude: 'default' },
        autoSwitch: true
      }))

      const accounts = store()
      await accounts.load()
      const bg = accounts.startInitialCheck()
      const readings = [usage('default', 100), usage('spare', 10)]
      // Must not prematurely give up or record a failed switch while spare is still 'checking'.
      expect(accounts.switchFrom('claude', 'default', readings, NOW)).toBeNull()
      accounts.observeUsage(readings, NOW)
      expect(accounts.activeOf('claude')).toBe('default')

      gate.resolve(true)
      await bg
      accounts.observeUsage(readings, NOW)
      expect(accounts.activeOf('claude')).toBe('spare')
      await settled(accounts)
    })

    it('lets an explicit refresh supersede a slower initial check so stale identity never overwrites newer state', async () => {
      const initialGate = deferred<{ email: string | null; identity: string | null; signedIn: boolean | null }>()
      const refreshGate = deferred<{ email: string | null; identity: string | null; signedIn: boolean | null }>()
      let calls = 0
      const qoderAdapter = originalAdapterOf('qoder')
      vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'qoder'
        ? {
            ...qoderAdapter,
            accounts: {
              ...qoderAdapter.accounts!,
              checkIdentity: vi.fn((_home, options) => {
                calls += 1
                return options?.fresh ? refreshGate.promise : initialGate.promise
              })
            }
          }
        : originalAdapterOf(agent))

      const accounts = store()
      await accounts.load()
      const bg = accounts.startInitialCheck()
      await vi.waitFor(() => expect(calls).toBe(1))

      // Explicit refresh starts a fresh check instead of reusing the stale initial probe.
      const refreshing = accounts.refresh('qoder')
      await vi.waitFor(() => expect(calls).toBe(2))
      // Background startup callers arriving during an explicit refresh coalesce onto it instead of
      // superseding its token, and an earlier initial check finishing must not mark the slot failed.
      const bgUsage = accounts.homes().find((h) => h.agent === 'qoder' && h.id === 'default')!.identify!()
      const bgEnv = accounts.activeSignedIn('qoder')
      expect(calls).toBe(2)

      initialGate.resolve({ email: 'old@qoder.test', identity: 'old@qoder.test', signedIn: true })
      await Promise.resolve()
      await Promise.resolve()
      expect(accounts.list().accounts.find((a) => a.agent === 'qoder' && a.id === 'default')?.authState).toBe('checking')

      refreshGate.resolve({ email: 'new@qoder.test', identity: 'new@qoder.test', signedIn: true })
      await Promise.all([refreshing, bg, bgUsage, bgEnv])
      expect(await bgEnv).toBe(true)
      expect(accounts.list().accounts.find((a) => a.agent === 'qoder' && a.id === 'default')).toMatchObject({
        signedIn: true, authState: 'signed-in', email: 'new@qoder.test'
      })
      await settled(accounts)
    })

    it('resolves whenInitialCheckSettled per agent, replays a session limit switch after checking settles, and notifies quotaRestored', async () => {
      const slowQoder = deferred<{ email: string | null; identity: string | null; signedIn: boolean | null }>()
      const claudeSpare = deferred<boolean | null>()
      const qoderAdapter = originalAdapterOf('qoder')
      const claudeAdapter = originalAdapterOf('claude')
      vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => {
        if (agent === 'qoder') return { ...qoderAdapter, accounts: { ...qoderAdapter.accounts!, checkIdentity: () => slowQoder.promise } }
        if (agent === 'claude') return { ...claudeAdapter, signedIn: (home) => home ? claudeSpare.promise : Promise.resolve(true) }
        return originalAdapterOf(agent)
      })
      writeFileSync(path.join(root, 'agent-accounts.json'), JSON.stringify({
        version: 1,
        accounts: [
          { id: 'default', agent: 'claude', label: null, email: 'a@test', plan: null, createdAt: 0 },
          { id: 'spare', agent: 'claude', label: 'Spare', email: 'b@test', plan: null, createdAt: 1 }
        ],
        active: { claude: 'default' },
        autoSwitch: true
      }))

      const restored: string[] = []
      const accounts = store({ quotaRestored: (agent) => restored.push(agent) })
      await accounts.load()
      const bg = accounts.startInitialCheck()

      // Session limit hit while spare is still verifying and usage snapshot does not yet show exhausted.
      const nonExhaustedReadings = [usage('default', 50), usage('spare', 10)]
      expect(accounts.switchFrom('claude', 'default', nonExhaustedReadings, NOW)).toBeNull()
      expect(accounts.activeOf('claude')).toBe('default')

      claudeSpare.resolve(true)
      // Claude settles without waiting on slow Qoder.
      await accounts.whenInitialCheckSettled('claude')
      accounts.observeUsage(nonExhaustedReadings, NOW)
      expect(accounts.activeOf('claude')).toBe('spare')
      expect(restored).toEqual(['claude'])

      slowQoder.resolve({ email: 'q@test', identity: 'q@test', signedIn: true })
      await bg
      await settled(accounts)
    })

    it('clears pendingSwitchFrom on manual activate and never replays a stale switch when switching back', async () => {
      const spareGate = deferred<boolean | null>()
      const claudeAdapter = originalAdapterOf('claude')
      vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'claude'
        ? { ...claudeAdapter, signedIn: (home) => home ? spareGate.promise : Promise.resolve(true) }
        : originalAdapterOf(agent))
      writeFileSync(path.join(root, 'agent-accounts.json'), JSON.stringify({
        version: 1,
        accounts: [
          { id: 'default', agent: 'claude', label: null, email: 'a@test', plan: null, createdAt: 0 },
          { id: 'spare', agent: 'claude', label: 'Spare', email: 'b@test', plan: null, createdAt: 1 }
        ],
        active: { claude: 'default' },
        autoSwitch: true
      }))

      const restored: string[] = []
      const accounts = store({ quotaRestored: (agent) => restored.push(agent) })
      await accounts.load()
      const bg = accounts.startInitialCheck()

      // 1. Account A hits a limit while spare B is still checking.
      const nonExhaustedReadings = [usage('default', 20), usage('spare', 10)]
      expect(accounts.switchFrom('claude', 'default', nonExhaustedReadings, NOW)).toBeNull()
      expect(accounts.activeOf('claude')).toBe('default')

      // 2. User manually switches to B.
      await accounts.activate('claude', 'spare')
      expect(accounts.activeOf('claude')).toBe('spare')

      // 3. B finishes checking and usage updates arrive.
      spareGate.resolve(true)
      await bg
      accounts.observeUsage(nonExhaustedReadings, NOW)
      expect(accounts.activeOf('claude')).toBe('spare')
      expect(restored).toEqual([])

      // 4. Later, user manually switches back to A (whose quota has recovered).
      await accounts.activate('claude', 'default')
      expect(accounts.activeOf('claude')).toBe('default')

      // 5. Next usage update must keep A active and must NOT fire quotaRestored.
      accounts.observeUsage(nonExhaustedReadings, NOW)
      expect(accounts.activeOf('claude')).toBe('default')
      expect(restored).toEqual([])
      await settled(accounts)
    })

    it('clears pendingSwitchFrom when auto-switch is turned off before checking finishes', async () => {
      const spareGate = deferred<boolean | null>()
      const claudeAdapter = originalAdapterOf('claude')
      vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'claude'
        ? { ...claudeAdapter, signedIn: (home) => home ? spareGate.promise : Promise.resolve(true) }
        : originalAdapterOf(agent))
      writeFileSync(path.join(root, 'agent-accounts.json'), JSON.stringify({
        version: 1,
        accounts: [
          { id: 'default', agent: 'claude', label: null, email: 'a@test', plan: null, createdAt: 0 },
          { id: 'spare', agent: 'claude', label: 'Spare', email: 'b@test', plan: null, createdAt: 1 }
        ],
        active: { claude: 'default' },
        autoSwitch: true
      }))

      const restored: string[] = []
      const accounts = store({ quotaRestored: (agent) => restored.push(agent) })
      await accounts.load()
      const bg = accounts.startInitialCheck()

      const nonExhaustedReadings = [usage('default', 20), usage('spare', 10)]
      expect(accounts.switchFrom('claude', 'default', nonExhaustedReadings, NOW)).toBeNull()
      await accounts.setAutoSwitch(false)
      spareGate.resolve(true)
      await bg
      await accounts.setAutoSwitch(true)

      accounts.observeUsage(nonExhaustedReadings, NOW)
      expect(accounts.activeOf('claude')).toBe('default')
      expect(restored).toEqual([])
      await settled(accounts)
    })

    it('reuses defaultSignedIn in activeSignedIn only for opt-in adapters on the default slot', async () => {
      const qoderSignedIn = vi.fn(async (home?: string) => Boolean(home))
      const kiroSignedIn = vi.fn(async () => true)
      const traeSignedIn = vi.fn(async () => true)
      const qoderAdapter = originalAdapterOf('qoder')
      const kiroAdapter = originalAdapterOf('kiro')
      const traeAdapter = originalAdapterOf('trae')
      vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => {
        if (agent === 'qoder') return { ...qoderAdapter, signedIn: qoderSignedIn, accounts: { ...qoderAdapter.accounts!, checkIdentity: async () => ({ email: null, identity: null, signedIn: false }) } }
        if (agent === 'kiro') return { ...kiroAdapter, signedIn: kiroSignedIn }
        if (agent === 'trae') return { ...traeAdapter, signedIn: traeSignedIn, accounts: { ...traeAdapter.accounts!, checkIdentity: async () => ({ email: null, identity: null, signedIn: true }) } }
        return originalAdapterOf(agent)
      })
      writeFileSync(path.join(root, 'agent-accounts.json'), JSON.stringify({
        version: 1,
        accounts: [
          { id: 'default', agent: 'qoder', label: null, email: null, plan: null, createdAt: 0 },
          { id: 'work', agent: 'qoder', label: 'Work', email: 'w@test', plan: null, createdAt: 1 }
        ],
        active: { qoder: 'default' },
        autoSwitch: true
      }))

      const accounts = store()
      await accounts.load()
      await accounts.startInitialCheck()

      // Opt-in multi-account adapter (qoder) on default slot with non-null defaultSignedIn short-circuits.
      expect(qoderAdapter.detectChecksDefaultSignIn).toBe(true)
      expect(await accounts.activeSignedIn('qoder', false)).toBe(false)
      expect(qoderSignedIn).not.toHaveBeenCalled()

      // Passing null or undefined must NOT short-circuit.
      expect(await accounts.activeSignedIn('qoder', null)).toBe(false)
      expect(qoderSignedIn).toHaveBeenCalledTimes(1)
      expect(await accounts.activeSignedIn('qoder', undefined)).toBe(false)
      expect(qoderSignedIn).toHaveBeenCalledTimes(2)

      // Non-default active account must NOT short-circuit onto defaultSignedIn.
      await accounts.activate('qoder', 'work')
      expect(await accounts.activeSignedIn('qoder', false)).toBe(true)
      expect(qoderSignedIn).toHaveBeenCalledTimes(3)

      // Opt-in non-multi-account adapter (kiro) short-circuits when defaultSignedIn is non-null.
      expect(kiroAdapter.detectChecksDefaultSignIn).toBe(true)
      expect(await accounts.activeSignedIn('kiro', false)).toBe(false)
      expect(kiroSignedIn).not.toHaveBeenCalled()

      // Non-opt-in adapter (trae: detect runs `traecli login status`, signedIn reads cli/auth.json)
      // must NOT short-circuit even on default slot with defaultSignedIn === false.
      expect(traeAdapter.detectChecksDefaultSignIn).toBeUndefined()
      expect(await accounts.activeSignedIn('trae', false)).toBe(true)
      expect(traeSignedIn).toHaveBeenCalledTimes(1)
      await settled(accounts)
    })

    it('opts into detectChecksDefaultSignIn only for adapters whose detect() matches signedIn(undefined)', () => {
      const expectedOptIn = new Set(['antigravity', 'codebuddy', 'gemini', 'kiro', 'qoder', 'qodercn', 'raccoon'])
      for (const agent of AGENT_KINDS) {
        expect(originalAdapterOf(agent).detectChecksDefaultSignIn, agent).toBe(expectedOptIn.has(agent) ? true : undefined)
      }
      expect(originalAdapterOf('trae').detectChecksDefaultSignIn).toBeUndefined()
      expect(originalAdapterOf('workbuddy').detectChecksDefaultSignIn).toBeUndefined()
    })

    it('keeps a limit hit recorded on the newly activated account while activate persistence is in flight', async () => {
      const thirdGate = deferred<boolean | null>()
      const releaseGate = deferred<void>()
      const claudeAdapter = originalAdapterOf('claude')
      vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'claude'
        ? {
            ...claudeAdapter,
            signedIn: (home) => home?.endsWith('third') ? thirdGate.promise : Promise.resolve(true)
          }
        : originalAdapterOf(agent))
      writeFileSync(path.join(root, 'agent-accounts.json'), JSON.stringify({
        version: 1,
        accounts: [
          { id: 'default', agent: 'claude', label: null, email: 'a@test', plan: null, createdAt: 0 },
          { id: 'spare', agent: 'claude', label: 'Spare', email: 'b@test', plan: null, createdAt: 1 },
          { id: 'third', agent: 'claude', label: 'Third', email: 'c@test', plan: null, createdAt: 2 },
          { id: 'old', agent: 'claude', label: 'Old', email: 'd@test', plan: null, createdAt: 3 }
        ],
        active: { claude: 'default' },
        autoSwitch: true
      }))

      const restored: string[] = []
      const accounts = store({
        quotaRestored: (agent) => restored.push(agent),
        releaseIdle: async (_agent, id) => { if (id === 'old') await releaseGate.promise },
        signOut: async () => {}
      })
      await accounts.load()
      const bg = accounts.startInitialCheck()

      // Hold the serialized persistence queue so activate('claude', 'spare') awaits after updating active.
      const removing = accounts.remove('claude', 'old')
      await Promise.resolve()

      const activating = accounts.activate('claude', 'spare')
      expect(accounts.activeOf('claude')).toBe('spare')

      // While activate()'s write is still pending, spare hits a limit with default exhausted and third checking.
      const readings = [usage('default', 100), usage('spare', 20), usage('third', 10)]
      expect(accounts.switchFrom('claude', 'spare', readings, NOW)).toBeNull()

      releaseGate.resolve()
      await Promise.all([removing, activating])

      thirdGate.resolve(true)
      await bg
      accounts.observeUsage(readings, NOW)
      expect(accounts.activeOf('claude')).toBe('third')
      expect(restored).toEqual(['claude'])
      await settled(accounts)
    })

    it('clears pendingSwitchFrom when re-activating the currently active account', async () => {
      const spareGate = deferred<boolean | null>()
      const claudeAdapter = originalAdapterOf('claude')
      vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'claude'
        ? { ...claudeAdapter, signedIn: (home) => home ? spareGate.promise : Promise.resolve(true) }
        : originalAdapterOf(agent))
      writeFileSync(path.join(root, 'agent-accounts.json'), JSON.stringify({
        version: 1,
        accounts: [
          { id: 'default', agent: 'claude', label: null, email: 'a@test', plan: null, createdAt: 0 },
          { id: 'spare', agent: 'claude', label: 'Spare', email: 'b@test', plan: null, createdAt: 1 }
        ],
        active: { claude: 'default' },
        autoSwitch: true
      }))

      const restored: string[] = []
      const accounts = store({ quotaRestored: (agent) => restored.push(agent) })
      await accounts.load()
      const bg = accounts.startInitialCheck()
      const readings = [usage('default', 20), usage('spare', 10)]

      expect(accounts.switchFrom('claude', 'default', readings, NOW)).toBeNull()
      await accounts.activate('claude', 'default')

      spareGate.resolve(true)
      await bg
      accounts.observeUsage(readings, NOW)
      expect(accounts.activeOf('claude')).toBe('default')
      expect(restored).toEqual([])
      await settled(accounts)
    })

    it('clears pendingSwitchFrom when the spent account is removed', async () => {
      const thirdGate = deferred<boolean | null>()
      const claudeAdapter = originalAdapterOf('claude')
      vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'claude'
        ? {
            ...claudeAdapter,
            signedIn: (home) => !home ? Promise.resolve(false) : home.endsWith('third') ? thirdGate.promise : Promise.resolve(true)
          }
        : originalAdapterOf(agent))
      writeFileSync(path.join(root, 'agent-accounts.json'), JSON.stringify({
        version: 1,
        accounts: [
          { id: 'default', agent: 'claude', label: null, email: null, plan: null, createdAt: 0 },
          { id: 'spare', agent: 'claude', label: 'Spare', email: 'b@test', plan: null, createdAt: 1 },
          { id: 'third', agent: 'claude', label: 'Third', email: 'c@test', plan: null, createdAt: 2 }
        ],
        active: { claude: 'spare' },
        autoSwitch: true
      }))

      const restored: string[] = []
      const accounts = store({ quotaRestored: (agent) => restored.push(agent), signOut: async () => {} })
      await accounts.load()
      const bg = accounts.startInitialCheck()
      const readings = [usage('default', 10), usage('spare', 20), usage('third', 10)]

      expect(accounts.switchFrom('claude', 'spare', readings, NOW)).toBeNull()
      await accounts.remove('claude', 'spare')
      expect(accounts.activeOf('claude')).toBe('default')

      thirdGate.resolve(true)
      await bg
      accounts.observeUsage(readings, NOW)
      expect(accounts.activeOf('claude')).toBe('default')
      expect(restored).toEqual([])
      await settled(accounts)
    })

    it('preserves the active account pending switch when a late switchFrom arrives for an older account', async () => {
      const thirdGate = deferred<boolean | null>()
      const claudeAdapter = originalAdapterOf('claude')
      vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'claude'
        ? {
            ...claudeAdapter,
            signedIn: (home) => home?.endsWith('third') ? thirdGate.promise : Promise.resolve(true)
          }
        : originalAdapterOf(agent))
      writeFileSync(path.join(root, 'agent-accounts.json'), JSON.stringify({
        version: 1,
        accounts: [
          { id: 'default', agent: 'claude', label: null, email: 'a@test', plan: null, createdAt: 0 },
          { id: 'spare', agent: 'claude', label: 'Spare', email: 'b@test', plan: null, createdAt: 1 },
          { id: 'third', agent: 'claude', label: 'Third', email: 'c@test', plan: null, createdAt: 2 }
        ],
        active: { claude: 'spare' },
        autoSwitch: true
      }))

      const restored: string[] = []
      const accounts = store({ quotaRestored: (agent) => restored.push(agent) })
      await accounts.load()
      const bg = accounts.startInitialCheck()
      const readings = [usage('default', 100), usage('spare', 20), usage('third', 10)]

      // Active account spare hits limit while third is still checking.
      expect(accounts.switchFrom('claude', 'spare', readings, NOW)).toBeNull()

      // Late limit event for old account default arrives while spare's snapshot is not yet exhausted.
      expect(accounts.switchFrom('claude', 'default', readings, NOW)).toBe('spare')

      thirdGate.resolve(true)
      await bg
      accounts.observeUsage(readings, NOW)
      expect(accounts.activeOf('claude')).toBe('third')
      expect(restored).toEqual(['claude'])
      await settled(accounts)
    })

    it('does not fabricate a pending switch on current when a late switchFrom for an older account arrives during temporary exhaustion', async () => {
      const thirdGate = deferred<boolean | null>()
      const claudeAdapter = originalAdapterOf('claude')
      vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'claude'
        ? {
            ...claudeAdapter,
            signedIn: (home) => home?.endsWith('third') ? thirdGate.promise : Promise.resolve(true)
          }
        : originalAdapterOf(agent))
      writeFileSync(path.join(root, 'agent-accounts.json'), JSON.stringify({
        version: 1,
        accounts: [
          { id: 'default', agent: 'claude', label: null, email: 'a@test', plan: null, createdAt: 0 },
          { id: 'spare', agent: 'claude', label: 'Spare', email: 'b@test', plan: null, createdAt: 1 },
          { id: 'third', agent: 'claude', label: 'Third', email: 'c@test', plan: null, createdAt: 2 }
        ],
        active: { claude: 'spare' },
        autoSwitch: true
      }))

      const restored: string[] = []
      const accounts = store({ quotaRestored: (agent) => restored.push(agent) })
      await accounts.load()
      const bg = accounts.startInitialCheck()

      // Late limit event for old account default arrives while active spare's usage snapshot also
      // momentarily reports exhausted and third is still checking.
      const exhaustedReadings = [usage('default', 100), usage('spare', 100), usage('third', 10)]
      expect(accounts.switchFrom('claude', 'default', exhaustedReadings, NOW)).toBeNull()

      // By the time third finishes checking, spare's quota has recovered; observeUsage must keep
      // spare active and must not fire quotaRestored.
      thirdGate.resolve(true)
      await bg
      const recoveredReadings = [usage('default', 100), usage('spare', 20), usage('third', 10)]
      accounts.observeUsage(recoveredReadings, NOW)
      expect(accounts.activeOf('claude')).toBe('spare')
      expect(restored).toEqual([])
      await settled(accounts)
    })

    it('defensively discards stale pendingSwitchFrom in observeUsage when active no longer matches pending.spent', async () => {
      const spareGate = deferred<boolean | null>()
      const claudeAdapter = originalAdapterOf('claude')
      vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'claude'
        ? { ...claudeAdapter, signedIn: (home) => home ? spareGate.promise : Promise.resolve(true) }
        : originalAdapterOf(agent))
      writeFileSync(path.join(root, 'agent-accounts.json'), JSON.stringify({
        version: 1,
        accounts: [
          { id: 'default', agent: 'claude', label: null, email: 'a@test', plan: null, createdAt: 0 },
          { id: 'spare', agent: 'claude', label: 'Spare', email: 'b@test', plan: null, createdAt: 1 }
        ],
        active: { claude: 'default' },
        autoSwitch: true
      }))

      const restored: string[] = []
      const accounts = store({ quotaRestored: (agent) => restored.push(agent) })
      await accounts.load()
      const bg = accounts.startInitialCheck()
      const nonExhaustedReadings = [usage('default', 20), usage('spare', 10)]

      // Record pending switch for default while spare is checking.
      expect(accounts.switchFrom('claude', 'default', nonExhaustedReadings, NOW)).toBeNull()
      spareGate.resolve(true)
      await bg

      // Exercise the defensive observeUsage() branch directly by presenting a different current active
      // without going through activate().
      const originalActiveOf = accounts.activeOf.bind(accounts)
      const activeSpy = vi.spyOn(accounts, 'activeOf').mockImplementation((agent) => agent === 'claude' ? 'spare' : originalActiveOf(agent))
      accounts.observeUsage(nonExhaustedReadings, NOW)
      expect(restored).toEqual([])

      // Once activeOf returns default again, the stale pending must already be gone.
      activeSpy.mockRestore()
      accounts.observeUsage(nonExhaustedReadings, NOW)
      expect(accounts.activeOf('claude')).toBe('default')
      expect(restored).toEqual([])
      await settled(accounts)
    })
  })
})
