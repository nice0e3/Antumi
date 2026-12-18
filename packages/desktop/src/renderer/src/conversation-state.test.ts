import { describe, expect, it } from 'vitest'
import type { Conversation } from '@antumi/protocol'
import { conversationGlyph, conversationState, shortTimeAgo, timeAgo } from './conversation-state'

const base: Conversation = {
  id: '11111111-1111-4111-8111-111111111111', title: 't', titleLocked: false, agent: 'claude', workspacePath: '/w',
  projectPaths: [], managedWorkspace: true, sessionId: null, createdAt: 0, updatedAt: 0
}
const label = (patch: Partial<Conversation>) => conversationState({ ...base, ...patch })

describe('conversationState', () => {
  it('shows startup while the CLI has no session or is still initializing', () => {
    expect(label({ starting: true })).toMatchObject({ label: '启动中', running: true, failed: false })
    expect(label({ starting: true, sessionId: 's', chat: { turn: 'idle' } }).label).toBe('启动中')
    expect(conversationGlyph({ ...base, starting: true }, false)).toBe('running')
  })

  it("shows an issue's conversation fetching its issue, and why the fetch stopped", () => {
    expect(label({ preparing: { step: 'issue', error: null } })).toMatchObject({ label: '拉取问题中', running: true, failed: false })
    expect(label({ preparing: { step: 'images', error: null } }).label).toBe('下载附件中')
    expect(conversationGlyph({ ...base, preparing: { step: 'issue', error: null } }, false)).toBe('running')
    expect(label({ preparing: { step: 'issue', error: 'fetch failed', reason: 'source-request-failed' } })).toMatchObject({ label: '问题没拉取到', running: false, failed: true, detail: '连不上（fetch failed）' })
    expect(label({ preparing: { step: 'issue', error: 'odd', reason: 'something-new' } }).detail).toBe('odd')
    expect(conversationGlyph({ ...base, preparing: { step: 'issue', error: 'x' } }, false)).toBe('failed')
  })

  it('tells an agent that waits on the user from one that works', () => {
    expect(label({ sessionId: 's', chat: { turn: 'running' } }).label).toBe('运行中')
    expect(label({ sessionId: 's', chat: { turn: 'awaiting' } }).label).toBe('等待确认')
  })

  it('calls a conversation idle whether or not its agent is up, unless it crashed', () => {
    expect(label({ sessionId: 's', chat: { turn: 'idle' } })).toMatchObject({ label: '空闲', running: false })
    expect(label({ sessionId: 's', chat: { turn: 'idle', request: { requestId: 'async:c1', kind: 'question', tool: null, title: '?', decisions: [], open: 1, async: true } } })).toMatchObject({ label: '等你回答', running: false })
    expect(label({}).label).toBe('空闲')
    expect(label({ lastExit: null }).label).toBe('空闲')
    expect(label({ lastExit: { code: null, at: 1 } }).label).toBe('空闲')
    expect(label({ lastExit: { code: 0, at: 1 } }).label).toBe('空闲')
    expect(label({ lastExit: { code: 1, at: 1 } })).toMatchObject({ label: '异常退出', failed: true, detail: 'Agent 异常退出（code 1），发消息会重新启动它' })
  })
})

describe('conversationGlyph', () => {
  const glyph = (patch: Partial<Conversation>, unseen = false) => conversationGlyph({ ...base, ...patch }, unseen)

  it('puts what waits on the user before an agent at work, and that before a failure', () => {
    expect(glyph({ sessionId: 's', chat: { turn: 'awaiting' } })).toBe('awaiting')
    expect(glyph({ sessionId: 's', chat: { turn: 'running' } })).toBe('running')
    expect(glyph({ lastExit: { code: 1, at: 1 } }, true)).toBe('failed')
  })

  it('marks a finished turn the user has not seen, and otherwise nothing going on', () => {
    expect(glyph({ sessionId: 's', chat: { turn: 'idle' } }, true)).toBe('unseen')
    expect(glyph({ sessionId: 's', chat: { turn: 'idle' } })).toBe('idle')
  })

  it.each(['idle', 'running', null] as const)('shows a delegated request on the parent while its turn is %s', (turn) => {
    const patch = { sessionId: turn ? 's' : null, chat: turn ? { turn } : null, delegation: { open: 1, awaiting: 1, writing: false } }
    expect(glyph(patch, true)).toBe('awaiting')
    expect(label(patch).label).toBe('委派等你处理')
    expect(glyph({ ...patch, delegation: { ...patch.delegation, awaiting: 0 } })).toBe('running')
  })

  it('gives the parent’s own request priority when both need attention', () => {
    expect(label({ sessionId: 's', chat: { turn: 'awaiting' }, delegation: { open: 1, awaiting: 1, writing: false } }).label).toBe('等待确认')
  })
})

describe('timeAgo', () => {
  it('says how long ago in the list\'s short words, and the date past a week', () => {
    const now = new Date(2026, 8, 29, 12, 0).getTime()
    expect(timeAgo(now - 20_000, now)).toBe('刚刚')
    expect(timeAgo(now - 5 * 60_000, now)).toBe('5 分钟前')
    expect(timeAgo(now - 3 * 3_600_000, now)).toBe('3 小时前')
    expect(timeAgo(now - 2 * 86_400_000, now)).toBe('2 天前')
    expect(timeAgo(new Date(2026, 8, 1).getTime(), now)).toBe('9月1日')
  })
})

describe('shortTimeAgo', () => {
  it('gives the sidebar a number and a unit, in days however long ago', () => {
    const now = new Date(2026, 8, 29, 12, 0).getTime()
    expect(shortTimeAgo(now - 20_000, now)).toBe('刚刚')
    expect(shortTimeAgo(now - 5 * 60_000, now)).toBe('5m')
    expect(shortTimeAgo(now - 3 * 3_600_000, now)).toBe('3h')
    expect(shortTimeAgo(now - 40 * 86_400_000, now)).toBe('40d')
  })
})
