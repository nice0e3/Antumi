import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createRpcClient, type HandedOutItem, type RpcConnection } from '@antumi/protocol'
import { onHand, workToolsOverCore } from './mcp-work-tools'
import { createMcpHandler } from './mcp-server'

const id = '00000001-0000-4000-8000-000000000000'
const profile = { id: '00000002-0000-4000-8000-000000000000', name: '主管', description: '', instructions: '', agent: 'claude', model: null, effort: null, modelProvider: null,
  capability: 'develop', skills: null, mcpServers: null, callableProfiles: [], archivedAt: null, createdAt: 0, updatedAt: 0 }
const conversation = (over: Record<string, unknown>) => ({ id, title: '常驻会话', titleLocked: false, agent: 'claude', projectPaths: [], workspacePath: '/w', managedWorkspace: false, sessionId: null, createdAt: 0, updatedAt: 0, ...over })
const member = { ...profile, id: '00000003-0000-4000-8000-000000000000', name: '审阅', capability: 'readOnly' }
const call = (n: number, state: string, updatedAt: number) => ({ id: `0000000${n}-0000-4000-8000-000000000000`, parentId: id, conversationId: '00000009-0000-4000-8000-000000000000',
  profile: member, instruction: `第 ${n} 件事\n细节`, permissionMode: 'ask', readOnly: true, state, result: null, error: null, delivered: false, createdAt: 0, updatedAt })

function fakeCore(features: string[], answers: Record<string, unknown>) {
  const Frame = z.object({ id: z.number(), method: z.string(), params: z.unknown() })
  const sent: { method: string; params: unknown }[] = []
  const client = createRpcClient((text) => {
    const frame = Frame.parse(JSON.parse(text))
    sent.push(frame)
    queueMicrotask(() => client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: answers[frame.method] })))
  })
  const rpc: RpcConnection = { ...client, features, close: () => {}, closed: new Promise(() => {}) }
  return { sent, withCore: async <T>(action: (connection: RpcConnection) => Promise<T>) => action(rpc) }
}

describe('the work list tool', () => {
  it('lists what the conversation handed out by whom each waits on, and its agent\'s own work, consuming nothing', async () => {
    const { sent, withCore } = fakeCore(['agent-profiles', 'agent-work', 'agent-work-tools'], {
      'conversations.get': conversation({ profile }),
      'agentCalls.list': [call(4, 'awaiting', 5), call(5, 'completed', 3)],
      'agentProfiles.work': { tasks: [{ id: 't1', title: '修登录', status: 'running', awaitingInput: false, via: 'assigned', updatedAt: 1 }, { id: 't2', title: '旧的', status: 'done', awaitingInput: false, via: 'assigned', updatedAt: 1 }],
        calls: [], runs: [{ id: 'r', routineId: 'x', title: '早报', status: 'started', outcome: null, conversationId: null, at: 0 }] }
    })
    const [tool] = workToolsOverCore(withCore, id)
    const outcome = await tool!.run({})
    expect(outcome.isError).toBe(false)
    const result = JSON.parse(outcome.content[0]!.text)
    expect(result.handedOut.map((item: HandedOutItem) => [item.kind, item.name, item.title, item.waits])).toEqual([['agent', '审阅', '第 4 件事', 'owner'], ['agent', '审阅', '第 5 件事', 'ended']])
    expect(result.agentWork.tasks).toEqual([{ id: 't1', title: '修登录', status: 'running', awaitingInput: false, via: 'assigned' }])
    expect(result.agentWork.runs[0]).toMatchObject({ title: '早报', status: 'started' })
    // Reading here marks no result as handed back.
    expect(sent.find((frame) => frame.method === 'agentCalls.list')?.params).toEqual({ id })
    expect(sent.some((frame) => frame.method === 'squadCalls.list')).toBe(false)
  })

  it('lists what the agent\'s other conversations handed out, as its page does, and this one\'s only once', async () => {
    const handed = (n: number, parentId: string, parentTitle: string) => ({ kind: 'task', id: `h${n}`, name: 'Codex', title: `派出的 ${n}`, state: 'review', waits: 'review',
      parentId, parentTitle, taskId: `t${n}`, conversationId: null, updatedAt: n })
    const other = '0000000a-0000-4000-8000-000000000000'
    const { withCore } = fakeCore(['agent-profiles', 'agent-work', 'agent-work-tools'], {
      'conversations.get': conversation({ profile }), 'agentCalls.list': [],
      'agentProfiles.work': { tasks: [], calls: [], runs: [], handedOut: [handed(1, id, '常驻会话'), handed(2, other, '直接会话')] }
    })
    const result = JSON.parse((await workToolsOverCore(withCore, id)[0]!.run({})).content[0]!.text)
    expect(result.agentWork.handedOutElsewhere).toEqual([{ kind: 'task', id: 'h2', name: 'Codex', title: '派出的 2', waits: 'review', from: '直接会话' }])
  })

  it('leaves the agent\'s work out for a conversation running as none', async () => {
    const { withCore } = fakeCore(['agent-profiles', 'agent-work', 'squad-calls'], { 'conversations.get': conversation({}), 'agentCalls.list': [], 'squadCalls.list': [] })
    const result = JSON.parse((await workToolsOverCore(withCore, id)[0]!.run({})).content[0]!.text)
    expect(result).toEqual({ handedOut: [] })
  })

  it('keeps everything open and only the latest ended', () => {
    const item = (n: number, waits: HandedOutItem['waits']): HandedOutItem => ({ kind: 'task', id: String(n), name: 'x', title: 't', state: 's', waits, updatedAt: n })
    const listed = onHand([item(1, 'running'), ...Array.from({ length: 15 }, (_, n) => item(n + 2, 'ended'))])
    expect(listed).toHaveLength(11)
    expect(listed[1]?.id).toBe('16')
  })

  it('is listed among the tools only where given', async () => {
    const { withCore } = fakeCore([], {})
    const listed = async (work?: ReturnType<typeof workToolsOverCore>) => JSON.stringify(await createMcpHandler({ preview: async () => {}, ...(work ? { work } : {}) })(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })))
    expect(await listed(workToolsOverCore(withCore, id))).toContain('antumi_work_list')
    expect(await listed()).not.toContain('antumi_work_list')
  })
})
