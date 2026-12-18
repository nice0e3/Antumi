import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { AgentMemory, AgentProfile, RpcRequest, createRpcClient, describeMemoryWrite, type ChatItem, type MemoryWriteOutcome, type RpcConnection } from '@antumi/protocol'
import { ChatToolCard, ChatToolRun } from './ChatToolCard'
import { ChatFindExpansion } from '../chat-disclosure'
import { StopBackground } from '../background-work'
import { ChatMemoryOwner, acceptAgentMemory } from '../agent-memories'
import { useCore } from '../core-store'

const opened = vi.hoisted(() => {
  vi.stubGlobal('window', { antumi: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
  return new Set<string>()
})
vi.mock('zustand', async (original) => {
  const zustand = await original<typeof import('zustand')>()
  // A store read outside a browser, in either way of making one, with a selector or whole.
  const make = <T>(initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((selector?: (state: T) => unknown) => (selector ? selector(store.getState()) : store.getState()), store)
  }
  return { ...zustand, create: <T>(initializer?: StateCreator<T>) => (initializer ? make(initializer) : make) }
})
vi.mock('../appearance', () => ({ isDarkTheme: () => false, onThemeChange: () => () => {} }))
vi.mock('../chat-disclosure', async (original) => ({ ...await original<typeof import('../chat-disclosure')>(), useDisclosure: (key: string) => [opened.has(key), () => {}] }))
// A saved agent of the user's, by the name they gave it.
const agent = (id: string, name: string) => AgentProfile.parse({ id, name, agent: 'claude', archivedAt: null, createdAt: 1, updatedAt: 1 })
beforeEach(() => { opened.clear(); useCore.setState(useCore.getInitialState(), true) })

type ToolItem = Extract<ChatItem, { kind: 'tool' }>
const tool = (id: string, changes: Partial<ToolItem> = {}): ToolItem => ({
  id, kind: 'tool', stageId: 'stage', revision: 1, at: 0, name: 'commandExecution', title: 'rg missing .',
  input: null, output: null, status: 'failed', diffs: [], execution: { status: 'completed', exitCode: 1 }, ...changes
})
const run = (tools: ToolItem[]) => renderToStaticMarkup(createElement(ChatToolRun, { tools }))

describe('Antumi MCP cards', () => {
  it('shows readable action and resolved object in both card paths, preserving raw details', () => {
    const item = tool('mcp', { name: 'mcp__antumi__antumi_agent_profile_update', title: 'profile-id',
      status: 'done', execution: undefined, input: '{"id":"profile-id","description":"New role"}', output: '{"id":"profile-id","name":"Reviewer"}' })
    opened.add('call:stage/mcp')
    opened.add('card:stage/mcp')
    for (const html of [run([item]), renderToStaticMarkup(createElement(ChatToolCard, { item }))]) {
      expect(html).toContain('修改智能体')
      expect(html).toContain('title="Reviewer"')
      expect(html).toContain('data-kind="agent"')
      expect(html).toContain('New role')
      expect(html).toContain('profile-id')
      expect(html).not.toContain('antumi · antumi_agent_profile_update')
    }
  })

  it('preserves failed status and does not present an error output as a result count', () => {
    const html = renderToStaticMarkup(createElement(ChatToolCard, { item: tool('bad-mcp', {
      name: 'antumi.antumi_skill_list', status: 'failed', execution: undefined, output: 'Connection failed'
    }) }))
    expect(html).toContain('查看技能')
    expect(html).toContain('data-status="failed"')
    expect(html).not.toContain('0 项')
  })

  it('uses the parsed object beside a running grouped summary too', () => {
    const html = run([
      tool('first', { name: 'antumi.antumi_skill_list', status: 'done', execution: undefined }),
      tool('search', { name: 'antumi.antumi_skill_search', status: 'running', at: Date.now(), execution: undefined,
        title: 'raw driver title', input: '{"query":"design"}' })
    ])
    expect(html).toContain('搜索技能 1 次')
    expect(html).toContain('title="design"')
    expect(html).not.toContain('raw driver title')
  })
})

const OWNER = '11111111-1111-4111-8111-111111111111'
const REVIEWER = '44444444-4444-4444-8444-444444444444'

describe('memory calls', () => {
  const memory = (id: string, name: string, input: unknown, status: ToolItem['status'] = 'done') =>
    tool(id, { name, title: 'driver title', input: JSON.stringify(input), status, execution: undefined })

  it('reads what an agent kept or dropped in words, with the entry itself in view', () => {
    const kept = run([memory('kept', 'mcp__antumi__memory_save', { text: '提交信息用英文', scope: 'everywhere' })])
    expect(kept).toContain('记住了')
    expect(kept).toContain('title="提交信息用英文"')
    expect(kept).toContain('data-kind="memory"')
    // Prose, not a command: not set in the code face.
    expect(kept).not.toContain('chat-tool-title mono')
    expect(kept).not.toContain('driver title')
    const dropped = run([memory('dropped', 'antumi.memory_forget', { id: 'k3f9' })])
    expect(dropped).toContain('忘掉了')
    expect(dropped).toContain('title="k3f9"')
  })

  it('does not say an entry was kept while the call runs or after core refused it', () => {
    const refused = run([memory('full', 'antumi.memory_save', { text: '放不下的一条' }, 'failed')])
    expect(refused).toContain('没记住')
    expect(refused).toContain('data-status="failed"')
    expect(refused).not.toContain('记住了')
    expect(run([memory('going', 'antumi.memory_save', { text: '正在存' }, 'running')])).toContain('存入记忆')
  })

  it('names the agent a caller left an entry with, while that agent is still one of the user\'s', () => {
    const note = memory('note', 'mcp__antumi__antumi_agent_remember', { profileId: REVIEWER, text: '审阅时先看测试' })
    expect(run([note])).toContain('给智能体留了一条记忆')
    useCore.setState({ agentProfiles: { [REVIEWER]: agent(REVIEWER, '审查员') } })
    const named = run([note])
    expect(named).toContain('给 审查员 留了一条记忆')
    expect(named).toContain('title="审阅时先看测试"')
    expect(run([{ ...note, status: 'failed' }])).toContain('没留下记忆')
  })
})

describe('a memory write core held for the user', () => {
  const entry = (id: string, fields: Partial<AgentMemory> = {}): AgentMemory =>
    AgentMemory.parse({ id, profileId: OWNER, project: null, text: `条目 ${id}`, origin: 'agent', status: 'active', source: null, createdAt: 1, updatedAt: 1, ...fields })
  // The call as core answered it: the sentence its tool opens with, then what it goes on to say.
  const write = (id: string, outcome: MemoryWriteOutcome, status: AgentMemory['status'], changes: Partial<ToolItem> = {}) => tool(`call-${id}`, {
    name: 'mcp__antumi__memory_save', title: 'driver title', input: JSON.stringify({ text: `条目 ${id}` }), status: 'done', execution: undefined,
    output: `${describeMemoryWrite({ outcome, memory: entry(id, { status }) })}\n这条会话读过外部内容，所以要等用户接受。`, ...changes
  })
  const connect = (features = ['agent-memory']) => {
    const sent: Array<ReturnType<typeof RpcRequest.parse>> = []
    const client = createRpcClient((frame) => sent.push(RpcRequest.parse(JSON.parse(frame))))
    const rpc: RpcConnection = { ...client, features, close() {}, closed: new Promise(() => {}) }
    useCore.setState({ rpc, agentProfiles: { [OWNER]: agent(OWNER, '代码审查'), [REVIEWER]: agent(REVIEWER, '审查员') } })
    return {
      rpc, sent,
      reply: (index: number, result: unknown) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[index]?.id, result })),
      refuse: (index: number, reason: string, message: string) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[index]?.id, error: { code: -32000, message, data: { reason } } }))
    }
  }
  const remember = (memories: AgentMemory[], profileId = OWNER) => useCore.setState((s) => ({ agentMemories: { ...s.agentMemories, [profileId]: { memories, enabled: true } } }))
  // As the conversation of the agent whose memory it is shows it.
  const shown = (tools: ToolItem[], owner: string | null = OWNER) => renderToStaticMarkup(createElement(ChatMemoryOwner.Provider, { value: owner }, createElement(ChatToolRun, { tools })))
  const listed = () => useCore.getState().agentMemories[OWNER]?.memories.map((each) => [each.id, each.status])

  it('says it waits and offers to accept it there, or to open the agent\'s memory', () => {
    connect()
    remember([entry('held', { status: 'pending' })])
    const html = shown([write('held', 'saved', 'pending')])
    expect(html).toContain('记下了，待你确认')
    expect(html).not.toContain('记住了')
    expect(html).toContain('title="条目 held"')
    expect(html).toMatch(/<button[^>]*data-memory-accept="held"[^>]*>接受<\/button>/)
    expect(html).toContain('查看记忆')
    // Beside the row, never inside its button.
    expect(html.indexOf('data-memory-accept')).toBeGreaterThan(html.indexOf('</button>'))
    expect(html).not.toContain('接受后替换')
  })

  it('shows what accepting replaces before the click, and only beside 接受', () => {
    connect()
    const kept = entry('kept', { text: '依赖用 npm 安装' })
    remember([kept, entry('held', { status: 'pending', replaces: 'kept' })])
    const waiting = shown([write('held', 'replace-held', 'pending')])
    expect(waiting).toContain('<p class="chat-memory-replaces" title="依赖用 npm 安装">接受后替换：依赖用 npm 安装</p>')
    expect(waiting).toContain('data-memory-accept="held"')
    // The entry it named is gone, or it was written to replace none: nothing is replaced.
    remember([entry('held', { status: 'pending', replaces: 'kept' })])
    expect(shown([write('held', 'replace-held', 'pending')])).not.toContain('接受后替换')
    // In use since, or deleted: no 接受, so no word of replacing either.
    remember([kept, entry('held', { replaces: 'kept' })])
    const accepted = shown([write('held', 'replace-held', 'pending')])
    expect(accepted).not.toContain('接受后替换')
    expect(accepted).not.toContain('data-memory-accept')
    // Until core has listed the memory there is no telling what it replaces, so no 接受 yet.
    useCore.setState({ agentMemories: {} })
    const unlisted = shown([write('held', 'replace-held', 'pending')])
    expect(unlisted).toContain('记下了，待你确认')
    expect(unlisted).not.toContain('data-memory-accept')
    expect(unlisted).toContain('查看记忆')
  })

  it('reads as kept once accepted, here or elsewhere, and as deleted once it is gone', () => {
    connect()
    remember([entry('held')])
    const accepted = shown([write('held', 'saved', 'pending')])
    expect(accepted).toContain('记住了')
    expect(accepted).toContain('<span class="chat-tool-status">已接受</span>')
    expect(accepted).not.toContain('待你确认')
    expect(accepted).not.toContain('查看记忆')
    remember([])
    const gone = shown([write('held', 'saved', 'pending')])
    expect(gone).toContain('记下后已删除')
    expect(gone).not.toContain('data-memory-accept')
    expect(gone).not.toContain('已接受')
  })

  it('accepts by the id core answered, and shows the entry in use without the one it replaced', async () => {
    const { rpc, sent, reply } = connect()
    remember([entry('kept'), entry('held', { status: 'pending', replaces: 'kept' })])
    const accepting = acceptAgentMemory(rpc, { profileId: OWNER, id: 'held' })
    expect(sent.map((each) => [each.method, each.params])).toEqual([['agentMemories.accept', { id: 'held' }]])
    reply(0, entry('held'))
    expect(await accepting).toEqual({ problem: null })
    expect(listed()).toEqual([['held', 'active']])
    expect(shown([write('held', 'replace-held', 'pending')])).toContain('已接受')
  })

  it('says why core would not accept it, and that one deleted elsewhere is gone', async () => {
    const { rpc, refuse } = connect()
    remember([entry('held', { status: 'pending' })])
    const full = acceptAgentMemory(rpc, { profileId: OWNER, id: 'held' })
    refuse(0, 'memory-full', '写给 Agent 的原因：先把相近的几条合并成一条')
    const { problem } = await full
    expect(problem).toContain('满了')
    expect(problem).not.toContain('Agent')
    expect(listed()).toEqual([['held', 'pending']])
    expect(useCore.getState().error).toBeNull()
    const gone = acceptAgentMemory(rpc, { profileId: OWNER, id: 'held' })
    refuse(1, 'memory-not-found', '这条记忆已经不在了')
    expect((await gone).problem).toContain('不在了')
    expect(listed()).toEqual([])
    expect(shown([write('held', 'saved', 'pending')])).toContain('记下后已删除')
    expect((await acceptAgentMemory(null, { profileId: OWNER, id: 'held' })).problem).toBe('尚未连接到 Antumi core')
  })

  it('goes by the agent a caller\'s entry was left with, not the conversation\'s own', () => {
    connect()
    remember([entry('note', { status: 'pending', profileId: REVIEWER })], REVIEWER)
    remember([])
    const note = write('note', 'saved', 'pending', { name: 'mcp__antumi__antumi_agent_remember', input: JSON.stringify({ profileId: REVIEWER, text: '审阅时先看测试' }) })
    const html = shown([note])
    expect(html).toContain('给 审查员 留了一条，待你确认')
    expect(html).toContain('data-memory-accept="note"')
    // An agent's own write in a conversation that is no saved agent's has no memory to accept it in.
    for (const owner of [null, '99999999-9999-4999-8999-999999999999']) {
      const unowned = shown([write('held', 'saved', 'pending')], owner)
      expect(unowned).toContain('记下了，待你确认')
      expect(unowned).not.toContain('data-memory-accept')
      expect(unowned).not.toContain('查看记忆')
    }
  })

  it('still says it waits on a core that keeps no memory to accept it in', () => {
    connect([])
    remember([entry('held', { status: 'pending' })])
    const html = shown([write('held', 'saved', 'pending')])
    expect(html).toContain('记下了，待你确认')
    expect(html).not.toContain('data-memory-accept')
    expect(html).not.toContain('查看记忆')
  })

  it('reads a turn\'s many memory calls as one row saying how many wait, each to accept once opened', () => {
    connect()
    remember([entry('a'), entry('b'), entry('h1', { status: 'pending' }), entry('h2', { status: 'pending', replaces: 'a' })])
    const dropped = tool('call-drop', { name: 'antumi.memory_forget', title: 'k3f9', input: '{"id":"k3f9"}', status: 'done', execution: undefined })
    const refused = write('full', 'saved', 'active', { status: 'failed', output: '没记下：这个项目的记忆最多 3000 字' })
    const tools = [write('a', 'saved', 'active'), write('h1', 'saved', 'pending'), dropped, write('b', 'replaced', 'active'), write('h2', 'replace-held', 'pending'), refused]
    const closed = shown(tools)
    expect(closed).toContain('<span class="chat-tool-summary">记住了 2 条，忘掉了 1 条，<span class="chat-memory-waiting">2 条待你确认</span></span>')
    expect(closed).toContain('1 项异常')
    expect(closed).toContain('aria-expanded="false"')
    // Closed, it is one row: no entry's words, nothing to accept yet.
    expect(closed).not.toContain('条目 h1')
    expect(closed).not.toContain('data-memory-accept')
    opened.add('run:stage/call-a')
    const open = shown(tools)
    expect(open.match(/data-memory-accept="h[12]"/g)).toEqual(['data-memory-accept="h1"', 'data-memory-accept="h2"'])
    expect(open).toContain('接受后替换：条目 a')
    expect(open).toContain('改记为')
    expect(open).toContain('没记住')
    // One accepted from its row counts as kept at once.
    remember([entry('a'), entry('b'), entry('h1'), entry('h2', { status: 'pending', replaces: 'a' })])
    const later = shown(tools)
    expect(later).toContain('记住了 3 条，忘掉了 1 条')
    expect(later).toContain('1 条待你确认')
    // With none of them waiting, nothing is said of it; with nothing but them, only that.
    expect(shown([write('a', 'saved', 'active'), write('b', 'saved', 'active'), dropped, dropped])).not.toContain('chat-memory-waiting')
    remember([entry('h1', { status: 'pending' }), entry('h2', { status: 'pending' })])
    expect(shown([write('h1', 'saved', 'pending'), write('h2', 'saved', 'pending'), refused])).toContain('<span class="chat-tool-summary"><span class="chat-memory-waiting">2 条待你确认</span></span>')
    // All refused or still running: as any run of calls reads.
    expect(shown([refused, { ...refused, id: 'again' }])).toContain('<span class="chat-tool-summary">存入记忆 2 次</span>')
  })

  it('leaves a write in use, and one core said nothing of, without anything to accept', () => {
    connect()
    remember([entry('kept'), entry('held', { status: 'pending' })])
    for (const call of [write('kept', 'saved', 'active'), write('kept', 'folded', 'active'), write('held', 'saved', 'pending', { output: '已保存。' }), write('held', 'saved', 'pending', { status: 'failed' })]) {
      const html = shown([call])
      expect(html).not.toContain('data-memory-accept')
      expect(html).not.toContain('待你确认')
      expect(html).not.toContain('查看记忆')
    }
    expect(shown([write('kept', 'folded', 'active')])).toContain('已经记着')
  })
})

describe('command cards', () => {
  it('exposes full output only while searching for both grouped and standalone calls', () => {
    const command = tool('long', { output: 'x'.repeat(5000) + 'unique tail' })
    opened.add('call:stage/long')
    opened.add('card:stage/long')
    for (const card of [createElement(ChatToolCard, { item: command }), createElement(ChatToolRun, { tools: [command] })]) {
      expect(renderToStaticMarkup(card)).not.toContain('unique tail')
      expect(renderToStaticMarkup(createElement(ChatFindExpansion.Provider, { value: true }, card))).toContain('unique tail')
    }
  })

  it.each([[19, 1], [21, 3]])('keeps the collapsed %i-command group quiet with %i nonzero exits', (count, exits) => {
    const tools = Array.from({ length: count }, (_, index) => tool(String(index), index < exits ? {} : {
      status: 'done', execution: { status: 'completed', exitCode: 0 }
    }))
    const html = run(tools)
    expect(html).toContain(`运行 ${count} 个命令`)
    expect(html).not.toContain('异常')
    expect(html).not.toContain('失败')
    expect(html).not.toContain('data-status="failed"')
    opened.add('run:stage/0')
    expect(run(tools)).not.toContain('exit 1')
    opened.add('call:stage/0')
    expect(run(tools)).toContain('exit 1')
  })

  it('lets a command with only an exit result open, keeping it out of the row status', () => {
    const command = tool('empty')
    const collapsed = run([command])
    expect(collapsed).not.toContain('disabled')
    expect(collapsed).not.toContain('exit 1')
    expect(collapsed).not.toContain('失败')
    opened.add('call:stage/empty')
    expect(run([command])).toContain('aria-label="退出码 1"')
    opened.add('card:stage/empty')
    expect(renderToStaticMarkup(createElement(ChatToolCard, { item: command }))).toContain('exit 1')
  })

  it('shows a test failure output and its exit code without calling it a success', () => {
    opened.add('call:stage/test')
    const html = run([tool('test', { title: 'pnpm test', input: 'pnpm test', output: '1 test failed' })])
    expect(html).toContain('pnpm test')
    expect(html).toContain('1 test failed')
    expect(html).toContain('exit 1')
    expect(html).not.toContain('成功')
  })

  it('keeps actual exceptions, refusals and interruptions visible while the group runs', () => {
    const html = run([
      tool('normal'), tool('running', { status: 'running', execution: undefined }),
      tool('unknown', { name: 'Bash', execution: undefined }),
      tool('failure', { execution: { status: 'failed', exitCode: 2 } }),
      tool('denied', { status: 'denied' }), tool('interrupted', { status: 'interrupted' })
    ])
    expect(html).toContain('aria-label="进行中"')
    expect(html).toContain('2 项异常')
    expect(html).toContain('1 项已拒绝')
    expect(html).toContain('1 项已中断')
  })

  it.each([0, null])('does not invent a nonzero badge for exit %s', (exitCode) => {
    opened.add('call:stage/known')
    expect(run([tool('known', { execution: { status: 'completed', exitCode } })])).not.toContain('exit ')
  })

  it('retains failure presentation from an older core', () => {
    const html = run([tool('old', { execution: undefined }), tool('new')])
    expect(html).toContain('1 项异常')
    opened.add('run:stage/old')
    expect(run([tool('old', { execution: undefined }), tool('new')])).toContain('失败')
  })
})

describe('background commands', () => {
  const background = (changes: Partial<ToolItem> = {}) => tool('dev', { name: 'Bash', title: 'pnpm dev', description: 'Run dev server', status: 'running', execution: undefined, background: true, at: Date.now(), ...changes })

  it('tags one running in the background, with when its limit falls where the agent set one', () => {
    const html = run([background({ backgroundLimitMs: 2 * 3_600_000 })])
    expect(html).toContain('data-tool-key="stage/dev"')
    expect(html).toContain('>后台<')
    expect(html).toContain('到上限')
    expect(run([background()])).not.toContain('到上限')
  })

  it('says a command its time limit stopped ran out its time, not that it was interrupted', () => {
    const html = run([background({ status: 'interrupted', stopReason: 'timeLimit', backgroundLimitMs: 1_800_000 })])
    expect(html).toContain('跑满 30 分钟上限，被停止')
    expect(html).not.toContain('已中断')
    expect(run([background({ status: 'interrupted' })])).toContain('已中断')
  })

  it('offers to stop one the chat can stop, beside its row, and says when the user stopped it', () => {
    const stoppable = background({ stoppable: true })
    const offered = renderToStaticMarkup(createElement(StopBackground.Provider, { value: async () => true }, createElement(ChatToolRun, { tools: [stoppable] })))
    expect(offered).toContain('data-stoppable="true"')
    expect(offered).toMatch(/<\/button><button type="button" class="chat-background-stop" aria-label="停止 Run dev server">停止<\/button>/)
    // Not without a way to stop it, nor once it has ended.
    expect(run([stoppable])).not.toContain('chat-background-stop')
    expect(renderToStaticMarkup(createElement(StopBackground.Provider, { value: async () => true }, createElement(ChatToolRun, { tools: [background({ stoppable: true, status: 'interrupted', stopReason: 'user' })] }))))
      .not.toContain('chat-background-stop')
    const stopped = run([background({ status: 'interrupted', stopReason: 'user' })])
    expect(stopped).toContain('已手动停止')
    expect(stopped).not.toContain('已中断')
  })
})
