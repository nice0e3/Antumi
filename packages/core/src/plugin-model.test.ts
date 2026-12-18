import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { PluginManifest, PLUGIN_ANSWER_LIMIT } from '@antumi/protocol'
import { PluginHost } from './plugin-host'
import { PLUGIN_ASK_KIND, PLUGIN_ASK_TIMEOUT_MS, pluginModelMethods } from './plugin-model'
import { PluginRateLimits } from './plugin-rate-limits'
import type { QuickAskOptions, QuickTracking } from './quick-request'
import { SmallModelStore } from './small-model-store'
import { TaskStore } from './task-store'

const manifest = (scopes: string[]) => PluginManifest.parse({
  id: 'acme.board', version: '1.0.0', engines: { antumi: '>=0.1.0' }, entry: { runtime: 'node', main: 'main.mjs' },
  contributes: { sources: [], pages: [{ id: 'p', label: 'P', entry: 'page/index.html' }] }, access: { antumi: scopes.map((scope) => ({ scope })) }
})
const caller = (scopes: string[]) => ({ manifest: manifest(scopes), signal: AbortSignal.timeout(5000) })

describe('plugin small-model requests', () => {
  it('asks the small model the user picked, accounted to the plugin, capped', async () => {
    const ask = vi.fn(async (_agent: string, _prompt: string, _picked?: string, _tracking?: QuickTracking) => ({ text: 'a'.repeat(PLUGIN_ANSWER_LIMIT + 1), model: 'haiku' }))
    const host = new PluginHost()
    host.register(pluginModelMethods({ quick: { ask }, smallJobModel: (agent) => (agent === 'claude' ? 'haiku' : undefined), defaultAgent: () => 'claude', disabledAgents: () => [], limits: new PluginRateLimits() }))
    const answer = await host.call(caller(['model:quick']), 'model.ask', { prompt: 'summarize' })
    expect(answer).toMatchObject({ result: { truncated: true, model: 'haiku' } })
    expect(ask).toHaveBeenCalledWith('claude', 'summarize', 'haiku', expect.objectContaining({ kind: PLUGIN_ASK_KIND, conversationId: null, plugin: 'acme.board' }), undefined, expect.objectContaining({ timeoutMs: PLUGIN_ASK_TIMEOUT_MS }))
    expect(await host.call(caller(['model:quick']), 'model.ask', { prompt: 'x'.repeat(16_001) })).toMatchObject({ error: { code: 'invalid-params' } })
    expect(await host.call(caller(['notify']), 'model.ask', { prompt: 'x' })).toMatchObject({ error: { code: 'access-denied', message: '插件没有在访问清单里声明「使用你的模型额度」（model:quick）' } })
  })

  it('ends the ask with the plugin\'s call, and spends nothing on an agent the user turned off', async () => {
    let seen: AbortSignal | undefined
    const ask = vi.fn(async (_agent: string, _prompt: string, _picked?: string, _tracking?: QuickTracking, _provider?: unknown, options?: QuickAskOptions) => {
      seen = options?.signal
      return { text: 'ok', model: null }
    })
    const host = new PluginHost()
    host.register(pluginModelMethods({ quick: { ask }, smallJobModel: () => undefined, defaultAgent: () => 'codex', disabledAgents: () => ['codex'], limits: new PluginRateLimits() }))
    const call = caller(['model:quick'])
    expect(await host.call(call, 'model.ask', { prompt: 'x', agent: 'claude' })).toMatchObject({ result: { text: 'ok' } })
    expect(seen).toBe(call.signal)
    // Named or the default, a turned-off agent is not asked.
    expect(await host.call(call, 'model.ask', { prompt: 'x', agent: 'codex' })).toMatchObject({ error: { code: 'failed', message: '这个智能体已被停用' } })
    expect(await host.call(call, 'model.ask', { prompt: 'x' })).toMatchObject({ error: { code: 'failed', message: '这个智能体已被停用' } })
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('keeps which plugin a small-model job was for, under an existing kind', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-plugin-ask-'))
    const file = path.join(dir, 'antumi.db')
    new TaskStore(file).close()
    const store = new SmallModelStore(file)
    try {
      const id = store.begin({ kind: PLUGIN_ASK_KIND, agent: 'claude', model: 'haiku', conversationId: null, baseline: { model: null, context: null, price: null }, plugin: 'acme.board' })
      store.finish(id, 'completed')
      expect(store.endedOfKind(PLUGIN_ASK_KIND)).toEqual([expect.objectContaining({ id, kind: 'translation', plugin: 'acme.board', state: 'completed' })])
    } finally { store.close(); rmSync(dir, { recursive: true, force: true }) }
  })
})
