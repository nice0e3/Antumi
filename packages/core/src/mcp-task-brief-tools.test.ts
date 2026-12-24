import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createRpcClient, rpcSchemas, type RpcConnection } from '@antumi/protocol'
import { ConversationService } from './conversation-service'
import { taskBriefToolsOverCore } from './mcp-task-brief-tools'
import { createMcpHandler } from './mcp-server'

const Frame = z.object({ id: z.number(), method: z.string(), params: z.unknown() })

describe('task brief MCP tools', () => {
  const conversationId = '00000000-0000-4000-8000-000000000001'

  it('lists, plans, checks and reports the saved brief through the MCP server', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'antumi-task-brief-mcp-'))
    try {
      const service = Object.create(ConversationService.prototype) as ConversationService
      ;(service as unknown as { sessionsRoot: string }).sessionsRoot = root
      await service.writePromptBrief('task-1', 'task', '# 任务\n## P0\n- [ ] 第一步\n- [ ] 第二步')
      const answer = async (method: string, raw: unknown): Promise<unknown> => {
        if (method === 'taskBriefs.get') {
          rpcSchemas['taskBriefs.get'].params.parse(raw)
          return service.briefSnapshot('task-1', 'task')
        }
        if (method === 'taskBriefs.plan') {
          const { items } = rpcSchemas['taskBriefs.plan'].params.parse(raw)
          return service.planTaskBrief('task-1', 'task', items)
        }
        if (method === 'taskBriefs.check') {
          const { item, done, note } = rpcSchemas['taskBriefs.check'].params.parse(raw)
          return service.checkTaskBrief('task-1', 'task', { item, done, note })
        }
        throw new Error(`unexpected method ${method}`)
      }
      const client = createRpcClient((text) => {
        const frame = Frame.parse(JSON.parse(text))
        void answer(frame.method, frame.params).then(
          (result) => client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result })),
          (error: unknown) => client.receive(JSON.stringify({
            jsonrpc: '2.0', id: frame.id, error: { code: -32000, message: error instanceof Error ? error.message : String(error) }
          }))
        )
      })
      const rpc: RpcConnection = { ...client, features: ['task-briefs'], close: () => {}, closed: new Promise(() => {}) }
      const withCore = async <T>(action: (connection: RpcConnection) => Promise<T>) => action(rpc)
      const tools = taskBriefToolsOverCore(withCore, conversationId)
      const handler = createMcpHandler({ preview: async () => {}, taskBrief: tools })
      const listed = JSON.parse(JSON.stringify(await handler(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))))
      const names = listed.result.tools.map((tool: { name: string }) => tool.name) as string[]
      for (const name of ['task_brief_status', 'task_brief_plan', 'task_brief_check']) expect(names.includes(name)).toBe(true)

      let nextId = 2
      const call = async (name: string, args: Record<string, unknown>) => {
        const response = JSON.parse(JSON.stringify(await handler(JSON.stringify({
          jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args }
        }))))
        return response.result as { content: Array<{ text: string }>; isError: boolean }
      }
      const text = (result: { content: Array<{ text: string }> }) => result.content.map((part) => part.text).join('\n')

      const status = await call('task_brief_status', {})
      expect(status.isError).toBe(false)
      expect(text(status)).toContain(path.join(root, 'prompt-briefs', 'task-1', 'task.md'))
      expect(text(status)).toContain('已完成：0/2')

      const planned = await call('task_brief_plan', { items: [
        { title: '第一步', priority: 'P0', verify: '验证第一步' },
        { title: '后续工作', priority: 'P1' }
      ] })
      expect(planned.isError).toBe(false)
      expect(text(planned)).toContain('已更新执行清单（2 项）')
      expect(text(planned)).toContain('- [ ] **P0-1** 第一步（验收：验证第一步）')
      expect(text(planned)).toContain('- [ ] **P1-1** 后续工作')

      const checked = await call('task_brief_check', { item: 'P0-1', note: '测试通过' })
      expect(checked.isError).toBe(false)
      expect(text(checked)).toContain('已保存进度')
      expect(text(checked)).toContain('- [x] **P0-1** 第一步（验收：验证第一步；备注：测试通过）')
      expect(text(checked)).toContain('已完成：1/2（50%）')

      const invalid = await call('task_brief_plan', { items: [] })
      expect(invalid.isError).toBe(true)
      expect(text(invalid)).toContain('参数不对')

      const missing = await call('task_brief_check', {})
      expect(missing.isError).toBe(true)
      expect(text(missing)).toContain('没能完成')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
