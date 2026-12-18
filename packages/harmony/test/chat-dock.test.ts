import { beforeAll, describe, expect, it } from 'vitest'
import { AGENT_KINDS, agentDescriptor, parseQuotes as protocolParseQuotes, squadTeamModes } from '@antumi/protocol'
import { BODY_ROOM, dockFolded, windowCrowded } from '../entry/src/main/ets/model/dock-fold'
import type { DockRoom } from '../entry/src/main/ets/model/dock-fold'
import { composerAction, composerShape, optionsEntry } from '../entry/src/main/ets/model/composer-state'
import { memberModeSwitchable, offeredPermissionModes, optionLocks, optionsNoteText, providerChoiceShown, servingProviders, shownOption, takesOptionsWhileBusy } from '../entry/src/main/ets/model/conversation-options'
import { parseConversation } from '../entry/src/main/ets/model/conversation'
import type { Conversation } from '../entry/src/main/ets/model/conversation'
import { messageBlocks, parseQuotes } from '../entry/src/main/ets/model/message-quotes'
import { addCheck, handOverDraft, openOwnedCount, openSections, todoChipValue, todoView, withChecks } from '../entry/src/main/ets/model/todos'
import type { TodoGroup } from '../entry/src/main/ets/model/todos'
import { approvalTool, parseChatItems } from '../entry/src/main/ets/model/chat'
import { contextUse } from '../entry/src/main/ets/model/chat-text'
import { parseProvider } from '../entry/src/main/ets/model/usage'
import type { ModelProvider } from '../entry/src/main/ets/model/usage'
import type { JsonRecord } from '../entry/src/main/ets/link/json'
import { STRINGS, fill, useResourceWords } from './words'

// The rules of the chat's dock (the request card, the chips row, the composer and its options), as
// the Android app's dock-fold, composer-state, conversation-options, provider-choice,
// conversation-todos and message-quotes state them; the tests are theirs.

beforeAll(() => useResourceWords())

// A phone with its keyboard up: 545 vp left above it, the card's body roomy.
const room = (extra: Partial<DockRoom> = {}): DockRoom => ({
  keyboard: 330, window: 874, fontScale: 1, typing: false, whole: false, body: 150, content: 150, folded: false, ...extra
})

describe('the request card folding', () => {
  it('stays open with the keyboard up and room enough', () => {
    expect(dockFolded(room())).toBe(false)
  })

  it('folds when a long draft squeezes the body below the title and two command lines', () => {
    expect(dockFolded(room({ body: 36, content: 150 }))).toBe(true)
  })

  it('stays open when the body is squeezed a little but still shows enough', () => {
    expect(dockFolded(room({ body: BODY_ROOM + 10, content: 150 }))).toBe(false)
  })

  it('folds a short request once any of it is cut off', () => {
    expect(dockFolded(room({ body: 60, content: 80 }))).toBe(true)
    expect(dockFolded(room({ body: 80, content: 80 }))).toBe(false)
    expect(dockFolded(room({ body: 79.5, content: 80 }))).toBe(false)
  })

  it('folds an approval as soon as any of its body is cut off, however much still shows', () => {
    expect(dockFolded(room({ whole: true, body: BODY_ROOM + 10, content: 150 }))).toBe(true)
    expect(dockFolded(room({ whole: true, body: 150, content: 150 }))).toBe(false)
    expect(dockFolded(room({ whole: true, body: 300, content: 420 }))).toBe(true)
    expect(dockFolded(room({ whole: true, keyboard: 0, body: 300, content: 420 }))).toBe(false)
  })

  it('needs more room with larger text', () => {
    expect(dockFolded(room({ body: BODY_ROOM + 10, content: 200, fontScale: 1.35 }))).toBe(true)
  })

  it('folds on a short window above the keyboard before anything is measured', () => {
    expect(dockFolded(room({ window: 640, keyboard: 280, body: null, content: null }))).toBe(true)
    expect(dockFolded(room({ body: null, content: null }))).toBe(false)
    expect(windowCrowded(280, 640)).toBe(true)
    expect(windowCrowded(0, 640)).toBe(false)
  })

  it('stays folded while the keyboard is up, however much room comes back', () => {
    expect(dockFolded(room({ folded: true }))).toBe(true)
  })

  it('opens once the keyboard goes, or while it floats', () => {
    expect(dockFolded(room({ keyboard: 0, folded: true, body: 10 }))).toBe(false)
    expect(dockFolded(room({ keyboard: 0, window: 640, body: 10 }))).toBe(false)
  })

  it('never folds under the fingers of someone typing in the card', () => {
    expect(dockFolded(room({ typing: true, body: 10 }))).toBe(false)
    expect(dockFolded(room({ typing: true, folded: true }))).toBe(false)
    expect(dockFolded(room({ typing: true, window: 640, keyboard: 280 }))).toBe(false)
  })
})

describe('the chat composer', () => {
  const empty = { text: '', images: 0, files: 0, uploading: false }

  it('is a capsule only while idle and empty', () => {
    expect(composerShape(empty, false)).toBe('pill')
    expect(composerShape({ ...empty, text: '   ' }, false)).toBe('pill')
    expect(composerShape(empty, true)).toBe('box')
    expect(composerShape({ ...empty, text: 'hi' }, false)).toBe('box')
    expect(composerShape({ ...empty, images: 1 }, false)).toBe('box')
    expect(composerShape({ ...empty, files: 1 }, false)).toBe('box')
    expect(composerShape({ ...empty, uploading: true }, false)).toBe('box')
  })

  it('offers stop only while busy with nothing written', () => {
    expect(composerAction(empty, true)).toBe('stop')
    expect(composerAction({ ...empty, images: 1 }, true)).toBe('send')
    expect(composerAction({ ...empty, files: 1 }, true)).toBe('send')
    expect(composerAction({ ...empty, text: 'next' }, true)).toBe('send')
    expect(composerAction(empty, false)).toBe('send')
  })

  it('always offers a way to the options where the chat has them', () => {
    for (const shape of ['pill', 'box']) {
      for (const chips of [0, 1, 3]) expect(optionsEntry(shape, chips, true)).not.toBe('')
    }
    expect(optionsEntry('pill', 2, true)).toBe('button')
    expect(optionsEntry('box', 2, true)).toBe('chips')
    expect(optionsEntry('box', 0, true)).toBe('chip')
    expect(optionsEntry('pill', 2, false)).toBe('')
    expect(optionsEntry('box', 2, false)).toBe('')
  })
})

function conversation(fields: JsonRecord = {}): Conversation {
  const parsed = parseConversation({ id: 'conversation', title: '', agent: 'codex', projectPaths: ['/project'], sessionId: 'session', updatedAt: 0, chat: { turn: 'idle' }, ...fields })
  if (parsed === null) throw new Error('unreadable conversation')
  return parsed
}

describe('what a conversation\'s options sheet lets the user change', () => {
  it('leaves an idle agent free, and its next start before it runs', () => {
    expect(optionLocks(conversation(), true, false)).toEqual({ permissionMode: false, model: false, note: '' })
    expect(optionLocks(conversation({ chat: null }), false, false)).toEqual({ permissionMode: false, model: false, note: '' })
    expect(optionsNoteText('options_after_turn')).toBe(STRINGS.get('options_after_turn'))
    expect(optionsNoteText('')).toBe('')
  })

  it('takes a mode but not a model while a turn runs, where the agent allows it', () => {
    expect(optionLocks(conversation({ chat: { turn: 'running' } }), true, false)).toEqual({ permissionMode: false, model: true, note: 'options_after_turn' })
    expect(optionLocks(conversation({ agent: 'gemini', chat: { turn: 'running' } }), true, false)).toEqual({ permissionMode: true, model: true, note: 'options_after_turn' })
  })

  it('knows which agents take a mode mid-turn, as their descriptors say', () => {
    expect(AGENT_KINDS.filter((agent) => takesOptionsWhileBusy(agent))).toEqual(AGENT_KINDS.filter((agent) => agentDescriptor(agent).capabilities.optionsWhileBusy))
  })

  it('allows a model between turns, and locks everything while switching', () => {
    expect(optionLocks(conversation({ chat: { turn: 'running', betweenTurns: true } }), true, false).model).toBe(false)
    expect(optionLocks(conversation(), true, true)).toEqual({ permissionMode: true, model: true, note: 'options_updating' })
  })

  it('keeps a task or team the owner of its options', () => {
    const owned: JsonRecord[] = [{ squadRunId: 'run' }, { parentConversationId: 'parent' }, { workspaceReadOnly: true }]
    for (const fields of owned) {
      expect(optionLocks(conversation(fields), true, false)).toMatchObject({ permissionMode: true, model: true, note: 'options_managed' })
    }
  })

  it('leaves a team member\'s mode the user\'s where the computer takes it, and its model the team\'s', () => {
    const member = conversation({ squadRunId: 'run' })
    expect(memberModeSwitchable(member, true)).toBe(true)
    expect(optionLocks(member, true, false, true)).toEqual({ permissionMode: false, model: true, note: 'options_team_model' })
    expect(offeredPermissionModes(member, ['ask', 'acceptEdits', 'plan', 'bypass'], true)).toEqual(['ask', 'acceptEdits', 'bypass'])
    expect(memberModeSwitchable(member, false)).toBe(false)
    expect(memberModeSwitchable(conversation({ squadRunId: 'run', workspaceReadOnly: true }), true)).toBe(false)
    expect(memberModeSwitchable(conversation({ squadRunId: 'run', parentConversationId: 'parent' }), true)).toBe(false)
    expect(memberModeSwitchable(conversation(), true)).toBe(false)
  })

  it('offers a team the modes protocol says a team runs in', () => {
    const all = ['ask', 'acceptEdits', 'plan', 'auto', 'readOnly', 'bypass']
    expect(offeredPermissionModes(conversation({ squadRunId: 'run' }), all, true)).toEqual(squadTeamModes(true))
  })

  it('offers a helper any mode but planning', () => {
    const modes = ['ask', 'acceptEdits', 'plan']
    expect(offeredPermissionModes(conversation(), modes)).toEqual(modes)
    expect(offeredPermissionModes(conversation({ helperOf: 'parent' }), modes)).toEqual(['ask', 'acceptEdits'])
  })

  it('shows a pick at once, until the computer reports something new', () => {
    expect(shownOption(null, 'ask')).toBe('ask')
    expect(shownOption({ value: 'auto', reported: 'ask' }, 'ask')).toBe('auto')
    expect(shownOption({ value: 'auto', reported: 'ask' }, 'auto')).toBe('auto')
    expect(shownOption({ value: 'auto', reported: 'ask' }, 'plan')).toBe('plan')
  })
})

describe('the provider choice', () => {
  const provider = (changes: JsonRecord = {}): ModelProvider => {
    const parsed = parseProvider({ id: 'p1', name: 'P', anthropic: { baseUrl: 'https://a.example.com' }, openai: null, agents: ['claude'], hasKey: true, ...changes })
    if (parsed === null) throw new Error('unreadable provider')
    return parsed
  }

  it('serves an agent only from providers with a key that run it', () => {
    const list = [provider(), provider({ id: 'p2', hasKey: false }), provider({ id: 'p3', agents: ['codex'] })]
    expect(servingProviders(list, 'claude').map((each) => each.id)).toEqual(['p1'])
    expect(servingProviders(list, 'codex')).toEqual([])
  })

  it('hides when only the agent\'s own configuration applies, but keeps a provider gone since', () => {
    expect(providerChoiceShown(null, [])).toBe(false)
    expect(providerChoiceShown(null, [provider()])).toBe(true)
    expect(providerChoiceShown('p-gone', [])).toBe(true)
  })
})

describe('the user message\'s quotes', () => {
  it('draws the to-do hand-over as a quote and its ask', () => {
    expect(messageBlocks('> 补一条发布前的检查\n\n请处理这一项待办，做完后在待办里把它勾掉。')).toEqual([
      { kind: 'quote', text: '补一条发布前的检查' },
      { kind: 'text', text: '请处理这一项待办，做完后在待办里把它勾掉。' }
    ])
  })

  it('keeps the draft written before a hand-over, and a quote of several lines whole', () => {
    expect(messageBlocks('先看这个\n\n> 第一行\n>\n> 第三行\n\n请处理')).toEqual([
      { kind: 'text', text: '先看这个' },
      { kind: 'quote', text: '第一行\n\n第三行' },
      { kind: 'text', text: '请处理' }
    ])
  })

  it('leaves a > inside a line, or inside a fenced code block, as text', () => {
    expect(messageBlocks('when a > b, swap them')).toEqual([{ kind: 'text', text: 'when a > b, swap them' }])
    expect(messageBlocks('ls -la >out.txt\nthen read it')).toEqual([{ kind: 'text', text: 'ls -la >out.txt\nthen read it' }])
    const message = '看看这段输出：\n```\n> npm test\nok\n```\n怎么回事'
    expect(messageBlocks(message)).toEqual([{ kind: 'text', text: message }])
  })

  it('keeps a message without quotes as one block, as written', () => {
    expect(messageBlocks('  indented\nsecond line')).toEqual([{ kind: 'text', text: '  indented\nsecond line' }])
    expect(messageBlocks('')).toEqual([])
  })

  it('reads the desktop\'s quoted passages as protocol does', () => {
    const messages = [
      '<!-- quote 1 from item:s/a -->\n> 第一段\n> 第二行\n\n这里不对\n\n\n请改一下',
      '<!-- quote 1 -->\n> 只有引用\n\n\n<!-- quote 2 from item:s/b -->\n> 另一段\n\n\n正文',
      '> 普通的引用\n正文',
      ''
    ]
    for (const message of messages) expect(parseQuotes(message)).toEqual(protocolParseQuotes(message))
  })
})

const item = (id: string, done: boolean, owner: 'user' | 'agent' = 'user') => ({ id, text: id, owner, done })
const group = (id: string, items: ReturnType<typeof item>[]): TodoGroup => ({ id, title: id, note: null, items, updatedAt: 1 })

describe('a conversation\'s to-dos on the phone', () => {
  const groups = [
    group('g1', [item('a', false), item('b', true, 'agent'), item('c', false, 'agent')]),
    group('g2', [item('d', true), item('e', true)])
  ]

  it('counts on the chip only what falls to the person, and says so when only an agent\'s are left', () => {
    expect(openOwnedCount(groups, 'user')).toBe(1)
    expect(openOwnedCount(groups, 'agent')).toBe(1)
    expect(todoChipValue(groups)).toBe('1')
    const agentsOnly = [group('g1', [item('a', true), item('c', false, 'agent'), item('f', false, 'agent')])]
    expect(todoChipValue(agentsOnly)).toBe(fill(STRINGS.get('todos_agent_only')!, [2]))
    expect(todoChipValue([groups[1]!])).toBe(STRINGS.get('todos_all_finished'))
  })

  it('splits the open side into the person\'s and the agent\'s, each by group, a mixed group in both', () => {
    const mixed = [
      group('mine', [item('m1', false), item('m2', false)]),
      group('agents', [item('a1', false, 'agent')]),
      group('both', [item('b1', false), item('b2', false, 'agent'), item('b3', true, 'agent')]),
      group('done', [item('d1', true)])
    ]
    const shape = openSections(mixed).map((section) => [section.owner, section.count, section.views.map((view) => [view.group.id, view.items.map((each) => each.id)])])
    expect(shape).toEqual([
      ['user', 3, [['mine', ['m1', 'm2']], ['both', ['b1']]]],
      ['agent', 2, [['agents', ['a1']], ['both', ['b2']]]]
    ])
    expect(openSections([mixed[0]!]).map((section) => section.owner)).toEqual(['user'])
    expect(openSections([mixed[3]!])).toEqual([])
    expect(todoView(groups, 'done').map((view) => view.group.id)).toEqual(['g1', 'g2'])
  })

  it('hands an item over as a quote and the ask, after any draft', () => {
    const ask = STRINGS.get('todo_hand_over_ask')!
    expect(ask).toBe('请处理这一项待办，做完后在待办里把它勾掉。')
    expect(handOverDraft('', '  跑一遍发布\n\n核对版本号 ')).toBe(`> 跑一遍发布\n>\n> 核对版本号\n\n${ask}`)
    expect(handOverDraft('先看这个  \n', '跑测试')).toBe(`先看这个\n\n> 跑测试\n\n${ask}`)
    expect(handOverDraft('  \n', '跑测试')).toBe(`> 跑测试\n\n${ask}`)
    expect(messageBlocks(handOverDraft('先看这个', '跑一遍发布\n核对版本号'))).toEqual([
      { kind: 'text', text: '先看这个' },
      { kind: 'quote', text: '跑一遍发布\n核对版本号' },
      { kind: 'text', text: ask }
    ])
  })

  it('lays ticks on their way over the list, an item or a whole group', () => {
    const one = withChecks(groups, [{ groupId: 'g1', itemId: 'a', done: true }])
    expect(one[0]!.items.map((each) => each.done)).toEqual([true, true, false])
    expect(one[1]).toBe(groups[1])
    const whole = withChecks(groups, [{ groupId: 'g2', itemId: null, done: false }])
    expect(whole[1]!.items.every((each) => !each.done)).toBe(true)
    expect(withChecks(groups, [])).toEqual(groups)
  })

  it('keeps one tick per thing, a group\'s replacing its items\'', () => {
    let checks = addCheck([], { groupId: 'g1', itemId: 'a', done: true })
    checks = addCheck(checks, { groupId: 'g1', itemId: 'a', done: false })
    expect(checks).toEqual([{ groupId: 'g1', itemId: 'a', done: false }])
    checks = addCheck(checks, { groupId: 'g1', itemId: null, done: true })
    expect(checks).toEqual([{ groupId: 'g1', itemId: null, done: true }])
  })
})

describe('an approval\'s whole command', () => {
  it('comes from the call it asks about, not its cut title', () => {
    const at = { stageId: 's', revision: 0, at: 1 }
    const items = parseChatItems([
      { ...at, id: 't1', kind: 'tool', name: 'Bash', title: 'npm test…', input: 'npm test\nnpm run lint', status: 'running', output: null, diffs: [] },
      { ...at, id: 'a1', kind: 'approval', requestId: 'r', tool: 'Bash', title: 'npm test…', detail: null, decisions: ['allow', 'deny'], resolution: null, toolItemId: 't1' },
      { ...at, id: 'a2', kind: 'approval', requestId: 'r2', tool: 'Bash', title: 'ls', detail: null, decisions: ['allow', 'deny'], resolution: null }
    ])
    expect(approvalTool(items, items[1]!)?.input).toBe('npm test\nnpm run lint')
    expect(approvalTool(items, items[2]!)).toBeNull()
  })
})

describe('the chat\'s title', () => {
  it('says how full the context is, tinted as it nears full, or the tokens alone without a window', () => {
    expect(contextUse(null, 1000)).toBeNull()
    expect(contextUse(100, 1000)).toEqual({ text: '上下文 10%', tone: 'quiet' })
    expect(contextUse(600, 1000)).toEqual({ text: '上下文 60%', tone: 'warning' })
    expect(contextUse(850, 1000)).toEqual({ text: '上下文 85%', tone: 'danger' })
    expect(contextUse(2000, 1000)).toEqual({ text: '上下文 100%', tone: 'danger' })
    expect(contextUse(1200, null)).toEqual({ text: '上下文 1.2k', tone: 'quiet' })
  })
})
