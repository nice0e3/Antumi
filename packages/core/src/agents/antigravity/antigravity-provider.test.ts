import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { z } from 'zod'
import { startModes } from '@antumi/protocol'
import { antigravity } from './antigravity-adapter'
import { antigravityProviderCommand, antigravityProviderModels, antigravityProviderOptions, matchAntigravityProviderModel, prepareAntigravityProvider } from './antigravity-provider'
import { GEMINI_RELAY_ENV } from './gemini-relay'
import type { AgentLaunch } from '../agent-adapter'
import type { ChatDriver } from '../../chat-driver'
import { PROVIDER_KEY_ENV, PROVIDER_MARK_ENV, type ProviderLaunch } from '../../provider-launch'

const KEY = 'test-provider-key-only'
const MODEL = 'gemini-4-carbon'
const provider: ProviderLaunch = { providerId: 'gemini-test', endpoint: { wire: 'gemini', baseUrl: 'http://127.0.0.1:4000', anthropic: null }, apiKey: KEY, headers: {}, models: [{ id: MODEL, label: 'Carbon', efforts: ['low', 'high'], contextWindow: null, maxOutput: null }], defaultModel: MODEL, smallModel: MODEL }
const launch: AgentLaunch = { provider, providerSessionId: null, resume: false, handoffPath: null, extraProjects: [] }
const Request = z.object({ id: z.union([z.string(), z.number()]), method: z.string(), params: z.record(z.string(), z.unknown()).optional() })
const temporary: string[] = []
afterEach(async () => { await Promise.all(temporary.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })

function outgoing(driver: ChatDriver) {
  const frames = driver.due()
  for (const frame of frames) driver.apply({ dir: 'out', at: 0, frame })
  return frames.map(frame => Request.parse(frame))
}

function answer(driver: ChatDriver, id: string | number, result: unknown) {
  driver.apply({ dir: 'in', at: 1, frame: { id, result } })
}

it('launches agy through the local Gemini relay with normalized upstream URL, auth, proxy and headers in env', async () => {
  const command = antigravityProviderCommand({
    ...launch,
    provider: {
      ...provider,
      headers: { 'User-Agent': 'custom/1', 'X-Team': 'antumi' },
      endpoint: { wire: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/models/', anthropic: null, gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/models/', auth: 'auth_token', proxy: 'direct' } }
    }
  })
  expect(command.command).toBe(process.execPath)
  expect(command.args.join(' ')).toMatch(/gemini-relay(?:-main\.ts|\.mjs)/)
  expect(command.args.join(' ')).not.toContain(KEY)
  expect(command.env).toMatchObject({
    [PROVIDER_KEY_ENV]: KEY,
    [PROVIDER_MARK_ENV]: 'gemini-test',
    [GEMINI_RELAY_ENV.upstreamUrl]: 'https://generativelanguage.googleapis.com/v1beta',
    [GEMINI_RELAY_ENV.auth]: 'auth_token',
    [GEMINI_RELAY_ENV.proxy]: 'direct',
    [GEMINI_RELAY_ENV.headers]: JSON.stringify({ 'User-Agent': 'custom/1', 'X-Team': 'antumi' })
  })
  expect(command.unsetEnv).toContain('GEMINI_API_KEY')
  expect(await antigravity.resolveBackend?.(true)).toBe('agy-cli')
})

it('maps prefixed gateway model IDs to native agy model IDs, deduplicating collisions, preserving efforts and matching prefixed names', () => {
  const prefixed = {
    ...provider,
    models: [
      { id: 'route-a/gemini-4-carbon', label: 'Carbon A', efforts: [], contextWindow: null, maxOutput: null },
      { id: 'route-b/gemini-4-carbon', label: 'Carbon B', efforts: ['low', 'high'], contextWindow: null, maxOutput: null },
      { id: 'route-b/gemini-4-neon', label: 'Neon', efforts: ['low'], contextWindow: null, maxOutput: null }
    ],
    defaultModel: 'route-b/gemini-4-carbon'
  }
  const models = antigravityProviderModels(prefixed)
  expect(models.map(model => [model.id, model.label, model.efforts, model.isDefault])).toEqual([
    ['gemini-4-carbon', 'Carbon A', ['low', 'high'], true],
    ['gemini-4-neon', 'Neon', ['low'], false]
  ])
  expect(matchAntigravityProviderModel('route-b/gemini-4-carbon', models)?.id).toBe('gemini-4-carbon')
  expect(matchAntigravityProviderModel('gemini-4-neon', models)?.id).toBe('gemini-4-neon')
  expect(antigravityProviderOptions({ cwd: '/project', extraDirs: [], resume: null, providerModels: models }).preferred?.model).toBe('gemini-4-carbon')
  expect(antigravityProviderCommand({ ...launch, provider: prefixed }).env?.[GEMINI_RELAY_ENV.modelPaths])
    .toBe(JSON.stringify({ 'gemini-4-carbon': 'route-b/gemini-4-carbon', 'gemini-4-neon': 'route-b/gemini-4-neon' }))
})

it('reports unsupported endpoints rather than using a normal account', () => {
  expect(() => antigravityProviderCommand({ ...launch, provider: { ...provider, endpoint: { wire: 'anthropic', baseUrl: 'https://example.com', anthropic: null } } })).toThrow('本机 agy 需要 Gemini API 服务商')
})

it('omits auto mode when running Antigravity on a model provider', () => {
  expect(antigravity.permissionModesFor?.('agy-cli', true)).toEqual(['ask', 'acceptEdits', 'plan', 'bypass'])
  expect(antigravity.permissionModesFor?.('agy-cli', false)).toContain('auto')
  expect(startModes('antigravity', undefined, 'agy-cli', true)).toEqual(['ask', 'acceptEdits', 'plan', 'bypass'])
  expect(startModes('antigravity', undefined, 'agy-cli', false)).toContain('auto')
})

it('passes bypass only with explicit permission, never for a read-only or planning session', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'antumi-agy-bypass-'))
  temporary.push(root)
  const stage = { sessionsRoot: root, conversationId: 'conversation', stageId: 'first', planOnly: false }
  const requireCli = async () => ({ path: '/local/agy', supportsBypass: true })
  const full: AgentLaunch = { ...launch, allowBypass: true, preferred: { permissionMode: 'bypass' } }
  expect((await prepareAntigravityProvider({ stage, launch: full, requireCli })).args).toContain('--dangerously-skip-permissions')
  expect((await prepareAntigravityProvider({ stage, launch: { ...full, readOnly: { dirs: ['/project'] } }, requireCli })).args).not.toContain('--dangerously-skip-permissions')
  expect((await prepareAntigravityProvider({ stage, launch: { ...full, planOnly: { dirs: ['/project'] } }, requireCli })).args).not.toContain('--dangerously-skip-permissions')
  expect((await prepareAntigravityProvider({ stage, launch: { ...full, allowBypass: false }, requireCli })).args).not.toContain('--dangerously-skip-permissions')
})

it('keeps provider data stable across resumes and never changes normal OAuth settings', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'antumi-agy-provider-'))
  temporary.push(root)
  const settings = path.join(root, 'settings.json')
  await writeFile(settings, '{"auth":{"type":"oauth-personal"}}')
  const stage = { sessionsRoot: root, conversationId: 'conversation', stageId: 'first', planOnly: false }
  const requireCli = async () => ({ path: '/local/agy', supportsBypass: true })
  const first = await prepareAntigravityProvider({ stage, launch, requireCli })
  const resumed = await prepareAntigravityProvider({ stage: { ...stage, stageId: 'second' }, launch: { ...launch, resume: true }, requireCli })
  expect(first.env).toEqual(resumed.env)
  expect(first.env.GEMINI_HOME).toContain(path.join(root, 'conversation', 'antigravity-provider'))
  expect(first.args).toEqual(['--agy', '/local/agy', '--', 'acp', '--stdio', '--gemini-dir', first.env.GEMINI_HOME, '--app-data-dir', 'antigravity-cli-acp'])
  expect(await readFile(settings, 'utf8')).toBe('{"auth":{"type":"oauth-personal"}}')
})

it.each([null, 'previous-session'])('authenticates by API key and applies the provider model on session %s', (resume) => {
  const driver = antigravity.createDriver('test', { backend: 'agy-cli', cwd: '/project', extraDirs: [], resume, providerModels: antigravity.providerModels?.(provider) })
  const init = outgoing(driver)[0]
  if (!init) throw new Error('missing initialize')
  answer(driver, init.id, { protocolVersion: 1, authMethods: [{ id: 'oauth-personal' }, { id: 'gemini-api-key' }], agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } })
  const auth = outgoing(driver)[0]
  expect(auth?.params).toEqual({ methodId: 'gemini-api-key' })
  if (!auth) throw new Error('missing authenticate')
  answer(driver, auth.id, {})
  const opened = outgoing(driver)[0]
  expect(opened?.method).toBe(resume ? 'session/resume' : 'session/new')
  if (!opened) throw new Error('missing session')
  answer(driver, opened.id, { sessionId: resume ?? 'new-session', configOptions: [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'gemini-4-neon', options: [{ value: MODEL, name: 'Carbon' }, { value: 'gemini-4-neon', name: 'Neon' }] }] })
  expect(outgoing(driver)).toContainEqual(expect.objectContaining({ method: 'session/set_config_option', params: expect.objectContaining({ configId: 'model', value: MODEL }) }))
  expect(driver.failure()).toBeNull()
})
