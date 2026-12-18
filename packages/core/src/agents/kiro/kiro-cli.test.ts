import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeTestNodeCommand } from '../../test-node-command'
import { collectKiroCandidates, detectKiroCli, findKiroCli, kiroCatalog, kiroHome, kiroInstallation, parseKiroVersion, parseKiroWhoami } from './kiro-cli'

describe('Kiro CLI discovery, detection, and catalog isolation', () => {
  let root: string
  let bin: string

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-kiro-cli-'))
    bin = path.join(root, 'bin')
    mkdirSync(bin, { recursive: true })
    vi.spyOn(os, 'homedir').mockReturnValue(root)
    vi.stubEnv('KIRO_CLI_BIN', '')
    vi.stubEnv('KIRO_HOME', '')
    vi.stubEnv('LOCALAPPDATA', path.join(root, 'AppData', 'Local'))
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

  it('parses versions, whoami JSON/text states, and KIRO_HOME defaults', () => {
    expect(parseKiroVersion('kiro-cli 3.8.2')).toBe('3.8.2')
    expect(parseKiroVersion('no version here')).toBeNull()

    expect(parseKiroWhoami({ exitCode: 0, stdout: '{"accountType":"SocialGoogle","provider":"Google","email":"dev@example.invalid"}', stderr: '' })).toBe(true)
    expect(parseKiroWhoami({ exitCode: 0, stdout: '{"profile":"builder","arn":"arn:aws:iam::000000000000:user/dev"}', stderr: '' })).toBe(true)
    expect(parseKiroWhoami({ exitCode: 0, stdout: '{"loggedIn":false}', stderr: '' })).toBe(false)
    expect(parseKiroWhoami({ exitCode: 1, stdout: '', stderr: 'Not logged in. Run `kiro-cli login` to authenticate.' })).toBe(false)
    expect(parseKiroWhoami({ exitCode: 1, stdout: '', stderr: 'unexpected panic' })).toBeNull()
    expect(parseKiroWhoami(null)).toBeNull()

    expect(kiroHome({ KIRO_HOME: '/custom/kiro' }, '/home/u')).toBe('/custom/kiro')
    expect(kiroHome({}, '/home/u')).toBe(path.join('/home/u', '.kiro'))
  })

  it('detects Kiro CLI >= 3.0.0 as ok and marks < 3.0.0 as incompatible-version', async () => {
    const file = writeTestNodeCommand(
      bin,
      'kiro-cli',
      "if (process.argv[2] === '--version') console.log('kiro-cli 3.8.2'); else if (process.argv[2] === 'whoami') console.log(JSON.stringify({ accountType: 'SocialGoogle', provider: 'Google', email: 'dev@example.invalid' }))"
    )
    const detected = await detectKiroCli(bin, process.platform)
    expect(detected).toEqual({ status: 'ok', version: '3.8.2', path: file, signedIn: true })

    const oldBin = path.join(root, 'old-bin')
    mkdirSync(oldBin)
    const oldFile = writeTestNodeCommand(oldBin, 'kiro-cli', "console.log('kiro-cli 2.9.0')")
    const outdated = await detectKiroCli(oldBin, process.platform)
    expect(outdated).toEqual({ status: 'unknown', version: '2.9.0', path: oldFile, signedIn: null, problem: 'incompatible-version' })
  }, 15_000)

  it('reports signedIn=false when whoami indicates not logged in and missing when absent', async () => {
    const file = writeTestNodeCommand(
      bin,
      'kiro-cli',
      "if (process.argv[2] === '--version') console.log('kiro-cli 3.7.1'); else { console.error('Not logged in'); process.exit(1) }"
    )
    expect(await detectKiroCli(bin, process.platform)).toEqual({ status: 'ok', version: '3.7.1', path: file, signedIn: false })
    expect(await detectKiroCli(path.join(root, 'empty'), process.platform)).toEqual({ status: 'missing', version: null, path: null, signedIn: null })
  }, 15_000)

  // Windows paths only resolve on Windows.
  it.skipIf(process.platform !== 'win32')('finds Windows default install under %LOCALAPPDATA%\\Kiro-Cli when absent from PATH', async () => {
    const localAppData = path.join(root, 'CustomLocal')
    const exeDir = path.join(localAppData, 'Kiro-Cli')
    mkdirSync(exeDir, { recursive: true })
    const exe = path.join(exeDir, 'kiro-cli.exe')
    writeFileSync(exe, '')
    expect(await collectKiroCandidates('', 'win32', { LOCALAPPDATA: localAppData })).toContain(exe)
  })

  it('skips broken or < 3.0.0 candidates consistently in both detectKiroCli and findKiroCli', async () => {
    const brokenBin = path.join(root, 'broken-bin')
    const oldBin = path.join(root, 'old-bin-2')
    const goodBin = path.join(root, 'good-bin')
    mkdirSync(brokenBin)
    mkdirSync(oldBin)
    mkdirSync(goodBin)
    writeTestNodeCommand(brokenBin, 'kiro-cli', 'process.exit(1)')
    writeTestNodeCommand(oldBin, 'kiro-cli', "console.log('kiro-cli 2.9.9')")
    const good = writeTestNodeCommand(
      goodBin,
      'kiro-cli',
      "if (process.argv[2] === '--version') console.log('kiro-cli 3.8.2'); else console.log(JSON.stringify({ accountType: 'BuilderId' }))"
    )
    const searchPath = [brokenBin, oldBin, goodBin].join(path.delimiter)
    expect(await findKiroCli(searchPath, process.platform)).toBe(good)
    expect(await detectKiroCli(searchPath, process.platform)).toEqual({ status: 'ok', version: '3.8.2', path: good, signedIn: true })
  }, 15_000)

  it('probes the model catalog inside a disposable KIRO_HOME without touching the real home', async () => {
    const realHome = path.join(root, 'real-kiro-home')
    mkdirSync(realHome, { recursive: true })
    vi.stubEnv('KIRO_HOME', realHome)

    const seenEnvFile = path.join(root, 'seen-kiro-home.txt')
    const cli = writeTestNodeCommand(
      bin,
      'kiro-cli',
      `const fs = require('fs');
if (process.argv.includes('--version')) { console.log('kiro-cli 3.8.2'); process.exit(0); }
fs.writeFileSync(${JSON.stringify(seenEnvFile)}, process.env.KIRO_HOME || '');
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const frame = JSON.parse(line);
  const reply = (result) => console.log(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }));
  if (frame.method === 'initialize') reply({ protocolVersion: 1 });
  if (frame.method === 'session/new') reply({
    sessionId: 'probe',
    configOptions: [
      { id: 'mode', name: 'Mode', category: 'mode', currentValue: 'vibe', options: [{ value: 'vibe', name: 'Default' }] },
      { id: 'autopilot', name: 'Autopilot', currentValue: 'on', options: [{ value: 'on', name: 'Autopilot' }, { value: 'off', name: 'Supervised' }] },
      { id: 'model', name: 'Model', category: 'model', currentValue: 'auto', options: [
        { value: 'auto', name: 'auto', _meta: { kiro: { rateMultiplier: 1 } } },
        { value: 'claude-sonnet-4.6', name: 'claude-sonnet-4.6', _meta: { kiro: { rateMultiplier: 1.3 } } }
      ] }
    ]
  });
  if (frame.method === 'session/set_config_option') reply({
    configOptions: [
      { id: 'model', name: 'Model', category: 'model', currentValue: frame.params.value, options: [
        { value: 'auto', name: 'auto', _meta: { kiro: { rateMultiplier: 1 } } },
        { value: 'claude-sonnet-4.6', name: 'claude-sonnet-4.6', _meta: { kiro: { rateMultiplier: 1.3 } } }
      ] },
      { id: 'effortLevel', name: 'Effort', category: 'thought_level', currentValue: 'medium', options: [
        { value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }
      ] }
    ]
  });
});`
    )
    vi.stubEnv('KIRO_CLI_BIN', cli)

    const catalog = await kiroCatalog(root)
    expect(catalog?.models).toEqual([
      { id: 'auto', label: 'auto', description: null, costRate: 'x1', efforts: [], isDefault: true },
      { id: 'claude-sonnet-4.6', label: 'claude-sonnet-4.6', description: null, costRate: 'x1.3', efforts: ['low', 'medium', 'high'], isDefault: false }
    ])
    const seen = await import('node:fs').then((fs) => fs.readFileSync(seenEnvFile, 'utf8'))
    expect(seen).not.toBe('')
    expect(seen).not.toBe(realHome)
  }, 15_000)

  it('offers platform-appropriate install commands', () => {
    expect(kiroInstallation('win32')).toEqual({ agent: 'kiro', shell: 'powershell', command: "irm 'https://cli.kiro.dev/install.ps1' | iex" })
    expect(kiroInstallation('darwin')).toEqual({ agent: 'kiro', shell: 'bash', command: 'curl -fsSL https://cli.kiro.dev/install | bash' })
    expect(kiroInstallation('linux')).toEqual({ agent: 'kiro', shell: 'bash', command: 'curl -fsSL https://cli.kiro.dev/install | bash' })
  })
})
