import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { detectGemini, geminiCatalog, geminiCompatible, geminiHome, geminiInstallation, geminiSignedIn } from './gemini-cli'
import { gemini } from './gemini-adapter'

let root: string
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'antumi-gemini-cli-'))
  vi.stubEnv('GEMINI_CLI_HOME', root)
  for (const name of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION']) vi.stubEnv(name, '')
  await mkdir(geminiHome(), { recursive: true })
})
afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }) })
const settings = (selectedType: string) => writeFile(path.join(geminiHome(), 'settings.json'), JSON.stringify({ security: { auth: { selectedType } } }))

describe('Gemini CLI', () => {
  it('requires the verified ACP release', () => {
    for (const version of [null, 'invalid', '0.65.9', '0.66.0-preview.0']) expect(geminiCompatible(version)).toBe(false)
    for (const version of ['0.66.0', '0.67.0', '1.0.0']) expect(geminiCompatible(version)).toBe(true)
  })

  it.skipIf(process.platform === 'win32')('distinguishes missing, obsolete, unresponsive and compatible commands', async () => {
    const executable = (body: string) => writeFile(path.join(root, 'gemini'), `#!${process.execPath}\n${body}`, { mode: 0o755 })
    expect(await detectGemini(root, process.platform)).toMatchObject({ status: 'missing' })
    await executable("console.log('0.65.0')")
    expect(await detectGemini(root, process.platform)).toMatchObject({ problem: 'incompatible-version' })
    await executable('process.exit(1)')
    expect(await detectGemini(root, process.platform)).toMatchObject({ problem: 'probe-failed' })
    await executable("console.log('0.66.0-preview.0')")
    expect(await detectGemini(root, process.platform)).toMatchObject({ problem: 'incompatible-version', version: '0.66.0-preview.0' })
    await executable("console.log('0.66.0')")
    expect(await detectGemini(root, process.platform)).toMatchObject({ status: 'ok', version: '0.66.0', signedIn: false })
  })

  it('honours the relocated CLI home and does not probe a catalog or open OAuth when signed out', async () => {
    expect(geminiHome()).toBe(path.join(root, '.gemini'))
    expect(await geminiSignedIn()).toBe(false)
    vi.stubEnv('GOOGLE_GEMINI_BASE_URL', 'http://localhost:1234')
    expect(await geminiSignedIn()).toBe(false)
    expect(await geminiCatalog(root)).toBeNull()
    vi.stubEnv('GEMINI_API_KEY', 'test-only')
    expect(await geminiSignedIn()).toBe(true)
    await settings('oauth-personal')
    expect(await geminiSignedIn()).toBe(false)
    await writeFile(path.join(geminiHome(), 'oauth_creds.json'), '{}')
    expect(await geminiSignedIn()).toBe(true)
    await settings('vertex-ai')
    vi.stubEnv('GEMINI_API_KEY', '')
    vi.stubEnv('GOOGLE_APPLICATION_CREDENTIALS', '/credentials.json')
    expect(await geminiSignedIn()).toBe(true)
  })

  it.skipIf(process.platform !== 'darwin')('uses the exported zsh API key for detection, model discovery and launch', async () => {
    vi.stubEnv('GEMINI_API_KEY', undefined)
    vi.stubEnv('UNRELATED_SECRET', undefined)
    vi.stubEnv('SHELL', '/bin/zsh')
    vi.stubEnv('ZDOTDIR', root)
    vi.stubEnv('PATH', `${root}:${process.env.PATH ?? ''}`)
    await settings('gemini-api-key')
    const command = path.join(root, 'gemini')
    await writeFile(command, `#!${process.execPath}
if (process.argv.includes('--version')) {
  console.log('0.66.0')
  process.exit()
}
if (process.env.GEMINI_API_KEY !== 'shell-key' || process.env.UNRELATED_SECRET) process.exit(1)
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method } = JSON.parse(line)
  const result = method === 'initialize'
    ? { protocolVersion: 1 }
    : { sessionId: 'fixture', models: { currentModelId: 'fixture-model', availableModels: [{ modelId: 'fixture-model', name: 'Fixture' }] } }
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
})
`, { mode: 0o755 })
    const rc = path.join(root, '.zshrc')
    await writeFile(rc, 'GEMINI_API_KEY=shell-key\n')
    expect(await detectGemini(root, process.platform)).toMatchObject({ status: 'ok', signedIn: false })
    await writeFile(rc, "echo 'Welcome back'\nexport GEMINI_API_KEY=shell-key UNRELATED_SECRET=unrelated\n")
    expect(await detectGemini(root, process.platform)).toMatchObject({ status: 'ok', signedIn: true })
    expect(await geminiCatalog(root)).toMatchObject({ models: [{ id: 'fixture-model' }] })
    const stage = { sessionsRoot: root, conversationId: 'c', stageId: 's', planOnly: false }
    const launch = { providerSessionId: null, resume: false, handoffPath: null, extraProjects: [] }
    expect(await gemini.launch!.prepare(stage, undefined, launch)).toEqual({ command, env: { GEMINI_API_KEY: 'shell-key' } })
    expect(process.env.GEMINI_API_KEY).toBeUndefined()

    vi.stubEnv('GEMINI_API_KEY', 'backend-key')
    expect(await gemini.launch!.prepare(stage, undefined, launch)).toEqual({ command, env: { GEMINI_API_KEY: 'backend-key' } })
  })

  it('uses argv for directories with shell characters, supports installation and continues by handoff', () => {
    const command = gemini.command({ providerSessionId: 'old', resume: true, handoffPath: '/handoff.md', extraProjects: ['/other project;$(echo nope)'], references: ['/ref'], knowledgeBase: { path: '/vault', write: false } })
    expect(command).toEqual({ command: 'gemini', args: ['--acp', '--skip-trust', '--include-directories', '/other project;$(echo nope)', '--include-directories', '/ref', '--include-directories', '/vault'] })
    expect(gemini.session).toMatchObject({ nativeResume: false, nativeFork: 'none' })
    expect(geminiInstallation('win32').shell).toBe('powershell')
    expect(geminiInstallation('darwin').command).toBe('npm install -g @google/gemini-cli@latest')
  })

  it('runs a packaged MCP entry with Node instead of a flag Gemini strips from its environment', () => {
    const server = gemini.launch!.mcp({ command: '/Applications/Antumi.app/Contents/MacOS/Antumi', args: ['/app/mcp.mjs'], env: { ELECTRON_RUN_AS_NODE: '1', SCOPE: 'chat' } }, { sessionsRoot: root, conversationId: 'c', stageId: 's', planOnly: true })
    expect(server).toMatchObject({ command: 'node', env: { SCOPE: 'chat' }, args: expect.arrayContaining(['/app/mcp.mjs', '--ready-on-list', '--plan-only']) })
    expect(server.env).not.toHaveProperty('ELECTRON_RUN_AS_NODE')
  })
})
