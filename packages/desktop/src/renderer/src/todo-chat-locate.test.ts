import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@antumi/protocol'
import { findTodoChatTool, type TodoLocateQuery, type TodoToolItem } from './todo-chat-locate'

const addCall = (id: string, at: number, input: unknown, output: string | null, status: TodoToolItem['status'] = 'done'): TodoToolItem => ({
  id,
  stageId: 'stage-1',
  revision: 1,
  at,
  kind: 'tool',
  name: 'mcp__antumi__user_todo_add',
  title: 'add todo',
  input: input === null ? null : JSON.stringify(input),
  status,
  output,
  diffs: []
})

const reply = (id: string, at: number, text = 'done'): ChatItem => ({
  id,
  stageId: 'stage-1',
  revision: 1,
  at,
  kind: 'assistant',
  text,
  streaming: false
})

const stateItem = (at: number): ChatItem => ({
  id: 'state',
  stageId: 'stage-1',
  revision: 5,
  at,
  kind: 'state',
  permissionMode: 'ask',
  permissionModes: ['ask'],
  model: null,
  models: [],
  effort: null,
  context: null,
  todos: [],
  activity: null,
  turnUsage: null,
  queued: null,
  queue: [],
  steerable: false,
  commands: []
})

const query = (overrides: Partial<TodoLocateQuery> = {}): TodoLocateQuery => ({
  groupId: 'group-1',
  itemId: 'item-1',
  title: '上线前检查',
  text: '核对回调白名单',
  createdAt: 100_000,
  ...overrides
})

describe('findTodoChatTool', () => {
  it('locates an item directly by output id near createdAt even after its text was edited', () => {
    const call = addCall(
      'tool-1',
      100_500,
      { title: '上线前检查', items: ['旧文案'] },
      '已记成待办\n\n## 上线前检查（组 id group-1）\n- [ ] 旧文案 · 要用户做（id item-1）'
    )
    expect(findTodoChatTool([reply('r1', 99_000), call], query({ text: '编辑后的新文案' }), true)).toEqual({
      kind: 'found',
      tool: call
    })
  })

  it('requests older pages instead of matching a later user_todo_add that merely echoed an older id', () => {
    const laterCall = addCall(
      'tool-2',
      130_000,
      { title: '上线前检查', items: ['第二轮新增项'] },
      '已记成待办\n\n## 上线前检查（组 id group-1）\n- [ ] 核对回调白名单 · 要用户做（id item-1）\n- [ ] 第二轮新增项 · 要用户做（id item-2）'
    )
    // Even a call only 30s later must not short-circuit loading the older creation page.
    expect(findTodoChatTool([reply('r2', 120_000), laterCall], query(), true)).toEqual({ kind: 'load-older' })

    // Same for group locating when a later turn appends to an older group.
    expect(findTodoChatTool([reply('r2', 120_000), laterCall], query({ itemId: null, text: '上线前检查' }), true)).toEqual({
      kind: 'load-older'
    })
  })

  it('picks the earliest creation call once older history covers createdAt', () => {
    const firstCall = addCall(
      'tool-1',
      100_000,
      { title: '上线前检查', items: ['核对回调白名单'] },
      '## 上线前检查（组 id group-1）\n- [ ] 核对回调白名单 · 要用户做（id item-1）'
    )
    const secondCall = addCall(
      'tool-2',
      500_000,
      { title: '上线前检查', items: ['第二轮新增项'] },
      '## 上线前检查（组 id group-1）\n- [ ] 核对回调白名单 · 要用户做（id item-1）\n- [ ] 第二轮新增项 · 要用户做（id item-2）'
    )
    const items = [reply('r1', 90_000), firstCall, reply('r2', 490_000), secondCall]
    // Slow approval (> 60s) still resolves to the earliest call once covered.
    expect(findTodoChatTool(items, query({ createdAt: 220_000 }), true)).toEqual({ kind: 'found', tool: firstCall })
    // Second item jumps to the second turn, not the first.
    expect(findTodoChatTool(items, query({ itemId: 'item-2', text: '第二轮新增项', createdAt: 500_200 }), true)).toEqual({
      kind: 'found',
      tool: secondCall
    })
    // Group locates to its first turn.
    expect(findTodoChatTool(items, query({ itemId: null, text: '上线前检查', createdAt: 100_000 }), true)).toEqual({
      kind: 'found',
      tool: firstCall
    })
  })

  it('falls back to matching tool input JSON when tool output is missing, ignoring denied and failed calls', () => {
    const denied = addCall('tool-denied', 100_000, { title: '上线前检查', items: [{ text: '核对回调白名单', owner: 'user' }] }, null, 'denied')
    const failed = addCall('tool-failed', 100_200, { title: '上线前检查', items: [{ text: '核对回调白名单', owner: 'user' }] }, null, 'failed')
    const ok = addCall('tool-ok', 101_000, { title: '上线前检查', items: [{ text: '核对回调白名单', owner: 'user' }] }, null, 'done')
    expect(findTodoChatTool([reply('r0', 30_000), denied, failed, ok], query(), false)).toEqual({ kind: 'found', tool: ok })
    expect(findTodoChatTool([reply('r0', 30_000), denied, failed], query(), false)).toEqual({ kind: 'not-found' })
  })

  it('returns not-found for manual todos once history covers createdAt or reaches the beginning', () => {
    expect(findTodoChatTool([reply('r1', 30_000)], query(), true)).toEqual({ kind: 'not-found' })
    expect(findTodoChatTool([reply('r1', 200_000)], query(), false)).toEqual({ kind: 'not-found' })
    expect(findTodoChatTool([reply('r1', 200_000)], query(), true)).toEqual({ kind: 'load-older' })
  })

  it('does not locate a hand-added item at a later call that only echoed its id', () => {
    const laterCall = addCall(
      'tool-2',
      200_000,
      { title: '别的事', items: ['第二轮新增项'] },
      '## 上线前检查（组 id group-1）\n- [ ] 核对回调白名单 · 要用户做（id item-1）\n## 别的事（组 id group-2）\n- [ ] 第二轮新增项 · 要用户做（id item-2）'
    )
    const items = [reply('r1', 30_000), laterCall]
    expect(findTodoChatTool(items, query(), false)).toEqual({ kind: 'not-found' })
    expect(findTodoChatTool(items, query({ itemId: null, text: '上线前检查' }), false)).toEqual({ kind: 'not-found' })
  })

  it('ignores stage state metadata when deciding whether to load older pages', () => {
    const laterEcho = addCall(
      'tool-2',
      250_000,
      { title: '上线前检查', items: ['后续新增'] },
      '## 上线前检查（组 id group-1）\n- [ ] 核对回调白名单 · 要用户做（id item-1）\n- [ ] 后续新增 · 要用户做（id item-2）'
    )
    // Truncated pages preserve the stage's `state` item whose `at` stays at stage start (1_000),
    // while visible chat items only begin at 200_000 (after createdAt = 100_000).
    expect(findTodoChatTool([stateItem(1_000), reply('r2', 200_000), laterEcho], query(), true)).toEqual({
      kind: 'load-older'
    })
    expect(
      findTodoChatTool([stateItem(1_000), reply('r2', 200_000), laterEcho], query({ itemId: null, text: '上线前检查' }), true)
    ).toEqual({ kind: 'load-older' })
    expect(findTodoChatTool([stateItem(1_000), reply('r2', 200_000)], query(), true)).toEqual({
      kind: 'load-older'
    })
    expect(findTodoChatTool([stateItem(1_000)], query(), true)).toEqual({ kind: 'load-older' })
    expect(findTodoChatTool([stateItem(1_000)], query(), false)).toEqual({ kind: 'not-found' })
  })
})
