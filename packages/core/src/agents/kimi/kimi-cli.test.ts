import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { detectKimi, kimiCompatible, kimiInstallation, prepareKimiHistory } from './kimi-cli'
import { kimi } from './kimi-adapter'

let root: string
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'antumi-kimi-cli-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })
const executable = (body: string) => writeFileSync(path.join(root, 'kimi'), `#!${process.execPath}\n${body}`, { mode: 0o755 })

describe('Kimi Code CLI', () => {
  it('requires the verified Node.js ACP release rather than legacy Python kimi-cli', () => {
    for (const version of [null, '0.90.0', '1.0.0', '2.3.1']) expect(kimiCompatible(version)).toBe(false)
    for (const version of ['2.3.2', '2.4.0', '3.0.0']) expect(kimiCompatible(version)).toBe(true)
  })

  it.skipIf(process.platform === 'win32')('distinguishes missing, obsolete, unresponsive and compatible executables without claiming a sign-in', async () => {
    expect(await detectKimi(root, process.platform)).toMatchObject({ status: 'missing', path: null })
    executable("console.log('kimi, version 0.90.0')")
    expect(await detectKimi(root, process.platform)).toMatchObject({ status: 'unknown', problem: 'incompatible-version', version: '0.90.0' })
    executable('process.exit(1)')
    expect(await detectKimi(root, process.platform)).toMatchObject({ status: 'unknown', problem: 'probe-failed' })
    executable("console.log('2.3.2')")
    expect(await detectKimi(root, process.platform)).toEqual({ status: 'ok', version: '2.3.2', path: path.join(root, 'kimi'), signedIn: null })
  })

  it('shares the login directory while keeping the default session index out of the isolated home', async () => {
    const native = path.join(root, 'native')
    mkdirSync(path.join(native, 'credentials'), { recursive: true })
    writeFileSync(path.join(native, 'config.toml'), 'default_model = "test"')
    writeFileSync(path.join(native, 'session_index.jsonl'), '{"sessionId":"native-thread"}\n')
    vi.stubEnv('KIMI_CODE_HOME', native)
    try {
      const { KIMI_CODE_HOME: home } = await prepareKimiHistory(path.join(root, 'sessions'))
      expect(home).toBe(path.join(root, 'agent-homes', 'kimi'))
      expect(readFileSync(path.join(home!, 'config.toml'), 'utf8')).toBe('default_model = "test"')
      expect(realpathSync(path.join(home!, 'credentials'))).toBe(realpathSync(path.join(native, 'credentials')))
      expect(existsSync(path.join(home!, 'session_index.jsonl'))).toBe(false)
      expect(existsSync(path.join(home!, 'sessions'))).toBe(false)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('offers the official npm package on each platform and starts ACP without shell flags or a prompt', () => {
    expect(kimiInstallation('win32')).toMatchObject({ shell: 'powershell', command: 'npm install -g @moonshot-ai/kimi-code@latest' })
    expect(kimiInstallation('darwin').shell).toBe('bash')
    expect(kimiInstallation('linux').shell).toBe('bash')
    expect(kimi.command({ providerSessionId: null, resume: false, handoffPath: null, extraProjects: [] })).toEqual({ command: 'kimi', args: ['acp'] })
    // Its native fork retains the source MCP servers; Antumi must create a scoped handoff instead.
    expect(kimi.session.nativeFork).toBe('none')
  })
})
