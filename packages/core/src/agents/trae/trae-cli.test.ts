import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Environment } from '@antumi/protocol'
import { latestCliVersion, resolveCliTarget, type CliTargetHost } from '../../agent-cli-target'
import { writeTestNodeCommand } from '../../test-node-command'
import { detectTrae, traeCompatible, traeInstallation, traeQuickCommand, traeTrustArgs } from './trae-cli'
import { trae } from './trae-adapter'

let root: string
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'antumi-trae-cli-'))
  vi.stubEnv('TRAE_HOME', root)
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})
// A stand-in traecli: --version prints what it is given, and login status exits as told.
const executable = (version: string | null, signedIn: boolean) => writeFileSync(path.join(root, 'traecli'), `#!${process.execPath}\nconst [cmd, sub] = process.argv.slice(2)\nif (cmd === '--version') { ${version === null ? 'process.exit(1)' : `console.log(${JSON.stringify(version)})`} }\nelse if (cmd === 'login' && sub === 'status') { console.log(${JSON.stringify(signedIn ? 'Logged in' : 'Not logged in')}); process.exit(${signedIn ? 0 : 1}) }\n`, { mode: 0o755 })

describe('TRAE CLI', () => {
  it('requires TRAE CLI 2.0, whose ACP Antumi was verified against', () => {
    for (const version of [null, '0.1.0', '0.216.9']) expect(traeCompatible(version)).toBe(false)
    for (const version of ['0.217.0', '0.218.1', '1.0.0']) expect(traeCompatible(version)).toBe(true)
  })

  it.skipIf(process.platform === 'win32')('tells missing, old, unresponsive, signed-out and signed-in installs apart', async () => {
    expect(await detectTrae(root, process.platform)).toMatchObject({ status: 'missing', path: null })
    executable('traecli 0.120.0\ninstallation: public', true)
    expect(await detectTrae(root, process.platform)).toMatchObject({ status: 'unknown', problem: 'incompatible-version', version: '0.120.0', signedIn: null })
    executable(null, true)
    expect(await detectTrae(root, process.platform)).toMatchObject({ status: 'unknown', problem: 'probe-failed' })
    executable('traecli 0.217.0\ninstallation: public', false)
    expect(await detectTrae(root, process.platform)).toEqual({ status: 'ok', version: '0.217.0', path: path.join(root, 'traecli'), signedIn: false })
    executable('traecli 0.217.0\ninstallation: public', true)
    expect(await detectTrae(root, process.platform)).toMatchObject({ status: 'ok', signedIn: true })
  })

  it('selects encrypted storage for the default login status only when present', async () => {
    writeTestNodeCommand(root, 'traecli', `
      if (process.argv[2] === '--version') console.log('traecli 0.219.0')
      else process.exit(process.argv.slice(2).join(' ') === '-c features.secret_auth_storage=true login status' ? 0 : 1)
    `)
    expect((await detectTrae(root, process.platform)).signedIn).toBe(false)
    mkdirSync(path.join(root, 'cli', 'secrets'), { recursive: true })
    writeFileSync(path.join(root, 'cli', 'secrets', 'traecli_auth.age'), 'fixture')
    expect((await detectTrae(root, process.platform)).signedIn).toBe(true)
    if (process.platform === 'win32' && process.arch === 'x64') {
      writeTestNodeCommand(root, 'traecli', "console.log('traecli 0.221.0'); console.log('installation: public')")
      expect((await detectTrae(root, process.platform)).signedIn).toBeNull()
    }
  })

  it('offers the official installer where it runs and starts ACP with no shell or prompt', () => {
    expect(traeInstallation('darwin')).toEqual({ agent: 'trae', shell: 'bash', command: 'sh -c "$(curl -fsSL https://trae.cn/trae-cli/install_v2.sh)"' })
    expect(traeInstallation('linux')?.shell).toBe('bash')
    expect(traeInstallation('win32')).toEqual({ agent: 'trae', shell: 'powershell', command: 'irm https://trae.cn/trae-cli/install_v2.ps1 | iex' })
    expect(trae.command({ providerSessionId: null, resume: false, handoffPath: null, extraProjects: [] })).toEqual({ command: 'traecli', args: ['acp', 'serve'] })
    expect(trae.command({ providerSessionId: null, resume: false, handoffPath: null, extraProjects: [], account: { id: 'b', env: { TRAE_HOME: '/accounts/trae/b' } } }))
      .toEqual({ command: 'traecli', args: ['acp', 'serve'], env: { TRAE_HOME: '/accounts/trae/b' } })
    expect(trae.session.nativeFork).toBe('none')
  })

  it('trusts the folder it starts in for this process alone, by its real path', () => {
    const project = path.join(root, 'project')
    mkdirSync(project)
    symlinkSync(project, path.join(root, 'link'))
    const real = realpathSync(project)
    const args = trae.command({ providerSessionId: null, resume: false, handoffPath: null, cwd: path.join(root, 'link'), extraProjects: [] }).args
    expect(args).toEqual(['-c', `projects={${JSON.stringify(real)}={trust_level="trusted"}}`, 'acp', 'serve'])
    // A path with a quote stays one TOML key.
    expect(traeTrustArgs('/work/a "b"')).toEqual(['-c', 'projects={"/work/a \\"b\\""={trust_level="trusted"}}'])
    expect(traeTrustArgs(undefined)).toEqual([])
  })

  it('updates the installer\'s own install with `traecli update`, reading the latest release from its metadata', async () => {
    const selected = '/home/.local/bin/traecli'
    const installed: Environment = { checks: [{ tool: 'trae', status: 'ok', version: '0.217.0', path: selected, signedIn: true }], searchPath: [], checkedAt: 0 }
    const host = (canonical: string, help = 'Commands:\n  update            Check for and install TRAE CLI updates'): CliTargetHost => ({
      platform: 'darwin', home: '/home', read: async () => { throw new Error('missing') },
      canonical: async (file) => file === selected ? canonical : file,
      run: async ({ command, args }) => {
        if (command !== selected) throw new Error('missing')
        return args[0] === '--version' ? 'traecli 0.217.0' : help
      }
    })
    const target = await resolveCliTarget('trae', installed, host('/home/.local/share/traecli/releases/0.217.0-aarch64-apple-darwin/traex'))
    expect(target).toMatchObject({ channel: 'native', version: '0.217.0', command: { command: selected, args: ['update'] }, latestUrl: trae.maintenance?.native?.latestUrl })
    expect(await latestCliVersion(target!, async () => new Response(JSON.stringify({ product: 'traecli', version: '0.218.0', release_channel: 'stable' })))).toBe('0.218.0')
    // Elsewhere, or a build without the command, it is left to the user.
    expect(await resolveCliTarget('trae', installed, host('/opt/traecli/traex'))).toMatchObject({ channel: 'unknown', command: null })
    expect(await resolveCliTarget('trae', installed, host('/home/.local/share/traecli/releases/0.217.0-aarch64-apple-darwin/traex', 'Commands:\n  login'))).toMatchObject({ channel: 'unknown', command: null })
  })

  it('answers a one-off request with `traecli exec`, read-only and kept nowhere', async () => {
    const command = await traeQuickCommand('标题？', 'Seed-2.1-Turbo', '/tmp/answer.md')
    expect(command).toMatchObject({ command: 'traecli', stdin: '标题？', output: 'file' })
    expect(command.args.slice(0, 4)).toEqual(['exec', '--json', '-m', 'Seed-2.1-Turbo'])
    expect(command.args).toEqual(expect.arrayContaining(['-s', 'read-only', '--ephemeral', '--skip-git-repo-check', 'memories.use_memories=false']))
    expect(command.args.slice(-4)).toEqual(['-o', '/tmp/answer.md', '--', '-'])
    expect((await traeQuickCommand('x', null, '/tmp/a')).args).not.toContain('-m')
    // Its JSON events are Codex's: usage from turn.completed, a failed turn as failed.
    const printed = [{ type: 'thread.started' }, { type: 'turn.completed', usage: { input_tokens: 15278, cached_input_tokens: 0, output_tokens: 44 } }].map((frame) => JSON.stringify(frame)).join('\n')
    expect(trae.quick?.parse(printed, 'Seed-2.1-Turbo')).toMatchObject({ failed: false, metering: { models: [{ model: 'Seed-2.1-Turbo', input: 15278, output: 44 }] } })
    expect(trae.quick?.parse(JSON.stringify({ type: 'turn.failed', error: { message: 'x' } }), null).failed).toBe(true)
  })

  it('starts without its own memories when the launch says so, and only then', () => {
    const launch = { providerSessionId: null, resume: false, handoffPath: null, extraProjects: [] }
    expect(trae.command({ ...launch, nativeMemory: 'off' }).args).toEqual([
      '-c', 'features.memories=false', '-c', 'memories.generate_memories=false', '-c', 'memories.use_memories=false', 'acp', 'serve'
    ])
    expect(trae.command(launch).args).toEqual(['acp', 'serve'])
  })
})
