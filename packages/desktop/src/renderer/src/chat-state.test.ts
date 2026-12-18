import { beforeEach, describe, expect, it, vi } from 'vitest'
import { branchSwitchMessage, ChatItem, delegationWritingMessage, handoffMessage, type ConversationStage } from '@antumi/protocol'
import {
  appendText,
  chatBlocks,
  disclosuresOfTools,
  finalReplies,
  flushChatDeltas,
  mergeItems,
  pathShortener,
  prependChatPage,
  previousTodos,
  questionAnswers,
  thoughtDurations,
  todoChange,
  receiveChatDelta,
  receiveChatItems,
  saidText,
  setChatPage,
  stageAgents,
  timeline,
  useChat
} from './chat-state'

const text = (id: string, value: string, stageId = 'chat-stage', revision = 1): ChatItem =>
  ({ id, stageId, revision, at: 0, kind: 'assistant', text: value, streaming: false }) as const
const stage = (id: string, startedAt: number): ConversationStage => ({
  id, conversationId: 'c', agent: 'claude', providerSessionId: null, sessionId: null, receivedSequence: 0,
  startedAt, endedAt: null, exitCode: null
})

describe('chat items', () => {
  beforeEach(() => useChat.setState({}, true))

  it('replaces a known item where it stands and adds a new one last', () => {
    const merged = mergeItems([text('a', 'one'), text('b', 'two')], [text('a', 'one, revised', 'chat-stage', 2), text('c', 'three')])
    expect(merged.map((item) => item.kind === 'assistant' && item.text)).toEqual(['one, revised', 'two', 'three'])
  })

  it('replaces an imported stage in source order without moving later stages or loading older pages', () => {
    const before = text('old', 'Old reply', 'imported')
    const tail = text('tail', 'Later conversation', 'later')
    setChatPage('c', { items: [before, tail], before: 'older-page' })
    receiveChatItems('c', [text('a', 'First source message', 'imported'), text('old', 'Completed reply', 'imported', 2)], 'imported')
    expect(useChat.getState().c).toEqual({ items: [text('a', 'First source message', 'imported'), text('old', 'Completed reply', 'imported', 2), tail], before: 'older-page' })
    receiveChatItems('c', [text('hidden', 'Not on this page', 'hidden')], 'hidden')
    expect(useChat.getState().c?.items).toHaveLength(3)
  })

  it('streams text onto the item it names and ignores one it does not hold', () => {
    expect(appendText([text('a', 'he')], 'chat-stage', 'a', 'llo')).toEqual([text('a', 'hello')])
    expect(appendText([text('a', 'he')], undefined, 'a', 'llo')).toEqual([text('a', 'hello')])
    expect(appendText([text('a', 'he')], 'chat-stage', 'missing', 'x')).toEqual([text('a', 'he')])
    expect(appendText([text('a', 'he')], 'other-stage', 'a', 'x')).toEqual([text('a', 'he')])
  })

  it('keeps apart items two stages gave the same id', () => {
    const merged = mergeItems([text('n:1', 'first stage', 'stage-1')], [text('n:1', 'second stage', 'stage-2')])
    expect(merged.map((item) => item.kind === 'assistant' && item.text)).toEqual(['first stage', 'second stage'])
  })

  it('keeps only conversations a view watches, and puts an older page in front', () => {
    receiveChatItems('c', [text('a', 'ignored')])
    expect(useChat.getState().c).toBeUndefined()
    setChatPage('c', { items: [text('b', 'new')], before: 'stage-0' })
    receiveChatDelta('c', 'chat-stage', 'b', '!')
    prependChatPage('c', { items: [text('a', 'old'), text('b', 'stale')], before: null })
    expect(useChat.getState().c).toEqual({ items: [text('a', 'old'), text('b', 'new!')], before: null })
  })
})

describe('streamed deltas', () => {
  beforeEach(() => {
    flushChatDeltas()
    useChat.setState({ c: { items: [text('a', 'he'), text('b', 'x')], before: null } }, true)
  })

  it('are gathered and applied together, in order, once the flush comes', () => {
    vi.useFakeTimers()
    try {
      const before = useChat.getState().c
      receiveChatDelta('c', 'chat-stage', 'a', 'l')
      receiveChatDelta('c', 'chat-stage', 'a', 'lo')
      receiveChatDelta('c', 'chat-stage', 'b', 'y')
      receiveChatDelta('c', 'chat-stage', 'a', '!')
      expect(useChat.getState().c).toBe(before)
      vi.runAllTimers()
      expect(useChat.getState().c?.items).toEqual([text('a', 'hello!'), text('b', 'xy')])
    } finally {
      vi.useRealTimers()
    }
  })

  it('land before anything else that changes the chat', () => {
    receiveChatDelta('c', 'chat-stage', 'a', 'llo')
    receiveChatItems('c', [text('a', 'hello, revised', 'chat-stage', 2)])
    receiveChatDelta('c', 'chat-stage', 'a', '!')
    flushChatDeltas()
    expect(useChat.getState().c?.items[0]).toEqual(text('a', 'hello, revised!', 'chat-stage', 2))
  })
})

describe('saidText', () => {
  it('keeps of a handoff only what the user added, and any other message whole', () => {
    expect(saidText(handoffMessage('/k/sessions/c/handoffs/h.md', '先跑测试'))).toBe('先跑测试')
    expect(saidText(handoffMessage('/k/sessions/c/handoffs/h.md'))).toBe('')
    expect(saidText('请先阅读 README')).toBe('请先阅读 README')
  })

  it('drops the note of a branch switch, so the quotes after it still open the message', () => {
    const said = '<!-- quote 1 from item:s/r1 -->\n> 原话\n\n为什么？'
    expect(saidText(branchSwitchMessage(['app 现在在分支 main'], said))).toBe(said)
  })

  it('drops the note that a delegated member is editing, alone or before a branch switch\'s', () => {
    const said = '<!-- quote 1 from item:s/r1 -->\n> 原话\n\n为什么？'
    expect(saidText(delegationWritingMessage(['Developer 在 /work/app'], said))).toBe(said)
    expect(saidText(delegationWritingMessage(['Developer 在 /work/app'], branchSwitchMessage(['app 现在在分支 main'], said)))).toBe(said)
  })
})

describe('stageAgents', () => {
  const state = (stageId: string, model: string | null, effort: string | null) => ChatItem.parse({
    id: 'state', stageId, revision: 1, at: 0, kind: 'state', permissionMode: null, permissionModes: [], model, effort, queued: null,
    models: [{ id: 'claude-haiku-4-5', label: 'Haiku 4.5', description: null, efforts: [], isDefault: false }], context: null, todos: [], activity: null
  })

  it('names each stage by the agent that ran it and the model it last reported, by label', () => {
    const codex = { ...stage('s2', 2), agent: 'codex' as const }
    const agents = stageAgents([stage('s1', 1), codex], [state('s1', 'claude-haiku-4-5', null), state('s2', 'gpt-6', 'high')])
    expect(agents.get('s1')).toEqual({ agent: 'claude', model: 'Haiku 4.5', effort: null })
    expect(agents.get('s2')).toEqual({ agent: 'codex', model: 'gpt-6', effort: 'high' })
  })

  it('knows a stage that reported no state by its agent alone', () => {
    expect(stageAgents([stage('s1', 1)], []).get('s1')).toEqual({ agent: 'claude', model: null, effort: null })
  })
})

describe('pathShortener', () => {
  it('reads paths relative to the project, naming the project when there are several', () => {
    expect(pathShortener(['/work/api'])('Edit /work/api/src/app.ts')).toBe('Edit src/app.ts')
    const both = pathShortener(['/work/api', '/work/api-web'])
    expect(both('/work/api-web/index.ts, /work/api/main.ts')).toBe('api-web/index.ts, api/main.ts')
    expect(both('/elsewhere/file')).toBe('/elsewhere/file')
    expect(pathShortener(['C:\\work\\api'])('Edit C:\\work\\api\\src\\app.ts and C:\\work\\api/b.ts')).toBe('Edit src\\app.ts and b.ts')
  })

  it('strips a root only where a path starts, never from inside a longer path', () => {
    const shorten = pathShortener(['/tmp/home/workspace'])
    expect(shorten('/private/tmp/home/workspace/notes.md')).toBe('notes.md')
    expect(shorten('/other/tmp/home/workspace/notes.md')).toBe('/other/tmp/home/workspace/notes.md')
    expect(shorten('../tmp/home/workspace/notes.md')).toBe('../tmp/home/workspace/notes.md')
    expect(shorten('Edit "/tmp/home/workspace/a.md" and /tmp/home/workspace/b.md')).toBe('Edit "a.md" and b.md')
  })

  it('treats the macOS /private alias as the same folder, whichever spelling the root has', () => {
    expect(pathShortener(['/tmp/home/ws'])('/private/tmp/home/ws/notes.md')).toBe('notes.md')
    expect(pathShortener(['/private/tmp/home/ws'])('/tmp/home/ws/notes.md')).toBe('notes.md')
    expect(pathShortener(['/private/var/folders/ws'])('/var/folders/ws/a/b.ts')).toBe('a/b.ts')
    expect(pathShortener(['/var/folders/ws', '/work/api'])('/private/var/folders/ws/a.ts')).toBe('ws/a.ts')
  })

  it('shows a path outside the root in full', () => {
    const shorten = pathShortener(['/tmp/home/workspace'])
    expect(shorten('/private/tmp/elsewhere/notes.md')).toBe('/private/tmp/elsewhere/notes.md')
    expect(shorten('/tmp/home/workspace-2/notes.md')).toBe('/tmp/home/workspace-2/notes.md')
    expect(pathShortener(['/work/api'])('/private/work/api/notes.md')).toBe('/private/work/api/notes.md')
  })
})

describe('timeline', () => {
  it('keeps each stage in source order when stages are interleaved in the input', () => {
    const items = [text('unknown-1', '', 'unknown'), text('b1', '', 'b'), text('a1', '', 'a'), text('unknown-2', '', 'unknown'), text('b2', '', 'b'), text('a2', '', 'a')]
    const entries = timeline([stage('a', 1), stage('b', 2)], items)
    expect(entries.flatMap((entry) => entry.kind === 'item' ? [entry.item.id] : [])).toEqual(['a1', 'a2', 'b1', 'b2', 'unknown-1', 'unknown-2'])
  })

  it('lays each stage out as its items, and one that began after the list was read last', () => {
    const entries = timeline([stage('chat-stage', 1)], [text('a', 'reply'), text('late', 'next stage', 'unknown-stage')])
    expect(entries.map((entry) => (entry.kind === 'stage' ? `stage:${entry.stage.id}` : `item:${entry.item.id}`)))
      .toEqual(['stage:chat-stage', 'item:a', 'item:late'])
  })

  it('marks no divider where the same agent started again', () => {
    const restarted = [stage('chat-stage', 1), stage('again', 2), { ...stage('codex', 3), agent: 'codex' as const }]
    expect(timeline(restarted, []).map((entry) => entry.kind === 'stage' && entry.stage.id)).toEqual(['chat-stage', 'codex'])
  })

  it('marks one where a redo starts the task over with the same agent', () => {
    const task = [stage('first', 1), stage('again', 2), stage('redone', 5)]
    expect(timeline(task, [], [4]).map((entry) => entry.kind === 'stage' && entry.stage.id)).toEqual(['first', 'redone'])
  })

  it('marks one where a task stops only planning and starts its work', () => {
    const task = [{ ...stage('plan', 1), planOnly: true }, { ...stage('again', 2), planOnly: true }, { ...stage('work', 3), planOnly: false }]
    expect(timeline(task, []).map((entry) => entry.kind === 'stage' && entry.stage.id)).toEqual(['plan', 'work'])
  })
})

describe('questionAnswers', () => {
  const question = {
    id: 'q', header: '语言', question: '用哪些语言？', multiSelect: true,
    options: [{ label: 'Go', description: null }, { label: 'TypeScript', description: null }]
  }

  it('presents Cursor option ids as labels, including options with identical labels', () => {
    const native = { ...question, options: [{ id: 'one', label: 'Same', description: null }, { id: 'two', label: 'Same', description: null }] }
    expect(questionAnswers(native, ['two', 'custom answer'])).toEqual([{ text: 'Same', typed: false }, { text: 'custom answer', typed: true }])
  })

  it('tells the options picked from words of the user\'s own', () => {
    expect(questionAnswers(question, ['Go', 'Rust'])).toEqual([{ text: 'Go', typed: false }, { text: 'Rust', typed: true }])
  })

  it('reads the one string Claude hands back as the options it starts with, then what was typed', () => {
    expect(questionAnswers(question, ['Go, TypeScript, Rust, Zig'])).toEqual([
      { text: 'Go', typed: false },
      { text: 'TypeScript', typed: false },
      { text: 'Rust, Zig', typed: true }
    ])
    expect(questionAnswers(question, ['Go, TypeScript'])).toEqual([{ text: 'Go', typed: false }, { text: 'TypeScript', typed: false }])
  })
})

describe('chatBlocks', () => {
  const base = { stageId: 'chat-stage', revision: 1, at: 0 }
  const user = (id: string): ChatItem => ({ ...base, id, kind: 'user', text: 'go', images: [] })
  const reply = (id: string): ChatItem => ({ ...base, id, kind: 'assistant', text: id, streaming: false })
  const tool = (id: string, name = 'Read', diffs: { path: string; change: 'update'; patch: string }[] = []): Extract<ChatItem, { kind: 'tool' }> =>
    ({ ...base, id, kind: 'tool', name, title: id, input: null, status: 'done', output: null, diffs })
  const thought = (id: string, value: string): ChatItem => ({ ...base, id, kind: 'reasoning', text: value, streaming: false })
  const turn = (id: string): ChatItem => ({ ...base, id, kind: 'turn', state: 'completed', error: null, durationMs: 70_800 })
  const blocksOf = (items: ChatItem[]) => chatBlocks(items.map((item) => ({ kind: 'item' as const, item })))
  const shape = (blocks: ReturnType<typeof chatBlocks>): unknown[] => blocks.map((block) =>
    block.kind === 'tools' || block.kind === 'browser' || block.kind === 'previews' ? `${block.kind}:${block.tools.map((each) => each.id).join('+')}`
      : block.kind === 'edits' ? `edits:${block.path}:${block.tools.map((each) => each.id).join('+')}`
      : block.kind === 'agents' ? `agents:${block.tools.map((each) => each.id).join('+')}`
      : block.kind === 'fold' ? { fold: shape(block.blocks) }
      : block.kind === 'changes' ? { changes: block.files }
      : block.kind === 'delegation' || block.kind === 'teamDelegation' || block.kind === 'taskDelegation' ? { delegation: block.calls.map((call) => call.id) }
      : block.entry.kind === 'item' ? block.entry.item.id : block.key)

  it('runs calls made one after another together, a change to files on its own card', () => {
    const edit = tool('e', 'Edit', [{ path: 'a.ts', change: 'update', patch: '+x' }])
    expect(shape(blocksOf([user('u'), tool('a'), tool('b', 'Bash'), edit, tool('c'), reply('r')])))
      .toEqual(['u', 'tools:a+b', 'e', 'tools:c', 'r'])
  })

  it('collects browser history across commands and narration, leaving screenshots separate', () => {
    const shot = { ...tool('shot', 'mcp__antumi__browser_screenshot'), images: [{ id: `${'a'.repeat(64)}.png`, width: 2, height: 1 }] }
    const items = [user('u'), tool('open', 'mcp__antumi__browser_navigate'), tool('cmd', 'Bash'), reply('checking'),
      tool('click', 'antumi.browser_click'), shot, tool('refresh', 'antumi.browser_navigate'), reply('answer')]
    expect(shape(blocksOf(items))).toEqual(['u', 'tools:cmd', 'checking', 'shot', 'browser:open+click+refresh', 'answer'])
    const browser = blocksOf(items).find((block) => block.kind === 'browser')
    expect(browser?.key).toBe('browser:item:chat-stage/open')
    expect(items).toHaveLength(8)
  })

  it('keeps browser entry points visible after completion without counting them twice in the work fold', () => {
    const items = [user('u'), { ...tool('open', 'antumi.browser_navigate'), at: 100 },
      { ...tool('cmd'), at: 200 }, { ...tool('click', 'antumi.browser_click'), at: 300 },
      { ...reply('answer'), at: 400 }, { ...turn('end'), at: 500 }]
    expect(shape(blocksOf(items))).toEqual(['u', { fold: ['tools:cmd'] }, 'browser:open+click', 'answer', 'end'])
    expect(blocksOf(items).find((block) => block.kind === 'fold')).toMatchObject({ steps: 1, workMs: 200 })
    expect(shape(chatBlocks(items.map((item) => ({ kind: 'item' as const, item })), { foldTurns: false })))
      .toEqual(['u', 'tools:cmd', 'browser:open+click', 'answer', 'end'])
  })

  it('gives a background command a line of its own, kept out of the fold while it runs or once its limit stopped it', () => {
    const background = (id: string, changes: Partial<Extract<ChatItem, { kind: 'tool' }>> = {}) => ({ ...tool(id, 'Bash'), background: true, status: 'running' as const, ...changes })
    const items = (bg: ChatItem) => [user('u'), { ...tool('a', 'Bash'), at: 100 }, { ...bg, at: 150 }, { ...tool('b', 'Bash'), at: 200 }, { ...reply('answer'), at: 400 }, { ...turn('end'), at: 500 }]
    expect(shape(blocksOf(items(background('dev'))))).toEqual(['u', { fold: ['tools:a', 'tools:b'] }, 'tools:dev', 'answer', 'end'])
    expect(shape(blocksOf(items(background('dev', { status: 'interrupted', stopReason: 'timeLimit' })))))
      .toEqual(['u', { fold: ['tools:a', 'tools:b'] }, 'tools:dev', 'answer', 'end'])
    const done = blocksOf(items(background('dev', { status: 'done' })))
    expect(shape(done)).toEqual(['u', { fold: ['tools:a', 'tools:dev', 'tools:b'] }, 'answer', 'end'])
    expect(disclosuresOfTools(done).get('chat-stage/dev')).toEqual(['fold:item:chat-stage/end'])
  })

  it('collects multi-tool run disclosures both outside and inside turn folds', () => {
    const tool = (id: string, name: string): ChatItem => ({
      id, stageId: 's', revision: 1, at: 1, kind: 'tool', name, title: '', input: null, status: 'done', output: null, diffs: []
    })
    const topRun = chatBlocks([
      { kind: 'item', item: { id: 'u', stageId: 's', revision: 1, at: 1, kind: 'user', text: 'hi', images: [] } },
      { kind: 'item', item: { id: 'a', stageId: 's', revision: 1, at: 2, kind: 'assistant', text: 'answer', streaming: false } },
      { kind: 'item', item: tool('list', 'mcp__antumi__user_todo_list') },
      { kind: 'item', item: tool('add', 'mcp__antumi__user_todo_add') },
      { kind: 'item', item: { id: 'end', stageId: 's', revision: 1, at: 3, kind: 'turn', state: 'completed', error: null, durationMs: null, usage: null } }
    ], { foldTurns: true })
    expect(disclosuresOfTools(topRun).get('s/add')).toEqual(['run:s/list'])

    const foldedRun = chatBlocks([
      { kind: 'item', item: { id: 'u', stageId: 's', revision: 1, at: 1, kind: 'user', text: 'hi', images: [] } },
      { kind: 'item', item: tool('list', 'mcp__antumi__user_todo_list') },
      { kind: 'item', item: tool('add', 'mcp__antumi__user_todo_add') },
      { kind: 'item', item: { id: 'a', stageId: 's', revision: 1, at: 2, kind: 'assistant', text: 'done', streaming: false } },
      { kind: 'item', item: { id: 'end', stageId: 's', revision: 1, at: 3, kind: 'turn', state: 'completed', error: null, durationMs: null, usage: null } }
    ], { foldTurns: true })
    expect(disclosuresOfTools(foldedRun).get('s/add')).toEqual(['fold:item:s/end', 'run:s/list'])
  })

  it('keeps a preview the agent showed with the answer, out of the fold and its steps', () => {
    const items = [user('u'), { ...tool('a'), at: 100 }, { ...tool('p', 'mcp__antumi__show_preview'), at: 200 },
      { ...tool('b', 'Bash'), at: 300 }, { ...tool('q', 'antumi.show_preview'), at: 350 }, { ...reply('answer'), at: 400 }, { ...turn('end'), at: 500 }]
    expect(shape(blocksOf(items))).toEqual(['u', { fold: ['tools:a', 'tools:b'] }, 'p', 'q', 'answer', 'end'])
    expect(blocksOf(items).find((block) => block.kind === 'fold')).toMatchObject({ steps: 2 })
  })

  it('shows files shown back to back as one set, and a set the agent sent as it came', () => {
    const shown = (id: string, input: object) => ({ ...tool(id, 'mcp__antumi__show_preview'), input: JSON.stringify(input) })
    const set = shown('s', { files: [{ path: '/c.png' }, { path: '/d.png' }] })
    const items = [user('u'), shown('p', { path: '/a.png' }), shown('q', { path: '/b.png' }), shown('r', { path: '/b.html' }), set, shown('t', { path: '/e.png' }), { ...reply('answer'), at: 400 }, { ...turn('end'), at: 500 }]
    expect(shape(blocksOf(items))).toEqual(['u', 'previews:p+q+r', 's', 't', 'answer', 'end'])
  })

  it('keeps a picture Codex drew with the answer, and folds one that never came', () => {
    const drawn = { ...tool('drawn', 'imageGeneration'), title: '/tmp/generated/drawn.png', at: 200 }
    const lost = { ...tool('lost', 'imageGeneration'), status: 'failed' as const, at: 250 }
    const items = [user('u'), { ...tool('a'), at: 100 }, drawn, lost, { ...reply('answer'), at: 400 }, { ...turn('end'), at: 500 }]
    expect(shape(blocksOf(items))).toEqual(['u', { fold: ['tools:a', 'lost'] }, 'drawn', 'answer', 'end'])
  })

  it('groups third-party browser calls while keeping commands and returned screenshots separate', () => {
    const shot = { ...tool('shot', 'playwright.browser_take_screenshot'), images: [{ id: `${'a'.repeat(64)}.png`, width: 2, height: 1 }] }
    const display = { server: 'Cursor in Edge', name: 'Click' }
    const items = [user('u'), tool('open', 'mcp__claude-in-chrome__navigate'), tool('cmd', 'Bash'),
      { ...tool('click', 'other'), display }, shot, tool('text', 'codex_in_chrome.get_page_text')]
    expect(shape(blocksOf(items))).toEqual(['u', 'tools:cmd', 'shot', 'browser:open+click+text'])
  })

  it('does not promote narration before the last browser operation to the final answer', () => {
    expect(shape(blocksOf([user('u'), tool('open', 'antumi.browser_navigate'), reply('checking'),
      tool('click', 'antumi.browser_click'), turn('end')])))
      .toEqual(['u', { fold: ['checking'] }, 'browser:open+click', 'end'])
  })

  it('does not merge browser histories across users, turn endings or stages', () => {
    const open = (id: string) => tool(id, 'antumi.browser_navigate')
    expect(shape(blocksOf([user('u'), open('a'), turn('t'), open('b'), user('u2'), open('c'),
      { ...open('d'), stageId: 'next' }])))
      .toEqual(['u', 'browser:a', 't', 'browser:b', 'u2', 'browser:c', 'browser:d'])
    expect(shape(chatBlocks([
      { kind: 'item', item: open('a') }, { kind: 'stage', stage: stage('next', 1) },
      { kind: 'item', item: { ...open('b'), stageId: 'next' } }
    ]))).toEqual(['browser:a', 'stage:next', 'browser:b'])
  })

  it('retains running, failed and denied browser calls in inspectable history', () => {
    const navigate = tool('open', 'antumi.browser_navigate')
    const calls = [navigate, { ...navigate, id: 'running', status: 'running' as const },
      { ...navigate, id: 'failed', status: 'failed' as const }, { ...navigate, id: 'denied', status: 'denied' as const }]
    expect(blocksOf(calls)).toEqual([{ kind: 'browser', key: 'browser:item:chat-stage/open', tools: calls }])
  })

  it('gives a call that looked at a picture, or brought one back, a card of its own', () => {
    const read = { ...tool('/tmp/shot.png'), id: 'p' }
    const shot = { ...tool('s', 'mcp__playwright__screenshot'), images: [{ id: `${'a'.repeat(64)}.png`, width: 2, height: 1 }] }
    expect(shape(blocksOf([user('u'), tool('a'), read, tool('b'), shot, tool('c'), reply('r')])))
      .toEqual(['u', 'tools:a', 'p', 'tools:b', 's', 'tools:c', 'r'])
  })

  // The turn's own line follows the answer: how it ended reads there, the fold only how it worked.
  it('folds a finished turn\'s work behind one line and leaves its answer and ending in view', () => {
    expect(shape(blocksOf([user('u'), reply('looking'), thought('t', 'hm'), tool('a'), tool('b'), reply('answer'), turn('end')])))
      .toEqual(['u', { fold: ['looking', 't', 'tools:a+b'] }, 'answer', 'end'])
  })

  it('keeps an answer in view when the agent notes the user\'s to-dos after it', () => {
    // Claude Code: the summary, user_todo_add, then a line saying the to-dos are noted.
    expect(shape(blocksOf([user('u'), reply('looking'), tool('a', 'Bash'), reply('summary'), tool('todo', 'mcp__antumi__user_todo_add'), reply('noted'), turn('end')])))
      .toEqual(['u', { fold: ['looking', 'tools:a'] }, 'summary', 'tools:todo', 'noted', 'end'])
    // Codex names it antumi.user_todo_list; a to-do call before any answer is still work.
    expect(shape(blocksOf([user('u'), tool('list', 'antumi.user_todo_list'), tool('a', 'Bash'), reply('answer'), turn('end')])))
      .toEqual(['u', { fold: ['tools:list+a'] }, 'answer', 'end'])
    expect(shape(blocksOf([user('u'), tool('a', 'Bash'), tool('todo', 'mcp__antumi__user_todo_add'), reply('noted'), turn('end')])))
      .toEqual(['u', { fold: ['tools:a+todo'] }, 'noted', 'end'])
  })

  it('keeps an answer, and what the agent then kept in Antumi\'s memory for it, in view', () => {
    expect(shape(blocksOf([user('u'), tool('a', 'Bash'), reply('summary'), tool('kept', 'mcp__antumi__memory_save'), reply('noted'), turn('end')])))
      .toEqual(['u', { fold: ['tools:a'] }, 'summary', 'tools:kept', 'noted', 'end'])
    // With a to-do noted beside it, under Codex's names. One kept on the way to the answer, as an
    // agent told to remember does, is not tucked away with the work either.
    expect(shape(blocksOf([user('u'), tool('a', 'Bash'), reply('answer'), tool('todo', 'antumi.user_todo_add'), tool('dropped', 'antumi.memory_forget'), turn('end')])))
      .toEqual(['u', { fold: ['tools:a'] }, 'answer', 'tools:todo', 'tools:dropped', 'end'])
    expect(shape(blocksOf([user('u'), tool('kept', 'antumi.memory_save'), tool('a', 'Bash'), reply('answer'), turn('end')])))
      .toEqual(['u', { fold: ['tools:a'] }, 'tools:kept', 'answer', 'end'])
    expect(shape(blocksOf([user('u'), tool('kept', 'antumi.memory_save'), reply('answer'), turn('end')]))).toEqual(['u', 'tools:kept', 'answer', 'end'])
    // Each entry is a line of its own, never a count of calls; so is one left with an agent it calls.
    expect(shape(blocksOf([user('u'), reply('answer'), tool('one', 'antumi.memory_save'), tool('two', 'antumi.memory_save'), tool('note', 'mcp__antumi__antumi_agent_remember'), turn('end')])))
      .toEqual(['u', 'answer', 'tools:one', 'tools:two', 'tools:note', 'end'])
  })

  it('reads more than a few of a turn\'s memory calls as one run, where the last of them was', () => {
    const save = (id: string) => tool(id, 'antumi.memory_save')
    // A few are each a row of their own, wherever in the turn they were made.
    expect(shape(blocksOf([user('u'), save('1'), tool('a', 'Bash'), save('2'), reply('answer'), save('3'), turn('end')])))
      .toEqual(['u', { fold: ['tools:a'] }, 'tools:1', 'tools:2', 'answer', 'tools:3', 'end'])
    // One more and they are a single run, of every kind of memory call, that stays out of the fold.
    const many = [user('u'), save('1'), tool('a', 'Bash'), save('2'), tool('drop', 'antumi.memory_forget'), reply('answer'), tool('note', 'mcp__antumi__antumi_agent_remember'), turn('end')]
    expect(shape(blocksOf(many))).toEqual(['u', { fold: ['tools:a'] }, 'answer', 'tools:1+2+drop+note', 'end'])
    expect(shape(blocksOf([user('u'), save('1'), save('2'), save('3'), save('4'), tool('a', 'Bash'), reply('answer'), turn('end')])))
      .toEqual(['u', { fold: ['tools:a'] }, 'tools:1+2+3+4', 'answer', 'end'])
    // While the turn still runs, and where turns are not folded; keyed by its first call, so what
    // the user opened stays open as more arrive.
    const running = blocksOf([user('u'), save('1'), save('2'), tool('a', 'Bash'), save('3'), save('4'), { ...save('5'), status: 'running' as const }])
    expect(shape(running)).toEqual(['u', 'tools:a', 'tools:1+2+3+4+5'])
    expect(running.at(-1)?.key).toBe('tools:item:chat-stage/1')
    expect(shape(chatBlocks(many.map((item) => ({ kind: 'item', item })), { foldTurns: false }))).toEqual(['u', 'tools:a', 'answer', 'tools:1+2+drop+note', 'end'])
    // Counted a turn at a time: two turns of three are six rows.
    const three = (turnId: string) => [user(`u${turnId}`), save(`${turnId}1`), save(`${turnId}2`), save(`${turnId}3`), turn(`end${turnId}`)]
    expect(shape(blocksOf([...three('a'), ...three('b')]))).toEqual(['ua', 'tools:a1', 'tools:a2', 'tools:a3', 'enda', 'ub', 'tools:b1', 'tools:b2', 'tools:b3', 'endb'])
  })

  it('keeps an answer in view when the agent saves to its memory after it', () => {
    const memory = (id: string, path: string) => tool(id, 'Edit', [{ path, change: 'update', patch: '+x' }])
    const saved = memory('m', '/Users/me/.claude/projects/-Users-me-app/memory/MEMORY.md')
    const items = [user('u'), tool('a', 'Bash'), reply('summary'), tool('todo', 'mcp__antumi__user_todo_add'), saved, reply('saved'), turn('end')]
    const ofAgent = (agent: ConversationStage['agent']) => chatBlocks([{ kind: 'stage', stage: { ...stage('chat-stage', 0), agent } }, ...items.map((item) => ({ kind: 'item' as const, item }))])
    expect(shape(ofAgent('claude')).slice(1)).toEqual(['u', { fold: ['tools:a', 'm'] }, 'summary', 'tools:todo', 'saved', { changes: [expect.objectContaining({ path: saved.diffs[0]?.path })] }])
    expect(ofAgent('claude').find((block) => block.kind === 'changes')).toMatchObject({ reply: { text: 'saved' } })
    // Memory is the agent's own: the same edit by another agent is work.
    expect(shape(ofAgent('codex')).slice(1)).toEqual(['u', { fold: ['tools:a', 'summary', 'tools:todo', 'm'] }, 'saved', expect.anything()])
    // A project file edited after the answer is still work.
    const project = [user('u'), tool('a', 'Bash'), reply('summary'), memory('e', '/repo/src/memory/notes.md'), reply('done'), turn('end')]
    expect(shape(chatBlocks([{ kind: 'stage', stage: stage('chat-stage', 0) }, ...project.map((item) => ({ kind: 'item' as const, item }))])).slice(1, 4))
      .toEqual(['u', { fold: ['tools:a', 'summary', 'e'] }, 'done'])
  })

  it('measures the fold\'s work from its first call to the answer', () => {
    const at = (item: ChatItem, ms: number): ChatItem => ({ ...item, at: ms })
    const blocks = blocksOf([at(user('u'), 0), at(tool('a'), 1_000), at(tool('b'), 5_000), at(reply('answer'), 99_000), at(turn('end'), 100_000)])
    expect(blocks.find((block) => block.kind === 'fold')).toMatchObject({ steps: 2, workMs: 98_000 })
  })

  it('leaves a finished turn open when folding is off, still listing the files it changed', () => {
    const edit = tool('e', 'Edit', [{ path: 'a.ts', change: 'update', patch: '+x' }])
    const items = [user('u'), reply('looking'), tool('a'), edit, reply('answer'), turn('end')]
    expect(shape(chatBlocks(items.map((item) => ({ kind: 'item' as const, item })), { foldTurns: false })))
      .toEqual(['u', 'looking', 'tools:a', 'e', 'answer', { changes: [expect.objectContaining({ path: 'a.ts' })] }])
  })

  it('keeps a turn that did nothing but answer as it was, and one still running unfolded', () => {
    expect(shape(blocksOf([user('u'), reply('answer'), turn('end')]))).toEqual(['u', 'answer', 'end'])
    expect(shape(blocksOf([user('u'), tool('a'), reply('so far')]))).toEqual(['u', 'tools:a', 'so far'])
  })

  it('puts edits to one file made one after another on one card, and lists a turn\'s files under it', () => {
    const patch = (lines: string) => [{ path: 'a.ts', change: 'update' as const, patch: lines }]
    const items = [user('u'), tool('r'), tool('e1', 'Edit', patch('+x\n-y')), tool('e2', 'Edit', patch('+z')),
      tool('w', 'Write', [{ path: 'b.ts', change: 'update', patch: '+b' }]), reply('answer'), turn('end')]
    expect(shape(blocksOf(items))).toEqual([
      'u',
      { fold: ['tools:r', 'edits:a.ts:e1+e2', 'w'] },
      'answer',
      { changes: [{ path: 'a.ts', added: 2, removed: 1, change: 'update' }, { path: 'b.ts', added: 1, removed: 0, change: 'update' }] }
    ])
    const blocks = blocksOf(items)
    expect(blocks.find((block) => block.kind === 'changes')).toMatchObject({
      collapsible: true,
      turn: { id: 'end' },
      reply: { key: 'item:chat-stage/answer', text: 'answer' }
    })
  })

  it('groups subagents sent off together apart from the calls around them', () => {
    expect(shape(blocksOf([user('u'), tool('a'), tool('t1', 'Task'), tool('t2', 'Agent'), tool('b'), reply('r')])))
      .toEqual(['u', 'tools:a', 'agents:t1+t2', 'tools:b', 'r'])
    expect(shape(blocksOf([user('u'), tool('s1', 'spawnAgent'), tool('s2', 'spawnAgent'), reply('r')]))).toEqual(['u', 'agents:s1+s2', 'r'])
  })

  it('leaves where the context was compacted in view, and folds other info', () => {
    const notice = (id: string, text: string): ChatItem => ({ ...base, id, kind: 'notice', level: 'info', text })
    expect(shape(blocksOf([user('u'), notice('c', '对话上下文已压缩'), tool('a'), notice('i', '切换了模型'), reply('answer'), turn('end')])))
      .toEqual(['u', { fold: ['tools:a', 'i'] }, 'c', 'answer', 'end'])
  })

  it('leaves what the user was asked, and empty thinking, out of the fold', () => {
    const question: ChatItem = { ...base, id: 'q', kind: 'question', requestId: 'r', questions: [], answers: {}, resolution: 'answered' }
    expect(shape(blocksOf([user('u'), thought('empty', ' '), tool('a'), question, tool('b'), reply('answer'), turn('end')])))
      .toEqual(['u', { fold: ['tools:a', 'tools:b'] }, 'q', 'answer', 'end'])
  })
})

describe('finalReplies', () => {
  const base = { stageId: 'chat-stage', revision: 1, at: 0 }
  const assistant = (id: string): ChatItem => ({ ...base, id, kind: 'assistant', text: id, streaming: false })
  const tool = (id: string): ChatItem => ({ ...base, id, kind: 'tool', name: 'Read', title: id, input: null, status: 'done', output: null, diffs: [] })
  const turn = (id: string, state: 'completed' | 'interrupted'): ChatItem => ({ ...base, id, kind: 'turn', state, error: null, durationMs: 1 })
  const entries = (items: ChatItem[]) => items.map((item) => ({ kind: 'item' as const, item }))

  it('keeps copy for the final answer, not progress updates', () => {
    const replies = finalReplies(entries([assistant('progress'), tool('read'), assistant('answer'), { ...turn('end', 'completed'), at: 42 }]))
    expect([...replies]).toEqual([['item:chat-stage/answer', 42]])
  })

  it('does not call an interrupted or unfinished reply final', () => {
    expect([...finalReplies(entries([assistant('interrupted'), turn('end', 'interrupted')]))]).toEqual([])
    expect([...finalReplies(entries([assistant('still-running')]))]).toEqual([])
  })
})

describe('thoughtDurations', () => {
  it('ignores state and other stages, and does not skip a next item with an earlier timestamp', () => {
    const thought = (id: string, at: number, stageId = 's'): ChatItem => ({ id, stageId, revision: 1, at, kind: 'reasoning', text: '', streaming: false })
    const state = ChatItem.parse({ id: 'state', kind: 'state', stageId: 's', revision: 1, at: 2,
      permissionMode: null, permissionModes: [], model: null, models: [], effort: null,
      context: null, todos: [], activity: null, queued: null })
    const items = [thought('first', 1), state, thought('other', 5, 'other'), thought('second', 10), thought('backward', 9), { ...text('reply', '', 's'), at: 15 }]
    expect(thoughtDurations(items)).toEqual(new Map([['s/first', 9], ['s/backward', 6]]))
  })

  it('times a finished thought until the next thing in its stage, and not one still going', () => {
    const at = (id: string, kind: 'reasoning' | 'assistant', when: number, streaming = false, stageId = 's'): ChatItem =>
      ({ id, stageId, revision: 1, at: when, kind, text: 'x', streaming })
    const items = [at('t1', 'reasoning', 1_000), at('a1', 'assistant', 9_000), at('t2', 'reasoning', 10_000, true), at('t3', 'reasoning', 12_000)]
    expect([...thoughtDurations(items)]).toEqual([['s/t1', 8_000]])
  })
})

describe('todoChange', () => {
  const todo = (content: string, status: 'pending' | 'in_progress' | 'completed') => ({ content, status, activeForm: null })

  it('says what an update finished, started or added, and lists the first', () => {
    const first = [todo('读代码', 'in_progress'), todo('改代码', 'pending')]
    expect(todoChange(null, first)).toBe('列出 2 项待办')
    expect(todoChange(first, [todo('读代码', 'completed'), todo('改代码', 'in_progress')])).toBe('完成「读代码」，开始「改代码」')
    expect(todoChange(first, [...first, todo('测试', 'pending')])).toBe('新增 1 项')
    expect(todoChange(first, first)).toBeNull()
  })

  it('pairs each update with the list before it', () => {
    const item = (id: string): ChatItem => ({ id, stageId: 's', revision: 1, at: 0, kind: 'todos', todos: [todo(id, 'pending')] })
    expect([...previousTodos([item('a'), item('b')])]).toEqual([['s/a', null], ['s/b', [todo('a', 'pending')]]])
  })
})
