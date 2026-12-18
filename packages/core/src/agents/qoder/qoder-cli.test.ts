import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeTestNodeCommand } from '../../test-node-command'
import { detectQoderCli, findQoderCli, qoderCatalog, qoderDefaultHome, qoderInstallation, readQoderStatus } from './qoder-cli'
import { QODER_VARIANTS } from './qoder-variant'

describe('Qoder CLI detection and status', () => {
  let root: string
  let bin: string

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-qoder-cli-'))
    bin = path.join(root, 'bin')
    mkdirSync(bin, { recursive: true })
    vi.spyOn(os, 'homedir').mockReturnValue(root)
    vi.stubEnv('QODER_CLI_BIN', '')
    vi.stubEnv('QODERCN_CLI_BIN', '')
    vi.stubEnv('QODER_CONFIG_DIR', '')
    vi.stubEnv('QODERCN_CONFIG_DIR', '')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    } catch (error) {
      if (process.platform !== 'win32' || !(error instanceof Error && 'code' in error && error.code === 'EPERM')) throw error
    }
  })

  it('prefers dedicated CLI binary over dispatcher and keeps Global and CN separate', async () => {
    const globalCli = writeTestNodeCommand(
      bin,
      'qodercli',
      "if (process.argv[2] === 'status') console.log(JSON.stringify({ logged_in: true, version: '1.1.105', email: 'global@example.com' })); else console.log('1.1.105 (Qoder CLI)')"
    )
    const cnCli = writeTestNodeCommand(
      bin,
      'qoderclicn',
      "if (process.argv[2] === 'status') console.log(JSON.stringify({ logged_in: true, version: '1.1.105', username: 'cn-user' })); else console.log('1.1.105 (Qoder CLI CN)')"
    )

    expect(await findQoderCli(QODER_VARIANTS.qoder, bin, process.platform)).toBe(globalCli)
    expect(await findQoderCli(QODER_VARIANTS.qodercn, bin, process.platform)).toBe(cnCli)
    expect(await detectQoderCli(QODER_VARIANTS.qoder, bin, process.platform)).toEqual({
      status: 'ok', version: '1.1.105', path: globalCli, signedIn: true
    })
    expect(await detectQoderCli(QODER_VARIANTS.qodercn, bin, process.platform)).toEqual({
      status: 'ok', version: '1.1.105', path: cnCli, signedIn: true
    })
  })

  // path.win32 joins only resolve against a real Windows file system.
  it.runIf(process.platform === 'win32')('skips Windows shell-only .cmd dispatchers and falls back to a runnable native binary', async () => {
    // Official Windows installer writes entry/qoder.cmd delegating to qoder-dispatcher.ps1, which
    // launchFile refuses because it would need cmd.exe.
    const entryDir = path.join(root, '.qoder', 'entry')
    mkdirSync(entryDir, { recursive: true })
    writeFileSync(path.join(entryDir, 'qoder.cmd'), '@echo off\r\npowershell -File "%~dp0qoder-dispatcher.ps1" %*\r\n')
    const nativeDir = path.join(root, '.qoder', 'bin', 'qodercli')
    mkdirSync(nativeDir, { recursive: true })
    const fakeExe = path.join(nativeDir, 'qodercli.exe')
    writeFileSync(fakeExe, '')

    expect(await findQoderCli(QODER_VARIANTS.qoder, entryDir, 'win32')).toBe(fakeExe)
    expect(await findQoderCli(QODER_VARIANTS.qodercn, entryDir, 'win32')).toBeNull()
  })

  it('rejects a foreign qoder dispatcher (such as an IDE launcher) and accepts the CLI dispatcher', async () => {
    writeTestNodeCommand(bin, 'qoder', "console.log('Qoder IDE Desktop 0.5.0')")
    expect(await findQoderCli(QODER_VARIANTS.qoder, bin, process.platform)).toBeNull()

    const realDir = path.join(root, 'real-bin')
    mkdirSync(realDir, { recursive: true })
    const realDispatcher = writeTestNodeCommand(
      realDir,
      'qoder',
      "if (process.argv[2] === '--help') console.log('Usage: qodercli [flags]'); else console.log(JSON.stringify({ logged_in: false, version: '1.1.105' }))"
    )
    const combined = `${bin}${path.delimiter}${realDir}`
    expect(await findQoderCli(QODER_VARIANTS.qoder, combined, process.platform)).toBe(realDispatcher)
    expect(await detectQoderCli(QODER_VARIANTS.qoder, combined, process.platform)).toEqual({
      status: 'ok', version: '1.1.105', path: realDispatcher, signedIn: false
    })
  })

  it('reads status JSON with isolated config directory environment variables', async () => {
    const cli = writeTestNodeCommand(
      bin,
      'qoderclicn',
      "const dir = process.env.QODERCN_CONFIG_DIR || ''; console.log(JSON.stringify({ logged_in: dir.includes('signed'), version: '1.1.105', username: dir.includes('signed') ? 'alice' : '' }))"
    )
    expect(await readQoderStatus(QODER_VARIANTS.qodercn, cli, path.join(root, 'signed-cn'), process.platform)).toMatchObject({
      logged_in: true, version: '1.1.105', username: 'alice'
    })
    expect(await readQoderStatus(QODER_VARIANTS.qodercn, cli, path.join(root, 'empty-cn'), process.platform)).toMatchObject({
      logged_in: false, version: '1.1.105'
    })
  })

  it('resolves distinct default homes and official install commands per edition and platform', () => {
    expect(qoderDefaultHome(QODER_VARIANTS.qoder, {})).toBe(path.join(root, '.qoder'))
    expect(qoderDefaultHome(QODER_VARIANTS.qodercn, {})).toBe(path.join(root, '.qoder-cn'))
    expect(qoderDefaultHome(QODER_VARIANTS.qoder, { QODER_CONFIG_DIR: '/custom/global', QODERCN_CONFIG_DIR: '/custom/cn' })).toBe('/custom/global')
    expect(qoderDefaultHome(QODER_VARIANTS.qodercn, { QODER_CONFIG_DIR: '/custom/global', QODERCN_CONFIG_DIR: '/custom/cn' })).toBe('/custom/cn')

    expect(qoderInstallation(QODER_VARIANTS.qoder, 'win32')).toEqual({ agent: 'qoder', shell: 'powershell', command: 'irm https://qoder.com/install.ps1 | iex' })
    expect(qoderInstallation(QODER_VARIANTS.qoder, 'darwin')).toEqual({ agent: 'qoder', shell: 'bash', command: 'curl -fsSL https://qoder.com/install | bash' })
    expect(qoderInstallation(QODER_VARIANTS.qodercn, 'win32')).toEqual({ agent: 'qodercn', shell: 'powershell', command: 'irm https://qoder.com.cn/install.ps1 | iex' })
    expect(qoderInstallation(QODER_VARIANTS.qodercn, 'linux')).toEqual({ agent: 'qodercn', shell: 'bash', command: 'curl -fsSL https://qoder.com.cn/install | bash' })
  })

  it('probes models in an isolated staging config dir so user settings and .auth stay untouched on success or failure', async () => {
    const sourceHome = path.join(root, 'user-qoder')
    mkdirSync(path.join(sourceHome, '.auth'), { recursive: true })
    writeFileSync(path.join(sourceHome, '.auth', 'token.json'), '{"keep":true}')
    writeFileSync(path.join(sourceHome, 'settings.json'), '{"model":"auto"}')
    writeFileSync(path.join(sourceHome, 'state.json'), '{"lastModel":"auto"}')
    vi.stubEnv('QODER_CONFIG_DIR', sourceHome)
    vi.stubEnv('PATH', bin)

    const work = path.join(root, 'work')
    mkdirSync(work, { recursive: true })

    // Fake CLI reads auth & settings from QODER_CONFIG_DIR, mutates settings.json on every model switch,
    // and optionally crashes on a later probe — mimicking Qoder CLI persisting model switches.
    const makeFakeAcp = (crashOnSwitch: boolean) => `
const fs = require('node:fs');
const path = require('node:path');
const dir = process.env.QODER_CONFIG_DIR || '';
const authed = fs.existsSync(path.join(dir, '.auth', 'token.json'));
const initial = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).model;
const efforts = { auto: [], pro: ['low', 'high'] };
const cfg = (m) => ({
  configOptions: [
    { id: 'model', name: 'Model', category: 'model', currentValue: m, options: [{ value: 'auto', name: 'Auto' }, { value: 'pro', name: 'Pro' }] },
    ...(efforts[m].length ? [{ id: 'reasoning_effort', name: 'Effort', category: 'thought_level', currentValue: efforts[m][0], options: efforts[m].map((v) => ({ value: v, name: v })) }] : [])
  ]
});
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const f = JSON.parse(line);
  if (f.method === 'initialize') console.log(JSON.stringify({ id: f.id, result: { protocolVersion: 1 } }));
  else if (f.method === 'session/new') {
    if (!authed) console.log(JSON.stringify({ id: f.id, error: { code: -32000, message: 'Authentication required' } }));
    else console.log(JSON.stringify({ id: f.id, result: { sessionId: 's1', ...cfg(initial) } }));
  } else if (f.method === 'session/set_config_option') {
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ model: f.params.value }));
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ lastModel: f.params.value }));
    if (${crashOnSwitch ? 'true' : 'false'}) process.exit(1);
    console.log(JSON.stringify({ id: f.id, result: cfg(f.params.value) }));
  }
});`

    writeTestNodeCommand(bin, 'qodercli', makeFakeAcp(false))
    const okCatalog = await qoderCatalog(QODER_VARIANTS.qoder, work)
    expect(okCatalog?.models).toEqual([
      { id: 'auto', label: 'Auto', description: null, efforts: [], isDefault: true },
      { id: 'pro', label: 'Pro', description: null, efforts: ['low', 'high'], isDefault: false }
    ])
    expect(readFileSync(path.join(sourceHome, 'settings.json'), 'utf8')).toBe('{"model":"auto"}')
    expect(readFileSync(path.join(sourceHome, 'state.json'), 'utf8')).toBe('{"lastModel":"auto"}')
    expect(existsSync(path.join(sourceHome, '.auth', 'token.json'))).toBe(true)

    writeTestNodeCommand(bin, 'qodercli', makeFakeAcp(true))
    expect(await qoderCatalog(QODER_VARIANTS.qoder, work)).toBeNull()
    expect(readFileSync(path.join(sourceHome, 'settings.json'), 'utf8')).toBe('{"model":"auto"}')
    expect(readFileSync(path.join(sourceHome, 'state.json'), 'utf8')).toBe('{"lastModel":"auto"}')
    expect(readFileSync(path.join(sourceHome, '.auth', 'token.json'), 'utf8')).toBe('{"keep":true}')
  })
})
