import { beforeEach, describe, expect, it } from 'vitest'
import { AgentMemory, MAX_EVERYWHERE_MEMORY_CHARS, MAX_PROJECT_MEMORY_CHARS, RpcRequest, createRpcClient, type RpcConnection } from '@antumi/protocol'
import { callMemories, callMemoriesText, callNotePlace, memoryAfter, memoryGroups, memoryNearlyFull, memoryProjectName, memoryProjectNames, memoryReplaced, memoryScopes, repeatedClick, saveAgentMemory, withAccepted, workedInProject, writingNext } from './agent-memories'
import { changeAgentMemories, loadAgentMemories, useCore, watchAgentMemories } from './core-store'

const PROFILE = '44444444-4444-4444-8444-444444444444'
const memory = (id: string, fields: Partial<AgentMemory> = {}): AgentMemory =>
  AgentMemory.parse({ id, profileId: PROFILE, project: null, text: id, origin: 'agent', status: 'active', source: null, createdAt: 1, updatedAt: 1, ...fields })

function connection() {
  const sent: Array<ReturnType<typeof RpcRequest.parse>> = []
  const client = createRpcClient((frame) => sent.push(RpcRequest.parse(JSON.parse(frame))))
  const rpc: RpcConnection = { ...client, features: ['agent-memory'], close() {}, closed: new Promise(() => {}) }
  return {
    rpc, sent,
    reply: (index: number, result: unknown) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[index]?.id, result })),
    refuse: (index: number, reason: string, message: string) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[index]?.id, error: { code: -32000, message, data: { reason } } }))
  }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => useCore.setState(useCore.getInitialState(), true))

describe('an agent\'s memory, grouped', () => {
  const all = [
    memory('a', { text: 'x'.repeat(40) }),
    memory('b', { project: '/work/shop-web', text: 'y'.repeat(100) }),
    memory('c', { status: 'pending', text: 'z'.repeat(500) }),
    memory('d', { project: '/work/billing-api', status: 'pending' }),
    memory('e', { project: '/work/shop-web', text: 'y'.repeat(30) })
  ]

  it('groups what is in use by where it applies, everywhere first, with core\'s own limits', () => {
    expect(memoryGroups(all).map((group) => [group.project, group.memories.map((each) => each.id), group.used, group.capacity])).toEqual([
      [null, ['a'], 40, MAX_EVERYWHERE_MEMORY_CHARS],
      ['/work/shop-web', ['b', 'e'], 130, MAX_PROJECT_MEMORY_CHARS]
    ])
    expect(memoryGroups([memory('b', { project: '/work/shop-web' })]).map((group) => group.project)).toEqual(['/work/shop-web'])
    expect(memoryGroups([])).toEqual([])
  })

  it('offers a new entry everywhere or a project already remembered, waiting ones included', () => {
    expect(memoryScopes(all)).toEqual([null, '/work/shop-web', '/work/billing-api'])
    expect(memoryScopes([])).toEqual([null])
  })

  it('names a project by its folder and says when a scope is nearly full', () => {
    expect(['/work/shop-web', 'C:\\work\\shop-web\\', 'shop-web'].map(memoryProjectName)).toEqual(['shop-web', 'shop-web', 'shop-web'])
    expect(memoryNearlyFull({ used: 2_699, capacity: 3_000 })).toBe(false)
    expect(memoryNearlyFull({ used: 2_700, capacity: 3_000 })).toBe(true)
  })

  it('tells projects whose folders share a name apart by the folders above, and leaves the rest short', () => {
    const named = (...projects: string[]) => projects.map(memoryProjectNames(projects.map((project) => ({ project }))))
    expect(named('/work/shop-web', '/work/billing-api')).toEqual(['shop-web', 'billing-api'])
    // Waiting entries count too: their project is named on their row.
    expect(named('/work/acme/web', '/clients/globex/web', '/work/api')).toEqual(['acme/web', 'globex/web', 'api'])
    // As far up as it takes, and no further for the one already told apart.
    expect(named('/a/team/web', '/b/team/web', '/c/other/web')).toEqual(['a/team/web', 'b/team/web', 'other/web'])
    expect(named('/web', '/work/web')).toEqual(['web', 'work/web'])
    expect(named('C:\\work\\web', 'D:\\clients\\web')).toEqual(['work\\web', 'clients\\web'])
    const name = memoryProjectNames([{ project: null }, { project: '/work/shop-web' }, { project: '/work/shop-web' }])
    expect([name('/work/shop-web'), name('/never/listed')]).toEqual(['shop-web', 'listed'])
  })

  it('finds the entry a waiting one is to replace, while that entry is still there', () => {
    const kept = memory('kept', { text: '用 npm' })
    const held = memory('held', { status: 'pending', text: '用 pnpm', replaces: 'kept' })
    expect(memoryReplaced([kept, held], held)).toBe(kept)
    // Gone since, written to replace nothing, naming itself, or already in use: none.
    expect(memoryReplaced([held], held)).toBeNull()
    expect(memoryReplaced([kept, held], memory('new', { status: 'pending' }))).toBeNull()
    expect(memoryReplaced([kept], memory('self', { status: 'pending', replaces: 'self' }))).toBeNull()
    expect(memoryReplaced([kept, held], memory('used', { replaces: 'kept' }))).toBeNull()
  })

  it('puts an accepted entry to use in the list without the one it replaced', () => {
    const kept = memory('kept', { text: '用 npm' })
    const other = memory('other')
    const held = memory('held', { status: 'pending', text: '用 pnpm', replaces: 'kept' })
    const accepted = memory('held', { text: '用 pnpm' })
    expect(withAccepted([kept, other, held], held, accepted)).toEqual([other, accepted])
    // One that replaces nothing, or whose entry core's own listing already took away.
    const alone = memory('alone', { status: 'pending' })
    expect(withAccepted([kept, alone], alone, memory('alone'))).toEqual([kept, memory('alone')])
    expect(withAccepted([other, accepted], held, accepted)).toEqual([other, accepted])
  })
})

describe('a delegation\'s part of its agent\'s memory', () => {
  const CALL = '33333333-3333-4333-8333-333333333333'
  const from = (id: string, callId: string | undefined, status: AgentMemory['status'] = 'active') => memory(id, { status, source: { conversationId: 'chat', ...(callId ? { callId } : {}) } })

  it('counts what the call left, in use and still waiting, and nothing of another call or the user', () => {
    const all = [from('a', CALL), from('b', CALL, 'pending'), from('c', 'another-call'), from('d', undefined), memory('e')]
    expect(callMemories(all, CALL)).toEqual({ kept: 1, waiting: 1 })
    expect(callMemories(all, 'another-call')).toEqual({ kept: 1, waiting: 0 })
    expect(callMemories(all, 'no-such-call')).toBeNull()
    expect([{ kept: 2, waiting: 0 }, { kept: 0, waiting: 3 }, { kept: 2, waiting: 1 }].map(callMemoriesText)).toEqual(['记住了 2 条', '3 条记忆待确认', '记住了 2 条，1 条待确认'])
  })

  it('offers the project the calling conversation works in, not one it only reads', () => {
    expect(workedInProject({ projectPaths: ['/work/shop-web', '/work/docs'] })).toBe('/work/shop-web')
    expect(workedInProject({ projectPaths: ['/work/docs', '/work/shop-web'], referencePaths: ['/work/docs'] })).toBe('/work/shop-web')
    expect(workedInProject({ projectPaths: ['/work/docs'], referencePaths: ['/work/docs'] })).toBe('/work/docs')
    expect(workedInProject({ projectPaths: [] })).toBeNull()
    expect(workedInProject(undefined)).toBeNull()
  })

  // The conversation the agent ran the call in, and the one that called it.
  const call = { conversationId: '55555555-5555-4555-8555-555555555555', profile: { id: PROFILE } }
  const caller = { projectPaths: ['/work/shop-web/.worktrees/fix', '/work/docs'] }

  it('offers a note the project and the default core works out for the call\'s conversation', async () => {
    const { rpc, sent, reply } = connection()
    const several = callNotePlace(rpc, call, caller)
    expect(sent.map((each) => [each.method, each.params])).toEqual([['agentMemories.scope', { conversationId: call.conversationId }]])
    // Several projects: core keeps its entries under the first one's main checkout, and writes
    // everywhere unless told. The app's own reading of the caller would have said its worktree.
    reply(0, { profileId: PROFILE, project: '/work/shop-web', defaultScope: 'everywhere', epoch: 0 })
    expect(await several).toEqual({ project: '/work/shop-web', scope: 'everywhere' })
    const one = callNotePlace(rpc, call, caller)
    reply(1, { profileId: PROFILE, project: '/work/shop-web', defaultScope: 'project', epoch: 2 })
    expect(await one).toEqual({ project: '/work/shop-web', scope: 'project' })
    // No project core can file under: everywhere is all there is, whatever the default says.
    const none = callNotePlace(rpc, call, caller)
    reply(2, { profileId: PROFILE, project: null, defaultScope: 'project', epoch: 0 })
    expect(await none).toEqual({ project: null, scope: 'everywhere' })
  })

  it('goes by the calling conversation as before where core does not answer for that agent', async () => {
    const { rpc, reply, refuse } = connection()
    const before = { project: '/work/shop-web/.worktrees/fix', scope: 'project' }
    // An older core, or a conversation since deleted.
    const old = callNotePlace(rpc, call, caller)
    refuse(0, 'method-not-found', 'Method not found')
    expect(await old).toEqual(before)
    // The conversation runs with no memory, or with another agent's.
    const without = callNotePlace(rpc, call, caller)
    reply(1, null)
    expect(await without).toEqual(before)
    const other = callNotePlace(rpc, call, caller)
    reply(2, { profileId: '99999999-9999-4999-8999-999999999999', project: '/work/other', defaultScope: 'everywhere', epoch: 0 })
    expect(await other).toEqual(before)
    expect(await callNotePlace(null, call, caller)).toEqual(before)
    expect(await callNotePlace(null, call, undefined)).toEqual({ project: null, scope: 'everywhere' })
  })
})

describe('an agent\'s memory, in the store', () => {
  it('lists once per connection however many show it, and again on demand', async () => {
    const { rpc, sent, reply } = connection()
    watchAgentMemories(rpc, PROFILE)
    watchAgentMemories(rpc, PROFILE)
    expect(sent.map((each) => [each.method, each.params])).toEqual([['agentMemories.list', { profileId: PROFILE }]])
    reply(0, { memories: [memory('a')], enabled: true })
    await settle()
    expect(useCore.getState().agentMemories[PROFILE]).toMatchObject({ enabled: true, memories: [{ id: 'a' }] })
    watchAgentMemories(rpc, PROFILE)
    expect(sent).toHaveLength(1)
    // Another connection has listed nothing yet.
    const next = connection()
    watchAgentMemories(next.rpc, PROFILE)
    expect(next.sent).toHaveLength(1)
  })

  it('drops the reply to an earlier listing that arrives after a later one', async () => {
    const { rpc, reply } = connection()
    void loadAgentMemories(rpc, PROFILE)
    void loadAgentMemories(rpc, PROFILE)
    reply(1, { memories: [memory('new')], enabled: false })
    reply(0, { memories: [memory('old')], enabled: true })
    await settle()
    expect(useCore.getState().agentMemories[PROFILE]).toMatchObject({ enabled: false, memories: [{ id: 'new' }] })
  })

  it('asks again after a listing failed', async () => {
    const { rpc, sent, refuse } = connection()
    watchAgentMemories(rpc, PROFILE)
    refuse(0, 'profile-not-found', '智能体不存在')
    await settle()
    expect(useCore.getState().agentMemories[PROFILE]).toBeUndefined()
    watchAgentMemories(rpc, PROFILE)
    expect(sent).toHaveLength(2)
  })

  it('says why a listing failed until it is asked for again, and nothing of one that came back', async () => {
    const { rpc, reply, refuse } = connection()
    void loadAgentMemories(rpc, PROFILE)
    refuse(0, 'internal', '数据库被锁住了')
    await settle()
    expect(useCore.getState().agentMemoryProblems).toEqual({ [PROFILE]: '数据库被锁住了' })
    // Asked again, it is being read once more: the reason goes, and comes back only if that fails too.
    void loadAgentMemories(rpc, PROFILE)
    expect(useCore.getState().agentMemoryProblems).toEqual({})
    refuse(1, 'internal', '还是被锁着')
    await settle()
    expect(useCore.getState().agentMemoryProblems).toEqual({ [PROFILE]: '还是被锁着' })
    void loadAgentMemories(rpc, PROFILE)
    reply(2, { memories: [memory('a')], enabled: true })
    await settle()
    expect(useCore.getState().agentMemoryProblems).toEqual({})
    expect(useCore.getState().agentMemories[PROFILE]?.memories).toHaveLength(1)
  })

  it('does not say an earlier listing failed once a later one was asked for', async () => {
    const { rpc, reply, refuse } = connection()
    void loadAgentMemories(rpc, PROFILE)
    void loadAgentMemories(rpc, PROFILE)
    refuse(0, 'internal', '第一次没读到')
    reply(1, { memories: [memory('a')], enabled: true })
    await settle()
    expect(useCore.getState().agentMemoryProblems).toEqual({})
    expect(useCore.getState().agentMemories[PROFILE]?.memories).toHaveLength(1)
  })

  it('changes only a memory that has been listed', () => {
    changeAgentMemories(PROFILE, (list) => ({ ...list, enabled: false }))
    expect(useCore.getState().agentMemories).toEqual({})
    useCore.setState({ agentMemories: { [PROFILE]: { memories: [memory('a')], enabled: true } } })
    changeAgentMemories(PROFILE, (list) => ({ ...list, enabled: false }))
    expect(useCore.getState().agentMemories[PROFILE]).toMatchObject({ enabled: false, memories: [{ id: 'a' }] })
  })
})

describe('the memory page under a slip of the hand', () => {
  const shown = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]

  it('moves on from a deleted entry to the one in its place, else the one before, never to nothing kept', () => {
    expect(memoryAfter(shown, 'a')).toBe('b')
    expect(memoryAfter(shown, 'b')).toBe('c')
    expect(memoryAfter(shown, 'c')).toBe('b')
    expect(memoryAfter([{ id: 'a' }], 'a')).toBeNull()
  })

  it('takes only the first click of a double click, and every press of a key', () => {
    // A key's click counts none; a pointer's counts up while it stays where it was.
    expect([0, 1, 2, 3].map((detail) => repeatedClick({ detail }))).toEqual([false, false, true, true])
  })

  it('keeps an entry being written open while it holds words not yet kept', () => {
    expect(writingNext('a', true, 'b')).toEqual({ writing: 'a', held: true })
    expect(writingNext('a', true, 'new')).toEqual({ writing: 'a', held: true })
    expect(writingNext('new', true, 'a')).toEqual({ writing: 'new', held: true })
    // Nothing typed, nothing open, or the same one asked for again: it opens what was asked.
    expect(writingNext('a', false, 'b')).toEqual({ writing: 'b', held: false })
    expect(writingNext(null, false, 'new')).toEqual({ writing: 'new', held: false })
    expect(writingNext('a', true, 'a')).toEqual({ writing: 'a', held: false })
  })
})

describe('saving the user\'s own entry', () => {
  beforeEach(() => useCore.setState({ agentMemories: { [PROFILE]: { memories: [memory('a')], enabled: true } } }))

  it('shows a new entry, or the rewritten one, as soon as core has kept it', async () => {
    const { rpc, sent, reply } = connection()
    const adding = saveAgentMemory(rpc, { profileId: PROFILE, text: '新的', project: '/work/shop-web' })
    expect(sent[0]).toMatchObject({ method: 'agentMemories.save', params: { profileId: PROFILE, text: '新的', project: '/work/shop-web' } })
    reply(0, memory('b', { text: '新的', origin: 'user', project: '/work/shop-web' }))
    expect(await adding).toEqual({ problem: null })
    const editing = saveAgentMemory(rpc, { profileId: PROFILE, id: 'a', text: '改过', project: null })
    reply(1, memory('a', { text: '改过', origin: 'user' }))
    expect(await editing).toEqual({ problem: null })
    expect(useCore.getState().agentMemories[PROFILE]?.memories.map((each) => [each.id, each.text])).toEqual([['a', '改过'], ['b', '新的']])
  })

  it.each([
    ['memory-full', '满了'], ['memory-too-long', '400'], ['memory-secret', '密钥'], ['memory-off', '关闭'], ['memory-pending-full', '20'], ['memory-not-found', '不在了']
  ])('says in the user\'s words why core refused with %s', async (reason, said) => {
    const { rpc, refuse } = connection()
    const saving = saveAgentMemory(rpc, { profileId: PROFILE, text: 'x', project: null })
    refuse(0, reason, '写给 Agent 的原因：先把相近的几条合并成一条')
    const { problem } = await saving
    expect(problem).toContain(said)
    expect(problem).not.toContain('Agent')
    expect(useCore.getState().agentMemories[PROFILE]?.memories).toHaveLength(1)
    // Said by the form, not as a toast over the page.
    expect(useCore.getState().error).toBeNull()
  })

  it('says so without a connection', async () => {
    expect((await saveAgentMemory(null, { profileId: PROFILE, text: 'x', project: null })).problem).toBe('尚未连接到 Antumi core')
  })
})
