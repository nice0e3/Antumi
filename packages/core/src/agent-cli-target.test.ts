import { describe, expect, it } from 'vitest'
import type { Environment } from '@antumi/protocol'
import { cliCommandText, cliTargetHost, cliVersion, compareCliVersions, desktopCli, inside, latestCliVersion, resolveCliTarget, type CliTargetHost } from './agent-cli-target'

const environment: Environment = { checks: [{ tool: 'codex', status: 'ok', version: '1.0.0', path: '/bin/codex', signedIn: true }], searchPath: [], checkedAt: 0 }
function host(overrides: Partial<CliTargetHost> = {}): CliTargetHost {
  return { platform: 'darwin', home: '/home', canonical: async (file) => file, read: async () => { throw new Error('missing') }, run: async ({ args }) => {
    if (args[0] === '--version') return 'codex-cli 1.0.0'
    throw new Error('missing')
  }, ...overrides }
}

describe('CLI install identity and release versions', () => {
  it('uses the detected Antigravity runtime version without launching it to check for updates', async () => {
    const runtime = '/home/.antumi/runtimes/antigravity-acp/1.4.1/agy_acp_server.par'
    const installed: Environment = { ...environment, checks: [{ tool: 'antigravity', status: 'ok', path: runtime, version: '1.4.1', signedIn: false }] }
    let launched = false
    const info = await resolveCliTarget('antigravity', installed, host({ platform: 'linux', run: async () => { launched = true; throw new Error('must not launch') } }))
    expect(info).toMatchObject({ version: '1.4.1', path: runtime, channel: 'desktop', command: null, latestUrl: null })
    expect(launched).toBe(false)
  })

  it.each(['agy-cli', 'managed-acp'] as const)('resolves the CLI version and channel for %s', async (active) => {
    const selected = '/bin/agy'
    const installed: Environment = { ...environment, checks: [{ tool: 'antigravity', status: 'ok', path: selected, version: '1.4.1', signedIn: false, runtime: { active, available: [active] } }] }
    const probes: string[][] = []
    const info = await resolveCliTarget('antigravity', installed, host({ platform: 'linux', run: async ({ command, args }) => {
      expect(command).toBe(selected)
      probes.push(args)
      return 'agy 2.3.4'
    } }))
    expect(info).toMatchObject({ version: active === 'agy-cli' ? '2.3.4' : '1.4.1', channel: active === 'agy-cli' ? 'unknown' : 'desktop' })
    expect(probes).toEqual(active === 'agy-cli' ? [['--version']] : [])
  })

  it('closes stdin on CLI probes that wait for the end of redirected input', async () => {
    await expect(cliTargetHost.run({ command: process.execPath, args: ['-e', 'process.stdin.on(\'end\', () => console.log(\'done\')); process.stdin.resume()'] }))
      .resolves.toBe('done')
  }, 10_000)

  it('keeps prerelease and Cursor build identities, without inventing an order for hashes', () => {
    expect(cliVersion('codex-cli 1.2.3-beta.4')).toBe('1.2.3-beta.4')
    expect(cliVersion('opencode v2.1.1')).toBe('2.1.1')
    expect(cliVersion('2026.10.19-6bbf2c4')).toBe('2026.10.19-6bbf2c4')
    expect(compareCliVersions('1.2.3-beta.4', '1.2.3')).toBe(-1)
    expect(compareCliVersions('1.2.10', '1.2.9')).toBe(1)
    expect(compareCliVersions('2026.10.19-aaa', '2026.10.19-bbb')).toBeNull()
    expect(compareCliVersions('2026.10.19-aaa', '2026.10.20-bbb')).toBe(-1)
    expect(compareCliVersions('unrecognized', '1.0.0')).toBeNull()
  })

  it('writes an upgrade a user can paste, keeping a path with spaces whole', () => {
    expect(cliCommandText({ command: 'npm', args: ['install', '-g', '@openai/codex@latest'] })).toBe('npm install -g @openai/codex@latest')
    expect(cliCommandText({ command: 'C:\\Users\\Jo Doe\\AppData\\Local\\pi\\pi.exe', args: ['update', '--self'] })).toBe('"C:\\Users\\Jo Doe\\AppData\\Local\\pi\\pi.exe" update --self')
  })

  it('uses path boundaries and recognizes app-owned binaries on both platforms', () => {
    expect(inside('/opt/package-other/bin', '/opt/package', 'linux')).toBe(false)
    expect(inside('C:\\Tools\\Pi\\bin.exe', 'c:\\tools\\pi', 'win32')).toBe(true)
    expect(desktopCli('/Applications/Codex.app/Contents/Resources/codex', 'darwin')).toBe(true)
    expect(desktopCli('C:\\Program Files\\WindowsApps\\Codex\\codex.exe', 'win32')).toBe(true)
    expect(desktopCli('C:\\Users\\me\\AppData\\Local\\Programs\\ZCode\\resources\\glm\\zcode.cjs', 'win32')).toBe(true)
  })

  it('never upgrades a desktop bundle or an arbitrary standalone executable', async () => {
    const target = await resolveCliTarget('codex', environment, host())
    expect(target).toMatchObject({ channel: 'unknown', command: null })
    const bundled = await resolveCliTarget('codex', environment, host({ canonical: async () => '/Applications/Codex.app/Contents/Resources/codex' }))
    expect(bundled).toMatchObject({ channel: 'desktop', command: null, latestUrl: null })
  })

  it.each(['', '0123456789abcdef\\'])('leaves updates to Codex Desktop for its Windows bin folder (%s)', async (subdir) => {
    const home = 'C:\\Users\\me'
    const file = home + '\\AppData\\Local\\OpenAI\\Codex\\bin\\' + subdir + 'codex.exe'
    const probes: string[][] = []
    const target = await resolveCliTarget('codex', {
      ...environment, checks: [{ tool: 'codex', status: 'ok', version: '1.0.0', path: file, signedIn: true }]
    }, host({ platform: 'win32', home, run: async ({ args }) => {
      probes.push(args)
      return args[0] === '--version' ? 'codex-cli 1.0.0' : '  update   Update Codex'
    } }))
    expect(target).toMatchObject({ channel: 'desktop', command: null, latestUrl: null })
    expect(probes).toEqual([])
  })

  it.each(['npm', 'pnpm', 'bun'] as const)('proves %s ownership through the actual package bin', async (manager) => {
    const root = manager === 'bun' ? '/home/.bun/install/global/node_modules' : '/global/node_modules'
    const packageRoot = `${root}/@openai/codex`
    const target = await resolveCliTarget('codex', environment, host({
      canonical: async (file) => file === '/bin/codex' ? `${packageRoot}/bin/codex.js` : file,
      read: async (file) => {
        if (file !== `${packageRoot}/package.json`) throw new Error('wrong root')
        return JSON.stringify({ name: '@openai/codex', bin: { codex: 'bin/codex.js' } })
      },
      run: async ({ command, args }) => {
        if (args[0] === '--version') return 'codex-cli 1.0.0'
        if (command !== manager) throw new Error('not installed')
        return manager === 'bun' ? '/home/.bun/bin' : root
      }
    }))
    expect(target).toMatchObject({ channel: manager, command: { command: manager, args: [manager === 'npm' ? 'install' : 'add', '-g', '@openai/codex@latest'] } })
  })

  it('rejects a different package bin even when the package and manager exist', async () => {
    const target = await resolveCliTarget('codex', environment, host({ read: async () => JSON.stringify({ name: '@openai/codex', bin: 'other.js' }), run: async ({ args }) => args[0] === '--version' ? '1.0.0' : '/global/node_modules' }))
    expect(target?.command).toBeNull()
  })

  it('uses npm release metadata only for the proven DSH CLI installation', async () => {
    const selected = '/bin/dsh'
    const root = '/global/node_modules'
    const packageRoot = `${root}/@deepseek-ai/dsh`
    const installed: Environment = { ...environment, checks: [{ tool: 'dsh', status: 'ok', version: '0.2.2-rc.5', path: selected, signedIn: null }] }
    const npm = host({
      platform: 'linux',
      canonical: async (file) => file === selected ? `${packageRoot}/lib/bin.js` : file,
      read: async (file) => {
        if (file !== `${packageRoot}/package.json`) throw new Error('wrong root')
        return JSON.stringify({ name: '@deepseek-ai/dsh', bin: { dsh: 'lib/bin.js' } })
      },
      run: async ({ command, args }) => {
        if (args[0] === '--version') return '0.2.2-rc.5'
        if (command === 'npm') return root
        throw new Error('not installed')
      }
    })
    expect(await resolveCliTarget('dsh', installed, npm)).toMatchObject({ channel: 'npm', version: '0.2.2-rc.5',
      command: { command: 'npm', args: ['install', '-g', '@deepseek-ai/dsh@latest'] }, latestUrl: 'https://registry.npmjs.org/@deepseek-ai/dsh/latest',
      checkedVersion: '0.3.0-rc.2', rollback: { command: 'npm', args: ['install', '-g', '@deepseek-ai/dsh@0.3.0-rc.2'] } })
    // The checked release still shows on an installation nobody owns, with no command to go back by.
    const unowned = await resolveCliTarget('dsh', installed, { ...npm, canonical: async (file) => file })
    expect(unowned).toMatchObject({ channel: 'unknown', command: null, latestUrl: null, checkedVersion: '0.3.0-rc.2' })
    expect(unowned?.rollback).toBeUndefined()
  })

  it('treats the Windows DSH desktop launcher as app-managed rather than an unknown installation', async () => {
    const selected = 'D:\\deepseek-harness\\resources\\runtime\\cli\\bin\\dsh.cmd'
    const bundled: Environment = { ...environment, checks: [{ tool: 'dsh', status: 'unknown', version: null, path: selected, signedIn: null, requiresStandaloneCli: true }] }
    expect(await resolveCliTarget('dsh', bundled, host({ platform: 'win32', run: async () => '0.2.2-rc.5' })))
      .toMatchObject({ channel: 'desktop', command: null, latestUrl: null })
  })

  it('uses the owner of a package beneath a Homebrew node prefix, rather than upgrading the wrong cask', async () => {
    const root = '/opt/homebrew/lib/node_modules/@openai/codex'
    const target = await resolveCliTarget('codex', environment, host({ canonical: async (file) => file === '/bin/codex' ? `${root}/bin/codex.js` : file, read: async () => JSON.stringify({ name: '@openai/codex', bin: 'bin/codex.js' }), run: async ({ command, args }) => {
      if (args[0] === '--version') return '1.0.0'
      if (command === 'npm') return '/opt/homebrew/lib/node_modules'
      throw new Error('missing')
    } }))
    expect(target?.channel).toBe('npm')
  })

  it('proves a Homebrew cask against its installed prefix before selecting its updater', async () => {
    const target = await resolveCliTarget('codex', environment, host({
      canonical: async (file) => file === '/bin/codex' ? '/opt/homebrew/Caskroom/codex/1.0.0/codex' : file,
      run: async ({ command, args }) => {
        if (args[0] === '--version') return 'codex-cli 1.0.0'
        if (command !== 'brew') throw new Error('missing')
        if (args[0] === '--prefix') return '/opt/homebrew/Caskroom/codex'
        return JSON.stringify({ casks: [{ version: '2.0.0', installed: '1.0.0' }] })
      }
    }))
    expect(target).toMatchObject({ channel: 'homebrew', command: { command: 'brew', args: ['upgrade', '--cask', 'codex'] }, latestUrl: 'https://formulae.brew.sh/api/cask/codex.json' })
  })

  describe('OpenCode from Homebrew', () => {
    const opencode: Environment = { ...environment, checks: [{ tool: 'opencode', status: 'ok', version: '1.19.5', path: '/opt/homebrew/bin/opencode', signedIn: true }] }
    // brew info answers with homebrew/core's formula whichever tap the keg came from.
    function brewHost(keg: string, tap: string | null): CliTargetHost {
      const cellar = `/opt/homebrew/Cellar/${keg}/1.19.5`
      return host({
        canonical: async (file) => file === '/opt/homebrew/bin/opencode' ? `${cellar}/bin/opencode` : file === `/opt/homebrew/opt/${keg}` ? cellar : file,
        read: async (file) => {
          if (file === `${cellar}/INSTALL_RECEIPT.json` && tap) return JSON.stringify({ source: { tap } })
          throw new Error('missing')
        },
        run: async ({ command, args }) => {
          if (args[0] === '--version') return '1.19.5'
          if (command !== 'brew') throw new Error('missing')
          const name = args.at(-1) ?? ''
          if (args[0] === '--prefix') return `/opt/homebrew/opt/${name}`
          return JSON.stringify({ formulae: [{ tap: 'homebrew/core', versions: { stable: '2.4.4' }, installed: name === keg ? [{ version: '1.19.5' }] : [] }] })
        }
      })
    }

    it('upgrades homebrew/core\'s formula against formulae.brew.sh', async () => {
      expect(await resolveCliTarget('opencode', opencode, brewHost('opencode', 'homebrew/core'))).toMatchObject({
        channel: 'homebrew', command: { command: 'brew', args: ['upgrade', '--formula', 'opencode'] }, latestUrl: 'https://formulae.brew.sh/api/formula/opencode.json'
      })
    })

    it('offers the switch to opencode-v2, not an upgrade that stays on 1.x, for the anomalyco tap\'s opencode', async () => {
      expect(await resolveCliTarget('opencode', opencode, brewHost('opencode', 'anomalyco/tap'))).toMatchObject({
        channel: 'homebrew', command: null, latestUrl: 'https://registry.npmjs.org/@opencode/cli/latest',
        manual: 'brew unlink opencode && brew install anomalyco/tap/opencode-v2'
      })
    })

    it('offers the same switch for a keg installed while the tap was still sst/tap', async () => {
      expect(await resolveCliTarget('opencode', opencode, brewHost('opencode', 'sst/tap'))).toMatchObject({
        command: null, manual: 'brew unlink opencode && brew install anomalyco/tap/opencode-v2'
      })
    })

    it('upgrades the anomalyco tap\'s opencode-v2 against OpenCode\'s releases', async () => {
      expect(await resolveCliTarget('opencode', opencode, brewHost('opencode-v2', 'anomalyco/tap'))).toMatchObject({
        channel: 'homebrew', command: { command: 'brew', args: ['upgrade', '--formula', 'opencode-v2'] }, latestUrl: 'https://registry.npmjs.org/@opencode/cli/latest'
      })
    })

    it('upgrades a formula of a tap it does not know, with no release to compare', async () => {
      expect(await resolveCliTarget('opencode', opencode, brewHost('opencode', 'someone/tap'))).toMatchObject({
        channel: 'homebrew', command: { command: 'brew', args: ['upgrade', '--formula', 'opencode'] }, latestUrl: null
      })
    })
  })

  it('does not mistake a project-local package for a global installation', async () => {
    const target = await resolveCliTarget('codex', environment, host({
      canonical: async (file) => file === '/bin/codex' ? '/repo/node_modules/@openai/codex/bin/codex.js' : file,
      read: async () => JSON.stringify({ name: '@openai/codex', bin: 'bin/codex.js' }),
      run: async ({ args }) => args[0] === '--version' ? '1.0.0' : '/global/node_modules'
    }))
    expect(target).toMatchObject({ channel: 'unknown', command: null })
  })

  it('uses a proven native updater only when help advertises the command', async () => {
    const cursor: Environment = { ...environment, checks: [{ ...environment.checks[0]!, tool: 'cursor', path: '/home/.local/bin/agent' }] }
    const native = host({ canonical: async () => '/home/.local/share/cursor-agent/versions/2026.10.19/cursor-agent', run: async ({ args }) => args[0] === '--version' ? '2026.10.19-abc' : 'Commands:\n  update  Update Cursor' })
    expect(await resolveCliTarget('cursor', cursor, native)).toMatchObject({ channel: 'native', command: { args: ['update'] }, latestUrl: null })
    expect((await resolveCliTarget('cursor', cursor, { ...native, run: async () => '2026.10.19-abc' }))?.command).toBeNull()
  })

  it.each(['darwin', 'linux'] as const)('recognizes the Pi installer and its command usage on %s', async (platform) => {
    const selected = '/home/.local/bin/pi'
    const installed: Environment = { ...environment, checks: [{ tool: 'pi', status: 'ok', version: '1.3.0', path: selected, signedIn: null }] }
    const native = host({
      platform,
      canonical: async (file) => file === selected ? '/home/.pi/agent/bin/pi' : file,
      run: async ({ command, args }) => {
        if (command !== selected) throw new Error('missing')
        if (args[0] === '--version') return '1.3.0'
        return '  pi update [source|self|pi]   Update pi, extensions, or model catalogs'
      }
    })
    expect(await resolveCliTarget('pi', installed, native)).toMatchObject({
      channel: 'native', version: '1.3.0', command: { command: selected, args: ['update', '--self'] },
      latestUrl: 'https://pi.dev/api/installer/releases/latest'
    })
    expect((await resolveCliTarget('pi', installed, { ...native, canonical: async (file) => file }))?.command).toBeNull()
  })

  it.each(['darwin', 'linux'] as const)('recognizes a linked Codex standalone installation on %s', async (platform) => {
    const selected = '/home/.local/bin/codex'
    const standalone: Environment = { ...environment, checks: [{ tool: 'codex', status: 'ok', version: '0.160.1', path: selected, signedIn: true }] }
    const native = host({
      platform,
      canonical: async (file) => file === selected ? '/home/.codex/packages/standalone/releases/0.160.1/bin/codex' : file,
      run: async ({ command, args }) => {
        if (command !== selected) throw new Error('missing')
        if (args[0] === '--version') return 'codex-cli 0.160.1'
        if (args[0] === '--help') return 'Commands:\n  update  Update Codex to the latest version'
        throw new Error('unexpected command')
      }
    })
    expect(await resolveCliTarget('codex', standalone, native)).toMatchObject({
      channel: 'native', version: '0.160.1', command: { command: selected, args: ['update'] },
      latestUrl: 'https://api.github.com/repos/openai/codex/releases/latest', tagPrefix: 'rust-v'
    })
    expect(await resolveCliTarget('codex', standalone, { ...native, run: async () => 'codex-cli 0.160.1' })).toMatchObject({ channel: 'unknown', command: null })
    expect(await resolveCliTarget('codex', standalone, { ...native, canonical: async () => '/home/.codex/packages/standalone-other/bin/codex' })).toMatchObject({ channel: 'unknown', command: null })
  })

  it.each(['darwin', 'linux'] as const)('adds --major when upgrading a native OpenCode 1.x installation that advertises it on %s', async (platform) => {
    const selected = '/home/.opencode/bin/opencode'
    const installed: Environment = { ...environment, checks: [{ tool: 'opencode', status: 'unknown', problem: 'incompatible-version', version: '1.19.6', path: selected, signedIn: null }] }
    const calls: string[][] = []
    const native = (version: string, upgradeHelp: string) => host({
      platform,
      canonical: async (file) => file,
      run: async ({ command, args }) => {
        if (command !== selected) throw new Error('missing')
        calls.push(args)
        if (args[0] === '--version') return version
        if (args[0] === '--help') return 'Commands:\n  opencode upgrade [target]  upgrade opencode to the latest or a specific version'
        if (args[0] === 'upgrade' && args[1] === '--help') return upgradeHelp
        throw new Error(`unexpected args: ${args.join(' ')}`)
      }
    })
    expect(await resolveCliTarget('opencode', installed, native('1.19.6', 'Options:\n  --major  upgrade to OpenCode 2 and remove OpenCode 1'))).toMatchObject({
      channel: 'native',
      version: '1.19.6',
      command: { command: selected, args: ['upgrade', '--major'] },
      latestUrl: 'https://registry.npmjs.org/@opencode/cli/latest'
    })
    expect(await resolveCliTarget('opencode', installed, native('1.19.6', '  -m, --major=true  upgrade to OpenCode 2'))).toMatchObject({
      channel: 'native',
      command: { command: selected, args: ['upgrade', '--major'] }
    })
    // Older 1.x builds without --major (or with only a similar prefix/suffix, or failing subcommand help) fall back to plain upgrade.
    expect(await resolveCliTarget('opencode', installed, native('1.10.0', 'Options:\n  --major-only  unrelated\n  --foo--major  unrelated\n  --method  installation method'))).toMatchObject({
      channel: 'native',
      command: { command: selected, args: ['upgrade'] }
    })
    const failingSubHelp = host({
      platform,
      canonical: async (file) => file,
      run: async ({ command, args }) => {
        if (command !== selected) throw new Error('missing')
        if (args[0] === '--version') return '1.10.0'
        if (args[0] === '--help') return 'Commands:\n  opencode upgrade [target]  upgrade opencode'
        throw new Error('subcommand help failed')
      }
    })
    expect(await resolveCliTarget('opencode', installed, failingSubHelp)).toMatchObject({
      channel: 'native',
      command: { command: selected, args: ['upgrade'] }
    })
    // OpenCode 2.x already satisfies the requirement and never probes or passes --major.
    calls.length = 0
    expect(await resolveCliTarget('opencode', installed, native('2.4.4', ''))).toMatchObject({
      channel: 'native',
      version: '2.4.4',
      command: { command: selected, args: ['upgrade'] }
    })
    expect(calls).not.toContainEqual(['upgrade', '--help'])
    // Unknown version also avoids guessing --major.
    calls.length = 0
    expect(await resolveCliTarget('opencode', installed, native('', ''))).toMatchObject({
      channel: 'native',
      version: null,
      command: { command: selected, args: ['upgrade'] }
    })
    expect(calls).not.toContainEqual(['upgrade', '--help'])
  })

  it('reads versions only from successful official metadata responses', async () => {
    const target = await resolveCliTarget('codex', environment, host())
    if (!target) throw new Error('no target')
    const feed = { ...target, latestUrl: 'https://api.github.com/repos/openai/codex/releases/latest', tagPrefix: 'rust-v' }
    expect(await latestCliVersion(feed, async () => new Response(JSON.stringify({ tag_name: 'rust-v1.2.3' })))).toBe('1.2.3')
    await expect(latestCliVersion(feed, async () => new Response('', { status: 503 }))).rejects.toThrow('agent-cli-network')
    expect(await latestCliVersion(feed, async () => new Response('{}'))).toBeNull()
  })
})
