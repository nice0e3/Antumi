import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AGENT_CALL_TOOLS, AgentKind, CORE_FEATURES, MANAGEMENT_TOOLS, RoutineAgent, SquadRun, createRpcClient, type RpcConnection } from '@antumi/protocol'
import { agentToolsOverCore, askCallerToolOverCore } from './mcp-agent-tools'
import { bookmarkToolsOverCore } from './mcp-bookmark-tools'
import { managementToolsOverCore } from './mcp-management-tools'
import { memoryToolsOverCore } from './mcp-memory-tools'
import { pullRequestToolsOverCore } from './mcp-pull-request-tools'
import { mcpInputSchema } from './mcp-schema'
import { checkPreviewFile, createMcpHandler } from './mcp-server'
import { sourceToolsOverCore } from './mcp-source-tools'
import { squadToolsOverCore } from './mcp-squad-tools'
import { stepProgressTools } from './mcp-step-progress-tools'
import { taskCallToolsOverCore } from './mcp-task-call-tools'
import { teamToolsOverCore } from './mcp-team-tools'
import { todoToolsOverCore } from './mcp-todo-tools'
import { workToolsOverCore } from './mcp-work-tools'

// Every tool an agent is handed is paid for in its context each turn, and some hosts share one
// budget across all servers, dropping the largest tools once over. These hold the line: the whole
// list with every group served, and each tool on its own.
const MAX_TOOL_LIST_BYTES = 65_000
const MAX_TOOL_BYTES = 2500

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const conversationId = id(1)

// A core with every feature, answering the calls the tools make as they are built.
function fakeCore() {
  const Frame = z.object({ id: z.number(), method: z.string() })
  const answers: Record<string, unknown> = {
    'conversations.get': {
      id: conversationId, title: 'Main', titleLocked: false, agent: 'antigravity',
      workspacePath: '/repo', projectPaths: ['/repo'], managedWorkspace: false, sessionId: null,
      workspaceReadOnly: false, planOnly: false, archivedAt: null,
      chatOptions: { permissionMode: 'ask', model: null, effort: null },
      createdAt: 0, updatedAt: 0
    },
    'squads.roster': null
  }
  const client = createRpcClient((text) => {
    const frame = Frame.parse(JSON.parse(text))
    queueMicrotask(() => client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: answers[frame.method] ?? null })))
  })
  const rpc: RpcConnection = { ...client, features: [...CORE_FEATURES], close: () => {}, closed: new Promise(() => {}) }
  const withCore = async <T>(action: (connection: RpcConnection) => Promise<T>) => action(rpc)
  return { withCore }
}

const squadRun = SquadRun.parse({
  id: id(5), taskId: 'task', leaderConversationId: conversationId, state: 'running',
  permissionMode: 'ask', allowBypass: false, summary: null, works: [], createdAt: 0, updatedAt: 0,
  squad: {
    id: id(7), name: 'Team', leaderId: id(2), archivedAt: null, createdAt: 0, updatedAt: 0,
    members: [
      { id: id(2), name: 'Lead', agent: 'claude', capability: 'readOnly' },
      { id: id(3), name: 'Dev', agent: 'codex', capability: 'develop' }
    ]
  }
})

// The list a conversation's agent is handed with every group there is, as tools/list sends it.
async function fullToolList(previewDirectory: string) {
  const { withCore } = fakeCore()
  const stub = { call: async () => ({ text: '' }) }
  const handle = createMcpHandler({
    preview: checkPreviewFile, previewDirectory,
    browser: stub, bookmarks: bookmarkToolsOverCore(withCore), terminal: stub, history: stub,
    agents: agentToolsOverCore(withCore, conversationId, CORE_FEATURES),
    work: workToolsOverCore(withCore, conversationId),
    tasks: taskCallToolsOverCore(withCore, conversationId, CORE_FEATURES),
    teams: teamToolsOverCore(withCore, conversationId, CORE_FEATURES),
    askCaller: askCallerToolOverCore(withCore, conversationId),
    squad: squadToolsOverCore(withCore, conversationId, squadRun),
    management: await managementToolsOverCore(withCore, conversationId),
    stepProgress: stepProgressTools(),
    todo: todoToolsOverCore(withCore, conversationId),
    memory: memoryToolsOverCore(withCore, conversationId),
    pullRequests: pullRequestToolsOverCore(withCore, conversationId),
    source: sourceToolsOverCore(withCore, conversationId, { tasks: true, audience: 'issue' })
  })
  const listed = await handle(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))
  const Listed = z.object({ tools: z.array(z.object({ name: z.string(), description: z.string() }).loose()) })
  return Listed.parse(listed?.result).tools
}

describe('mcpInputSchema', () => {
  it('strips draft URI, redundant UUID regexes, and JS safe-integer bounds while keeping real constraints', () => {
    const schema = z.object({
      id: z.string().uuid(),
      code: z.string().regex(/^[a-z]+$/),
      every: z.number().int(),
      minute: z.number().int().min(0).max(59),
      nested: z.array(z.object({ refId: z.string().uuid().nullable() }))
    })
    const json = mcpInputSchema(schema)
    expect(json).not.toHaveProperty('$schema')
    expect(json).toMatchObject({
      type: 'object',
      properties: {
        id: { type: 'string' },
        code: { type: 'string', pattern: '^[a-z]+$' },
        every: { type: 'integer' },
        minute: { type: 'integer', minimum: 0, maximum: 59 }
      }
    })
    const text = JSON.stringify(json)
    expect(text).not.toContain('ffffffff-ffff-ffff-ffff-ffffffffffff')
    expect(text).not.toContain('"uuid"')
    expect(text).not.toContain(String(Number.MAX_SAFE_INTEGER))
    expect(text).not.toContain(String(Number.MIN_SAFE_INTEGER))
  })

  it('drops safety bounds and copied-identifier shapes but keeps the rules a caller must follow', () => {
    const json = mcpInputSchema(z.object({
      name: z.string().trim().min(1).max(60),
      text: z.string().min(1).max(20000),
      provider: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/).nullable().default(null),
      image: z.string().regex(/^[0-9a-f]{64}\.(png|jpg|gif|webp)$/),
      time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
      tags: z.array(z.string()).max(100).default([]),
      members: z.array(z.string()).min(2).max(8),
      days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
      note: z.string().default(''),
      draft: z.boolean().default(false),
      // null here clears the field, so the branch stays.
      model: z.string().nullable().optional(),
      effort: z.string().nullable().default(null)
    }).strict())
    expect(json).toEqual({
      type: 'object',
      properties: {
        name: { type: 'string', maxLength: 60 },
        text: { type: 'string' },
        provider: { type: 'string' },
        image: { type: 'string' },
        time: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' },
        tags: { type: 'array', items: { type: 'string' } },
        members: { type: 'array', minItems: 2, maxItems: 8, items: { type: 'string' } },
        days: { type: 'array', maxItems: 7, items: { type: 'integer', minimum: 0, maximum: 6 } },
        note: { type: 'string' },
        draft: { type: 'boolean', default: false },
        model: { type: ['string', 'null'] },
        effort: { type: 'string' }
      },
      required: ['name', 'text', 'image', 'time', 'members', 'days']
    })
  })

  it('names an agent as a plain string pointing at the agent list, and refuses a wrong one with the valid ids', async () => {
    const json = mcpInputSchema(z.object({ agent: AgentKind, target: RoutineAgent.describe('谁来跑') }))
    expect(JSON.stringify(json)).not.toContain('"enum"')
    expect(json).toMatchObject({ properties: { agent: { type: 'string', description: expect.stringContaining(AGENT_CALL_TOOLS.list) }, target: { type: 'string', description: expect.stringMatching(/^谁来跑（.*或 auto）$/) } } })
    const rpc = fakeCore()
    const [create] = (await managementToolsOverCore(rpc.withCore, conversationId)).filter((entry) => entry.spec.name === MANAGEMENT_TOOLS.profileCreate)
    const refused = await create!.run({ name: 'Reviewer', agent: 'claudette' })
    expect(refused.isError).toBe(true)
    for (const kind of ['claude', 'codex', 'kiro']) expect(refused.content[0]?.text).toContain(kind)
  })

  it('keeps every Zod-generated MCP tool compact under full core features', async () => {
    const { withCore } = fakeCore()
    const allTools = [
      ...agentToolsOverCore(withCore, conversationId, CORE_FEATURES),
      ...askCallerToolOverCore(withCore, conversationId),
      ...taskCallToolsOverCore(withCore, conversationId, CORE_FEATURES),
      ...teamToolsOverCore(withCore, conversationId, CORE_FEATURES),
      ...await managementToolsOverCore(withCore, conversationId),
      ...sourceToolsOverCore(withCore, conversationId, { tasks: true, audience: 'issue' }),
      ...sourceToolsOverCore(withCore, conversationId, { tasks: false, audience: 'chat' }),
      ...squadToolsOverCore(withCore, conversationId, squadRun),
      ...pullRequestToolsOverCore(withCore, conversationId),
      ...workToolsOverCore(withCore, conversationId)
    ]
    expect(allTools.length).toBeGreaterThanOrEqual(40)
    for (const entry of allTools) {
      const serialized = JSON.stringify({ name: entry.spec.name, description: entry.spec.description, parameters: entry.spec.inputSchema })
      expect(Buffer.byteLength(serialized), entry.spec.name).toBeLessThan(MAX_TOOL_BYTES)
      expect(serialized, entry.spec.name).not.toContain('"$schema"')
      expect(serialized, entry.spec.name).not.toContain('ffffffff-ffff-ffff-ffff-ffffffffffff')
    }
  })
})

describe('the tools an agent is handed', () => {
  it('fit the budget with every group served, and still carry the limits a caller must follow', async () => {
    const tools = await fullToolList('/home/someone/.antumi/sessions/one.previews')
    expect(tools.length).toBeGreaterThanOrEqual(70)
    expect(Buffer.byteLength(JSON.stringify(tools))).toBeLessThanOrEqual(MAX_TOOL_LIST_BYTES)
    for (const tool of tools) {
      const text = JSON.stringify(tool)
      expect(Buffer.byteLength(text), tool.name).toBeLessThanOrEqual(MAX_TOOL_BYTES)
      expect(text, tool.name).not.toContain('"additionalProperties":false')
      expect(text, tool.name).not.toContain('"format":"uuid"')
      expect(text, tool.name).not.toContain('"claude","codex"')
    }
    const schema = (name: string) => JSON.stringify(tools.find((tool) => tool.name === name))
    expect(schema(MANAGEMENT_TOOLS.routineCreate)).toContain('"pattern":"^([01]\\\\d|2[0-3]):[0-5]\\\\d$"')
    expect(schema(MANAGEMENT_TOOLS.routineCreate)).toContain('"minute":{"type":"integer","minimum":0,"maximum":59}')
    expect(schema(MANAGEMENT_TOOLS.squadCreate)).toContain('"minItems":2,"maxItems":8')
  })

  it('name the conversation\'s preview directory in the tool, and on a call without a file', async () => {
    const tools = await fullToolList('/a/one.previews')
    expect(JSON.stringify(tools.find((tool) => tool.name === 'show_preview'))).toContain('/a/one.previews')
    const handle = createMcpHandler({ preview: checkPreviewFile, previewDirectory: '/a/one.previews' })
    const asked = await handle(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'show_preview', arguments: {} } }))
    expect(asked?.result).toMatchObject({ isError: false, content: [{ text: expect.stringContaining('/a/one.previews') }] })
  })
})
