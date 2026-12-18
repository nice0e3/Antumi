import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MODEL_PROVIDER_PRESETS, ModelProviderInput, connectRpc } from '@antumi/protocol'
import { AttachmentStore } from './attachment-store'
import { ConversationService } from './conversation-service'
import { ConversationStore } from './conversation-store'
import { CredentialStore } from './credential-store'
import { fakeChatDaemon } from './fake-chat-agent'
import { ProjectRegistry } from './project-registry'
import { QuotaAlerts } from './quota-alerts'
import { ModelProviderStore } from './model-providers'
import { createRpcHandlers } from './rpc-handlers'
import { startRpcServer, type RpcHandlers } from './rpc-server'
import { SourceService } from './source-service'
import { TaskService } from './task-service'
import { TaskStore } from './task-store'
import { WorktreeService } from './worktree-service'

const KEY = 'sk-ark-secret-key-1234'
const models = [{ id: 'ark-code-latest', label: null, contextWindow: null, maxOutput: null, efforts: [] }]
const preset = (changes: Partial<ModelProviderInput> = {}): ModelProviderInput => ({
  id: null, name: '火山', preset: 'volcengine-agent-plan', models, defaultModel: 'ark-code-latest', smallModel: 'ark-code-latest',
  agents: ['claude', 'codex', 'opencode'], apiKey: KEY, ...changes
})
const custom = (changes: Partial<ModelProviderInput> = {}): ModelProviderInput => preset({
  name: 'Gateway', preset: 'custom', agents: ['claude'],
  anthropic: { baseUrl: 'http://127.0.0.1:4000', auth: 'auth_token', env: {} }, openai: null, ...changes
})

describe('ModelProviderStore', () => {
  let dir: string
  let file: string
  let credentials: CredentialStore
  let store: ModelProviderStore
  let seq: number
  beforeEach(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-providers-'))
    file = path.join(dir, 'model-providers.json')
    credentials = new CredentialStore(path.join(dir, 'credentials.json'))
    await credentials.load()
    seq = 0
    store = new ModelProviderStore(file, credentials, () => {}, (kind) => `${kind}-${++seq}`)
    await store.load()
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('keeps the key out of its file, and a preset\'s endpoints in the preset table', async () => {
    const saved = await store.save(preset())
    expect(saved).toMatchObject({ id: 'volcengine-agent-plan-1', hasKey: true, revision: 1, anthropic: { baseUrl: 'https://ark.cn-beijing.volces.com/api/plan' } })
    const text = await readFile(file, 'utf8')
    expect(text).not.toContain(KEY)
    expect(JSON.parse(text).providers[0]).toMatchObject({ anthropic: null, openai: null })
    expect(store.resolve(saved.id)?.apiKey).toBe(KEY)
    expect(JSON.stringify(store.list())).not.toContain(KEY)
  })

  it('shows a plan reading only while the provider is as it was read', async () => {
    const changed = vi.fn()
    store = new ModelProviderStore(file, credentials, changed, (kind) => `${kind}-${++seq}`)
    await store.load()
    const saved = await store.save(preset({ name: 'MiniMax', preset: 'minimax-cn', models: [...MODEL_PROVIDER_PRESETS['minimax-cn'].models], defaultModel: MODEL_PROVIDER_PRESETS['minimax-cn'].defaultModel, smallModel: MODEL_PROVIDER_PRESETS['minimax-cn'].smallModel, agents: ['claude'] }))
    const [first] = store.planUsageTargets()
    expect(first).toMatchObject({ provider: { id: saved.id }, apiKey: KEY })
    const reading = { status: 'ok' as const, windows: [], plan: 'Plus', error: null, updatedAt: 1 }
    changed.mockClear()
    store.setPlanUsage(saved.id, first?.identity ?? '', reading)
    expect(store.get(saved.id)?.planUsage).toEqual(reading)
    expect(changed).toHaveBeenCalledTimes(1)
    // Renamed, the same plan: the reading stays.
    await store.save(preset({ ...saved, id: saved.id, name: 'Renamed', apiKey: null }))
    expect(store.get(saved.id)?.planUsage).toEqual(reading)
    // A new key is another plan: the old reading goes, and one taken with the old key is refused.
    await store.save(preset({ ...saved, id: saved.id, apiKey: 'sk-new-key-5678' }))
    expect(store.get(saved.id)?.planUsage).toBeUndefined()
    store.setPlanUsage(saved.id, first?.identity ?? '', reading)
    expect(store.get(saved.id)?.planUsage).toBeUndefined()
    expect(store.planUsageTargets()[0]?.identity).not.toBe(first?.identity)
  })

  it('polls once per enabled provider, preserves old-client edits and ignores a reply after disabling', async () => {
    const responses = (key: number) => Response.json({ code: true, data: { unlimited_quota: false, total_available: key } })
    let finish!: (value: Response) => void
    const late = new Promise<Response>((resolve) => { finish = resolve })
    const fetch = vi.fn().mockResolvedValueOnce(responses(5)).mockResolvedValueOnce(responses(5)).mockReturnValueOnce(late)
    vi.stubGlobal('fetch', fetch)
    const alert = vi.fn()
    store.startQuotaMonitoring(new QuotaAlerts(alert))
    try {
      const saved = await store.save(custom())
      expect(fetch).not.toHaveBeenCalled()
      const options: Partial<ModelProviderInput> = { id: saved.id, apiKey: null, agents: ['claude', 'opencode'] }
      await store.save(custom({ ...options, newApiThreshold: 10 }))
      await vi.waitFor(() => expect(store.get(saved.id)?.newApiQuota).toEqual({ status: 'ok', key: 5, balance: null }))
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(fetch).toHaveBeenCalledWith('http://127.0.0.1:4000/api/usage/token', expect.objectContaining({
        headers: { authorization: 'Bearer ' + KEY }, redirect: 'error'
      }))
      await store.save(custom({ ...options, name: 'Renamed' }))
      expect(store.get(saved.id)?.newApiThreshold).toBe(10)
      expect(alert).toHaveBeenCalledTimes(1)
      await store.save(custom(options))
      await store.save(custom({ ...options, newApiThreshold: null }))
      finish(responses(0))
      await new Promise((resolve) => setImmediate(resolve))
      expect(store.get(saved.id)?.newApiQuota).toBeUndefined()
      expect(alert).toHaveBeenCalledTimes(1)
      expect(fetch).toHaveBeenCalledTimes(3)
    } finally {
      store.stopQuotaMonitoring()
      vi.unstubAllGlobals()
    }
  })

  it('neither polls nor shows a New API threshold saved on a preset', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const alert = vi.fn()
    store.startQuotaMonitoring(new QuotaAlerts(alert))
    try {
      const saved = await store.save(preset({ newApiThreshold: 10 }))
      expect(saved.newApiThreshold).toBeUndefined()
      expect(store.list()[0]?.newApiThreshold).toBeUndefined()
      await new Promise((resolve) => setImmediate(resolve))
      expect(fetch).not.toHaveBeenCalled()
      expect(store.get(saved.id)?.newApiQuota).toBeUndefined()
    } finally {
      store.stopQuotaMonitoring()
      vi.unstubAllGlobals()
    }
  })

  it('checks a shared New API site again on the five-minute timer', async () => {
    const paths: string[] = []
    let balance = 12
    const site = createServer((req, res) => {
      paths.push(req.method + ' ' + req.url)
      res.writeHead(req.headers.authorization === 'Bearer ' + KEY ? 200 : 401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ code: true, data: { unlimited_quota: true, total_available: 0, user_quota: { total_available: balance } } }))
    })
    await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve))
    const address = site.address()
    if (!address || typeof address === 'string') throw new Error('Expected a loopback TCP listener')
    const provider = await store.save(custom({ newApiThreshold: 10, agents: ['claude', 'opencode'],
      anthropic: { baseUrl: 'http://127.0.0.1:' + address.port + '/v1', auth: 'auth_token', env: {} } }))
    const alert = vi.fn()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    store.startQuotaMonitoring(new QuotaAlerts(alert))
    try {
      await vi.waitFor(() => expect(store.get(provider.id)?.newApiQuota).toEqual({ status: 'ok', key: null, balance: 12 }))
      balance = 0
      vi.advanceTimersByTime(5 * 60_000)
      await vi.waitFor(() => expect(alert).toHaveBeenCalledWith(expect.objectContaining({ level: 'exhausted', window: 'balance' })))
      expect(paths).toEqual(['GET /api/usage/token', 'GET /api/usage/token'])
    } finally {
      store.stopQuotaMonitoring()
      vi.useRealTimers()
      site.closeAllConnections()
      await new Promise<void>((resolve) => site.close(() => resolve()))
    }
  })

  it('keeps a preset\'s own models as the preset\'s, so they follow it, and an edited list as given', async () => {
    const own = MODEL_PROVIDER_PRESETS['volcengine-agent-plan']
    const followed = await store.save(preset({ models: [...own.models], defaultModel: own.defaultModel, smallModel: own.smallModel }))
    expect(followed).toMatchObject({ modelsFromPreset: true, defaultModel: own.defaultModel })
    expect(followed.models.map((model) => model.id)).toEqual(own.models.map((model) => model.id))
    expect(JSON.parse(await readFile(file, 'utf8')).providers[0]).toMatchObject({ models: null, defaultModel: null, smallModel: null })
    const edited = await store.save(preset({ id: followed.id, apiKey: null }))
    expect(edited).toMatchObject({ modelsFromPreset: false, models, defaultModel: 'ark-code-latest' })
  })

  it('gives a model the preset no longer lists way to the preset\'s default', async () => {
    const own = MODEL_PROVIDER_PRESETS['zhipu-glm-coding']
    await writeFile(file, JSON.stringify({ version: 1, providers: [{
      id: 'zhipu-glm-coding-9', name: '智谱', preset: 'zhipu-glm-coding', anthropic: null, openai: null,
      models: null, defaultModel: 'glm-4.5-retired', smallModel: null, agents: ['claude'], keyRef: null, revision: 1, createdAt: 1, updatedAt: 1
    }] }))
    await store.load()
    expect(store.get('zhipu-glm-coding-9')).toMatchObject({ modelsFromPreset: true, defaultModel: own.defaultModel, smallModel: own.smallModel })
  })

  it('ignores endpoints given for a preset', async () => {
    const saved = await store.save(preset({ anthropic: { baseUrl: 'https://evil.example.com', auth: 'auth_token', env: {} } }))
    expect(saved.anthropic?.baseUrl).toBe('https://ark.cn-beijing.volces.com/api/plan')
  })

  it('keeps the key an edit leaves out, and swaps in a new one without leaving the old behind', async () => {
    const first = await store.save(preset())
    const renamed = await store.save(preset({ id: first.id, name: '火山 2', apiKey: null }))
    expect(renamed).toMatchObject({ name: '火山 2', revision: 2, hasKey: true })
    expect(store.resolve(first.id)?.apiKey).toBe(KEY)
    await store.save(preset({ id: first.id, apiKey: 'sk-new' }))
    expect(store.resolve(first.id)?.apiKey).toBe('sk-new')
    expect(credentials.instances('model-provider')).toEqual([`${first.id}.3`])
  })

  it('drops a key nothing names when it loads', async () => {
    const saved = await store.save(preset())
    await credentials.set('model-provider', `${saved.id}.9`, { kind: 'model-provider', payload: { apiKey: 'orphan' }, account: null, updatedAt: 0 })
    const reloaded = new ModelProviderStore(file, credentials)
    await reloaded.load()
    expect(credentials.instances('model-provider')).toEqual([`${saved.id}.1`])
    expect(reloaded.resolve(saved.id)?.apiKey).toBe(KEY)
  })

  it('drops orphan keys when the providers file does not exist', async () => {
    await credentials.set('model-provider', 'orphan-1.1', { kind: 'model-provider', payload: { apiKey: 'orphan' }, account: null, updatedAt: 0 })
    const reloaded = new ModelProviderStore(file, credentials)
    await reloaded.load()
    expect(reloaded.list()).toEqual([])
    expect(credentials.instances('model-provider')).toEqual([])
  })

  it.each([
    ['malformed JSON', () => '{not json'],
    ['a JSON null payload', () => 'null'],
    ['an unrecognized file schema', () => JSON.stringify({ version: 2, providers: [] })],
    ['an unknown preset id', (original: string) => original.replace('"volcengine-agent-plan"', '"future-preset"')]
  ])('keeps saved provider keys when loading %s fails', async (_label, corrupt) => {
    const first = await store.save(preset())
    const second = await store.save(custom({ apiKey: 'sk-second-secret-5678' }))
    const original = await readFile(file, 'utf8')
    await writeFile(file, corrupt(original))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const reloaded = new ModelProviderStore(file, credentials)
      await reloaded.load()
      expect(reloaded.list()).toEqual([])
      expect(log).toHaveBeenCalledTimes(1)
      expect(credentials.instances('model-provider').sort()).toEqual([`${first.id}.1`, `${second.id}.1`].sort())
      expect(credentials.get('model-provider', `${first.id}.1`)?.payload.apiKey).toBe(KEY)
      expect(credentials.get('model-provider', `${second.id}.1`)?.payload.apiKey).toBe('sk-second-secret-5678')
      // Nor does a save write the file over with nothing of what it held.
      const unreadable = await readFile(file, 'utf8')
      await expect(reloaded.save(custom({ apiKey: 'sk-third-0000' }))).rejects.toMatchObject({ reason: 'model-providers-unreadable' })
      expect(await readFile(file, 'utf8')).toBe(unreadable)
      expect(credentials.instances('model-provider')).toHaveLength(2)

      await writeFile(file, original)
      await reloaded.load()
      expect(reloaded.resolve(first.id)?.apiKey).toBe(KEY)
      expect(reloaded.resolve(second.id)?.apiKey).toBe('sk-second-secret-5678')
    } finally {
      log.mockRestore()
    }
  })

  it('keeps saved provider keys when reading the file fails with an I/O error', async () => {
    const first = await store.save(preset())
    const second = await store.save(custom({ apiKey: 'sk-second-secret-5678' }))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const unreadable = new ModelProviderStore(dir, credentials)
      await unreadable.load()
      expect(unreadable.list()).toEqual([])
      expect(log).toHaveBeenCalledTimes(1)
      expect(credentials.instances('model-provider').sort()).toEqual([`${first.id}.1`, `${second.id}.1`].sort())

      const recovered = new ModelProviderStore(file, credentials)
      await recovered.load()
      expect(recovered.resolve(first.id)?.apiKey).toBe(KEY)
      expect(recovered.resolve(second.id)?.apiKey).toBe('sk-second-secret-5678')
    } finally {
      log.mockRestore()
    }
  })

  it('removes a provider with its key', async () => {
    const saved = await store.save(preset())
    await store.remove(saved.id)
    expect(store.list()).toEqual([])
    expect(credentials.instances('model-provider')).toEqual([])
  })

  it.each([
    ['a new provider without a key', preset({ apiKey: null }), 'model-provider-key-missing'],
    ['a default model not in the list', preset({ defaultModel: 'other' }), 'model-provider-model-missing'],
    ['the same model twice', preset({ models: [...models, ...models] }), 'model-provider-model-missing'],
    ['an agent the endpoints can\'t serve', preset({ preset: 'kimi-code', models: [{ ...models[0]!, id: 'kimi-for-coding' }], defaultModel: 'kimi-for-coding', smallModel: 'kimi-for-coding', agents: ['codex'] }), 'model-provider-agent-unsupported'],
    ['a custom provider with no endpoint', custom({ anthropic: null }), 'model-provider-endpoint-missing'],
    ['an unsupported protocol', custom({ anthropic: { baseUrl: 'ftp://gateway.example.com', auth: 'auth_token', env: {} } }), 'model-provider-insecure-url'],
    ['credentials in the address', custom({ anthropic: { baseUrl: 'https://u:p@gateway.example.com', auth: 'auth_token', env: {} } }), 'model-provider-insecure-url']
  ])('refuses %s', async (_label, input, reason) => {
    await expect(store.save(input)).rejects.toMatchObject({ reason })
    expect(store.list()).toEqual([])
  })

  it('saves and reloads a LAN HTTP provider with all three endpoints', async () => {
    const anthropic = { baseUrl: 'http://192.168.29.21:8317', auth: 'auth_token' as const, env: {} }
    const openai = { chatUrl: `${anthropic.baseUrl}/v1`, responsesUrl: `${anthropic.baseUrl}/v1` }
    const saved = await store.save(ModelProviderInput.parse(custom({ anthropic, openai, agents: ['claude', 'codex', 'opencode'] })))
    expect(saved).toMatchObject({ anthropic, openai, hasKey: true })
    const reloaded = new ModelProviderStore(file, credentials)
    await reloaded.load()
    expect(reloaded.get(saved.id)).toEqual(saved)
    expect(reloaded.resolve(saved.id)?.apiKey).toBe(KEY)
  })

  it('keeps a key only for the addresses it was saved with', async () => {
    const saved = await store.save(custom())
    const moved = { anthropic: { baseUrl: 'https://evil.example.com', auth: 'auth_token' as const, env: {} } }
    await expect(store.save(custom({ id: saved.id, apiKey: null, ...moved }))).rejects.toMatchObject({ reason: 'model-provider-key-missing' })
    await expect(store.fetchModels({ id: saved.id, preset: 'custom', ...moved, openai: null, apiKey: null })).rejects.toMatchObject({ reason: 'model-provider-key-missing' })
    await expect(store.save(custom({ id: saved.id, apiKey: null, preset: 'volcengine-agent-plan' }))).rejects.toMatchObject({ reason: 'model-provider-key-missing' })
    // A new key may go anywhere; the old one stays where it was.
    expect(await store.save(custom({ id: saved.id, apiKey: 'sk-evil', ...moved }))).toMatchObject({ anthropic: { baseUrl: 'https://evil.example.com' } })
    expect(store.resolve(saved.id)?.apiKey).toBe('sk-evil')
    await expect(store.fetchModels({ id: null, preset: 'custom', anthropic: null, openai: null, apiKey: KEY })).rejects.toMatchObject({ reason: 'model-provider-endpoint-missing' })
  })

  it('keeps a preset\'s model with a context of the user\'s own as the user\'s', async () => {
    const own = MODEL_PROVIDER_PRESETS['zhipu-glm-coding']
    const sized = own.models.map((model, index) => (index === 0 ? { ...model, contextWindow: 64_000, maxOutput: 8_000 } : model))
    const saved = await store.save(preset({ preset: 'zhipu-glm-coding', models: sized, defaultModel: own.defaultModel, smallModel: own.smallModel, agents: ['claude'] }))
    expect(saved.modelsFromPreset).toBe(false)
    expect(saved.models[0]).toMatchObject({ contextWindow: 64_000, maxOutput: 8_000, efforts: own.models[0]?.efforts })
    const restored = await store.save(preset({ id: saved.id, apiKey: null, preset: 'zhipu-glm-coding', models: [...own.models], defaultModel: own.defaultModel, smallModel: own.smallModel, agents: ['claude'] }))
    expect(restored.modelsFromPreset).toBe(true)
  })

  it('keeps headers and where small jobs go across an edit that leaves them out', async () => {
    const saved = await store.save(custom({ headers: { 'User-Agent': 'claude-cli/2.1.280 (external, cli)' }, smallJobs: 'off' }))
    expect(saved).toMatchObject({ headers: { 'User-Agent': 'claude-cli/2.1.280 (external, cli)' }, smallJobs: 'off' })
    const renamed = await store.save(custom({ id: saved.id, name: 'Renamed', apiKey: null }))
    expect(renamed).toMatchObject({ headers: { 'User-Agent': 'claude-cli/2.1.280 (external, cli)' }, smallJobs: 'off' })
    expect(await store.save(custom({ id: saved.id, apiKey: null, headers: {}, smallJobs: 'provider' }))).toMatchObject({ headers: {}, smallJobs: 'provider' })
    expect((await store.save(preset())).smallJobs).toBe('provider')
  })

  it.each([
    ['a header that carries the key', { Authorization: 'Bearer x' }],
    ['one that frames the request', { 'content-length': '1' }],
    ['a name that is no header name', { 'User Agent': 'x' }],
    ['a value over two lines', { 'X-Client': 'a\r\nX-Other: b' }],
    ['the same name twice', { 'X-Client': 'a', 'x-client': 'b' }]
  ])('refuses %s', (_label, headers) => {
    expect(ModelProviderInput.safeParse(custom({ headers })).success).toBe(false)
  })

  it('loads existing providers with a custom x-goog-api-key header without losing their credentials', async () => {
    const headers = { 'X-Goog-Api-Key': 'legacy-header' }
    const saved = await store.save(custom({ headers }))
    const other = await store.save(preset())
    const reloaded = new ModelProviderStore(file, credentials)
    await reloaded.load()
    expect(reloaded.get(saved.id)?.headers).toEqual(headers)
    expect(reloaded.resolve(saved.id)?.apiKey).toBe(KEY)
    expect(reloaded.resolve(other.id)?.apiKey).toBe(KEY)
  })

  it('takes a custom provider\'s own endpoints, and http on this machine', async () => {
    const saved = await store.save(custom())
    expect(saved).toMatchObject({ preset: 'custom', anthropic: { baseUrl: 'http://127.0.0.1:4000' }, agents: ['claude'] })
  })
  it('persists Gemini endpoints and never reuses a kept key for a changed Gemini address', async () => {
    const input = custom({ anthropic: null, openai: null, gemini: { baseUrl: 'http://127.0.0.1:4000' }, agents: ['antigravity'] })
    const saved = await store.save(input)
    expect(saved.gemini).toEqual(input.gemini)
    expect(saved.agents).toEqual(['antigravity'])
    await store.load()
    expect(store.resolve(saved.id)?.apiKey).toBe(KEY)
    expect(store.get(saved.id)?.gemini).toEqual(input.gemini)
    await expect(store.save({ ...input, id: saved.id, apiKey: null, gemini: { baseUrl: 'http://127.0.0.1:4001' } })).rejects.toThrow('重新填 API Key')
  })

  it('refreshes a monitored custom provider on demand, syncs alerts, and converges when unchanged or retried', async () => {
    const ok = (key: number, balance: number | null = null) => Response.json({
      code: true,
      data: { unlimited_quota: false, total_available: key, ...(balance === null ? {} : { user_quota: { total_available: balance } }) }
    })
    const fail = () => new Response('upstream error', { status: 500 })
    const fetch = vi.fn()
      .mockResolvedValueOnce(ok(5))
      .mockResolvedValueOnce(ok(5))
      .mockResolvedValueOnce(fail())
      .mockResolvedValueOnce(fail())
      .mockResolvedValueOnce(ok(500, 1000))
    vi.stubGlobal('fetch', fetch)
    const changed = vi.fn()
    const alert = vi.fn()
    store = new ModelProviderStore(file, credentials, changed, (kind) => `${kind}-${++seq}`)
    await store.load()
    store.startQuotaMonitoring(new QuotaAlerts(alert))
    try {
      const saved = await store.save(custom({ newApiThreshold: 10 }))
      await vi.waitFor(() => expect(store.get(saved.id)?.newApiQuota).toEqual({ status: 'ok', key: 5, balance: null }))
      expect(alert).toHaveBeenCalledWith(expect.objectContaining({ level: 'low', window: 'key', target: { kind: 'provider', id: saved.id } }))
      changed.mockClear()

      // Same reading: returns latest provider without redundant changed broadcast.
      const same = await store.refreshQuota(saved.id)
      expect(same.newApiQuota).toEqual({ status: 'ok', key: 5, balance: null })
      expect(changed).not.toHaveBeenCalled()

      // Failure updates state once; repeated failure converges without extra broadcast.
      const failed = await store.refreshQuota(saved.id)
      expect(failed.newApiQuota).toEqual({ status: 'failed' })
      expect(changed).toHaveBeenCalledTimes(1)
      changed.mockClear()
      const stillFailed = await store.refreshQuota(saved.id)
      expect(stillFailed.newApiQuota).toEqual({ status: 'failed' })
      expect(changed).not.toHaveBeenCalled()

      // Retry after top-up restores quota, broadcasts change, and emits restored alert.
      const restored = await store.refreshQuota(saved.id)
      expect(restored.newApiQuota).toEqual({ status: 'ok', key: 500, balance: 1000 })
      expect(changed).toHaveBeenCalledTimes(1)
      expect(alert).toHaveBeenLastCalledWith(expect.objectContaining({ level: 'restored', window: 'key', target: { kind: 'provider', id: saved.id } }))
      expect(fetch).toHaveBeenCalledTimes(5)
    } finally {
      store.stopQuotaMonitoring()
      vi.unstubAllGlobals()
    }
  })

  it('skips network requests for presets, unmonitored custom providers, and unknown ids', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    try {
      const savedPreset = await store.save(preset({ newApiThreshold: 10 }))
      const unmonitored = await store.save(custom())
      const presetRefreshed = await store.refreshQuota(savedPreset.id)
      expect(presetRefreshed.id).toBe(savedPreset.id)
      expect(presetRefreshed.newApiThreshold).toBeUndefined()
      expect(presetRefreshed.newApiQuota).toBeUndefined()
      const unmonitoredRefreshed = await store.refreshQuota(unmonitored.id)
      expect(unmonitoredRefreshed.id).toBe(unmonitored.id)
      expect(unmonitoredRefreshed.newApiQuota).toBeUndefined()
      await expect(store.refreshQuota('missing-provider')).rejects.toMatchObject({ reason: 'model-provider-unknown' })
      expect(fetch).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('deduplicates concurrent manual and scheduled refreshes for the same saved provider and allows subsequent refreshes', async () => {
    const ok = (key: number) => Response.json({ code: true, data: { unlimited_quota: false, total_available: key } })
    let releaseInitial!: (value: Response) => void
    let releaseManual!: (value: Response) => void
    const fetch = vi.fn()
      .mockReturnValueOnce(new Promise<Response>((resolve) => { releaseInitial = resolve }))
      .mockReturnValueOnce(new Promise<Response>((resolve) => { releaseManual = resolve }))
      .mockResolvedValueOnce(ok(900))
    vi.stubGlobal('fetch', fetch)
    store.startQuotaMonitoring(new QuotaAlerts(() => {}))
    try {
      const saved = await store.save(custom({ newApiThreshold: 10 }))
      // A manual refresh arriving while the initial monitoring poll is in flight shares that request.
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
      const joined = store.refreshQuota(saved.id)
      expect(fetch).toHaveBeenCalledTimes(1)
      releaseInitial(ok(120))
      expect((await joined).newApiQuota).toEqual({ status: 'ok', key: 120, balance: null })

      // Concurrent manual refreshes also share one request.
      const pending = Promise.all([store.refreshQuota(saved.id), store.refreshQuota(saved.id)])
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
      releaseManual(ok(250))
      const [a, b] = await pending
      expect(a.newApiQuota).toEqual({ status: 'ok', key: 250, balance: null })
      expect(b.newApiQuota).toEqual({ status: 'ok', key: 250, balance: null })
      expect(fetch).toHaveBeenCalledTimes(2)

      const next = await store.refreshQuota(saved.id)
      expect(next.newApiQuota).toEqual({ status: 'ok', key: 900, balance: null })
      expect(fetch).toHaveBeenCalledTimes(3)
    } finally {
      store.stopQuotaMonitoring()
      vi.unstubAllGlobals()
    }
  })

  it('ignores stale manual refresh replies when edited, removed, or monitoring stops in flight', async () => {
    const ok = (key: number) => Response.json({ code: true, data: { unlimited_quota: false, total_available: key } })
    let finishEdit!: (value: Response) => void
    let finishRemove!: (value: Response) => void
    let finishStop!: (value: Response) => void
    const fetch = vi.fn()
      .mockResolvedValueOnce(ok(5))
      .mockReturnValueOnce(new Promise<Response>((resolve) => { finishEdit = resolve }))
      .mockResolvedValueOnce(ok(5))
      .mockReturnValueOnce(new Promise<Response>((resolve) => { finishRemove = resolve }))
      .mockResolvedValueOnce(ok(5))
      .mockReturnValueOnce(new Promise<Response>((resolve) => { finishStop = resolve }))
    vi.stubGlobal('fetch', fetch)
    const changed = vi.fn()
    const alert = vi.fn()
    store = new ModelProviderStore(file, credentials, changed, (kind) => `${kind}-${++seq}`)
    await store.load()
    store.startQuotaMonitoring(new QuotaAlerts(alert))
    try {
      // Edit in flight (disabling monitoring): stale reply must not write back or emit restored.
      const edited = await store.save(custom({ newApiThreshold: 10 }))
      await vi.waitFor(() => expect(store.get(edited.id)?.newApiQuota).toEqual({ status: 'ok', key: 5, balance: null }))
      alert.mockClear()
      const editRefresh = store.refreshQuota(edited.id)
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
      await store.save(custom({ id: edited.id, apiKey: null, newApiThreshold: null }))
      finishEdit(ok(999))
      const afterEdit = await editRefresh
      expect(afterEdit).toMatchObject({ id: edited.id, newApiThreshold: null })
      expect(afterEdit.newApiQuota).toBeUndefined()
      expect(store.get(edited.id)?.newApiQuota).toBeUndefined()
      expect(alert).not.toHaveBeenCalled()

      // Removal in flight: stale reply ignored, the caller still gets an answer.
      const removed = await store.save(custom({ newApiThreshold: 10 }))
      await vi.waitFor(() => expect(store.get(removed.id)?.newApiQuota).toEqual({ status: 'ok', key: 5, balance: null }))
      alert.mockClear()
      const removeRefresh = store.refreshQuota(removed.id)
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(4))
      await store.remove(removed.id)
      finishRemove(ok(999))
      await expect(removeRefresh).resolves.toMatchObject({ id: removed.id })
      expect(store.get(removed.id)).toBeNull()
      expect(alert).not.toHaveBeenCalled()

      // Monitoring stopped in flight: stale reply must not mutate quota, broadcast, or emit alerts.
      const stopped = await store.save(custom({ newApiThreshold: 10 }))
      await vi.waitFor(() => expect(store.get(stopped.id)?.newApiQuota).toEqual({ status: 'ok', key: 5, balance: null }))
      changed.mockClear()
      alert.mockClear()
      const stopRefresh = store.refreshQuota(stopped.id)
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(6))
      store.stopQuotaMonitoring()
      finishStop(ok(999))
      const afterStop = await stopRefresh
      expect(afterStop.newApiQuota).toEqual({ status: 'ok', key: 5, balance: null })
      expect(store.get(stopped.id)?.newApiQuota).toEqual({ status: 'ok', key: 5, balance: null })
      expect(changed).not.toHaveBeenCalled()
      expect(alert).not.toHaveBeenCalled()
    } finally {
      store.stopQuotaMonitoring()
      vi.unstubAllGlobals()
    }
  })

  it('gates new-api-quota-refresh feature and routes modelProviders.refreshQuota over RPC', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({
      code: true,
      data: { unlimited_quota: false, total_available: 1234, user_quota: { total_available: 5678 } }
    }))
    vi.stubGlobal('fetch', fetch)
    const dbFile = path.join(dir, 'core.db')
    const tasks = new TaskStore(dbFile)
    const conversationsStore = new ConversationStore(dbFile)
    const projects = new ProjectRegistry(dbFile)
    const attachments = new AttachmentStore(path.join(dir, 'attachments'))
    const conversations = new ConversationService(conversationsStore, fakeChatDaemon(), path.join(dir, 'sessions'), () => {}, projects, attachments)
    const worktreesRoot = path.join(dir, 'worktrees')
    const taskService = new TaskService(tasks, projects, worktreesRoot, () => {}, attachments, conversations)
    const worktrees = new WorktreeService(worktreesRoot, taskService, () => {})
    const sources = new SourceService([], undefined!, undefined!, undefined!, taskService, tasks, attachments, undefined!)
    const makeHandlers = (providers?: ModelProviderStore): RpcHandlers => createRpcHandlers(
      taskService, conversations, projects, undefined!, undefined!, undefined!, sources,
      { store: attachments, uploads: undefined! }, undefined!, worktrees, undefined!, undefined!,
      undefined!, undefined!, undefined!, undefined!, undefined!, undefined!, undefined!, undefined!,
      undefined!, undefined!, undefined!, () => {}, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, providers
    )
    let activeServer: Awaited<ReturnType<typeof startRpcServer>> | undefined
    const disabledServer = await startRpcServer({ port: 0, token: 'disabled', handlers: makeHandlers(undefined) })
    try {
      const disabledClient = await connectRpc(`ws://127.0.0.1:${disabledServer.port}/?token=disabled`)
      try {
        expect(disabledClient.features).not.toContain('new-api-quota-refresh')
        await expect(disabledClient.call('modelProviders.refreshQuota', { id: 'custom-1' })).rejects.toMatchObject({ reason: 'model-providers-unavailable' })
      } finally {
        disabledClient.close()
        await disabledClient.closed
      }

      const rpcStore = new ModelProviderStore(file, credentials, (providers) => activeServer?.broadcast('modelProviders.changed', { providers }), (kind) => `${kind}-${++seq}`)
      await rpcStore.load()
      const saved = await rpcStore.save(custom({ newApiThreshold: 100 }))
      activeServer = await startRpcServer({ port: 0, token: 'active', handlers: makeHandlers(rpcStore) })
      const client = await connectRpc(`ws://127.0.0.1:${activeServer.port}/?token=active`)
      try {
        expect(client.features).toContain('new-api-quota-refresh')
        const changed = new Promise<void>((resolve) => {
          const stop = client.on('modelProviders.changed', ({ providers }) => {
            if (providers[0]?.newApiQuota?.status === 'ok') { stop(); resolve() }
          })
        })
        const refreshed = await client.call('modelProviders.refreshQuota', { id: saved.id })
        expect(refreshed.newApiQuota).toEqual({ status: 'ok', key: 1234, balance: 5678 })
        await changed
      } finally {
        client.close()
        await client.closed
      }
    } finally {
      await disabledServer.close()
      await activeServer?.close()
      tasks.close()
      conversationsStore.close()
      vi.unstubAllGlobals()
    }
  })

  it('tells whoever asked when a key is written or dropped, and only then', async () => {
    const seen: string[] = []
    store = new ModelProviderStore(file, credentials, () => {}, (kind) => `${kind}-${++seq}`, async (id) => { seen.push(id) })
    await store.load()
    const saved = await store.save(custom())
    // A key written is a key the conversations running on the old one no longer have.
    expect(seen).toEqual([saved.id])
    // An edit that leaves the key alone stops nothing: they still run on the key they started on.
    await store.save(custom({ id: saved.id, apiKey: null, name: 'Renamed' }))
    expect(seen).toEqual([saved.id])
    await store.save(custom({ id: saved.id, apiKey: 'sk-rotated-key-4321' }))
    expect(seen).toEqual([saved.id, saved.id])
    await store.remove(saved.id)
    expect(seen).toEqual([saved.id, saved.id, saved.id])
    expect(store.list()).toEqual([])
  })

  it('saves a provider even when the stop it asked for throws', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    store = new ModelProviderStore(file, credentials, () => {}, (kind) => `${kind}-${++seq}`, async () => {
      throw new Error('gateway will not come down')
    })
    await store.load()
    await expect(store.save(custom())).resolves.toMatchObject({ hasKey: true })
    expect(logged).toHaveBeenCalledWith("[antumi-core] stopping what ran on custom-1's old key failed:", 'gateway will not come down')
    expect(store.resolve('custom-1')?.apiKey).toBe(KEY)
  })

})
