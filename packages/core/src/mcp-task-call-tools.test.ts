import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createRpcClient, type RpcConnection } from '@antumi/protocol'
import { taskCallToolsOverCore } from './mcp-task-call-tools'

const id = '00000001-0000-4000-8000-000000000000'
const call = { id: '00000002-0000-4000-8000-000000000000', parentId: id, taskId: 't1', ref: 'login', title: '修登录', brief: '修好', profileId: null, name: 'Claude Code', agent: 'claude',
  plan: false, planning: false, permissionMode: 'acceptEdits', allowBypass: false, state: 'review', result: '改好了', createdAt: 0, updatedAt: 0,
  outcomes: [{ path: '/work/app', branch: 'antumi/login', base: 'abc', outcome: { branch: 'antumi/login', head: 'def', commits: 2, changes: 0, error: null } }] }

describe('the task tools', () => {
  it('hands a task out, reads, follows up and cancels through core, reading what the caller needs', async () => {
    const Frame = z.object({ id: z.number(), method: z.string(), params: z.unknown() })
    const sent: { method: string; params: unknown }[] = []
    const client = createRpcClient((text) => {
      const frame = Frame.parse(JSON.parse(text))
      sent.push(frame)
      queueMicrotask(() => client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: frame.method === 'taskCalls.list' ? [call] : call })))
    })
    const rpc: RpcConnection = { ...client, features: ['task-calls'], close: () => {}, closed: new Promise(() => {}) }
    const tools = taskCallToolsOverCore(async (action) => action(rpc), id)
    const run = (name: string, input: Record<string, unknown>) => tools.find((tool) => tool.spec.name === name)!.run(input)
    expect(tools.map((tool) => tool.spec.name)).toEqual(['antumi_task_dispatch', 'antumi_task_status', 'antumi_task_message', 'antumi_task_cancel'])
    const dispatched = await run('antumi_task_dispatch', { title: '修登录', brief: '修好', ref: 'login', agent: 'claude', plan: true })
    expect(sent.at(-1)).toEqual(expect.objectContaining({ method: 'taskCalls.dispatch', params: { id, title: '修登录', brief: '修好', ref: 'login', agent: 'claude', plan: true } }))
    expect(JSON.parse(dispatched.content[0]!.text)).toEqual({ callId: call.id, taskId: 't1', title: '修登录', givenTo: 'Claude Code', state: 'review', plan: false, result: '改好了',
      branches: [{ project: '/work/app', branch: 'antumi/login', commits: 2, uncommitted: 0 }] })
    // The status tool reads as the caller's own: what it sees is not handed back again.
    await run('antumi_task_status', {})
    expect(sent.at(-1)).toMatchObject({ method: 'taskCalls.list', params: { id, read: true } })
    await run('antumi_task_message', { callId: call.id, text: '也改注册页' })
    expect(sent.at(-1)).toMatchObject({ method: 'taskCalls.message', params: { id, callId: call.id, text: '也改注册页' } })
    await run('antumi_task_cancel', { callId: call.id })
    expect(sent.at(-1)).toMatchObject({ method: 'taskCalls.cancel', params: { id, callId: call.id } })
    // Arguments the model got wrong come back to it, and reach nothing.
    const count = sent.length
    expect((await run('antumi_task_dispatch', { title: '', brief: 'x', ref: 'r' })).isError).toBe(true)
    expect(sent).toHaveLength(count)
  })

  it('takes the mode a caller names for the task only on a core that takes it', async () => {
    const sent: { method: string; params: unknown }[] = []
    const client = createRpcClient((text) => {
      const frame = z.object({ id: z.number(), method: z.string(), params: z.unknown() }).parse(JSON.parse(text))
      sent.push(frame)
      queueMicrotask(() => client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: call })))
    })
    const rpc: RpcConnection = { ...client, features: ['task-calls', 'caller-permission-mode'], close: () => {}, closed: new Promise(() => {}) }
    const dispatch = (features: string[]) => taskCallToolsOverCore(async (action) => action(rpc), id, features).find((tool) => tool.spec.name === 'antumi_task_dispatch')!
    const able = dispatch(['task-calls', 'caller-permission-mode'])
    expect(JSON.stringify(able.spec.inputSchema)).toContain('"permissionMode"')
    await able.run({ title: '修登录', brief: '修好', ref: 'login', agent: 'claude', permissionMode: 'ask' })
    expect(sent.at(-1)).toMatchObject({ method: 'taskCalls.dispatch', params: { permissionMode: 'ask' } })
    const older = dispatch(['task-calls'])
    expect(JSON.stringify(older.spec.inputSchema)).not.toContain('"permissionMode"')
    await older.run({ title: '修登录', brief: '修好', ref: 'login-2', agent: 'claude', permissionMode: 'ask' })
    expect(sent.at(-1)!.params).not.toHaveProperty('permissionMode')
  })
})
