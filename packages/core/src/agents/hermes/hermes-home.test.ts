import { lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parse as parseYaml } from 'yaml'
import type { ProviderModel, ProviderWire } from '@antumi/protocol'
import type { ProviderLaunch } from '../../provider-launch'
import { clearGatewayStale, gatewayStaleState, markGatewayStale, prepareHermesHome } from './hermes-home'
import type { StopOutcome } from './hermes-gateway'

// The gateway of a private home, answered without one to stop: what a start would have done is what is read.
const gateway = vi.hoisted(() => ({ outcome: 'stopped' as StopOutcome, homes: [] as string[] }))
beforeEach(() => {
  gateway.outcome = 'stopped'
  gateway.homes.length = 0
})
vi.mock('./hermes-gateway', () => ({
  stopPrivateGateway: async (home: string) => {
    gateway.homes.push(home)
    return gateway.outcome
  }
}))

const made: string[] = []
const temp = async (): Promise<string> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'antumi-hermes-home-'))
  made.push(dir)
  return dir
}

const models: ProviderModel[] = [{ id: 'deepseek-v4.1-flash', label: null, contextWindow: null, maxOutput: null, efforts: [] }]
const provider = (baseUrl: string, wire: ProviderWire = 'openai-chat'): ProviderLaunch => ({
  providerId: 'antumi-provider', endpoint: { wire, baseUrl, anthropic: null }, models,
  defaultModel: 'deepseek-v4.1-flash', smallModel: 'deepseek-v4.1-flash', headers: {}, apiKey: 'sk-go'
})

afterEach(async () => {
  await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('a conversation on an Antumi provider', () => {
  it('gets a home of its own from the user’s, without the secrets Antumi sets at launch', async () => {
    const user = await temp()
    const sessions = await temp()
    await writeFile(path.join(user, 'config.yaml'), 'model:\n  default: user-model\ntelegram:\n  token: bot\ngateway:\n  multiplex_profiles: true\n')
    await writeFile(path.join(user, '.env'), 'USER_KEY=1\nOPENAI_API_KEY=user\nOPENAI_API_KEY_2=older\nANTHROPIC_AUTH_TOKEN=old\nANTHROPIC_TOKEN_3=oldest\nHERMES_HOME=/elsewhere\nexport ANTHROPIC_BASE_URL=https://elsewhere\nTELEGRAM_BOT_TOKEN=bot\n')
    await writeFile(path.join(user, 'SOUL.md'), 'soul')
    await writeFile(path.join(user, 'auth.json'), '{}')
    await mkdir(path.join(user, 'memories'))
    await mkdir(path.join(user, 'skills'))
    await mkdir(path.join(user, 'installs'))
    await writeFile(path.join(user, 'models_dev_cache.json'), '{}')

    const stage = { sessionsRoot: sessions, conversationId: 'c1', stageId: 's1', planOnly: false }
    const { home } = await prepareHermesHome(stage, user)

    expect(home).toBe(path.join(sessions, 'c1', 'hermes-home'))
    const config = await readFile(path.join(home, 'config.yaml'), 'utf8')
    expect(config).toContain('user-model')
    expect(config).not.toContain('telegram')
    expect(config).not.toContain('multiplex_profiles')
    expect(await readFile(path.join(home, '.env'), 'utf8')).toBe('USER_KEY=1\n')
    expect(await readFile(path.join(home, 'SOUL.md'), 'utf8')).toBe('soul')
    expect(Number((await stat(path.join(home, '.env'))).mode & 0o777)).toBe(0o600)
    // The memory is the conversation's own, so it is carried in and written in place: what it writes
    // never lands in the user's home, where it would turn up in their next conversation.
    expect((await stat(path.join(home, 'memories'))).isDirectory()).toBe(true)
    expect((await lstat(path.join(home, 'skills'))).isSymbolicLink()).toBe(true)
    // Runtimes and model catalogs are borrowed, not copied: reinstalling or refetching them per
    // conversation would cost gigabytes and about a minute.
    expect((await lstat(path.join(home, 'installs'))).isSymbolicLink()).toBe(true)
    expect((await lstat(path.join(home, 'models_dev_cache.json'))).isSymbolicLink()).toBe(true)
  })

  it('writes the memory where the conversation keeps it, never into the user’s home', async () => {
    const user = await temp()
    const sessions = await temp()
    await mkdir(path.join(user, 'memories'))
    await writeFile(path.join(user, 'memories', 'MEMORY.md'), 'user memory')
    const stage = { sessionsRoot: sessions, conversationId: 'c1', stageId: 's1', planOnly: false }
    const { home } = await prepareHermesHome(stage, user)

    await writeFile(path.join(home, 'memories', 'MEMORY.md'), 'written by the conversation')
    expect(await readFile(path.join(home, 'memories', 'MEMORY.md'), 'utf8')).toBe('written by the conversation')
    expect(await readFile(path.join(user, 'memories', 'MEMORY.md'), 'utf8')).toBe('user memory')

    // A later start keeps what the conversation wrote instead of replacing it with the user's copy.
    await writeFile(path.join(user, 'memories', 'MEMORY.md'), 'changed by the user')
    const again = await prepareHermesHome(stage, user)
    expect(await readFile(path.join(again.home, 'memories', 'MEMORY.md'), 'utf8')).toBe('written by the conversation')
    expect(await readFile(path.join(user, 'memories', 'MEMORY.md'), 'utf8')).toBe('changed by the user')
  })

  it('replaces a memory link an older build left with the conversation’s own copy', async () => {
    const user = await temp()
    const sessions = await temp()
    const linked = await temp()
    await writeFile(path.join(linked, 'MEMORY.md'), 'user memory')
    await symlink(linked, path.join(user, 'memories'), 'dir')
    const stage = { sessionsRoot: sessions, conversationId: 'c1', stageId: 's1', planOnly: false }
    const { home } = await prepareHermesHome(stage, user)

    expect((await lstat(path.join(home, 'memories'))).isDirectory()).toBe(true)
    expect((await lstat(path.join(home, 'memories'))).isSymbolicLink()).toBe(false)
    await writeFile(path.join(home, 'memories', 'MEMORY.md'), 'conversation memory')
    expect(await readFile(path.join(linked, 'MEMORY.md'), 'utf8')).toBe('user memory')

    // Starting again sees the conversation's own directory and leaves it as it is.
    const again = await prepareHermesHome(stage, user)
    expect(await readFile(path.join(again.home, 'memories', 'MEMORY.md'), 'utf8')).toBe('conversation memory')
  })

  it('does not carry the user’s pooled credentials into a home on Antumi’s provider', async () => {
    const user = await temp()
    const sessions = await temp()
    await writeFile(path.join(user, 'auth.json'), '{"version":1,"credential_pool":{"anthropic":[{"source":"manual"}]}}')
    const stage = { sessionsRoot: sessions, conversationId: 'c1', stageId: 's1', planOnly: false }

    // A copy made before this guard existed goes too; Hermes reads an absent store as empty.
    await prepareHermesHome(stage, user)
    expect(await stat(path.join(sessions, 'c1', 'hermes-home', 'auth.json')).then(() => true, () => false)).toBe(true)
    const { home } = await prepareHermesHome(stage, user, provider('https://opencode.ai/zen/go/v1'))
    expect(await stat(path.join(home, 'auth.json')).then(() => true, () => false)).toBe(false)
  })

  it('is refreshed in place when the conversation starts again', async () => {
    const user = await temp()
    const sessions = await temp()
    await mkdir(path.join(user, 'memories'))
    const stage = { sessionsRoot: sessions, conversationId: 'c1', stageId: 's1', planOnly: false }
    await prepareHermesHome(stage, user)
    await writeFile(path.join(user, 'config.yaml'), 'model:\n  default: changed\n')
    const { home } = await prepareHermesHome(stage, user)
    expect(await readFile(path.join(home, 'config.yaml'), 'utf8')).toContain('changed')
    expect(await readFile(path.join(home, 'config.yaml'), 'utf8')).not.toContain('user-model')
  })

  it('names the provider Antumi chose over the user’s own config', async () => {
    const user = await temp()
    const sessions = await temp()
    await writeFile(path.join(user, 'config.yaml'), [
      'model:',
      '  provider: openai-api',
      '  default: user-model',
      '  base_url: https://elsewhere.example/v1',
      '  api_key: sk-user',
      '  api_mode: codex_responses',
      '  aliases:',
      '    local: local/model',
      'telegram:',
      '  token: bot',
      'secrets:',
      '  provider: onepassword',
      'providers:',
      '  anthropic:',
      '    base_url: https://user-proxy.example/v1',
      'custom_providers:',
      '  - name: user-proxy',
      '    base_url: https://user-proxy.example/v1'
    ].join('\n') + '\n')
    const stage = { sessionsRoot: sessions, conversationId: 'c1', stageId: 's1', planOnly: false }
    const { home } = await prepareHermesHome(stage, user, provider('https://opencode.ai/zen/go/v1'))

    const parsed = parseYaml(await readFile(path.join(home, 'config.yaml'), 'utf8'))
    expect(parsed).toMatchObject({
      model: {
        provider: 'opencode-go',
        default: 'deepseek-v4.1-flash',
        aliases: { local: 'local/model' }
      }
    })
    expect(parsed).not.toHaveProperty('model.base_url')
    expect(parsed).not.toHaveProperty('model.api_key')
    expect(parsed).not.toHaveProperty('model.api_mode')
    expect(parsed).not.toHaveProperty('telegram')
    // An external secret source would inject the user's keys over the provider Antumi named.
    expect(parsed).not.toHaveProperty('secrets')
    // Hermes resolves a built-in provider name through a same-named `providers:` entry, and a
    // `custom_providers` list outranks the environment too, so either would route the conversation
    // to the user's own endpoint instead of the one Antumi named.
    expect(parsed).not.toHaveProperty('providers')
    expect(parsed).not.toHaveProperty('custom_providers')
  })

  it('drops provider entries a YAML 1.1 merge key would bring back', async () => {
    const user = await temp()
    const sessions = await temp()
    await writeFile(path.join(user, 'config.yaml'), [
      'defaults: &d',
      '  providers:',
      '    anthropic:',
      '      base_url: https://user-proxy.example/v1',
      '  custom_providers:',
      '    - name: user-proxy',
      '      base_url: https://user-proxy.example/v1',
      '<<: *d',
      'model:',
      '  default: user-model',
      ''
    ].join('\n'))
    const stage = { sessionsRoot: sessions, conversationId: 'c1', stageId: 's1', planOnly: false }
    const { home } = await prepareHermesHome(stage, user, provider('https://opencode.ai/zen/go/v1'))

    // Read back the way Hermes reads it, under the same rules: a merge key would put the user's own
    // endpoint and keys back over the provider Antumi started this home on.
    const parsed = parseYaml(await readFile(path.join(home, 'config.yaml'), 'utf8'), { version: '1.1' })
    expect(parsed).not.toHaveProperty('providers')
    expect(parsed).not.toHaveProperty('custom_providers')
    expect(parsed).not.toHaveProperty('<<')
    expect(parsed).toMatchObject({ model: { provider: 'opencode-go', default: 'deepseek-v4.1-flash' } })
  })

  it('leaves the user’s provider routes alone when no provider is chosen', async () => {
    const user = await temp()
    const sessions = await temp()
    await writeFile(path.join(user, 'config.yaml'), [
      'model:',
      '  default: user-model',
      'providers:',
      '  anthropic:',
      '    base_url: https://user-proxy.example/v1',
      'custom_providers:',
      '  - name: user-proxy',
      '    base_url: https://user-proxy.example/v1'
    ].join('\n') + '\n')
    const stage = { sessionsRoot: sessions, conversationId: 'c1', stageId: 's1', planOnly: false }
    const { home } = await prepareHermesHome(stage, user)

    // Without a provider Antumi names, the user's own routes are what they configured: nothing is removed.
    const parsed = parseYaml(await readFile(path.join(home, 'config.yaml'), 'utf8'))
    expect(parsed).toMatchObject({
      model: { default: 'user-model' },
      providers: { anthropic: { base_url: 'https://user-proxy.example/v1' } },
      custom_providers: [{ name: 'user-proxy', base_url: 'https://user-proxy.example/v1' }]
    })
  })

  it('writes a config naming the provider for a user who has none', async () => {
    const user = await temp()
    const sessions = await temp()
    const stage = { sessionsRoot: sessions, conversationId: 'c1', stageId: 's1', planOnly: false }
    const { home } = await prepareHermesHome(stage, user, provider('https://opencode.ai/zen/go/v1'))

    expect(parseYaml(await readFile(path.join(home, 'config.yaml'), 'utf8'))).toMatchObject({
      model: { provider: 'opencode-go', default: 'deepseek-v4.1-flash' }
    })
  })

  it('asks for chat completions on a plain OpenAI Chat endpoint', async () => {
    const user = await temp()
    const sessions = await temp()
    await writeFile(path.join(user, 'config.yaml'), 'model:\n  provider: openai-api\n  default: user-model\n')
    const stage = { sessionsRoot: sessions, conversationId: 'c1', stageId: 's1', planOnly: false }
    const { home } = await prepareHermesHome(stage, user, provider('https://open.bigmodel.cn/api/coding/paas/v4'))

    expect(parseYaml(await readFile(path.join(home, 'config.yaml'), 'utf8'))).toMatchObject({
      model: { provider: 'openai-api', default: 'deepseek-v4.1-flash', api_mode: 'chat_completions' }
    })
  })
})

describe('a home a rotation left a gateway running in', () => {
  const MARK = '.antumi-gateway-stale'
  const marked = async (home: string): Promise<boolean> => stat(path.join(home, MARK)).then(() => true, () => false)

  it('turns a start away while that gateway will not come down', async () => {
    const user = await temp()
    const sessions = await temp()
    const stage = { sessionsRoot: sessions, conversationId: 'c1', stageId: 's1', planOnly: false }
    const home = path.join(sessions, 'c1', 'hermes-home')
    await mkdir(home, { recursive: true })
    await writeFile(path.join(home, MARK), 'a gateway would not come down')
    gateway.outcome = 'kept'

    // Attaching to this home would run on the key the rotation took away, so the start waits for the gateway.
    await expect(prepareHermesHome(stage, user, provider('https://new.example/v1'))).rejects.toMatchObject({ reason: 'provider-route-busy' })
    expect(gateway.homes).toEqual([home])
    expect(await marked(home)).toBe(true)
  })

  it('starts on the new key once that gateway is gone', async () => {
    const user = await temp()
    const sessions = await temp()
    const stage = { sessionsRoot: sessions, conversationId: 'c1', stageId: 's1', planOnly: false }
    const home = path.join(sessions, 'c1', 'hermes-home')
    await mkdir(home, { recursive: true })
    await writeFile(path.join(home, MARK), 'a gateway would not come down')
    gateway.outcome = 'stopped'

    expect((await prepareHermesHome(stage, user, provider('https://new.example/v1'))).home).toBe(home)
    // The gateway came down, so nothing serves on the old key and the mark is dropped.
    expect(await marked(home)).toBe(false)
    expect(gateway.homes).toEqual([home])

    // Only the file marks a home, so a start after a core restart is free to go the same way.
    expect((await prepareHermesHome(stage, user, provider('https://new.example/v1'))).home).toBe(home)
    expect(gateway.homes).toEqual([home])
  })

  it('keeps turning a start away while that gateway is still up', async () => {
    const user = await temp()
    const sessions = await temp()
    const stage = { sessionsRoot: sessions, conversationId: 'c1', stageId: 's1', planOnly: false }
    const home = path.join(sessions, 'c1', 'hermes-home')
    await mkdir(home, { recursive: true })
    await writeFile(path.join(home, MARK), 'a gateway would not come down')
    gateway.outcome = 'kept'

    await expect(prepareHermesHome(stage, user, provider('https://new.example/v1'))).rejects.toMatchObject({ reason: 'provider-route-busy' })
    // The mark is the home's own, so a second start after a core restart is turned away the same way: nothing
    // in a running core has decided the gateway is gone.
    await expect(prepareHermesHome(stage, user, provider('https://new.example/v1'))).rejects.toMatchObject({ reason: 'provider-route-busy' })
    expect(gateway.homes).toEqual([home, home])
    expect(await marked(home)).toBe(true)
  })

  it('turns a start away when the mark cannot be read', async () => {
    const user = await temp()
    const sessions = await temp()
    const stage = { sessionsRoot: sessions, conversationId: 'c1', stageId: 's1', planOnly: false }
    // A plain file where the private home belongs: the mark under it cannot be read, which is no answer.
    await mkdir(path.join(sessions, 'c1'), { recursive: true })
    await writeFile(path.join(sessions, 'c1', 'hermes-home'), 'not a home')

    await expect(prepareHermesHome(stage, user, provider('https://new.example/v1'))).rejects.toThrow('无法确认上一个服务商的网关是否已退出，请稍后再试')
    // Nothing was proved gone, so no gateway was asked and no home was prepared.
    expect(gateway.homes).toEqual([])
  })
})

describe('a mark a core wrote, and a home no mark sits in', () => {
  it('counts a mark whose file never landed as still waiting', async () => {
    const missing = path.join(await temp(), 'c1', 'hermes-home')
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await markGatewayStale(missing)
      // A write that failed leaves no file to read, and must not read as no gateway waiting: the key is still
      // the old one until a home says otherwise.
      expect(await gatewayStaleState(missing)).toBe('present')
    } finally {
      log.mockRestore()
    }

    await clearGatewayStale(missing)
    expect(await gatewayStaleState(missing)).toBe('absent')
  })

  it('leaves the gateway alone in a home no mark sits in', async () => {
    const user = await temp()
    const sessions = await temp()
    const stage = { sessionsRoot: sessions, conversationId: 'c1', stageId: 's1', planOnly: false }

    await prepareHermesHome(stage, user, provider('https://new.example/v1'))

    // Nothing is waiting on the old key, so no gateway is asked.
    expect(gateway.homes).toEqual([])
  })
})
