import { beforeAll, describe, expect, it } from 'vitest'
import { AGENT_KINDS, ChatItem as ProtocolChatItem, Conversation as ProtocolConversation, agentDescriptor, waitingCount as protocolWaitingCount, appendChatText as protocolAppend, mergeChatItems as protocolMerge, prependChatItems as protocolPrepend, replaceChatStage as protocolReplace } from '@antumi/protocol'
import { appendChatText, chatItemKey, latestState, mergeChatItems, openRequest, parseCachedChatItem, parseChatItems, prependChatItems, replaceChatStage, shownOptions } from '../entry/src/main/ets/model/chat'
import { chatRows } from '../entry/src/main/ets/model/chat-rows'
import { diffCounts, modeName, runSummary, toolLabel, toolStatus, turnText, usageLimitText } from '../entry/src/main/ets/model/chat-text'
import { backgroundCount, backgroundLabel, backgroundWork, bareCommand, canStop, limitText } from '../entry/src/main/ets/model/background'
import { checklistDone, checklistOpen, currentStep, doneTodoCount, openTodoCount, parseTodoGroups, todoGroupDone, todoView } from '../entry/src/main/ets/model/todos'
import { parseCachedConversation, parseConversation, where } from '../entry/src/main/ets/model/conversation'
import { listed, waitingCount } from '../entry/src/main/ets/model/listed-conversations'
import { parseJson } from '../entry/src/main/ets/link/json'
import { agentTakesServiceTiers, keptStartTier, serviceTierChoices, serviceTierName } from '../entry/src/main/ets/model/service-tier'
import type { JsonRecord } from '../entry/src/main/ets/link/json'
import { useResourceWords } from './words'

// The HarmonyOS app reads chat items without zod; what it keeps must match protocol's own rules.
const STAGE = 's1'
const at = { stageId: STAGE, revision: 0, at: 1 }
const raw = [
  { ...at, id: 'u1', kind: 'user', text: 'hi', images: [] },
  { ...at, id: 'r1', kind: 'reasoning', text: 'hmm', streaming: true },
  { ...at, id: 't1', kind: 'tool', name: 'Read', title: 'a.ts', input: null, status: 'done', output: null, diffs: [] },
  { ...at, id: 't2', kind: 'tool', name: 'Grep', title: 'login', input: null, status: 'done', output: null, diffs: [] },
  { ...at, id: 't3', kind: 'tool', name: 'Bash', title: 'npm test', input: null, status: 'running', output: null, diffs: [] },
  { ...at, id: 't4', kind: 'tool', name: 'Edit', title: 'a.ts', input: null, status: 'done', output: null, diffs: [{ path: 'a.ts', change: 'update', patch: '-a\n+b\n+c' }] },
  { ...at, id: 'a1', kind: 'assistant', text: 'done', streaming: false },
  { ...at, id: 'q1', kind: 'question', requestId: 'q', questions: [{ id: 'x', header: 'H', question: 'Which?', options: [{ label: 'A', description: null }], multiSelect: false }], answers: null, resolution: null },
  { ...at, id: 'turn', kind: 'turn', state: 'failed', error: 'boom', durationMs: 65000, usage: { input: 1200, output: 34 } }
]

describe('the HarmonyOS chat model', () => {
  beforeAll(() => useResourceWords())

  it('keeps a chat as protocol does', () => {
    const items = parseChatItems(raw)
    const reference = raw.map((each) => ProtocolChatItem.parse(each))
    const keys = (list: readonly { stageId: string; id: string }[]) => list.map((item) => `${item.stageId}/${item.id}`)
    expect(items.map(chatItemKey)).toEqual(keys(reference))
    const update = parseChatItems([{ ...at, id: 'a1', revision: 1, kind: 'assistant', text: 'done!', streaming: false }, { ...at, id: 'n', kind: 'notice', level: 'info', text: 'x' }])
    const updateRef = [ProtocolChatItem.parse({ ...at, id: 'a1', revision: 1, kind: 'assistant', text: 'done!', streaming: false }), ProtocolChatItem.parse({ ...at, id: 'n', kind: 'notice', level: 'info', text: 'x' })]
    expect(keys(mergeChatItems(items, update))).toEqual(keys(protocolMerge(reference, updateRef)))
    expect(mergeChatItems(items, update).find((item) => item.id === 'a1')!.text).toBe('done!')
    expect(keys(prependChatItems(items.slice(3), items.slice(0, 5)))).toEqual(keys(protocolPrepend(reference.slice(3), reference.slice(0, 5))))
    expect(keys(replaceChatStage(items, STAGE, update)!)).toEqual(keys(protocolReplace(reference, STAGE, updateRef)!))
    expect(replaceChatStage(items, 'other', update)).toBeNull()
    const appended = appendChatText(items, STAGE, 'r1', ' more')
    const appendedRef = protocolAppend(reference, STAGE, 'r1', ' more').find((item) => item.id === 'r1')
    expect(appended.find((item) => item.id === 'r1')!.text).toBe(appendedRef?.kind === 'reasoning' ? appendedRef.text : null)
    expect(appended.find((item) => item.id === 'r1')!.streaming).toBe(true)
    // Not in place: what a page holds is never changed under it.
    expect(items.find((item) => item.id === 'r1')!.text).toBe('hmm')
  })

  it('turns what it cannot read into a notice, and drops what it cannot place', () => {
    const items = parseChatItems([{ ...at, id: 'x', kind: 'hologram' }, { kind: 'user', text: 'no id' }, { ...at, id: 'p', kind: 'approval' }])
    expect(items.map((item) => [item.id, item.kind, item.text])).toEqual([['x', 'notice', '这条内容请在电脑上查看。'], ['p', 'notice', '这条内容请在电脑上查看。']])
  })

  it('keeps the native answer field for an OMP question with no fixed options', () => {
    const [item] = parseChatItems([{ ...at, id: 'q', kind: 'question', requestId: 'request', questions: [
      { id: 'q0__other', question: 'What else?', freeTextField: 'q0__other', options: [] },
      { id: 'q1', question: 'Which?', freeTextField: false, options: [{ label: 'A' }] }
    ] }])
    expect(item?.question?.questions.map(({ freeTextField }) => freeTextField)).toEqual(['q0__other', null])
  })

  it('draws runs of calls as one row, a call with changes alone, and docks the open question', () => {
    const items = parseChatItems(raw)
    const docked = openRequest(items)
    expect(docked?.id).toBe('q1')
    const rows = chatRows(items, true, docked)
    expect(rows.map((row) => row.kind === 'tools' ? `tools:${row.tools.length}` : row.kind)).toEqual(['item', 'turn', 'item', 'tools:3', 'tools:1', 'item', 'item', 'working'])
    expect(runSummary(rows[3]!.tools)).toBe('读取 1 个文件，搜索 1 次，运行 1 个命令')
  })

  it('words calls, turns and limits as the Android app does', () => {
    const items = parseChatItems(raw)
    expect(toolLabel(items[2]!.tool!)).toBe('读取')
    expect(toolLabel({ ...items[2]!.tool!, name: 'mcp__antumi__browser_click' })).toBe('点击')
    expect(toolLabel({ ...items[2]!.tool!, name: 'mcp__claude_ai_Linear__get_issue' })).toBe('Linear · get_issue')
    expect(toolStatus({ ...items[4]!.tool!, status: 'done', execution: 'failed', exitCode: 2 })).toBe('failed')
    expect(turnText(items[8]!.turn!, 0)).toBe('失败 · 1 分 5 秒 · ↑ 1.2k ↓ 34：boom')
    expect(usageLimitText({ status: 'waiting', resetsAt: null, autoContinue: false, continueAt: null, continuedAt: null }, 0)).toBe('额度已用完')
    expect(modeName('claude', 'acceptEdits')).toBe('自动接受编辑')
    expect(modeName('newagent', 'turbo')).toBe('turbo')
    // Every agent's modes by the names the computer gives them.
    for (const kind of AGENT_KINDS) {
      for (const [mode, { label }] of Object.entries(agentDescriptor(kind).modes)) {
        if (label) expect(modeName(kind, mode), `${kind} ${mode}`).toBe(label)
      }
    }
  })

  it('counts a call\'s added and removed lines apart, to colour them apart', () => {
    const items = parseChatItems(raw)
    expect(diffCounts(items[5]!.tool!)).toEqual({ added: 2, removed: 1 })
    expect(diffCounts(items[2]!.tool!)).toBeNull()
  })

  it('lists background work as the desktop does: subagents and background commands still running', () => {
    const tool = (id: string, change: Record<string, unknown>) => ({ ...at, id, kind: 'tool', title: id, input: null, output: null, diffs: [], status: 'running', ...change })
    const items = parseChatItems([
      tool('cmd', { name: 'Bash', description: 'Dev server', input: 'PORT=3000 npm run dev > dev.log 2>&1 &', background: true, stoppable: true, backgroundLimitMs: 60_000 }),
      tool('sub', { name: 'Task', description: 'Review the diff' }),
      tool('fg', { name: 'Bash' }),
      tool('old', { name: 'Bash', background: true, status: 'done' })
    ])
    const work = backgroundWork(items)
    expect(work.map((each) => backgroundLabel(each.tool))).toEqual(['Dev server', 'Review the diff'])
    expect(backgroundCount(work)).toBe('1 个子 Agent、1 个命令')
    expect(bareCommand(work[0]!.tool.input!)).toBe('npm run dev')
    expect(canStop(work[0]!.tool)).toBe(true)
    expect(canStop(work[1]!.tool)).toBe(false)
    expect(limitText(61_000, 1_000)).toBe('1 分钟后到上限')
  })

  it('reads the agent\'s checklist and the conversation\'s to-dos as the desktop does', () => {
    const todos = parseChatItems([{ ...at, id: 'td', kind: 'todos', todos: [
      { content: 'Read', status: 'completed' }, { content: 'Fix it', status: 'in_progress', activeForm: 'Fixing it' }, { content: 'Test', status: 'pending' }
    ] }])[0]!.todos
    expect([checklistDone(todos), currentStep(todos), checklistOpen(todos)]).toEqual([1, 'Fixing it', true])
    expect(checklistOpen(todos.map((todo) => ({ ...todo, status: 'completed' })))).toBe(false)
    const groups = parseTodoGroups([
      { id: 'a', title: 'Done', note: null, createdAt: 1, updatedAt: 1, items: [{ id: 'x', text: 'x', owner: 'user', done: true, createdAt: 1, doneAt: 2 }] },
      { id: 'b', title: 'Open', note: '上线前', createdAt: 1, updatedAt: 1, items: [{ id: 'y', text: 'y', owner: 'agent', done: false, createdAt: 1, doneAt: null }, { text: 'no id' }] },
      { title: 'no id' }
    ])
    expect(todoGroupDone(groups[0]!)).toBe(true)
    expect(todoGroupDone(groups[1]!)).toBe(false)
    expect(groups[1]!.items).toEqual([{ id: 'y', text: 'y', owner: 'agent', done: false }])
    // Each side of the switch: what is left, or what is ticked, by group in order; a group with
    // nothing on a side is left out of it.
    const mixed = parseTodoGroups([
      { id: 'm', title: 'M', items: ['1', '2', '3', '4'].map((id) => ({ id, text: id, owner: 'user', done: id === '1' || id === '3' })) },
      { id: 'n', title: 'N', items: [{ id: '5', text: '5', owner: 'agent', done: true }] }
    ])
    expect(todoView(mixed, 'open').map((view) => [view.group.id, view.items.map((item) => item.id)])).toEqual([['m', ['2', '4']]])
    expect(todoView(mixed, 'done').map((view) => [view.group.id, view.items.map((item) => item.id)])).toEqual([['m', ['1', '3']], ['n', ['5']]])
    expect([openTodoCount(mixed), doneTodoCount(mixed)]).toEqual([2, 3])
  })

  it('reads a conversation leniently and lists what the Android app lists', () => {
    const base = { id: 'c', title: 't', agent: 'claude', projectPaths: ['/Users/me/web/'], sessionId: 's', updatedAt: 5 }
    const waiting = parseConversation({ ...base, chat: { turn: 'awaiting', request: { requestId: 'r', kind: 'approval', tool: 'Bash', title: 'ls', decisions: ['allow', 'deny'], open: 1 } } })!
    expect(waiting).toMatchObject({ turn: 'awaiting', request: { kind: 'approval', title: 'ls' } })
    expect(where(waiting)).toBe('Claude Code · web')
    expect(listed(parseConversation({ ...base, helperOf: 'p' })!)).toBe(false)
    expect(listed(parseConversation({ ...base, archivedAt: 3 })!)).toBe(false)
    expect(listed(parseConversation({ ...base, parentConversationId: 'p' })!)).toBe(false)
    expect(listed({ ...waiting, parentId: 'p' })).toBe(true)
    expect(parseConversation({ ...base, chat: { turn: 'dancing' } })!.turn).toBe('idle')
    expect(parseConversation({ title: 'no id' })).toBeNull()
  })

  it('counts for the app icon what the computer\'s pushes count', () => {
    const base = { title: 't', titleLocked: false, agent: 'claude', workspacePath: '/w', projectPaths: ['/w'], managedWorkspace: false, sessionId: 's', createdAt: 1, updatedAt: 5 }
    const question = (requestId: string, async = false) => ({ requestId, kind: 'question', tool: null, title: 'Which?', decisions: [], open: 1, ...(async ? { async: true } : {}) })
    const id = (n: number) => `${n}${n}${n}${n}${n}${n}${n}${n}-${n}${n}${n}${n}-4${n}${n}${n}-8${n}${n}${n}-${n}${n}${n}${n}${n}${n}${n}${n}${n}${n}${n}${n}`
    const all: JsonRecord[] = [
      { ...base, id: id(1), chat: { turn: 'awaiting', request: question('a') } },
      { ...base, id: id(2), chat: { turn: 'idle', request: question('b', true) } },
      { ...base, id: id(3), chat: { turn: 'running', request: null } },
      { ...base, id: id(4), chat: { turn: 'idle', request: null } },
      { ...base, id: id(5), parentConversationId: id(1), chat: { turn: 'awaiting', request: question('c') } },
      { ...base, id: id(6), helperOf: id(1), chat: { turn: 'awaiting', request: question('d') } },
      { ...base, id: id(7), archivedAt: 3, chat: { turn: 'awaiting', request: question('e') } },
      { ...base, id: id(8), sessionId: null, chat: { turn: 'awaiting', request: question('f') } },
      // A team's and a group chat's member waiting count; a locked chat platform conversation does
      // not, one the agent opened does.
      { ...base, id: id(9), squadRunId: id(1), chat: { turn: 'awaiting', request: question('g') } },
      { ...base, id: `a${id(1).slice(1)}`, discussionId: id(1), chat: { turn: 'idle', request: question('h', true) } },
      { ...base, id: `b${id(1).slice(1)}`, channel: { channelId: id(2), platform: 'slack', asker: 'U1', place: 'C1' }, chat: { turn: 'awaiting', request: question('i') } },
      { ...base, id: `c${id(1).slice(1)}`, channel: { channelId: id(2), platform: 'slack', asker: 'U1', place: 'C1', open: true }, chat: { turn: 'awaiting', request: question('j') } }
    ]
    const phone = all.map((each) => parseConversation(each)!)
    expect(waitingCount(phone, new Map())).toBe(6)
    expect(waitingCount(phone, new Map())).toBe(protocolWaitingCount(all.map((each) => ProtocolConversation.parse(each))))
    // Through the offline cache, the same.
    const cached = phone.map((each) => parseCachedConversation(JSON.parse(JSON.stringify(each)))!)
    expect(waitingCount(cached, new Map())).toBe(6)
  })

  it('shows the options a stopped agent starts with next, as the desktop does', () => {
    const base = { id: 'c', title: 't', agent: 'claude', projectPaths: [], sessionId: null, updatedAt: 5 }
    const stage = latestState(parseChatItems([{ ...at, id: 'state', kind: 'state', permissionMode: 'default', permissionModes: ['default', 'plan'], model: 'opus',
      models: [{ id: 'opus', label: 'Opus', description: null, efforts: ['high', 'max'] }, { id: 'sonnet', label: 'Sonnet', description: null, efforts: [] }],
      effort: 'max', queue: [], context: null, activity: null }]))!
    const next = (conversation: Record<string, unknown>) => {
      const read = parseConversation({ ...base, ...conversation })!
      return shownOptions(stage, { running: read.sessionId !== null, permissionMode: read.permissionMode, model: read.nextModel, effort: read.nextEffort, serviceTier: read.nextServiceTier })
    }
    // Stopped, a model picked on the phone is the one shown; its effort is its own default until one is picked.
    expect(next({ chatOptions: { permissionMode: 'plan', model: 'sonnet', effort: null } })).toEqual({ permissionMode: 'plan', model: 'sonnet', effort: null, serviceTier: null })
    expect(next({ chatOptions: { permissionMode: null, model: 'opus', effort: 'high' } })).toEqual({ permissionMode: 'default', model: 'opus', effort: 'high', serviceTier: null })
    // Nothing picked since: as the last stage left it. An older core sends no choices at all.
    expect(next({ chatOptions: { permissionMode: null, model: null, effort: null } })).toEqual({ permissionMode: 'default', model: 'opus', effort: 'max', serviceTier: null })
    expect(next({})).toEqual({ permissionMode: 'default', model: 'opus', effort: 'max', serviceTier: null })
    // Running, the agent's own report wins.
    expect(next({ sessionId: 's', chatOptions: { permissionMode: 'plan', model: 'sonnet', effort: null } })).toEqual({ permissionMode: 'default', model: 'opus', effort: 'max', serviceTier: null })
  })

  it('shows a Codex conversation\'s speed tier as it shows the effort', () => {
    const stage = latestState(parseChatItems([{ ...at, id: 'state', kind: 'state', permissionMode: 'ask', permissionModes: ['ask'], model: 'sol',
      models: [{ id: 'sol', label: 'Sol', description: null, efforts: [], serviceTiers: [{ id: 'priority', name: 'Fast', description: '2x speed' }] },
        { id: 'terra', label: 'Terra', description: null, efforts: [] }],
      effort: null, serviceTier: 'priority', queue: [], context: null, activity: null }]))!
    expect(stage.models.map((model) => model.serviceTiers)).toEqual([[{ id: 'priority', name: 'Fast', description: '2x speed' }], null])
    const shown = (running: boolean, model: string | null, serviceTier: string | null) => shownOptions(stage, { running, permissionMode: null, model, effort: null, serviceTier }).serviceTier
    expect(shown(true, 'terra', 'default')).toBe('priority')
    expect(shown(false, null, null)).toBe('priority')
    expect(shown(false, null, 'default')).toBe('default')
    // Another model picked since: its own default, as an effort would be.
    expect(shown(false, 'terra', null)).toBeNull()
    const read = parseConversation({ id: 'c', title: 't', agent: 'codex', projectPaths: [], sessionId: null, updatedAt: 5, chatOptions: { permissionMode: null, model: null, effort: null, serviceTier: 'priority' } })!
    expect(read.nextServiceTier).toBe('priority')
    expect(parseCachedConversation(JSON.parse(JSON.stringify(read)))!.nextServiceTier).toBe('priority')
    expect(serviceTierChoices(true, 'codex', false, stage.models[0]!.serviceTiers)).toEqual([
      { value: 'default', label: 'Standard', detail: '' }, { value: 'priority', label: 'Fast', detail: '2x speed' }])
    expect(serviceTierChoices(false, 'codex', false, stage.models[0]!.serviceTiers)).toBeNull()
    expect(serviceTierChoices(true, 'codex', true, stage.models[0]!.serviceTiers)).toBeNull()
    expect(serviceTierChoices(true, 'codex', false, null)).toBeNull()
    expect(serviceTierName(stage.models[0]!.serviceTiers, 'priority')).toBe('Fast')
    expect(keptStartTier(stage.models[1]!.serviceTiers, 'priority')).toBeNull()
    expect(keptStartTier([], 'default')).toBe('default')
    // Mirrors the descriptors.
    expect(AGENT_KINDS.filter((agent) => agentTakesServiceTiers(agent))).toEqual(AGENT_KINDS.filter((agent) => agentDescriptor(agent).capabilities.serviceTiers))
  })

  it('round-trips cached conversations and every chat item kind, filling missing fields and dropping corrupt ones', () => {
    const roundTrip = <T>(value: T) => parseJson(JSON.stringify(value))
    const fullConversation = parseConversation({
      id: 'c1',
      title: 'Fix cache',
      agent: 'claude',
      projectPaths: ['/repo/a', '/repo/b'],
      sessionId: 'sess-1',
      updatedAt: 1234,
      chat: {
        turn: 'awaiting',
        betweenTurns: true,
        doing: { title: 'Running tests' },
        request: { requestId: 'req-1', kind: 'approval', tool: 'Bash', title: 'pnpm test', decisions: ['allow', 'deny'], async: true }
      },
      lastExit: { code: 2 },
      archivedAt: 99,
      helperOf: 'parent-helper',
      parentConversationId: 'parent-1',
      delegation: { open: 3 },
      context: { used: 4200, window: 200000 },
      modelProvider: 'custom-provider',
      starting: true,
      providerChangePending: true,
      taskId: 'task-1',
      chatOptions: { permissionMode: 'plan', model: 'opus', effort: 'high' },
      discussionId: 'discussion-1',
      channel: { channelId: 'channel-1', platform: 'slack', asker: 'U1', place: 'C1' },
      projectGroupPath: '/repo',
      routineId: 'routine-1'
    })!
    expect(fullConversation).toMatchObject({ discussionId: 'discussion-1', locked: true, projectGroupPath: '/repo', routineId: 'routine-1' })
    expect(parseCachedConversation(roundTrip(fullConversation))).toEqual(fullConversation)

    // Minimal conversation from an older cache gets safe defaults for all newer fields.
    expect(parseCachedConversation({ id: 'old-c', agent: 'codex', turn: 'bogus' })).toEqual({
      id: 'old-c',
      title: '',
      agent: 'codex',
      projectPaths: [],
      sessionId: null,
      updatedAt: 0,
      turn: null,
      betweenTurns: false,
      doing: null,
      request: null,
      lastExitCode: null,
      archived: false,
      helper: false,
      parentId: null,
      delegationOpen: 0,
      contextUsed: null,
      contextWindow: null,
      modelProvider: null,
      managed: false,
      starting: false,
      providerChangePending: false,
      taskId: null,
      permissionMode: null,
      nextModel: null,
      nextEffort: null,
      nextServiceTier: null,
      turnStartedAt: null,
      lastTurnState: null,
      profileId: null,
      workspaceReadOnly: false,
      referencesOnly: false,
      squadRunId: null,
      readOnlyByInstruction: false,
      discussionId: null,
      locked: false,
      projectGroupPath: null,
      routineId: null
    })
    expect(parseCachedConversation({ id: 'no-agent' })).toBeNull()
    expect(parseCachedConversation({ agent: 'claude' })).toBeNull()
    expect(parseCachedConversation({ id: '', agent: 'claude' })).toBeNull()
    expect(parseCachedConversation({ id: 'c', agent: '' })).toBeNull()
    expect(parseCachedConversation('not-an-object')).toBeNull()

    const fullItems = parseChatItems([
      { ...at, id: 'u', kind: 'user', text: 'hello', images: [{ id: 'img-1.png', width: 640, height: 480 }], delivery: 'submitted' },
      { ...at, id: 'a', kind: 'assistant', text: 'world', streaming: true },
      { ...at, id: 'r', kind: 'reasoning', text: 'thinking', streaming: true },
      {
        ...at, id: 't', kind: 'tool', name: 'Bash', title: 'run build', description: 'Build app', input: 'pnpm build', output: 'ok',
        status: 'running', execution: { status: 'failed', exitCode: 1 }, background: true, backgroundLimitMs: 30000, stoppable: true,
        stopReason: 'timeout', diffs: [{ path: 'a.ts', change: 'update', patch: '-1\n+2' }], images: [{ id: 'img-2.png', width: 100, height: 50 }],
        display: { name: 'Build', server: 'ci' }
      },
      {
        ...at, id: 'ap', kind: 'approval', requestId: 'req-a', tool: 'Bash', title: 'rm', detail: 'rm -rf dist', reason: 'cleanup',
        decisions: ['allow', 'allowForSession', 'deny'], choices: [{ id: 'c1', label: 'Allow', decision: 'allow' }],
        resolution: 'allowed', runModes: ['default', 'plan']
      },
      {
        ...at, id: 'q', kind: 'question', requestId: 'req-q', resolution: 'answered', async: true,
        questions: [{ id: 'q1', header: 'Pick', question: 'Which?', multiSelect: true, options: [{ id: 'o1', label: 'A', description: 'First' }] }]
      },
      {
        ...at, id: 'tu', kind: 'turn', state: 'failed', error: 'timeout', durationMs: 5000,
        usage: { input: 100, output: 50, total: 150 }, resumed: true, resumedBy: 'user'
      },
      { ...at, id: 'n', kind: 'notice', level: 'warning', text: 'retrying', action: { kind: 'retryTurn', stop: true } },
      {
        ...at, id: 'ul', kind: 'usageLimit', message: 'limit hit', status: 'waiting',
        resetsAt: 1000, autoContinue: true, continueAt: 2000, continuedAt: 3000
      },
      { ...at, id: 'td', kind: 'todos', todos: [{ content: 'Ship', status: 'in_progress', activeForm: 'Shipping' }] },
      {
        ...at, id: 'st', kind: 'state', permissionMode: 'plan', permissionModes: ['default', 'plan'], model: 'opus',
        models: [{ id: 'opus', label: 'Opus', description: 'Best', efforts: ['high', 'max'] }], effort: 'high',
        context: { used: 10, window: 100 }, activity: 'thinking',
        queue: [{ ref: 'q1', text: 'next', held: true, images: [{ id: 'img-3.png', width: 10, height: 10 }] }],
        steerable: true, todos: [{ content: 'Step 1', status: 'completed', activeForm: null }],
        commands: [{ name: 'review', description: 'Review diff', argumentHint: '<pr>', kind: 'skill' }]
      }
    ])
    for (const item of fullItems) {
      expect(parseCachedChatItem(roundTrip(item)), `cached ${item.kind}`).toEqual(item)
    }

    // Older cached items missing newly added fields fill defaults instead of leaving undefined.
    const oldState = parseCachedChatItem({ id: 'st-old', stageId: STAGE, kind: 'state', state: { permissionMode: 'default' } })!
    expect(oldState.state).toEqual({
      permissionMode: 'default', permissionModes: [], model: null, models: [], effort: null, serviceTier: null,
      contextUsed: null, contextWindow: null, activity: null, queue: [], steerable: false, todos: [], commands: []
    })
    const oldTool = parseCachedChatItem({ id: 't-old', stageId: STAGE, kind: 'tool', tool: { name: 'Read', status: 'weird', execution: 'weird' } })!
    expect(oldTool.tool).toEqual({
      name: 'Read', title: '', description: null, input: null, output: null, status: 'done',
      execution: null, exitCode: null, background: false, backgroundLimitMs: null, stoppable: false,
      stopReason: null, diffs: [], images: [], displayName: null, displayServer: null
    })

    // Unknown kinds, empty identifiers, or missing required payloads are dropped.
    expect(parseCachedChatItem({ id: 'bad1', stageId: STAGE, kind: 'hologram' })).toBeNull()
    expect(parseCachedChatItem({ id: '', stageId: STAGE, kind: 'user', text: 'hi' })).toBeNull()
    expect(parseCachedChatItem({ id: 'u', stageId: '', kind: 'user', text: 'hi' })).toBeNull()
    expect(parseCachedChatItem({ id: 'bad2', stageId: STAGE, kind: 'tool', tool: null })).toBeNull()
    expect(parseCachedChatItem({ id: 'bad3', stageId: STAGE, kind: 'approval', approval: { tool: 'Bash' } })).toBeNull()
    expect(parseCachedChatItem({ id: 'bad4', stageId: STAGE, kind: 'question', question: null })).toBeNull()
    expect(parseCachedChatItem({ id: 'bad5', stageId: STAGE, kind: 'turn' })).toBeNull()
    expect(parseCachedChatItem({ id: 'bad6', stageId: STAGE, kind: 'notice' })).toBeNull()
    expect(parseCachedChatItem({ id: 'bad7', stageId: STAGE, kind: 'usageLimit' })).toBeNull()
    expect(parseCachedChatItem({ id: 'bad8', stageId: STAGE, kind: 'state' })).toBeNull()
    expect(parseCachedChatItem({ id: 'no-stage', kind: 'user', text: 'hi' })).toBeNull()
  })
})
