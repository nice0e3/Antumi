import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { codebuddyAuthDir, codebuddySignedIn } from './codebuddy-account'

describe('CodeBuddy sign-in markers', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-codebuddy-account-'))
    vi.spyOn(os, 'homedir').mockReturnValue(root)
    vi.stubEnv('HOME', root)
    vi.stubEnv('USERPROFILE', root)
    vi.stubEnv('CODEBUDDY_API_KEY', '')
  })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }) })

  it.each([
    { names: ['5d63bdd69323e571.info'], signedIn: true },
    { names: ['Tencent-Cloud.coding-copilot.info'], signedIn: true },
    { names: ['Tencent-Cloud.coding-copilot.info', 'Tencent-Cloud.coding-copilot.info.logged-out'], signedIn: false },
    { names: ['workbuddy-desktop.2026-09-13T04-03-00-191Z.48520.2d5c1b95-1867-4a49-a167-b9f5ec96b3bf.info'], signedIn: false },
    { names: ['Tencent-Cloud.coding-copilot.2026-09-13T04-03-00-191Z.48520.2d5c1b95-1867-4a49-a167-b9f5ec96b3bf.info'], signedIn: false },
    { names: ['abc.2026-09-13T04-03-00Z.info'], signedIn: false },
    { names: ['abc.2026-09-13t04-03-00-123456z.pid.info'], signedIn: false },
    { names: ['abc.1700000000000.info'], signedIn: false },
    { names: ['abc.1700000000.pid.uuid.info'], signedIn: false },
    { names: ['workbuddy-desktop.info.5d63bdd69323e571.observation.json'], signedIn: false },
    { names: ['.info'], signedIn: false },
    { names: ['.foo.info'], signedIn: false },
    { names: [], signedIn: false },
    { names: ['Tencent-Cloud.coding-copilot.info', 'abc.1700000000000.info', 'workbuddy-desktop.info.5d63bdd69323e571.observation.json'], signedIn: true }
  ])('reads $names as signedIn=$signedIn', async ({ names, signedIn }) => {
    for (const name of names) writeFileSync(path.join(root, name), '')
    expect(await codebuddySignedIn(root)).toBe(signedIn)
  })

  it('treats a missing auth directory as signed out', async () => {
    expect(await codebuddySignedIn(path.join(root, 'missing'))).toBe(false)
    expect(await codebuddySignedIn()).toBe(false)
    expect(codebuddyAuthDir('win32', root)).toBe(path.join(root, 'AppData', 'Local', 'CodeBuddyExtension', 'Data', 'Public', 'auth'))
  })

  it('ignores .info directories, matches Windows casing, and recognizes CODEBUDDY_API_KEY', async () => {
    mkdirSync(path.join(root, 'Tencent-Cloud.coding-copilot.info'))
    expect(await codebuddySignedIn(root, 'win32')).toBe(false)

    const mixedCase = path.join(root, 'win-case')
    mkdirSync(mixedCase)
    writeFileSync(path.join(mixedCase, 'Tencent-Cloud.coding-copilot.INFO'), '')
    expect(await codebuddySignedIn(mixedCase, 'win32')).toBe(true)
    writeFileSync(path.join(mixedCase, 'tencent-cloud.coding-copilot.info.LOGGED-OUT'), '')
    expect(await codebuddySignedIn(mixedCase, 'win32')).toBe(false)

    expect(await codebuddySignedIn(path.join(root, 'missing'), 'win32', { CODEBUDDY_API_KEY: 'cb-key' })).toBe(true)
    expect(await codebuddySignedIn(path.join(root, 'missing'), 'win32', { CODEBUDDY_API_KEY: '   ' })).toBe(false)
  })
})
