import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EnvironmentService } from '../../environment-check'
import { writeTestNodeCommand } from '../../test-node-command'
import { qoderAccounts, qodercnAccounts } from './qoder-account'
import { invalidateQoderStatus } from './qoder-cli'
import { QODER_VARIANTS } from './qoder-variant'

describe('Qoder Global & Qoder CN account isolation', () => {
  let root: string
  let bin: string
  let ownGlobal: string
  let ownCn: string

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-qoder-acct-'))
    bin = path.join(root, 'bin')
    ownGlobal = path.join(root, 'own-global')
    ownCn = path.join(root, 'own-cn')
    mkdirSync(bin, { recursive: true })
    mkdirSync(path.join(ownGlobal, '.auth'), { recursive: true })
    mkdirSync(path.join(ownGlobal, 'skills', 'global-skill'), { recursive: true })
    writeFileSync(path.join(ownGlobal, '.auth', 'cred.json'), '{"scope":"global"}')
    writeFileSync(path.join(ownGlobal, 'settings.json'), '{"edition":"global"}')
    writeFileSync(path.join(ownGlobal, 'skills', 'global-skill', 'SKILL.md'), '# Global')

    mkdirSync(path.join(ownCn, '.auth'), { recursive: true })
    mkdirSync(path.join(ownCn, 'skills', 'cn-skill'), { recursive: true })
    writeFileSync(path.join(ownCn, '.auth', 'cred.json'), '{"scope":"cn"}')
    writeFileSync(path.join(ownCn, 'settings.json'), '{"edition":"cn"}')
    writeFileSync(path.join(ownCn, 'skills', 'cn-skill', 'SKILL.md'), '# CN')

    vi.spyOn(os, 'homedir').mockReturnValue(root)
    vi.stubEnv('PATH', bin)
    vi.stubEnv('QODER_CLI_BIN', '')
    vi.stubEnv('QODERCN_CLI_BIN', '')
    vi.stubEnv('QODER_CONFIG_DIR', ownGlobal)
    vi.stubEnv('QODERCN_CONFIG_DIR', ownCn)
  })

  afterEach(() => {
    invalidateQoderStatus(QODER_VARIANTS.qoder)
    invalidateQoderStatus(QODER_VARIANTS.qodercn)
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    } catch (error) {
      if (process.platform !== 'win32' || !(error instanceof Error && 'code' in error && error.code === 'EPERM')) throw error
    }
  })

  it('uses distinct config env vars and never shares .auth, settings.json, or cross-edition entries', async () => {
    const acctGlobal = path.join(root, 'managed-global')
    const acctCn = path.join(root, 'managed-cn')

    expect(qoderAccounts.env(acctGlobal)).toEqual({ QODER_CONFIG_DIR: acctGlobal })
    expect(qodercnAccounts.env(acctCn)).toEqual({ QODERCN_CONFIG_DIR: acctCn })

    await qoderAccounts.prepare(acctGlobal)
    await qodercnAccounts.prepare(acctCn)

    // Each managed account links projects/ and skills/ ONLY from its own edition's home.
    expect(lstatSync(path.join(acctGlobal, 'projects')).isSymbolicLink()).toBe(true)
    expect(existsSync(path.join(acctGlobal, 'skills', 'global-skill', 'SKILL.md'))).toBe(true)
    expect(existsSync(path.join(acctGlobal, 'skills', 'cn-skill', 'SKILL.md'))).toBe(false)
    expect(existsSync(path.join(acctGlobal, '.auth'))).toBe(false)
    expect(existsSync(path.join(acctGlobal, 'settings.json'))).toBe(false)

    expect(lstatSync(path.join(acctCn, 'projects')).isSymbolicLink()).toBe(true)
    expect(existsSync(path.join(acctCn, 'skills', 'cn-skill', 'SKILL.md'))).toBe(true)
    expect(existsSync(path.join(acctCn, 'skills', 'global-skill', 'SKILL.md'))).toBe(false)
    expect(existsSync(path.join(acctCn, '.auth'))).toBe(false)
    expect(existsSync(path.join(acctCn, 'settings.json'))).toBe(false)
  })

  it('reads email or username fallback independently per edition and home', async () => {
    writeTestNodeCommand(
      bin,
      'qodercli',
      "const dir = process.env.QODER_CONFIG_DIR; console.log(JSON.stringify(dir === " + JSON.stringify(ownGlobal) + " ? { logged_in: true, version: '1.1.105', email: 'intl@example.com', username: 'intl' } : { logged_in: false, version: '1.1.105' }))"
    )
    writeTestNodeCommand(
      bin,
      'qoderclicn',
      "const dir = process.env.QODERCN_CONFIG_DIR; console.log(JSON.stringify(dir === " + JSON.stringify(ownCn) + " ? { logged_in: true, version: '1.1.105', username: 'cn-member' } : { logged_in: true, version: '1.1.105', email: 'second-cn@example.com' }))"
    )

    expect(await qoderAccounts.identity(undefined)).toEqual({ email: 'intl@example.com' })
    expect(await qoderAccounts.identity(path.join(root, 'empty-global'))).toEqual({ email: null })
    expect(await qodercnAccounts.identity(undefined)).toEqual({ email: 'cn-member' })
    expect(await qodercnAccounts.identity(path.join(root, 'other-cn'))).toEqual({ email: 'second-cn@example.com' })
  })

  it('logout removes only a managed folder .auth, never follows symlinks, and never touches default home', async () => {
    const managed = path.join(root, 'managed-logout')
    mkdirSync(path.join(managed, '.auth'), { recursive: true })
    writeFileSync(path.join(managed, '.auth', 'state.json'), '{}')

    const cmd = await qoderAccounts.authCommand!('logout', managed)
    execFileSync(cmd.command, [...cmd.args], { env: { ...process.env, ...cmd.env } })
    expect(existsSync(path.join(managed, '.auth'))).toBe(false)
    // User's real default homes remain untouched.
    expect(readFileSync(path.join(ownGlobal, '.auth', 'cred.json'), 'utf8')).toBe('{"scope":"global"}')
    expect(readFileSync(path.join(ownCn, '.auth', 'cred.json'), 'utf8')).toBe('{"scope":"cn"}')

    // Symlinked .auth must never be followed or wiped.
    const symlinkedHome = path.join(root, 'managed-symlink')
    mkdirSync(symlinkedHome, { recursive: true })
    symlinkSync(path.join(ownGlobal, '.auth'), path.join(symlinkedHome, '.auth'), 'junction')
    const symCmd = await qoderAccounts.authCommand!('logout', symlinkedHome)
    execFileSync(symCmd.command, [...symCmd.args], { env: { ...process.env, ...symCmd.env } })
    expect(readFileSync(path.join(ownGlobal, '.auth', 'cred.json'), 'utf8')).toBe('{"scope":"global"}')

    // Undefined home is a safe no-op.
    const noopCmd = await qodercnAccounts.authCommand!('logout', undefined)
    execFileSync(noopCmd.command, [...noopCmd.args], { env: { ...process.env, ...noopCmd.env } })
    expect(readFileSync(path.join(ownCn, '.auth', 'cred.json'), 'utf8')).toBe('{"scope":"cn"}')
  })

  it('checks sign-in and identity in a single status invocation per edition and handles failures cleanly', async () => {
    const globalCounter = path.join(root, 'global-calls.txt')
    const cnCounter = path.join(root, 'cn-calls.txt')
    writeTestNodeCommand(
      bin,
      'qodercli',
      `const fs = require('node:fs');
      fs.appendFileSync(${JSON.stringify(globalCounter)}, '1\\n');
      const dir = process.env.QODER_CONFIG_DIR || '';
      if (dir.includes('fail')) process.exit(1);
      if (dir.includes('signed-out')) { console.log(JSON.stringify({ logged_in: false, version: '1.1.105' })); process.exit(0); }
      setTimeout(() => console.log(JSON.stringify({ logged_in: true, version: '1.1.105', email: 'global@example.com' })), 80);`
    )
    writeTestNodeCommand(
      bin,
      'qoderclicn',
      `const fs = require('node:fs');
      fs.appendFileSync(${JSON.stringify(cnCounter)}, '1\\n');
      console.log(JSON.stringify({ logged_in: true, version: '1.1.105', username: 'cn-member' }));`
    )

    // Concurrent calls for the same edition/home deduplicate onto one in-flight CLI probe.
    const [g1, g2] = await Promise.all([
      qoderAccounts.checkIdentity!(undefined),
      qoderAccounts.checkIdentity!(undefined)
    ])
    expect(g1).toEqual({ email: 'global@example.com', identity: 'global@example.com', signedIn: true })
    expect(g2).toEqual(g1)
    expect(readFileSync(globalCounter, 'utf8').trim().split('\n')).toHaveLength(1)

    expect(await qodercnAccounts.checkIdentity!(undefined)).toEqual({ email: 'cn-member', identity: 'cn-member', signedIn: true })
    expect(readFileSync(cnCounter, 'utf8').trim().split('\n')).toHaveLength(1)

    expect(await qoderAccounts.checkIdentity!(path.join(root, 'signed-out'))).toEqual({ email: null, identity: null, signedIn: false })
    expect(await qoderAccounts.checkIdentity!(path.join(root, 'fail-probe'))).toEqual({ email: null, identity: null, signedIn: null })
  })

  it('returns signedIn: null when the CLI binary is temporarily missing so new accounts are not discarded', async () => {
    vi.stubEnv('PATH', path.join(root, 'empty-bin'))
    expect(await qoderAccounts.checkIdentity!(undefined)).toEqual({ email: null, identity: null, signedIn: null })
    expect(await qodercnAccounts.checkIdentity!(undefined)).toEqual({ email: null, identity: null, signedIn: null })
  })

  it('shares the initial startup status with staggered EnvironmentService detection for both signed-in and signed-out defaults, and runs fresh on explicit refresh', async () => {
    const globalCounter = path.join(root, 'staggered-global.txt')
    const cnCounter = path.join(root, 'staggered-cn.txt')
    const stateFile = path.join(root, 'global-state.json')
    writeFileSync(stateFile, JSON.stringify({ logged_in: true, version: '1.1.105', email: 'first@example.com' }))
    writeTestNodeCommand(
      bin,
      'qodercli',
      `const fs = require('node:fs');
      if (process.argv.includes('--version')) { console.log('1.1.105'); process.exit(0); }
      fs.appendFileSync(${JSON.stringify(globalCounter)}, '1\\n');
      console.log(fs.readFileSync(${JSON.stringify(stateFile)}, 'utf8'));`
    )
    writeTestNodeCommand(
      bin,
      'qoderclicn',
      `const fs = require('node:fs');
      if (process.argv.includes('--version')) { console.log('1.1.105'); process.exit(0); }
      fs.appendFileSync(${JSON.stringify(cnCounter)}, '1\\n');
      console.log(JSON.stringify({ logged_in: false, version: '1.1.105' }));`
    )

    // 1. Initial account check runs and finishes BEFORE EnvironmentService runs (staggered).
    expect(await qoderAccounts.checkIdentity!(undefined, { initial: true })).toEqual({
      email: 'first@example.com', identity: 'first@example.com', signedIn: true
    })
    expect(await qodercnAccounts.checkIdentity!(undefined, { initial: true })).toEqual({
      email: null, identity: null, signedIn: false
    })

    // 2. First EnvironmentService check reuses the one-shot startup status (no extra CLI calls)
    // and passes defaultSignedIn so a signed-out default slot is not probed a third time.
    const fallbackCalls: Array<{ agent: string; defaultSignedIn: boolean | null | undefined }> = []
    const envService = new EnvironmentService({
      pathEnv: bin,
      platform: process.platform,
      signedIn: {
        qoder: async (defaultSignedIn) => {
          fallbackCalls.push({ agent: 'qoder', defaultSignedIn })
          return defaultSignedIn ?? null
        },
        qodercn: async (defaultSignedIn) => {
          fallbackCalls.push({ agent: 'qodercn', defaultSignedIn })
          return defaultSignedIn ?? null
        }
      }
    })
    const firstEnv = await envService.check(true)
    expect(firstEnv.checks.find((c) => c.tool === 'qoder')).toMatchObject({ status: 'ok', version: '1.1.105', signedIn: true })
    expect(firstEnv.checks.find((c) => c.tool === 'qodercn')).toMatchObject({ status: 'ok', version: '1.1.105', signedIn: false })
    expect(fallbackCalls).toEqual([{ agent: 'qodercn', defaultSignedIn: false }])
    expect(readFileSync(globalCounter, 'utf8').trim().split('\n')).toHaveLength(1)
    expect(readFileSync(cnCounter, 'utf8').trim().split('\n')).toHaveLength(1)

    // 3. Explicit fresh check always queries the CLI again and sees updated identity.
    writeFileSync(stateFile, JSON.stringify({ logged_in: true, version: '1.1.105', email: 'second@example.com' }))
    expect(await qoderAccounts.checkIdentity!(undefined, { fresh: true })).toEqual({
      email: 'second@example.com', identity: 'second@example.com', signedIn: true
    })
    expect(readFileSync(globalCounter, 'utf8').trim().split('\n')).toHaveLength(2)
  })
})
