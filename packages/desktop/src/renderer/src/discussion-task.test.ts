import { describe, expect, it } from 'vitest'
import { MAX_DETAILS_LENGTH, Discussion, DiscussionPost } from '@antumi/protocol'
import { replyTaskDraft, summaryTaskDraft } from './discussion-task'

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const member = (n: number, agent: 'claude' | 'codex') => ({
  id: id(n), name: `成员${n}`, agent, model: null, effort: null, role: '', status: 'idle', conversationId: id(100 + n), position: n - 2
})
const discussion = (patch: object = {}) => Discussion.parse({
  id: id(1), title: '上线计划', topic: '怎么上线', projectPaths: ['/repo/app'],
  members: [member(2, 'claude'), member(3, 'codex')], chairId: id(2), anonymous: false,
  state: 'done', step: 'summary', round: 2, lastRound: 2, maxRounds: 3, pinnedAt: null, createdAt: 1, updatedAt: 2, ...patch
})
const post = (text: string, patch: object = {}) => DiscussionPost.parse({
  id: id(9), discussionId: id(1), sequence: 1, round: 2, memberId: id(2), kind: 'summary', text,
  mentions: [], state: 'done', error: null, createdAt: 1, updatedAt: 1, ...patch
})

describe('a task opened from a group chat', () => {
  it('starts from its conclusion, under the chair\'s agent, leaving the team choice to the form', () => {
    const chat = discussion()
    const draft = summaryTaskDraft(chat, '周五上线', post('先灰度，再全量。'))
    expect(draft).toMatchObject({ title: '上线计划', repos: ['/repo/app'], agent: 'claude' })
    expect(draft.details).toContain('周五上线')
    expect(draft.details).toContain('先灰度，再全量。')
  })

  it('names an answer after its question and keeps the answer in the details', () => {
    const chat = discussion()
    const reply = post('先改配置，再重启。', { kind: 'reply', memberId: id(3) })
    const draft = replyTaskDraft(chat, chat.members[1], post('@成员3 怎么回滚？', { kind: 'user', memberId: null }), reply)
    expect(draft).toMatchObject({ title: '怎么回滚？', repos: ['/repo/app'], agent: 'codex' })
    expect(draft.details).toContain('怎么回滚？')
    expect(draft.details).toContain('先改配置，再重启。')
  })

  it('keeps the details within what a task takes', () => {
    const draft = summaryTaskDraft(discussion(), 'topic', post('x'.repeat(MAX_DETAILS_LENGTH * 2)))
    expect(draft.details).toHaveLength(MAX_DETAILS_LENGTH)
  })
})
