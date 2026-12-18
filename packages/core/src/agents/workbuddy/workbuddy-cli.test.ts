import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { writeTestNodeCommand } from '../../test-node-command'
import { agentDescriptor } from '@antumi/protocol'
// Entered through the registry, as core is: the adapter files reach it while they load.
import { adapterOf } from '..'
import { setWorkbuddyPlugins, workbuddyInstallation } from './workbuddy-adapter'

const workbuddy = adapterOf('workbuddy')
const codebuddy = adapterOf('codebuddy')

const launch = { providerSessionId: null, resume: false, handoffPath: null, extraProjects: [] }
const dirs: string[] = []
afterEach(() => { vi.unstubAllEnvs(); dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })) })

describe('WorkBuddy on the published CodeBuddy CLI', () => {
  it('is installed from the one npm package on every platform, and run as the same command', () => {
    expect(workbuddyInstallation('darwin')).toEqual({ agent: 'workbuddy', shell: 'bash', command: 'npm install -g @tencent-ai/codebuddy-code' })
    expect(workbuddyInstallation('linux').shell).toBe('bash')
    expect(workbuddyInstallation('win32')).toEqual({ agent: 'workbuddy', shell: 'powershell', command: 'npm install -g @tencent-ai/codebuddy-code' })
    expect(workbuddy.installation?.('win32')).toEqual(workbuddyInstallation('win32'))
    expect(workbuddy.command(launch)).toEqual({ command: 'codebuddy', args: ['--acp'] })
    expect(workbuddy.command({ ...launch, extraProjects: ['/other'] })).toEqual({ command: 'codebuddy', args: ['--acp', '--add-dir', '/other'] })
  })

  it('loads the skills bundle Antumi built for its start, as a plugin folder, for WorkBuddy and for CodeBuddy', () => {
    for (const agent of [workbuddy, codebuddy]) {
      expect(agent.command({ ...launch, skills: { dir: '/antumi/skills/bundles/abc' } })).toEqual({ command: 'codebuddy', args: ['--acp', '--plugin-dir', '/antumi/skills/bundles/abc'] })
      expect(agent.command({ ...launch, extraProjects: ['/other'], skills: { dir: '/s' } }).args).toEqual(['--acp', '--add-dir', '/other', '--plugin-dir', '/s'])
      expect(agent.command(launch).args).toEqual(['--acp'])
    }
    expect(agentDescriptor('workbuddy').capabilities.skills).toBe(true)
    expect(agentDescriptor('codebuddy').capabilities.skills).toBe(true)
  })

  it('loads the plugins installed in WorkBuddy’s own store at each start, and none when there are none or the store cannot say', async () => {
    // A stand-in CLI on a PATH of its own: the start finds the command it runs, on every system.
    const dir = mkdtempSync(path.join(os.tmpdir(), 'wb-prepare-'))
    dirs.push(dir)
    writeTestNodeCommand(dir, 'codebuddy', 'process.exit(0)')
    vi.stubEnv('PATH', dir + path.delimiter + (process.env.PATH ?? ''))
    const stage = { sessionsRoot: '/s', conversationId: 'c', stageId: 's', planOnly: false }
    setWorkbuddyPlugins({ dirs: async () => ['/store/plugins/cache/m/a/1', '/store/plugins/cache/m/b/2'] })
    const prepared = await workbuddy.launch!.prepare(stage, undefined, launch)
    expect(prepared.args).toEqual(['--plugin-dir', '/store/plugins/cache/m/a/1', '--plugin-dir', '/store/plugins/cache/m/b/2'])
    setWorkbuddyPlugins({ dirs: async () => [] })
    expect((await workbuddy.launch!.prepare(stage, undefined, launch)).args ?? []).toEqual([])
    setWorkbuddyPlugins({ dirs: async () => { throw new Error('unreadable') } })
    expect((await workbuddy.launch!.prepare(stage, undefined, launch)).args ?? []).toEqual([])
    // A locked-down start takes none: nothing that would widen what it may do.
    setWorkbuddyPlugins({ dirs: async () => ['/store/plugins/cache/m/a/1'] })
    expect((await workbuddy.launch!.prepare(stage, undefined, { ...launch, lockdown: { tools: [] } })).args ?? []).toEqual([])
    // CodeBuddy never gets WorkBuddy's.
    expect((await codebuddy.launch!.prepare(stage, undefined, launch)).args ?? []).toEqual([])
    setWorkbuddyPlugins(null)
  })

  // On a provider only the models move into the stage; its sessions stay where a restart resumes them.
  it.skipIf(process.platform === 'win32')('keeps a provider start\'s sessions out of the stage, isolated or not', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'wb-provider-'))
    dirs.push(dir)
    writeTestNodeCommand(dir, 'codebuddy', 'process.exit(0)')
    vi.stubEnv('PATH', dir + path.delimiter + (process.env.PATH ?? ''))
    vi.stubEnv('CODEBUDDY_CONFIG_DIR', path.join(dir, 'own-home'))
    const sessionsRoot = path.join(dir, 'sessions')
    const stage = { sessionsRoot, conversationId: 'c', stageId: 's', planOnly: false }
    const provider = {
      providerId: 'p', headers: {}, endpoint: { wire: 'openai-chat' as const, baseUrl: 'http://127.0.0.1:1/v1', anthropic: null },
      models: [{ id: 'm', label: null, contextWindow: null, maxOutput: null, efforts: [] }], defaultModel: 'm', smallModel: 'm', apiKey: 'sk-x'
    }
    const shared = await workbuddy.launch!.prepare(stage, undefined, { ...launch, provider })
    expect(shared.env?.CODEBUDDY_CONFIG_DIR).toBeUndefined()
    expect(shared.env?.WORKBUDDY_CONFIG_DIR).toBe(path.join(sessionsRoot, 'c', 'launch', 's', 'workbuddy-models'))
    expect(shared.unsetEnv).toContain('CODEBUDDY_DISABLE_CUSTOM_MODELS_FILE')
    // No account is needed for isolation on a provider: its sessions get Antumi's folder of their own.
    const isolated = await workbuddy.launch!.prepare({ ...stage, stageId: 't' }, undefined, { ...launch, provider, isolatedHistory: true })
    expect(isolated.env?.CODEBUDDY_CONFIG_DIR).toBe(path.join(dir, 'agent-homes', 'workbuddy', 'model-provider'))
    expect(isolated.env?.WORKBUDDY_CONFIG_DIR).toBe(path.join(sessionsRoot, 'c', 'launch', 't', 'workbuddy-models'))
  })

  it('offers its two sites as editions of an API key, and only keys: it reads no sign-in of the WorkBuddy app', () => {
    const keys = agentDescriptor('workbuddy').accountKeys
    expect(keys?.editions.map((edition) => edition.id)).toEqual(['china', 'international'])
    expect(keys?.only).toBe(true)
    expect(agentDescriptor('workbuddy', 'en').accountKeys?.editions.map((edition) => edition.label)).toEqual(['China (workbuddy.cn)', 'International (workbuddy.ai)'])
    expect(workbuddy.accounts?.keys?.('k', 'china')).toEqual({ CODEBUDDY_API_KEY: 'k', CODEBUDDY_INTERNET_ENVIRONMENT: 'internal' })
    expect(workbuddy.accounts?.keys?.('k', 'international')).toEqual({ CODEBUDDY_API_KEY: 'k', CODEBUDDY_INTERNET_ENVIRONMENT: 'public' })
    // Its own sign-in is CodeBuddy's, not WorkBuddy's: it is never taken for a sign-in to this agent.
    expect(workbuddy.signedIn).toBeTypeOf('function')
  })

  it('does not take CodeBuddy’s own login or terminal history for its own', async () => {
    // Whatever CodeBuddy holds, WorkBuddy's own account is not signed in until a key is added.
    expect(await workbuddy.signedIn?.(undefined)).toBe(false)
    // An account of its own is judged by its key, by core.
    expect(await workbuddy.signedIn?.('/home/account')).toBeNull()
    // Its sessions are the WorkBuddy app's own (workbuddy-transcripts.ts), never CodeBuddy's: the two are different sources.
    expect(workbuddy.transcripts).toBeDefined()
    expect(codebuddy.transcripts).toBeDefined()
    expect(workbuddy.transcripts).not.toBe(codebuddy.transcripts)
  })

  it('runs its models through its own dialect and registers as a kind of its own', () => {
    expect(workbuddy.kind).toBe('workbuddy')
    expect(workbuddy.permissionModes).toEqual(['ask', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypass', 'fullAccess'])
    expect(workbuddy.createDriver('stage', { cwd: '/work', extraDirs: [], resume: null })).not.toBe(codebuddy.createDriver('stage', { cwd: '/work', extraDirs: [], resume: null }))
  })
})

// A stand-in for the CLI, on PATH: it writes what it was started with to a file, and lists models only for a login or a key.
describe('WorkBuddy’s model list is asked with the account it runs as', () => {

  it('starts the probe with the account’s own variables, so an account signed in in the browser lists its models', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'wb-catalog-'))
    dirs.push(dir)
    const bin = path.join(dir, 'bin')
    mkdirSync(bin)
    const seen = path.join(dir, 'env.json')
    writeTestNodeCommand(bin, 'codebuddy', `
const fs = require('fs')
const env = process.env
fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ token: env.CODEBUDDY_AUTH_TOKEN ?? null, headers: env.CODEBUDDY_CUSTOM_HEADERS ?? null, site: env.CODEBUDDY_INTERNET_ENVIRONMENT ?? null, config: env.CODEBUDDY_CONFIG_DIR ?? null }))
const signedIn = Boolean(env.CODEBUDDY_AUTH_TOKEN || env.CODEBUDDY_API_KEY)
let buffer = ''
process.stdin.on('data', (chunk) => {
  buffer += chunk
  for (;;) {
    const at = buffer.indexOf('\\n')
    if (at < 0) return
    const line = buffer.slice(0, at)
    buffer = buffer.slice(at + 1)
    if (!line.trim()) continue
    const message = JSON.parse(line)
    if (message.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } }) + '\\n')
    if (message.method === 'session/new') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { sessionId: 's', models: signedIn ? { currentModelId: 'hy3', availableModels: [{ modelId: 'hy3', name: 'Hy3', description: 'x0.00 credits', _meta: { credits: 'x0.00 credits', maxInputTokens: 192000 } }] } : { availableModels: [] } } }) + '\\n')
  }
})
setTimeout(() => process.exit(0), 8000)
`)
    vi.stubEnv('PATH', bin + path.delimiter + (process.env.PATH ?? ''))
    const env = { CODEBUDDY_AUTH_TOKEN: 'acc-1', CODEBUDDY_API_KEY: '', CODEBUDDY_INTERNET_ENVIRONMENT: 'internal', CODEBUDDY_CUSTOM_HEADERS: 'X-IDE-Type: WorkBuddy', CODEBUDDY_CONFIG_DIR: path.join(dir, 'home') }
    const catalog = await workbuddy.catalog?.(dir, { id: 'acct', home: path.join(dir, 'home'), env })
    expect(catalog?.models.map((model) => [model.id, model.costRate])).toEqual([['hy3', 'x0.00']])
    expect(JSON.parse(readFileSync(seen, 'utf8'))).toEqual({ token: 'acc-1', headers: 'X-IDE-Type: WorkBuddy', site: 'internal', config: path.join(dir, 'home') })
    const sessions = path.join(dir, 'sessions')
    mkdirSync(sessions)
    const isolated = await workbuddy.catalog?.(sessions, { id: 'acct', env }, true)
    expect(isolated?.models.map((model) => model.id)).toEqual(['hy3'])
    expect(JSON.parse(readFileSync(seen, 'utf8'))).toMatchObject({
      token: 'acc-1', config: path.join(dir, 'agent-homes', 'workbuddy', 'acct')
    })
    // With no account given (core has none to run as), the same CLI lists nothing: the variables are what make the difference.
    await expect(workbuddy.catalog?.(dir)).rejects.toMatchObject({ reason: 'chat-catalog-failed' })
  }, 60_000)
})

