import { describe, expect, it } from 'vitest'
import { Conversation, Discussion } from '@antumi/protocol'
import { arrangeItems, conversationItem, discussionItem, itemMatches, type ListItem } from './conversation-list-items'
import { arrangePinnedDiscussions } from './pinned-discussion-items'

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const chat = (n: number, patch: Partial<Conversation> = {}) => conversationItem(Conversation.parse({
  id: id(n), title: `会话 ${n}`, titleLocked: false, agent: 'claude', workspacePath: '/w', projectPaths: [], managedWorkspace: false,
  sessionId: null, createdAt: n, updatedAt: n, ...patch
}))
const group = (n: number, patch: Partial<Discussion> = {}) => discussionItem(Discussion.parse({
  id: id(n), title: `群聊 ${n}`, topic: '题目', projectPaths: [], members: [], chairId: id(101), maxRounds: 3, anonymous: false,
  state: 'done', step: 'summary', round: 2, lastRound: 2, pinnedAt: null, archivedAt: null, createdAt: n, updatedAt: n, ...patch
}))

const ids = (items: readonly { id: string }[]) => items.map((item) => item.id)
const options = { sort: 'recent' as const, query: '', found: () => true }

describe('arrangePinnedDiscussions', () => {
  it('takes pinned group chats out of the list, so its 置顶 group no longer holds them', () => {
    const items: ListItem[] = [chat(1, { pinnedAt: 1 }), group(2, { pinnedAt: 2 }), group(3, { pinnedAt: 3 }), group(4), chat(5)]
    const { discussions, rest } = arrangePinnedDiscussions(items, options)
    expect(ids(discussions)).toEqual([id(3), id(2)])
    expect(ids(rest)).toEqual([id(1), id(4), id(5)])
    const pinned = arrangeItems(rest, 'none', 'recent').find((each) => each.key === 'pinned')
    expect(ids(pinned?.items ?? [])).toEqual([id(1)])
  })

  it('leaves an archived one with the archived, pinned or not', () => {
    const { discussions, rest } = arrangePinnedDiscussions([group(1, { pinnedAt: 1, archivedAt: 2 })], options)
    expect(discussions).toEqual([])
    expect(ids(rest)).toEqual([id(1)])
  })

  it('shows only what a search finds, and never puts the rest back in the list', () => {
    const items = [group(1, { pinnedAt: 1, title: '发布计划' }), group(2, { pinnedAt: 2, title: '代码审查' })]
    const query = '审查'
    const { discussions, rest } = arrangePinnedDiscussions(items, { ...options, query, found: (item) => itemMatches(item, query) })
    expect(ids(discussions)).toEqual([id(2)])
    expect(rest).toEqual([])
  })
})
