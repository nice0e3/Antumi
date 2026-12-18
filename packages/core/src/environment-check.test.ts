import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EnvironmentService, findOnPath, parseVersion } from './environment-check'
import { codebuddy } from './agents/codebuddy/codebuddy-adapter'
import { codebuddyAuthDir } from './agents/codebuddy/codebuddy-account'
import { zcode } from './agents/zcode/zcode-adapter'
import { antigravity } from './agents/antigravity/antigravity-adapter'
import { doubaoSupported } from './agents/doubao/doubao-adapter'
import { raccoon } from './agents/raccoon/raccoon-adapter'
import { AgentAccountStore } from './agent-accounts'
import type { CredentialRecord } from './credential-store'
import { writeTestNodeCommand } from './test-node-command'

describe('environment check', () => {
  let root: string
  let bin: string
  const fakeTool = (name: string, says: string) => {
    const file = path.join(bin, name)
    writeFileSync(file, `#!/bin/sh\necho "${says}"\n`)
    chmodSync(file, 0o755)
  }

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-environment-'))
    bin = path.join(root, 'bin')
    mkdirSync(bin)
    // Antigravity's server is found in Antumi's own folder, not on the path.
    vi.stubEnv('ANTUMI_HOME', root)
    // Its agy CLI is also looked for in the user's own ~/.local/bin, whatever the path says: a machine
    // that has it would add a runtime to the Antigravity check. The user's folder is an empty one here.
    vi.spyOn(os, 'homedir').mockReturnValue(root)
    vi.stubEnv('HOME', root)
    vi.stubEnv('USERPROFILE', root)
    vi.stubEnv('LOCALAPPDATA', path.join(root, 'AppData', 'Local'))
    vi.stubEnv('CODEBUDDY_API_KEY', '')
    vi.stubEnv('QODER_CLI_BIN', '')
    vi.stubEnv('QODERCN_CLI_BIN', '')
    vi.stubEnv('KIRO_CLI_BIN', '')
    // ZCode's adapter also scans /Applications, outside the supplied applicationDirs.
    vi.spyOn(zcode, 'detect').mockResolvedValue({ status: 'missing', version: null, path: null, signedIn: null })
    // Antigravity also probes fixed Homebrew paths outside the fixture's PATH and home.
    vi.spyOn(antigravity, 'detect').mockResolvedValue({ status: 'missing', version: null, path: null, signedIn: null })
    // Raccoon's desktop app is looked for in /Applications and the Windows registry, outside the supplied folders.
    vi.spyOn(raccoon, 'detect').mockResolvedValue({ status: 'missing', version: null, path: null, signedIn: null })
  })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }) })
  // These agents offer installation even when no companion app is present.
  const others = (installations: readonly { agent: string }[] = []) => installations.filter((each) => each.agent !== 'antigravity' && each.agent !== 'kimi' && each.agent !== 'gemini' && each.agent !== 'codebuddy' && each.agent !== 'codearts' && each.agent !== 'trae' && each.agent !== 'omp' && each.agent !== 'workbuddy' && each.agent !== 'mcode' && each.agent !== 'qoder' && each.agent !== 'qodercn' && each.agent !== 'kiro' && each.agent !== 'doubao')

  it('keeps runtime details returned by the Antigravity detector', async () => {
    const runtime = { active: 'managed-acp' as const, available: ['agy-cli' as const] }
    vi.spyOn(antigravity, 'detect').mockResolvedValue({ status: 'missing', version: null, path: null, signedIn: null, runtime })
    const service = new EnvironmentService({ pathEnv: bin, platform: process.platform, applicationDirs: [root], signedIn: {} })
    expect((await service.check()).checks.find((check) => check.tool === 'antigravity')).toEqual({
      tool: 'antigravity', status: 'missing', version: null, path: null, signedIn: null, runtime
    })
  })

  it('reads the first dotted triple as the version', () => {
    expect(parseVersion('git version 2.39.3 (Apple Git-145)')).toBe('2.39.3')
    expect(parseVersion('2.1.263 (Claude Code)')).toBe('2.1.263')
    expect(parseVersion('codex-cli 0.156.1')).toBe('0.156.1')
    expect(parseVersion('nothing here')).toBeNull()
  })

  it('detects OpenClaw without claiming a Gateway connection', async () => {
    const command = writeTestNodeCommand(bin, 'openclaw', "if (process.argv[2] === '--version') console.log('OpenClaw 2026.12.10 (0f68edc)')")
    const service = new EnvironmentService({ pathEnv: bin, platform: process.platform, applicationDirs: [], signedIn: {} })
    const environment = await service.check()
    expect(environment.checks.find((check) => check.tool === 'openclaw')).toEqual({
      tool: 'openclaw', path: command, version: '2026.12.10', status: 'ok', signedIn: null
    })
  })

  it('closes stdin on version probes that wait for the end of redirected input', async () => {
    // aider has no custom detector: its version goes through the generic probe.
    const command = writeTestNodeCommand(bin, 'aider', "process.stdin.on('end', () => console.log('aider 0.99.0')); process.stdin.resume()")
    const service = new EnvironmentService({ pathEnv: bin, platform: process.platform, applicationDirs: [root], signedIn: {} })
    const environment = await service.check()
    expect(environment.detectedAgents?.find((agent) => agent.id === 'aider')).toMatchObject({
      locations: [{ source: 'cli', path: command }],
      cliCheck: { status: 'responded', version: '0.99.0', reason: null }
    })
  }, 15_000)

  it('uses the sign-in hook when a custom detector leaves authentication unknown', async () => {
    vi.spyOn(codebuddy, 'detect').mockResolvedValue({ status: 'ok', version: '2.185.0', path: '/codebuddy', signedIn: null })
    const signedIn = vi.fn(async () => true)
    const service = new EnvironmentService({ pathEnv: bin, platform: process.platform, applicationDirs: [], signedIn: { codebuddy: signedIn } })
    expect((await service.check()).checks.find((check) => check.tool === 'codebuddy')).toMatchObject({ status: 'ok', signedIn: true })
    expect(signedIn).toHaveBeenCalledOnce()
  })

  it('prefers authentication over the legacy hook for a successful custom detector', async () => {
    vi.spyOn(codebuddy, 'detect').mockResolvedValue({ status: 'ok', version: '2.185.0', path: '/codebuddy', signedIn: null })
    const signedIn = vi.fn(async () => false)
    const authentication = vi.fn(async () => ({ signedIn: true, authSource: 'account' as const }))
    const service = new EnvironmentService({ pathEnv: bin, platform: process.platform, applicationDirs: [], signedIn: { codebuddy: signedIn }, authentication: { codebuddy: authentication } })
    expect((await service.check()).checks.find((check) => check.tool === 'codebuddy')).toMatchObject({ signedIn: true, authSource: 'account' })
    expect(authentication).toHaveBeenCalledOnce()
    expect(signedIn).not.toHaveBeenCalled()
  })

  it.each([
    { status: 'missing', version: null, path: null, signedIn: null },
    { status: 'unknown', version: null, path: '/codebuddy', signedIn: null, problem: 'probe-failed' },
    { status: 'unknown', version: '1.0.0', path: '/codebuddy', signedIn: null, problem: 'incompatible-version' },
    { status: 'ok', version: '2.185.0', path: '/codebuddy', signedIn: true }
  ] as const)('keeps custom detection intact for $status / $signedIn', async (detected) => {
    vi.spyOn(codebuddy, 'detect').mockResolvedValue(detected)
    const signedIn = vi.fn(async () => false)
    const authentication = vi.fn(async () => ({ signedIn: false }))
    const service = new EnvironmentService({ pathEnv: bin, platform: process.platform, applicationDirs: [], signedIn: { codebuddy: signedIn }, authentication: { codebuddy: authentication } })
    expect((await service.check()).checks.find((check) => check.tool === 'codebuddy')).toEqual({ tool: 'codebuddy', ...detected })
    expect(signedIn).not.toHaveBeenCalled()
    expect(authentication).not.toHaveBeenCalled()
  })

  it('reports an agent whose detector throws as unknown and still checks the others', async () => {
    vi.spyOn(codebuddy, 'detect').mockRejectedValue(new Error('command-needs-shell'))
    writeTestNodeCommand(bin, 'claude', "console.log('2.1.263 (Claude Code)')")
    const service = new EnvironmentService({ pathEnv: bin, platform: process.platform, applicationDirs: [], signedIn: {} })
    const { checks } = await service.check()
    expect(checks.find((check) => check.tool === 'codebuddy')).toEqual({ tool: 'codebuddy', status: 'unknown', version: null, path: null, signedIn: null, problem: 'probe-failed' })
    expect(checks.find((check) => check.tool === 'claude')).toMatchObject({ status: 'ok', version: '2.1.263' })
  }, 15_000)

  it('upgrades a signed-out custom detector when an active stored key account is signed in', async () => {
    writeTestNodeCommand(bin, 'codebuddy', "console.log('2.185.0')")
    const kept = new Map<string, CredentialRecord>()
    const accounts = new AgentAccountStore(path.join(root, 'accounts.json'), path.join(root, 'account-homes'), {
      signIn: async () => { throw new Error('unused') }, waitForExit: async () => 0, accountChanged: () => {}, changed: () => {},
      newId: () => 'work',
      credentials: {
        get: (kind, instance) => kept.get(`${kind}:${instance}`) ?? null,
        set: async (kind, instance, record) => { kept.set(`${kind}:${instance}`, record) },
        delete: async (kind, instance) => { kept.delete(`${kind}:${instance}`) }
      }
    })
    await accounts.load()
    await accounts.add('codebuddy', 'CN', { apiKey: 'stored-key', edition: 'china' })
    await accounts.activate('codebuddy', 'work')
    const service = new EnvironmentService({
      pathEnv: bin, platform: process.platform, applicationDirs: [],
      signedIn: { codebuddy: () => accounts.activeSignedIn('codebuddy') }
    })
    expect((await service.check()).checks.find((check) => check.tool === 'codebuddy')).toMatchObject({ status: 'ok', version: '2.185.0', signedIn: true })
    kept.clear()
    expect((await service.check(true)).checks.find((check) => check.tool === 'codebuddy')).toMatchObject({ status: 'ok', version: '2.185.0', signedIn: false })
  }, 15_000)

  it.each(['signedIn', 'authentication'] as const)('keeps unknown authentication when the $0 hook fails', async (hook) => {
    vi.spyOn(codebuddy, 'detect').mockResolvedValue({ status: 'ok', version: '2.185.0', path: '/codebuddy', signedIn: null })
    const fail = async (): Promise<never> => { throw new Error('unavailable') }
    const service = new EnvironmentService({ pathEnv: bin, platform: process.platform, applicationDirs: [], signedIn: hook === 'signedIn' ? { codebuddy: fail } : {}, ...(hook === 'authentication' ? { authentication: { codebuddy: fail } } : {}) })
    expect((await service.check()).checks.find((check) => check.tool === 'codebuddy')).toMatchObject({ status: 'ok', signedIn: null })
  })

  it('reports CodeBuddy sign-in markers through its own detector', async () => {
    writeTestNodeCommand(bin, 'codebuddy', "console.log('2.185.0')")
    const auth = codebuddyAuthDir(process.platform, root)
    mkdirSync(auth, { recursive: true })
    writeFileSync(path.join(auth, 'Tencent-Cloud.coding-copilot.info'), '')
    const signedIn = vi.fn(async () => false)
    const service = new EnvironmentService({ pathEnv: bin, platform: process.platform, applicationDirs: [], signedIn: { codebuddy: signedIn } })
    expect((await service.check()).checks.find((check) => check.tool === 'codebuddy')).toMatchObject({ status: 'ok', version: '2.185.0', signedIn: true })
    expect(signedIn).not.toHaveBeenCalled()
  }, 15_000)

  it('excludes rejected Grok launchers from Cursor discovery and preserves the CLI install offer', async () => {
    const grokBin = path.join(root, 'grok-bin')
    const cursorBin = path.join(root, 'cursor-bin')
    mkdirSync(grokBin)
    mkdirSync(cursorBin)
    writeTestNodeCommand(grokBin, 'cursor-agent', "console.log('grok 2.0.7 (11c359439e88, public 1.0.98) [unified]')")
    const appPath = process.platform === 'win32'
      ? path.join(root, 'cursor', 'Cursor.exe')
      : process.platform === 'darwin'
        ? path.join(root, 'Cursor.app', 'Contents', 'Info.plist')
        : path.join(root, 'cursor', 'cursor')
    mkdirSync(path.dirname(appPath), { recursive: true })
    writeFileSync(appPath, 'cursor', { mode: 0o755 })
    const expectedApp = process.platform === 'darwin' ? path.join(root, 'Cursor.app') : appPath

    const grokOnly = new EnvironmentService({ pathEnv: grokBin, platform: process.platform, applicationDirs: [root], signedIn: {} })
    const envWithGrok = await grokOnly.check()
    expect(envWithGrok.checks.find((check) => check.tool === 'cursor')).toMatchObject({ status: 'missing', path: null })
    expect(envWithGrok.detectedAgents?.find((agent) => agent.id === 'cursor')).toEqual({
      id: 'cursor', name: 'Cursor', locations: [{ source: 'application', path: expectedApp }]
    })
    expect(others(envWithGrok.cliInstallations)).toEqual([expect.objectContaining({ agent: 'cursor' })])

    const realCursor = writeTestNodeCommand(
      cursorBin, 'cursor-agent',
      "console.log(process.argv[2]==='--version'?'2026.12.02-5c6ebdc':process.argv[2]==='acp'?'Usage: cursor-agent acp':JSON.stringify({userEmail:'dev@example.invalid'}))"
    )
    const both = new EnvironmentService({ pathEnv: [grokBin, cursorBin].join(path.delimiter), platform: process.platform, applicationDirs: [root], signedIn: {} })
    const envWithBoth = await both.check()
    expect(envWithBoth.checks.find((check) => check.tool === 'cursor')).toMatchObject({ status: 'ok', version: '2026.12.02-5c6ebdc', path: realCursor, signedIn: true, nativeAccountLogin: true })
    expect(envWithBoth.detectedAgents?.find((agent) => agent.id === 'cursor')).toEqual({
      id: 'cursor', name: 'Cursor',
      locations: [{ source: 'cli', path: realCursor }, { source: 'application', path: expectedApp }]
    })
  }, 15_000)

  it.skipIf(process.platform === 'win32')('reports the active authentication source and notices a switch back to an account', async () => {
    fakeTool('codex', 'codex-cli 0.170.0')
    const legacy = vi.fn(async () => false)
    const identify = vi.fn<() => Promise<{ signedIn: boolean; authSource: 'account' | 'native-provider' }>>()
      .mockResolvedValueOnce({ signedIn: true, authSource: 'native-provider' })
      .mockResolvedValueOnce({ signedIn: true, authSource: 'account' })
    const changed = vi.fn()
    const service = new EnvironmentService({ pathEnv: bin, platform: process.platform, applicationDirs: [root], signedIn: { codex: legacy }, authentication: { codex: identify }, changed })
    expect((await service.check()).checks.find((check) => check.tool === 'codex')).toMatchObject({ signedIn: true, authSource: 'native-provider' })
    expect((await service.check(true)).checks.find((check) => check.tool === 'codex')).toMatchObject({ signedIn: true, authSource: 'account' })
    expect(legacy).not.toHaveBeenCalled()
    expect(changed).toHaveBeenCalledTimes(2)
  })

  it.skipIf(process.platform === 'win32')('finds only what the path can run', async () => {
    fakeTool('git', 'git version 9.9.9')
    writeFileSync(path.join(bin, 'claude'), 'not executable')
    expect(await findOnPath('git', `${root}${path.delimiter}${bin}`, process.platform)).toBe(path.join(bin, 'git'))
    expect(await findOnPath('claude', bin, process.platform)).toBeNull()
    expect(await findOnPath('codex', '', process.platform)).toBeNull()
  })

  it.skipIf(process.platform === 'win32')('reports each tool, its version and whether it is signed in', async () => {
    fakeTool('git', 'git version 9.9.9')
    fakeTool('claude', '2.1.263 (Claude Code)')
    const service = new EnvironmentService({
      pathEnv: bin,
      platform: process.platform,
      applicationDirs: [root],
      signedIn: { claude: async () => false, codex: async () => true },
      now: () => 1000
    })
    const environment = await service.check()
    expect(environment).toEqual({
      checks: [
        { tool: 'git', status: 'ok', version: '9.9.9', path: path.join(bin, 'git'), signedIn: null },
        { tool: 'claude', status: 'ok', version: '2.1.263', path: path.join(bin, 'claude'), signedIn: false },
        { tool: 'codex', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'cursor', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'opencode', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'pi', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'dsh', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'antigravity', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'zcode', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'kimi', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'gemini', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'codebuddy', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'codearts', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'trae', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'omp', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'hermes', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'workbuddy', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'mcode', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'qoder', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'qodercn', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'kiro', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'doubao', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'raccoon', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'openclaw', status: 'missing', version: null, path: null, signedIn: null }
      ],
      detectedAgents: [{ id: 'claude', name: 'Claude Code', locations: [{ source: 'cli', path: path.join(bin, 'claude') }] }],
      // Antumi downloads Antigravity's server itself, so offers it with no application found.
      cliInstallations: [expect.objectContaining({ agent: 'antigravity' }), expect.objectContaining({ agent: 'kimi' }), expect.objectContaining({ agent: 'gemini' }), expect.objectContaining({ agent: 'codebuddy' }), expect.objectContaining({ agent: 'codearts' }), expect.objectContaining({ agent: 'trae' }), expect.objectContaining({ agent: 'omp' }), expect.objectContaining({ agent: 'workbuddy' }), expect.objectContaining({ agent: 'mcode' }), expect.objectContaining({ agent: 'qoder' }), expect.objectContaining({ agent: 'qodercn' }), expect.objectContaining({ agent: 'kiro' }), ...(doubaoSupported(process.platform) ? [expect.objectContaining({ agent: 'doubao' })] : [])],
      searchPath: [bin],
      checkedAt: 1000
    })
  })

  it.skipIf(process.platform === 'win32')('counts the macOS stand-in for git as missing, without running it', async () => {
    // Running the stand-in would offer the developer tools in a system dialog.
    const file = path.join(bin, 'git')
    writeFileSync(file, `#!/bin/sh\ntouch "${path.join(root, 'ran')}"\necho "git version 9.9.9"\n`)
    chmodSync(file, 0o755)
    const stub = new EnvironmentService({ pathEnv: bin, platform: 'darwin', applicationDirs: [root], signedIn: {}, macGitStub: async (found) => found === file })
    expect((await stub.check()).checks[0]).toEqual({ tool: 'git', status: 'missing', version: null, path: null, signedIn: null })
    expect(existsSync(path.join(root, 'ran'))).toBe(false)
    const real = new EnvironmentService({ pathEnv: bin, platform: 'darwin', applicationDirs: [root], signedIn: {}, macGitStub: async () => false })
    expect((await real.check()).checks[0]).toMatchObject({ tool: 'git', status: 'ok', version: '9.9.9' })
  })

  it.skipIf(process.platform === 'win32')('keeps the last answer until asked again', async () => {
    let now = 1000
    const service = new EnvironmentService({ pathEnv: bin, platform: process.platform, applicationDirs: [root], signedIn: {}, now: () => now })
    const first = await service.check()
    fakeTool('git', 'git version 9.9.9')
    expect(await service.check()).toBe(first)
    expect((await service.check(true)).checks[0]).toMatchObject({ tool: 'git', status: 'ok' })
    now += 10 * 60_000
    fakeTool('codex', 'codex-cli 0.156.1')
    expect((await service.check()).checks[2]).toMatchObject({ tool: 'codex', version: '0.156.1' })
  })

  it.skipIf(process.platform === 'win32')('refreshes after a pending look so a completed install is not missed', async () => {
    fakeTool('claude', '2.1.263 (Claude Code)')
    let started = () => {}
    let release = () => {}
    let calls = 0
    const checking = new Promise<void>((resolve) => { started = resolve })
    const gate = new Promise<void>((resolve) => { release = resolve })
    const service = new EnvironmentService({ pathEnv: bin, platform: process.platform, applicationDirs: [root], signedIn: {
      claude: async () => { if (++calls === 1) { started(); await gate } return true }
    } })
    const beforeInstall = service.check()
    await checking
    fakeTool('cursor-agent', 'cursor 1.0.0')
    const afterInstall = service.check(true)
    release()
    expect((await beforeInstall).checks.find((each) => each.tool === 'cursor')?.status).toBe('missing')
    expect((await afterInstall).checks.find((each) => each.tool === 'cursor')?.path).toBe(path.join(bin, 'cursor-agent'))
  })

  it.skipIf(process.platform === 'win32')('calls a tool that will not say its version found but unknown', async () => {
    const file = path.join(bin, 'codex')
    writeFileSync(file, '#!/bin/sh\nexit 1\n')
    chmodSync(file, 0o755)
    const service = new EnvironmentService({ pathEnv: bin, platform: process.platform, applicationDirs: [root], signedIn: { codex: async () => { throw new Error('no') } } })
    expect((await service.check()).checks[2]).toEqual({ tool: 'codex', status: 'unknown', version: null, path: file, signedIn: null, problem: 'probe-failed' })
  })

  it.skipIf(process.platform === 'win32')('finds an application without its CLI, then groups both installations', async () => {
    const application = path.join(root, 'Cursor.app')
    mkdirSync(path.join(application, 'Contents'), { recursive: true })
    writeFileSync(path.join(application, 'Contents', 'Info.plist'), 'cursor')
    const service = new EnvironmentService({ pathEnv: bin, platform: 'darwin', applicationDirs: [root], signedIn: {} })
    expect((await service.check()).detectedAgents).toEqual([
      { id: 'cursor', name: 'Cursor', locations: [{ source: 'application', path: application }] }
    ])
    expect(others((await service.check()).cliInstallations)).toEqual([{ agent: 'cursor', shell: 'bash', command: 'curl https://cursor.com/install -fsS | bash' }])

    fakeTool('cursor-agent', 'cursor 1.0.0')
    fakeTool('gemini', 'gemini 1.0.0')
    expect((await service.check(true)).detectedAgents).toEqual([
      { id: 'cursor', name: 'Cursor', locations: [
        { source: 'cli', path: path.join(bin, 'cursor-agent') },
        { source: 'application', path: application }
      ], cliCheck: { status: 'responded', version: '1.0.0', reason: null } },
      { id: 'gemini', name: 'Gemini CLI', locations: [{ source: 'cli', path: path.join(bin, 'gemini') }],
        cliCheck: { status: 'responded', version: '1.0.0', reason: null } }
    ])
    expect(others((await service.check()).cliInstallations)).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('takes the ChatGPT app for Codex and offers its CLI', async () => {
    const application = path.join(root, 'ChatGPT.app')
    mkdirSync(path.join(application, 'Contents'), { recursive: true })
    writeFileSync(path.join(application, 'Contents', 'Info.plist'), 'chatgpt')
    const service = new EnvironmentService({ pathEnv: bin, platform: 'darwin', applicationDirs: [root], signedIn: {} })
    expect((await service.check()).detectedAgents).toEqual([
      { id: 'codex', name: 'Codex', locations: [{ source: 'application', path: application }] }
    ])
    expect(others((await service.check()).cliInstallations)).toEqual([{ agent: 'codex', shell: 'bash', command: 'npm install -g @openai/codex' }])
  })

  it.each([
    { platform: 'win32', application: 'cursor/Cursor.exe', shell: 'powershell' },
    { platform: 'linux', application: 'cursor/cursor', shell: 'bash' }
  ] as const)('finds an app without its CLI on $platform', async ({ platform, application, shell }) => {
    const file = path.join(root, application)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, '', { mode: 0o755 })
    const service = new EnvironmentService({ pathEnv: bin, platform, applicationDirs: [root], signedIn: {} })
    const environment = await service.check()
    expect(environment.detectedAgents).toEqual([{ id: 'cursor', name: 'Cursor', locations: expect.arrayContaining([{ source: 'application', path: file }]) }])
    expect(others(environment.cliInstallations)).toEqual([expect.objectContaining({ agent: 'cursor', shell })])
    if (platform === 'win32') {
      writeFileSync(path.join(bin, 'cursor-agent.cmd'), '@echo off\r\n')
      const installed = await service.check(true)
      expect(installed.checks.find((each) => each.tool === 'cursor')).toMatchObject({ status: 'unknown', path: path.join(bin, 'cursor-agent.cmd') })
      expect(others(installed.cliInstallations)).toEqual([])
    }
  })

  it.skipIf(process.platform === 'win32')('reports a CLI that does not answer --version without claiming it works', async () => {
    const file = path.join(bin, 'gemini')
    writeFileSync(file, '#!/bin/sh\nexit 1\n')
    chmodSync(file, 0o755)
    const service = new EnvironmentService({ pathEnv: bin, platform: process.platform, applicationDirs: [root], signedIn: {} })
    expect((await service.check()).detectedAgents).toEqual([
      { id: 'gemini', name: 'Gemini CLI', locations: [{ source: 'cli', path: file }],
        cliCheck: { status: 'unverified', version: null, reason: 'probe-failed' } }
    ])
  })

  it('keeps a Windows command shim discoverable without trying to execute it directly', async () => {
    const file = path.join(bin, 'gemini.cmd')
    writeFileSync(file, '@echo off\r\n')
    const service = new EnvironmentService({ pathEnv: bin, platform: 'win32', applicationDirs: [], signedIn: {} })
    expect((await service.check()).detectedAgents).toEqual([
      { id: 'gemini', name: 'Gemini CLI', locations: [{ source: 'cli', path: file }],
        cliCheck: { status: 'unverified', version: null, reason: 'windows-shim' } }
    ])
  })

  it.skipIf(process.platform === 'win32')('announces actual discovery changes but not unchanged refreshes', async () => {
    const changes: string[][] = []
    const service = new EnvironmentService({ pathEnv: bin, platform: process.platform, applicationDirs: [root], signedIn: {},
      changed: (environment) => changes.push((environment.detectedAgents ?? []).map((agent) => agent.id)) })
    await service.check()
    await service.check(true)
    expect(changes).toEqual([[]])
    fakeTool('gemini', 'gemini 1.0.0')
    await service.check(true)
    expect(changes).toEqual([[], ['gemini']])
  })
})
