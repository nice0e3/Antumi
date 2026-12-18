import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createRpcClient, type RpcConnection } from '@antumi/protocol'
import { agentToolsOverCore, askCallerToolOverCore } from './mcp-agent-tools'
import { createMcpHandler } from './mcp-server'

describe('agent delegation MCP', () => {
  it('lets a caller answer and a member ask only on a core that takes questions, as who each is', async () => {
    const Frame = z.object({ id: z.number(), method: z.string(), params: z.unknown() })
    const sent: { method: string; params: unknown }[] = []
    const client = createRpcClient((text) => {
      const frame = Frame.parse(JSON.parse(text))
      sent.push(frame)
      queueMicrotask(() => client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, error: { code: 1, message: 'stop here' } })))
    })
    const id = '00000001-0000-4000-8000-000000000000'
    const callId = '00000003-0000-4000-8000-000000000000'
    const connected = (features: string[]): RpcConnection => ({ ...client, features, close: () => {}, closed: new Promise(() => {}) })
    const names = (features: string[]) => agentToolsOverCore(async (action) => action(connected(features)), id, features).map((tool) => tool.spec.name)
    expect(names(['agent-profiles'])).not.toContain('antumi_agent_reply')
    const agents = agentToolsOverCore(async (action) => action(connected(['agent-profiles', 'agent-call-questions'])), id, ['agent-call-questions'])
    await agents.find((tool) => tool.spec.name === 'antumi_agent_reply')!.run({ callId, answer: 'main' })
    expect(sent.at(-1)).toMatchObject({ method: 'agentCalls.reply', params: { id, callId, answer: 'main', by: 'caller' } })
    const [ask] = askCallerToolOverCore(async (action) => action(connected(['agent-call-questions'])), id)
    expect((await ask!.run({ question: '' })).isError).toBe(true)
    const refused = await ask!.run({ question: 'Which branch?', options: ['main'] })
    expect(sent.at(-1)).toMatchObject({ method: 'conversations.askCaller', params: { id, text: 'Which branch?', options: ['main'] } })
    expect(refused).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('stop here') }] })
  })
  it('exposes scoped delegation in a read-only caller and rejects invalid arguments', async () => {
    const client = createRpcClient(() => {})
    const rpc: RpcConnection = { ...client, features: ['agent-profiles'], close: () => {}, closed: new Promise(() => {}) }
    const withCore = async <T>(action: (connection: RpcConnection) => Promise<T>) => action(rpc)
    const agents = agentToolsOverCore(withCore, '00000001-0000-4000-8000-000000000000')
    const handler = createMcpHandler({ planOnly: true, preview: async () => {}, agents })
    const listed = await handler(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))
    expect(JSON.stringify(listed)).toContain('antumi_agent_dispatch')
    expect((await agents.find((tool) => tool.spec.name === 'antumi_agent_dispatch')!.run({ profileId: 'invalid' })).isError).toBe(true)
    const withoutDelegation = createMcpHandler({ planOnly: true, preview: async () => {} })
    expect(JSON.stringify(await withoutDelegation(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })))).not.toContain('antumi_agent_dispatch')
  })
  it('lists profiles and ready agents with their quota and dispatches to one by agent', async () => {
    const Frame = z.object({ id: z.number(), method: z.string(), params: z.unknown() })
    const sent: { method: string; params: unknown }[] = []
    const profile = { id: '00000002-0000-4000-8000-000000000000', name: 'Reviewer', description: 'Reviews', instructions: '', agent: 'claude', model: null, effort: null, modelProvider: null, capability: 'readOnly', skills: null, mcpServers: null, callableProfiles: [], archivedAt: null, createdAt: 0, updatedAt: 0 }
    const resetsAt = new Date(2026, 10, 1, 3, 0).getTime()
    const answers: Record<string, unknown> = {
      'agentCalls.targets': [
        { profileId: profile.id, name: 'Reviewer', description: 'Reviews', agent: 'claude', capability: 'readOnly', readOnly: true,
          quota: { state: 'exhausted', window: { kind: 'session', model: null, usedPercent: 100, windowMinutes: 300, resetsAt }, stale: false } },
        { profileId: null, name: 'Codex', description: '', agent: 'codex', capability: null, readOnly: true, quota: { state: 'provider', window: null, stale: false }, modelProvider: 'openrouter' }
      ],
      'conversations.chatCatalog': { models: [
        { id: 'gpt-5', label: 'GPT-5', description: null, efforts: ['low', 'medium', 'high'], isDefault: true },
        { id: 'gpt-5-mini', label: 'GPT-5 mini', description: null, efforts: [], isDefault: false }
      ] },
      'agentCalls.dispatch': { id: '00000003-0000-4000-8000-000000000000', parentId: '00000001-0000-4000-8000-000000000000', conversationId: '00000004-0000-4000-8000-000000000000',
        profile: { ...profile, name: 'Codex', agent: 'codex', capability: 'develop' }, instruction: 'Fix the test', ref: 'fix-1', permissionMode: 'ask', readOnly: false,
        state: 'queued', result: null, error: null, delivered: false, createdAt: 0, updatedAt: 0 }
    }
    const client = createRpcClient((text) => {
      const frame = Frame.parse(JSON.parse(text))
      sent.push(frame)
      queueMicrotask(() => client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: answers[frame.method] })))
    })
    const rpc: RpcConnection = { ...client, features: ['agent-profiles', 'direct-agent-calls'], close: () => {}, closed: new Promise(() => {}) }
    const agents = agentToolsOverCore(async (action) => action(rpc), '00000001-0000-4000-8000-000000000000')
    const run = (name: string, input: Record<string, unknown>) => agents.find((tool) => tool.spec.name === name)!.run(input)
    expect(JSON.parse((await run('antumi_agent_list', {})).content[0]!.text)).toEqual([
      { id: profile.id, name: 'Reviewer', description: 'Reviews', agent: 'claude', capability: 'readOnly',
        quota: { state: 'exhausted', window: 'session', usedPercent: 100, resetsAt: new Date(resetsAt).toLocaleString('zh-CN', { hour12: false }) } },
      { name: 'Codex', agent: 'codex', readOnly: true, quota: { state: 'provider' }, models: [{ id: 'gpt-5', label: 'GPT-5', default: true, efforts: ['low', 'medium', 'high'] }, { id: 'gpt-5-mini', label: 'GPT-5 mini' }] }
    ])
    // The catalog is asked for the provider the agent would run on.
    expect(sent.find((frame) => frame.method === 'conversations.chatCatalog')).toMatchObject({ params: { agent: 'codex', modelProvider: 'openrouter' } })
    expect((await run('antumi_agent_dispatch', { agent: 'codex', capability: 'develop', instruction: 'Fix the test', ref: 'fix-1' })).isError).toBe(false)
    expect(sent.at(-1)).toMatchObject({ method: 'agentCalls.dispatch', params: { agent: 'codex', capability: 'develop', instruction: 'Fix the test', ref: 'fix-1' } })
  })
  it('offers a member a worktree of its own only on a core that lays them out, never silently sharing instead', async () => {
    const sent: { method: string; params: unknown }[] = []
    const client = createRpcClient((text) => {
      const frame = z.object({ id: z.number(), method: z.string(), params: z.unknown() }).parse(JSON.parse(text))
      sent.push(frame)
      queueMicrotask(() => client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, error: { code: -32000, message: '/repo', data: { reason: 'project-config-untrusted' } } })))
    })
    const rpc: RpcConnection = { ...client, features: ['agent-profiles', 'direct-agent-calls', 'delegation-worktree'], close: () => {}, closed: new Promise(() => {}) }
    const id = '00000001-0000-4000-8000-000000000000'
    const dispatch = (tools: ReturnType<typeof agentToolsOverCore>) => tools.find((tool) => tool.spec.name === 'antumi_agent_dispatch')!
    const able = dispatch(agentToolsOverCore(async (action) => action(rpc), id, rpc.features))
    expect(JSON.stringify(able.spec.inputSchema)).toContain('"workspace"')
    expect(able.spec.description).toContain('workspace 默认 shared')
    const refused = await able.run({ agent: 'codex', capability: 'develop', instruction: 'Rename', ref: 'r-1', workspace: 'worktree' })
    expect(refused).toMatchObject({ isError: true })
    expect(refused.content[0]!.text).toContain('项目 /repo 的 setup 命令还没确认')
    expect(sent.at(-1)).toMatchObject({ params: { workspace: 'worktree' } })
    const older = dispatch(agentToolsOverCore(async (action) => action({ ...rpc, features: ['agent-profiles', 'direct-agent-calls'] }), id, ['agent-profiles', 'direct-agent-calls']))
    expect(JSON.stringify(older.spec.inputSchema)).not.toContain('"workspace"')
    expect((await older.run({ agent: 'codex', capability: 'develop', instruction: 'Rename', ref: 'r-2', workspace: 'worktree' })).content[0]!.text).toContain('不支持 worktree 委派')
    expect(sent.filter((frame) => frame.method === 'agentCalls.dispatch')).toHaveLength(1)
  })

  it('lists many saved agents compactly and searches them by query, keeping external agents listed', async () => {
    const quota = { state: 'ok', window: null, stale: false }
    const saved = Array.from({ length: 25 }, (_, index) => ({ profileId: `00000002-0000-4000-8000-${String(index).padStart(12, '0')}`, name: index === 7 ? '代码审查' : `Agent ${index}`,
      description: index === 7 ? `审查代码${'。'.repeat(100)}` : `d${index} ${'x'.repeat(100)}`, agent: 'claude', capability: 'readOnly', readOnly: true, model: 'm', modelProvider: 'p', quota }))
    const external = { profileId: null, name: 'Codex', description: '', agent: 'codex', capability: null, readOnly: true, quota }
    const frameSchema = z.object({ id: z.number(), method: z.string(), params: z.unknown() })
    const asked: string[] = []
    const client = createRpcClient((text) => {
      const frame = frameSchema.parse(JSON.parse(text))
      asked.push(frame.method)
      const result = frame.method === 'agentCalls.targets' ? [external, ...saved] : { models: [{ id: 'm', label: 'M', description: null, isDefault: true, efforts: [] }] }
      queueMicrotask(() => client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result })))
    })
    const rpc: RpcConnection = { ...client, features: ['direct-agent-calls'], close: () => {}, closed: new Promise(() => {}) }
    const list = agentToolsOverCore(async (action) => action(rpc), '00000001-0000-4000-8000-000000000000', ['direct-agent-calls']).find((tool) => tool.spec.name === 'antumi_agent_list')!
    const compact = JSON.parse((await list.run({})).content[0]!.text)
    expect(compact).toHaveLength(27)
    expect(compact[0]).toMatchObject({ name: 'Codex', models: [{ id: 'm' }] })
    expect(compact[1]).toEqual({ id: saved[0]!.profileId, name: 'Agent 0', capability: 'readOnly', agent: 'claude', description: expect.stringMatching(/^d0 x+…$/) })
    expect(compact.at(-1)).toEqual({ note: expect.stringContaining('25') })
    const found = JSON.parse((await list.run({ query: '审查' })).content[0]!.text)
    expect(found).toHaveLength(3)
    expect(found[0]).toMatchObject({ name: '代码审查', description: `审查代码${'。'.repeat(100)}` })
    expect(found[1]).toEqual(expect.objectContaining({ name: 'Codex' }))
    expect(found[1]).not.toHaveProperty('models')
    expect(found[2]).toEqual({ note: expect.stringContaining('models') })
  })
  describe('catalog deadline', () => {
    afterEach(() => { vi.useRealTimers() })
    const quota = { state: 'ok', window: null, stale: false }
    const external = (agent: string) => ({ profileId: null, name: agent, description: '', agent, capability: null, readOnly: true, quota })
    const savedId = '00000002-0000-4000-8000-000000000001'
    const saved = { profileId: savedId, name: 'Reviewer', description: 'Reviews', agent: 'claude', capability: 'readOnly', readOnly: true, quota }
    const catalog = { models: [{ id: 'm', label: 'M', description: null, isDefault: true, efforts: [] }] }
    // chatCatalog answers are held until the test settles them.
    function rig(targets: unknown[]) {
      const frameSchema = z.object({ id: z.number(), method: z.string(), params: z.object({ agent: z.string().optional() }).passthrough() })
      const pending = new Map<string, () => void>()
      const asked: string[] = []
      const client = createRpcClient((text) => {
        const frame = frameSchema.parse(JSON.parse(text))
        const reply = (result: unknown) => client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }))
        if (frame.method === 'agentCalls.targets') return queueMicrotask(() => reply(targets))
        asked.push(frame.params.agent ?? '')
        pending.set(frame.params.agent ?? '', () => reply(catalog))
      })
      const rpc: RpcConnection = { ...client, features: ['direct-agent-calls'], close: () => {}, closed: new Promise(() => {}) }
      const list = agentToolsOverCore(async (action) => action(rpc), '00000001-0000-4000-8000-000000000000', ['direct-agent-calls']).find((tool) => tool.spec.name === 'antumi_agent_list')!
      return { asked, answer: (agent: string) => pending.get(agent)!(), run: async (input: Record<string, unknown>) => JSON.parse((await list.run(input)).content[0]!.text) }
    }
    it('asks every catalog at once and leaves a slow one out after the deadline', async () => {
      vi.useFakeTimers()
      const { asked, answer, run } = rig([external('codex'), external('gemini'), external('trae')])
      const listing = run({})
      await vi.advanceTimersByTimeAsync(0)
      expect(asked).toEqual(['codex', 'gemini', 'trae'])
      answer('codex')
      await vi.advanceTimersByTimeAsync(1499)
      let done = false
      void listing.then(() => { done = true })
      await vi.advanceTimersByTimeAsync(0)
      expect(done).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      const result = await listing
      expect(result).toEqual([
        expect.objectContaining({ name: 'codex', models: [{ id: 'm', label: 'M', default: true }] }),
        { name: 'gemini', agent: 'gemini', readOnly: true, quota: { state: 'ok' }, modelsUnavailable: true },
        { name: 'trae', agent: 'trae', readOnly: true, quota: { state: 'ok' }, modelsUnavailable: true },
        { note: expect.stringContaining('modelsUnavailable') }
      ])
    })
    it('adds no note and keeps the output when every catalog answers in time', async () => {
      const { answer, run } = rig([external('codex'), saved])
      const listing = run({})
      await vi.waitFor(() => answer('codex'))
      expect(await listing).toEqual([
        expect.objectContaining({ name: 'codex', models: [{ id: 'm', label: 'M', default: true }] }),
        { id: savedId, name: 'Reviewer', description: 'Reviews', agent: 'claude', capability: 'readOnly', quota: { state: 'ok' } }
      ])
    })
    it('looks a saved agent up by name or exact id without asking any catalog', async () => {
      const { asked, run } = rig([external('codex'), saved])
      for (const query of ['Reviewer', savedId.toUpperCase()]) {
        const result = await run({ query })
        expect(result).toEqual([
          expect.objectContaining({ id: savedId, name: 'Reviewer' }),
          { name: 'codex', agent: 'codex', readOnly: true, quota: { state: 'ok' } },
          { note: expect.stringContaining('不列外部智能体的 models') }
        ])
      }
      expect(asked).toEqual([])
    })
    it('returns just the saved agent whose id the query is', async () => {
      const other = { ...saved, profileId: '00000002-0000-4000-8000-000000000002', name: 'Other', description: savedId }
      const { run } = rig([other, saved])
      const result = await run({ query: savedId })
      expect(result.filter((entry: { id?: string }) => entry.id)).toEqual([expect.objectContaining({ id: savedId })])
    })
  })
  it('keeps speed tiers out of the agent tools and drops a serviceTier an agent still sends', async () => {
    const id = '00000001-0000-4000-8000-000000000000'
    const profileId = '00000002-0000-4000-8000-000000000000'
    const tiers = [{ id: 'priority', name: 'Fast', description: 'Increased usage' }]
    const responses: Record<string, unknown> = {
      'agentCalls.targets': [
        { profileId, name: 'Sol', description: '', agent: 'codex', capability: 'readOnly', readOnly: true, model: 'gpt-6.2-sol', quota: { state: 'unknown', window: null, stale: false } },
        { profileId: null, name: 'codex', description: '', agent: 'codex', capability: null, readOnly: true, quota: { state: 'ok', window: null, stale: false } }
      ],
      'conversations.chatCatalog': { models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', description: null, isDefault: true, efforts: ['low'], serviceTiers: tiers }] }
    }
    const features = ['direct-agent-calls', 'delegation-service-tier']
    const sent: { method: string; params: unknown }[] = []
    const frameSchema = z.object({ id: z.number(), method: z.string(), params: z.unknown() })
    const client = createRpcClient((text) => {
      const frame = frameSchema.parse(JSON.parse(text))
      sent.push(frame)
      queueMicrotask(() => client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: responses[frame.method] ?? {} })))
    })
    const rpc: RpcConnection = { ...client, features, close: () => {}, closed: new Promise(() => {}) }
    const tools = agentToolsOverCore(async (action) => action(rpc), id, features)
    const list = tools.find((tool) => tool.spec.name === 'antumi_agent_list')!
    const dispatch = tools.find((tool) => tool.spec.name === 'antumi_agent_dispatch')!
    const listed = await list.run({})
    expect(JSON.parse(listed.content[0]!.text)).toEqual([
      { id: profileId, name: 'Sol', agent: 'codex', description: '', capability: 'readOnly', quota: { state: 'unknown' } },
      { name: 'codex', agent: 'codex', readOnly: true, quota: { state: 'ok' }, models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', default: true, efforts: ['low'] }] }
    ])
    // Only the external agent's catalog is asked: a saved agent's was read just for its speed tiers.
    expect(sent.filter((frame) => frame.method === 'conversations.chatCatalog')).toHaveLength(1)
    for (const tool of [list, dispatch]) expect(JSON.stringify(tool.spec)).not.toMatch(/serviceTier|速度档/)
    await dispatch.run({ profileId, instruction: 'Review', ref: 'speed', serviceTier: 'priority' })
    expect(sent.filter((frame) => frame.method === 'agentCalls.dispatch').map((frame) => frame.params)).toEqual([{ id, profileId, instruction: 'Review', ref: 'speed' }])
  })
  it('offers a member a scope only on a core that keeps members to it', async () => {
    const sent: { method: string; params: unknown }[] = []
    const client = createRpcClient((text) => {
      const frame = z.object({ id: z.number(), method: z.string(), params: z.unknown() }).parse(JSON.parse(text))
      sent.push(frame)
      queueMicrotask(() => client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: {} })))
    })
    const features = ['agent-profiles', 'direct-agent-calls', 'delegation-worktree', 'delegation-scope']
    const rpc: RpcConnection = { ...client, features, close: () => {}, closed: new Promise(() => {}) }
    const id = '00000001-0000-4000-8000-000000000000'
    const dispatch = (tools: ReturnType<typeof agentToolsOverCore>) => tools.find((tool) => tool.spec.name === 'antumi_agent_dispatch')!
    const able = dispatch(agentToolsOverCore(async (action) => action(rpc), id, features))
    expect(JSON.stringify(able.spec.inputSchema)).toContain('"scope"')
    expect(able.spec.description).toContain('scope 互不重叠的开发委派同时开始')
    await able.run({ agent: 'codex', capability: 'develop', instruction: 'Run the simulation', ref: 's-1', scope: ['sim'] })
    expect(sent.at(-1)).toMatchObject({ method: 'agentCalls.dispatch', params: { scope: ['sim'] } })
    const older = dispatch(agentToolsOverCore(async (action) => action(rpc), id, ['agent-profiles', 'direct-agent-calls', 'delegation-worktree']))
    expect(JSON.stringify(older.spec.inputSchema)).not.toContain('"scope"')
    expect((await older.run({ agent: 'codex', capability: 'develop', instruction: 'Run the simulation', ref: 's-2', scope: ['sim'] })).content[0]!.text).toContain('不支持 scope')
    expect(sent.filter((frame) => frame.method === 'agentCalls.dispatch')).toHaveLength(1)
  })
  it('lets a caller name a member\'s mode only on a core that takes it', async () => {
    const sent: { method: string; params: unknown }[] = []
    const client = createRpcClient((text) => {
      const frame = z.object({ id: z.number(), method: z.string(), params: z.unknown() }).parse(JSON.parse(text))
      sent.push(frame)
      queueMicrotask(() => client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: {} })))
    })
    const features = ['agent-profiles', 'direct-agent-calls', 'delegation-worktree', 'delegation-scope', 'caller-permission-mode']
    const rpc: RpcConnection = { ...client, features, close: () => {}, closed: new Promise(() => {}) }
    const id = '00000001-0000-4000-8000-000000000000'
    const dispatch = (tools: ReturnType<typeof agentToolsOverCore>) => tools.find((tool) => tool.spec.name === 'antumi_agent_dispatch')!
    const able = dispatch(agentToolsOverCore(async (action) => action(rpc), id, features))
    expect(JSON.stringify(able.spec.inputSchema)).toContain('"permissionMode"')
    expect(able.spec.description).toContain('不能比你当前的模式宽')
    await able.run({ agent: 'codex', instruction: 'Look', ref: 'm-1', permissionMode: 'ask' })
    expect(sent.at(-1)).toMatchObject({ method: 'agentCalls.dispatch', params: { permissionMode: 'ask' } })
    const older = dispatch(agentToolsOverCore(async (action) => action(rpc), id, features.slice(0, -1)))
    expect(JSON.stringify(older.spec.inputSchema)).not.toContain('"permissionMode"')
    expect((await older.run({ agent: 'codex', instruction: 'Look', ref: 'm-2', permissionMode: 'ask' })).content[0]!.text).toContain('不支持指定成员的权限模式')
    expect(sent.filter((frame) => frame.method === 'agentCalls.dispatch')).toHaveLength(1)
  })
  it('passes a word on to a member at work, and interrupts it only when asked to', async () => {
    const id = '00000001-0000-4000-8000-000000000000'
    const callId = '00000003-0000-4000-8000-000000000000'
    const sent: { method: string; params: unknown }[] = []
    const profile = { id: '00000002-0000-4000-8000-000000000000', name: 'Developer', agent: 'opencode', capability: 'develop', archivedAt: null, createdAt: 0, updatedAt: 0 }
    const redirected = { id: callId, parentId: id, conversationId: '00000004-0000-4000-8000-000000000000', profile, instruction: 'Build it', permissionMode: 'ask', readOnly: false,
      state: 'queued', result: null, error: null, delivered: false, attempt: 1, redirects: 1, createdAt: 0, updatedAt: 0 }
    let refuse: string | null = null
    const client = createRpcClient((text) => {
      const frame = z.object({ id: z.number(), method: z.string(), params: z.unknown() }).parse(JSON.parse(text))
      sent.push(frame)
      const refused = frame.method === 'agentCalls.steer' && refuse
      queueMicrotask(() => client.receive(JSON.stringify(refused
        ? { jsonrpc: '2.0', id: frame.id, error: { code: -32000, message: refused, data: { reason: 'chat-no-steer' } } }
        : { jsonrpc: '2.0', id: frame.id, result: frame.method === 'agentCalls.steer' ? { ok: true } : redirected })))
    })
    const features = ['agent-profiles', 'managed-steer', 'agent-call-redirect']
    const rpc: RpcConnection = { ...client, features, close: () => {}, closed: new Promise(() => {}) }
    const steer = (tools: ReturnType<typeof agentToolsOverCore>) => tools.find((tool) => tool.spec.name === 'antumi_agent_steer')
    const able = steer(agentToolsOverCore(async (action) => action(rpc), id, features))!
    expect(JSON.stringify(able.spec.inputSchema)).toContain('"interrupt"')
    expect(able.spec.annotations).toMatchObject({ readOnlyHint: false, idempotentHint: false })

    const taken = await able.run({ callId, text: '别动 generated 目录' })
    expect(taken.isError).toBe(false)
    expect(sent.at(-1)).toEqual(expect.objectContaining({ method: 'agentCalls.steer', params: { id, callId, text: '别动 generated 目录' } }))

    // Refused, it says why and what is left; it does not interrupt by itself.
    refuse = 'OpenCode 不能在这类会话里接收插话'
    const refused = await able.run({ callId, text: '别动 generated 目录' })
    expect(refused.isError).toBe(true)
    expect(refused.content[0]!.text).toContain('OpenCode 不能在这类会话里接收插话')
    expect(refused.content[0]!.text).toContain('interrupt: true')
    expect(sent.some((frame) => frame.method === 'agentCalls.redirect')).toBe(false)

    const interrupted = await able.run({ callId, text: '别动 generated 目录', interrupt: true })
    expect(interrupted.isError).toBe(false)
    expect(JSON.parse(interrupted.content[0]!.text)).toMatchObject({ id: callId, state: 'queued', attempt: 1, redirects: 1 })
    expect(sent.at(-1)).toEqual(expect.objectContaining({ method: 'agentCalls.redirect', params: { id, callId, note: '别动 generated 目录' } }))
    expect((await able.run({ callId, text: '   ' })).isError).toBe(true)

    // A core that steers but has no one-step interruption offers none; an older one has no tool at all.
    const steerOnly = steer(agentToolsOverCore(async (action) => action(rpc), id, ['agent-profiles', 'managed-steer']))!
    expect(JSON.stringify(steerOnly.spec.inputSchema)).not.toContain('"interrupt"')
    expect(steerOnly.spec.description).not.toContain('interrupt')
    const before = sent.length
    expect((await steerOnly.run({ callId, text: '别动', interrupt: true })).content[0]!.text).toContain('不支持打断成员')
    expect(sent).toHaveLength(before)
    expect((await steerOnly.run({ callId, text: '别动' })).content[0]!.text).not.toContain('interrupt')
    expect(steer(agentToolsOverCore(async (action) => action(rpc), id, ['agent-profiles']))).toBeUndefined()
  })
})
