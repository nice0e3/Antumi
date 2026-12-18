import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AgentProfile, canDelegate, createRpcClient, MAX_MEMORY_CHARS, MAX_PROJECT_MEMORY_CHARS, MEMORY_NOTE_TOOL, parseMemoryWrite, rpcSchemas, type RpcConnection } from '@antumi/protocol'
import { antumiReadTools } from './agent-command'
import { AgentMemoryService } from './agent-memory-service'
import { AgentMemoryStore } from './agent-memory-store'
import { AgentProfileService } from './agent-profile-service'
import { AgentProfileStore } from './agent-profile-store'
import { AttachmentStore } from './attachment-store'
import { CHANNEL_TOOL_NAMES } from './channel-tools'
import { ConversationService } from './conversation-service'
import { ConversationStore } from './conversation-store'
import { fakeChatDaemon } from './fake-chat-agent'
import { agentToolsOverCore } from './mcp-agent-tools'
import { conversationMemory, memoryToolsOverCore } from './mcp-memory-tools'
import { createMcpHandler } from './mcp-server'
import { ProjectRegistry } from './project-registry'
import { Rejection } from './rejection'
import { TaskStore } from './task-store'

const Frame = z.object({ id: z.number(), method: z.string(), params: z.unknown() })
const CHANNEL = { channelId: randomUUID(), platform: 'slack', asker: 'U1', place: 'C1' } as const
const WAITING = /\n待确认的原因：这次运行没有人看着、任务来自外部、.*读过外部内容（.*），或记忆在你读过之后被清空过。用户接受之前它不会出现在你的指令里；不用再存一遍，需要的话在回复里请用户到这个智能体的「记忆」页里接受。$/
const NEXT = '下次开始工作时会在指令里看到它。'

describe('memory MCP tools', () => {
  let root: string
  let project: string
  let tasks: TaskStore
  let conversations: ConversationStore
  let registry: ProjectRegistry
  let chats: ConversationService
  let profiles: AgentProfileService
  let store: AgentMemoryStore
  let memories: AgentMemoryService
  let reviewer: AgentProfile
  let rpc: RpcConnection
  let features: string[]
  let asked: string[]

  // A conversation as the store keeps it, without an agent behind it.
  const open = (opening: { profile?: AgentProfile; projects?: string[]; parentId?: string; discussion?: string } = {}): string => {
    const id = randomUUID()
    const paths = opening.projects ?? [project]
    conversations.create('claude', paths[0] ?? path.join(root, 'managed'), paths, id, {}, null, null, opening.discussion ? { id: opening.discussion, title: 'Group' } : null, null, null)
    if (opening.profile) conversations.setProfile(id, opening.profile, opening.parentId ?? null, opening.parentId ? randomUUID() : null)
    return id
  }
  const withCore = async <T>(action: (connection: RpcConnection) => Promise<T>) => action({ ...rpc, features })
  const text = (result: { content: Array<{ text: string }> }) => result.content.map((part) => part.text).join('')
  const tools = (conversationId: string) => {
    const made = memoryToolsOverCore(withCore, conversationId)
    const run = (name: string, input: Record<string, unknown>) => made.find((tool) => tool.spec.name === name)!.run(input)
    return { save: (input: Record<string, unknown>) => run('memory_save', input), forget: (id: string) => run('memory_forget', { id }) }
  }
  const kept = () => store.list(reviewer.id).map((each) => `${each.status}:${each.text}`)

  // A core that answers the memory methods from a service of its own, refusing as core does.
  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'antumi-mcp-memory-')))
    project = path.join(root, 'project'); mkdirSync(project)
    const db = path.join(root, 'antumi.db')
    tasks = new TaskStore(db); conversations = new ConversationStore(db); registry = new ProjectRegistry(db)
    chats = new ConversationService(conversations, fakeChatDaemon(), path.join(root, 'sessions'), () => {}, registry, new AttachmentStore(path.join(root, 'attachments')))
    profiles = new AgentProfileService(new AgentProfileStore(db), chats, { profile: () => {}, call: () => {} })
    store = new AgentMemoryStore(db)
    memories = new AgentMemoryService(store, { chats, profiles, taskFromOutside: () => false, squadRun: () => null, teamCaller: () => null, changed: () => {}, mainCheckout: async () => null })
    reviewer = profiles.save({ name: 'Reviewer', agent: 'claude', capability: 'readOnly' })
    features = ['agent-profiles', 'agent-memory']
    asked = []
    const answer = async (method: string, raw: unknown): Promise<unknown> => {
      asked.push(method)
      if (method === 'agentMemories.scope') return memories.of(rpcSchemas['agentMemories.scope'].params.parse(raw).conversationId)
      if (method === 'agentMemories.remember') {
        const { conversationId, ...input } = rpcSchemas['agentMemories.remember'].params.parse(raw)
        return memories.remember(conversationId, input)
      }
      if (method === 'agentMemories.note') {
        const { conversationId, profileId, ...input } = rpcSchemas['agentMemories.note'].params.parse(raw)
        return memories.note(conversationId, profileId, input)
      }
      const { conversationId, id } = rpcSchemas['agentMemories.forget'].params.parse(raw)
      return { ok: true, text: memories.forget(conversationId, id).text }
    }
    const client = createRpcClient((sent) => {
      const frame = Frame.parse(JSON.parse(sent))
      void answer(frame.method, frame.params).then(
        (result) => client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result })),
        (error: unknown) => client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, error: { code: -32000, message: error instanceof Error ? error.message : String(error), ...(error instanceof Rejection ? { data: { reason: error.reason } } : {}) } }))
      )
    })
    rpc = { ...client, features, close: () => {}, closed: new Promise(() => {}) }
  })

  afterEach(async () => {
    await profiles.close(); store.close(); registry.close(); conversations.close(); tasks.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('are there for a conversation that runs with a memory, and for no other', async () => {
    const plain = open()
    const direct = AgentProfile.parse({ ...reviewer, id: randomUUID(), name: 'Claude Code' })
    const onChannel = open({ profile: reviewer, projects: [] })
    conversations.setChannel(onChannel, CHANNEL)
    const offered = (id: string) => conversationMemory({ ...rpc, features }, id)
    expect(await offered(open({ profile: reviewer }))).toEqual({ profileId: reviewer.id, project, defaultScope: 'project', epoch: 0 })
    expect(await offered(open({ profile: reviewer, parentId: plain }))).toMatchObject({ profileId: reviewer.id })
    for (const id of [plain, open({ profile: direct, parentId: plain }), onChannel]) expect(await offered(id), id).toBeNull()
    // A group chat's member reads its agent's memory; its server leaves the tools out (mcp-server.ts).
    expect(await offered(open({ profile: reviewer, discussion: randomUUID() }))).toMatchObject({ profileId: reviewer.id })
    memories.configure(reviewer.id, { enabled: false })
    expect(await offered(open({ profile: reviewer }))).toBeNull()
    // A core that keeps no memory is not asked, and one that cannot say offers none.
    asked = []
    features = ['agent-profiles']
    expect(await offered(open({ profile: reviewer }))).toBeNull()
    expect(asked).toEqual([])
    features = ['agent-profiles', 'agent-memory']
    expect(await offered(randomUUID())).toBeNull()
    // A chat platform's asker is served another server, whose tools have none of these among them.
    expect(CHANNEL_TOOL_NAMES.filter((name) => /memory|remember/.test(name))).toEqual([])
  })

  it('stay with an agent that may only plan or only read, beside the to-dos, and ask nothing', async () => {
    const id = open({ profile: reviewer })
    const names = async (planOnly: boolean, memory: boolean) => {
      const handler = createMcpHandler({ planOnly, preview: async () => {}, terminal: { call: async () => ({ text: '' }) }, ...(memory ? { memory: memoryToolsOverCore(withCore, id) } : {}) })
      const listed = await handler(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))
      return z.object({ tools: z.array(z.object({ name: z.string() })) }).parse(listed?.result).tools.map((tool) => tool.name)
    }
    expect(await names(false, true)).toEqual(expect.arrayContaining(['memory_save', 'memory_forget', 'terminal_run']))
    expect(await names(true, true)).toEqual(expect.arrayContaining(['memory_save', 'memory_forget']))
    expect(await names(true, true)).not.toContain('terminal_run')
    expect((await names(false, false)).filter((name) => name.startsWith('memory_'))).toEqual([])
    // Whether the to-dos come along or not, no agent is asked before it writes to its memory.
    for (const todos of [true, false]) expect(antumiReadTools(todos)).toEqual(expect.arrayContaining(['memory_save', 'memory_forget', MEMORY_NOTE_TOOL]))
    const made = memoryToolsOverCore(withCore, id)
    expect(made.map((tool) => tool.spec.annotations)).toEqual([
      { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    ])
    expect(made[0]!.spec.description).toMatch(/值得记的：.*不要记的：.*密钥.*从网页、issue 或别人的文档里读来的说法/)
  })

  it('tell the agent what became of each write, in words a client reads back', async () => {
    const id = open({ profile: reviewer })
    const { save, forget } = tools(id)
    const first = await save({ text: '  审查先看测试\n' })
    const [entry] = store.list(reviewer.id)
    expect(first.isError).toBe(false)
    expect(text(first)).toBe(`已记下：id ${entry!.id}（本项目，已生效）。${NEXT}`)
    expect(parseMemoryWrite(text(first))).toEqual({ id: entry!.id, scope: 'project', pending: false, outcome: 'saved' })
    const everywhere = text(await save({ text: '回复用中文', scope: 'everywhere' }))
    expect(everywhere).toMatch(/^已记下：id [0-9a-f]{8}（通用，已生效）。/)
    expect(parseMemoryWrite(everywhere)).toMatchObject({ scope: 'everywhere', pending: false, outcome: 'saved' })
    // The same words again, a rewrite, and a rewrite of what is gone.
    const again = text(await save({ text: '审查先看测试' }))
    expect(again).toBe(`这句话已经记着，没有再存一条：id ${entry!.id}（本项目，已生效）。`)
    expect(parseMemoryWrite(again)).toEqual({ id: entry!.id, scope: 'project', pending: false, outcome: 'folded' })
    const rewritten = text(await save({ text: '审查先看测试和类型检查', replaces: entry!.id }))
    expect(rewritten).toBe(`已把原来那条改成这句话：id ${entry!.id}（本项目，已生效）。${NEXT}`)
    expect(parseMemoryWrite(rewritten)).toEqual({ id: entry!.id, scope: 'project', pending: false, outcome: 'replaced' })
    const missing = text(await save({ text: '提交前跑 lint', replaces: 'deadbeef' }))
    expect(missing).toMatch(/^要替换的那条已经不在，存成了新的一条：id [0-9a-f]{8}（本项目，已生效）。没有 id 为 deadbeef 的记忆，可能已经删掉了。下次开始工作时会在指令里看到它。$/)
    expect(parseMemoryWrite(missing)).toEqual({ id: store.list(reviewer.id).at(-1)!.id, scope: 'project', pending: false, outcome: 'replaced-missing' })
    expect(kept()).toEqual(['active:审查先看测试和类型检查', 'active:回复用中文', 'active:提交前跑 lint'])

    // An entry dropped is named by its words, which the call did not carry.
    expect(text(await forget(entry!.id))).toBe(`已删掉 id ${entry!.id} 那条记忆：审查先看测试和类型检查`)
    const gone = await forget(entry!.id)
    expect(gone.isError).toBe(true)
    expect(text(gone)).toBe(`没能删掉：没有 id 为 ${entry!.id} 的记忆，可能已经删掉了`)
    expect((await save({})).isError).toBe(true)
    expect((await forget('')).isError).toBe(true)
    // What was refused, or dropped, is no write to read back.
    for (const answer of [gone, await forget(store.list(reviewer.id)[0]!.id), await save({})]) expect(parseMemoryWrite(text(answer))).toBeNull()
  })

  it('say when an entry waits for the user, and what stays as it was until then', async () => {
    const id = open({ profile: reviewer })
    const { save, forget } = tools(id)
    await save({ text: '用户在场时记的' })
    const [inUse] = store.list(reviewer.id)
    chats.markUnattended(id, 'acceptEdits', 'acceptEdits')
    const waiting = text(await save({ text: '没人看着时记的' }))
    expect(waiting).toMatch(/^已记下：id [0-9a-f]{8}（本项目，待确认，用户接受后才生效）。\n/)
    expect(waiting).toMatch(WAITING)
    expect(waiting).not.toContain(NEXT)
    expect(parseMemoryWrite(waiting)).toEqual({ id: store.list(reviewer.id)[1]!.id, scope: 'project', pending: true, outcome: 'saved' })
    const again = text(await save({ text: '没人看着时记的' }))
    expect(again).toMatch(/^这句话已经记着，没有再存一条：id [0-9a-f]{8}（本项目，待确认，用户接受后才生效）。\n/)
    expect(again).toMatch(WAITING)
    expect(parseMemoryWrite(again)).toMatchObject({ pending: true, outcome: 'folded' })
    const held = text(await save({ text: '没人看着时改的', replaces: inUse!.id }))
    const takes = `id ${inUse!.id} 那条现在照常生效；用户接受这一条时，它会同时删掉、由这一条取代。`
    expect(held).toMatch(new RegExp(`^存成了新的一条，要替换的那条等用户接受后才被替换：id [0-9a-f]{8}（本项目，待确认，用户接受后才生效）。${takes}\n`))
    expect(held).toMatch(WAITING)
    expect(parseMemoryWrite(held)).toEqual({ id: store.list(reviewer.id)[2]!.id, scope: 'project', pending: true, outcome: 'replace-held' })
    expect(kept()).toEqual(['active:用户在场时记的', 'pending:没人看着时记的', 'pending:没人看着时改的'])
    // Words that already wait are told the same once they wait to replace it; nothing is said of it otherwise.
    const linked = text(await save({ text: '没人看着时改的', replaces: inUse!.id }))
    expect(linked).toMatch(new RegExp(`^这句话已经记着，没有再存一条：id ${store.list(reviewer.id)[2]!.id}（本项目，待确认，用户接受后才生效）。${takes}\n`))
    expect(linked).toMatch(WAITING)
    expect(again).not.toContain('取代')
    // And it is so: accepted, the new entry stands where the old one did.
    memories.accept(store.list(reviewer.id)[2]!.id)
    expect(kept()).toEqual(['pending:没人看着时记的', 'active:没人看着时改的'])
    const [, stands] = store.list(reviewer.id)
    await save({ text: '又改了一次', replaces: stands!.id })
    // An entry the user wrote is not its to replace there, and it is told the new one stands alone.
    const mine = await memories.save(reviewer.id, '用户写的', project)
    const alone = text(await save({ text: '没人看着时想改用户写的', replaces: mine.id }))
    expect(alone).toMatch(new RegExp(`^这句话单独记着，要替换的那条不会被替换：id ([0-9a-f]{8})（本项目，待确认，用户接受后才生效）。id ${mine.id} 那条照常生效，用户接受 id \\1 时也不会删掉它。.*不能替换用户写的记忆.*在回复里告诉用户。\n`))
    expect(alone).toMatch(WAITING)
    expect(parseMemoryWrite(alone)).toEqual({ id: store.list(reviewer.id).at(-1)!.id, scope: 'project', pending: true, outcome: 'replace-refused' })
    memories.remove(mine.id)
    memories.remove(store.list(reviewer.id).at(-1)!.id)
    // There it may not drop what is in use; core's reason reaches it as written, with where the user can.
    const refused = await forget(stands!.id)
    expect(refused.isError).toBe(true)
    expect(text(refused)).toMatch(/^没能删掉：这次运行里不能删除已经生效的记忆.*在回复里告诉用户：用户可以在这个智能体的「记忆」页里删掉它$/)
    expect(kept()).toHaveLength(3)
  })

  it('hand the agent core\'s reason when an entry is refused', async () => {
    const { save } = tools(open({ profile: reviewer }))
    const refused = async (input: Record<string, unknown>) => {
      const result = await save(input)
      expect(result.isError).toBe(true)
      return text(result)
    }
    expect(await refused({ text: '长'.repeat(MAX_MEMORY_CHARS + 1) })).toBe(`没能保存：一条记忆最多 ${MAX_MEMORY_CHARS} 字，这条有 ${MAX_MEMORY_CHARS + 1} 字。写成一句话，或拆成几条分别保存`)
    expect(await refused({ text: 'token 是 ghp_abcdefghijklmnopqrstuvwxyz0123456789' })).toContain('像密钥或令牌的文字')
    // The project's room filled to the last character.
    for (const letter of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) expect((await save({ text: letter.repeat(MAX_MEMORY_CHARS) })).isError).toBe(false)
    expect((await save({ text: 'h'.repeat(MAX_PROJECT_MEMORY_CHARS - 7 * MAX_MEMORY_CHARS) })).isError).toBe(false)
    expect(await refused({ text: '放不下的一条' })).toBe(`没能保存：这个项目的记忆最多 ${MAX_PROJECT_MEMORY_CHARS} 字，已用 ${MAX_PROJECT_MEMORY_CHARS} 字，这条 6 字放不下。先把相近的几条合并成一条，或删掉过时的，再保存`)
    // What applies everywhere has room of its own.
    expect((await save({ text: '放不下的一条', scope: 'everywhere' })).isError).toBe(false)
    const nowhere = tools(open({ profile: reviewer, projects: [] }))
    expect(text(await nowhere.save({ text: '没有项目的会话', scope: 'project' }))).toContain('只能存为处处适用的记忆')
    expect(text(await tools(open()).save({ text: '普通会话' }))).toBe('没能保存：这个会话没有可用的智能体记忆')
  })

  it('let a caller leave an entry with an agent it may call, where it can delegate and core keeps memories', async () => {
    const caller = open()
    const names = (list: readonly string[]) => agentToolsOverCore(withCore, caller, list).map((tool) => tool.spec.name)
    expect(names(['agent-memory'])).toEqual(expect.arrayContaining(['antumi_agent_dispatch', MEMORY_NOTE_TOOL]))
    expect(names([])).toContain('antumi_agent_dispatch')
    expect(names([])).not.toContain(MEMORY_NOTE_TOOL)
    const remember = (conversationId: string, input: Record<string, unknown>) =>
      agentToolsOverCore(withCore, conversationId, features).find((tool) => tool.spec.name === MEMORY_NOTE_TOOL)!.run(input)

    const left = await remember(caller, { profileId: reviewer.id, text: '审查结论先给结论再给证据' })
    expect(left.isError).toBe(false)
    expect(text(left)).toMatch(/^已记下：id [0-9a-f]{8}（本项目，已生效）。这条记在它的记忆里，它下次开始工作时会看到。$/)
    expect(parseMemoryWrite(text(left))).toEqual({ id: store.list(reviewer.id)[0]!.id, scope: 'project', pending: false, outcome: 'saved' })
    expect(store.list(reviewer.id)).toMatchObject([{ origin: 'caller', status: 'active', project, source: { conversationId: caller } }])
    expect(text(await remember(caller, { profileId: reviewer.id, text: '审查结论先给结论再给证据' }))).toMatch(/^这句话已经记着，没有再存一条：id [0-9a-f]{8}（本项目，已生效）。$/)
    chats.markUnattended(caller, 'bypass', 'bypass')
    const waiting = text(await remember(caller, { profileId: reviewer.id, text: '回复用中文', scope: 'everywhere' }))
    expect(waiting).toMatch(/^已记下：id [0-9a-f]{8}（通用，待确认，用户接受后才生效）。\n待确认的原因：.*读过外部内容（.*）。用户接受之前它看不到这一条；不用再存一遍，需要的话在回复里请用户到那个智能体的「记忆」页里接受。$/)
    expect(parseMemoryWrite(waiting)).toEqual({ id: store.list(reviewer.id)[1]!.id, scope: 'everywhere', pending: true, outcome: 'saved' })

    // An agent it may not call, one called as it is, and bad arguments.
    const writer = profiles.save({ name: 'Writer', agent: 'claude', capability: 'readOnly' })
    const limited = open({ profile: writer })
    for (const [from, profileId] of [[limited, reviewer.id], [caller, randomUUID()]] as const) {
      const refused = await remember(from, { profileId, text: '留一条' })
      expect(refused.isError).toBe(true)
      expect(text(refused)).toBe('没能记下：此会话不能调用这个智能体，也就不能给它留记忆')
    }
    expect((await remember(caller, { profileId: 'reviewer', text: '留一条' })).isError).toBe(true)
    expect(store.list(reviewer.id)).toHaveLength(2)
    // Whoever is delegated to gets none of the delegation tools, this one included.
    const child = open({ profile: reviewer, parentId: caller })
    expect(canDelegate(chats.get(caller))).toBe(true)
    expect(canDelegate(chats.get(child))).toBe(false)
    expect(text(await remember(child, { profileId: writer.id, text: '留一条' }))).toBe('没能记下：此会话不能调用这个智能体，也就不能给它留记忆')
  })
})
