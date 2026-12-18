import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { codebuddyInstallation, detectCodebuddy } from './codebuddy-cli'
import { codebuddy } from './codebuddy-adapter'
import { codebuddyAuthDir } from './codebuddy-account'
import { writeTestNodeCommand } from '../../test-node-command'

let root: string
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'antumi-codebuddy-cli-'))
  vi.spyOn(os, 'homedir').mockReturnValue(root)
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  vi.stubEnv('CODEBUDDY_API_KEY', '')
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }) })

describe('CodeBuddy Code CLI', () => {
  it('tells missing, unresponsive, signed-out and signed-in executables apart', async () => {
    expect(await detectCodebuddy(root, process.platform)).toEqual({ status: 'missing', version: null, path: null, signedIn: null })
    const command = writeTestNodeCommand(root, 'codebuddy', 'process.exit(1)')
    expect(await detectCodebuddy(root, process.platform)).toEqual({ status: 'unknown', version: null, path: command, signedIn: null, problem: 'probe-failed' })
    writeTestNodeCommand(root, 'codebuddy', "console.log('2.185.0')")
    expect(await detectCodebuddy(root, process.platform)).toEqual({ status: 'ok', version: '2.185.0', path: command, signedIn: false })
    vi.stubEnv('CODEBUDDY_API_KEY', 'cb-env-key')
    expect(await detectCodebuddy(root, process.platform)).toEqual({ status: 'ok', version: '2.185.0', path: command, signedIn: true })
    vi.stubEnv('CODEBUDDY_API_KEY', '')
    const auth = codebuddyAuthDir(process.platform, root)
    mkdirSync(auth, { recursive: true })
    writeFileSync(path.join(auth, 'Tencent-Cloud.coding-copilot.info'), '')
    expect(await detectCodebuddy(root, process.platform)).toEqual({ status: 'ok', version: '2.185.0', path: command, signedIn: true })
  }, 15_000)

  it('reads the version of a CLI that waits for the end of redirected input', async () => {
    const command = writeTestNodeCommand(root, 'codebuddy', "process.stdin.on('end', () => console.log('2.188.1')); process.stdin.resume()")
    expect(await detectCodebuddy(root, process.platform)).toMatchObject({ status: 'ok', version: '2.188.1', path: command })
  }, 15_000)

  it('offers the official npm package, starts ACP with the other folders on its command line and finds its user skills', () => {
    expect(codebuddyInstallation('win32')).toMatchObject({ shell: 'powershell', command: 'npm install -g @tencent-ai/codebuddy-code' })
    expect(codebuddyInstallation('darwin').shell).toBe('bash')
    expect(codebuddy.command({ providerSessionId: null, resume: false, handoffPath: null, extraProjects: [] })).toEqual({ command: 'codebuddy', args: ['--acp'] })
    expect(codebuddy.globalSkillDirs?.({ CODEBUDDY_CONFIG_DIR: '/cb' })).toEqual([path.join('/cb', 'skills')])
    expect(codebuddy.globalSkillDirs?.({})).toEqual([path.join(os.homedir(), '.codebuddy', 'skills')])
    expect(codebuddy.command({ providerSessionId: null, resume: false, handoffPath: null, extraProjects: ['/other'], references: ['/refs', '/other'], knowledgeBase: { path: '/vault', write: false } }))
      .toEqual({ command: 'codebuddy', args: ['--acp', '--add-dir', '/other', '--add-dir', '/refs', '--add-dir', '/vault'] })
  })

  it('starts without its own memory when it runs as an agent, beside an account it signs in as', () => {
    const base = { providerSessionId: null, resume: false, handoffPath: null, extraProjects: [] }
    expect(codebuddy.command({ ...base, nativeMemory: 'off' }).env).toEqual({ CODEBUDDY_DISABLE_AUTO_MEMORY: '1', CODEBUDDY_MEMORY_EXTRACTION_DISABLED: '1' })
    expect(codebuddy.command({ ...base, nativeMemory: 'off', account: { id: 'a', env: { CODEBUDDY_CONFIG_DIR: '/acct' } } }).env)
      .toEqual({ CODEBUDDY_CONFIG_DIR: '/acct', CODEBUDDY_DISABLE_AUTO_MEMORY: '1', CODEBUDDY_MEMORY_EXTRACTION_DISABLED: '1' })
  })
})
