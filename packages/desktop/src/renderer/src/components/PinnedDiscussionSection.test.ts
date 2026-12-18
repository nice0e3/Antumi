import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { Discussion } from '@antumi/protocol'
import { useCore } from '../core-store'
import { usePreferences } from '../preferences'
import { avatarRows } from './DiscussionAvatar'
import { PinnedDiscussionSection } from './PinnedDiscussionSection'

vi.mock('zustand', async (original) => {
  const zustand = await original<typeof import('zustand')>()
  return { ...zustand, create: <T>() => (initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const member = (n: number, status: 'idle' | 'working' | 'awaiting' = 'idle') => ({ id: id(100 + n), conversationId: id(200 + n), agent: 'codex' as const, model: null, effort: null, name: `成员 ${n}`, role: '', status })
const discussion = (patch: Partial<Discussion> = {}) => Discussion.parse({
  id: id(1), title: '发布评审', topic: '题目', projectPaths: [], members: [member(1), member(2), member(3)], chairId: id(101), maxRounds: 3, anonymous: false,
  state: 'running', step: 'round', round: 1, lastRound: 1, pinnedAt: 1, archivedAt: null, createdAt: 1, updatedAt: 1, ...patch
})

const render = (props: { discussions?: Discussion[]; searching?: boolean; current?: string | null } = {}) => renderToStaticMarkup(createElement(PinnedDiscussionSection, {
  discussions: props.discussions ?? [discussion()], searching: props.searching ?? false, current: props.current ?? null, now: 60_000 * 5 + 1
}))

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
  usePreferences.setState(usePreferences.getInitialState(), true)
})

describe('avatarRows', () => {
  it('tiles faces as a group picture: the bottom rows full, what is left centred on top', () => {
    expect(avatarRows([])).toEqual([])
    expect(avatarRows(['a'])).toEqual([['a']])
    expect(avatarRows(['a', 'b'])).toEqual([['a', 'b']])
    expect(avatarRows(['a', 'b', 'c'])).toEqual([['a'], ['b', 'c']])
    expect(avatarRows(['a', 'b', 'c', 'd'])).toEqual([['a', 'b'], ['c', 'd']])
    expect(avatarRows(['a', 'b', 'c', 'd', 'e'])).toEqual([['a', 'b'], ['c', 'd', 'e']])
    expect(avatarRows(['a', 'b', 'c', 'd', 'e', 'f', 'g'])).toEqual([['a'], ['b', 'c', 'd'], ['e', 'f', 'g']])
  })
})

describe('PinnedDiscussionSection', () => {
  it('lists pinned group chats under its heading, each with its members\' faces and where it stands', () => {
    const html = render()
    expect(html).toContain('aria-label="群聊"')
    expect(html).toContain('aria-label="新群聊"')
    expect(html).toContain('发布评审')
    expect(html).toContain('aria-label="成员：成员 1、成员 2和成员 3"')
    // Three faces overlap rather than tile.
    expect(html).toContain('data-stack="3"')
    expect(html).not.toContain('discussion-avatar-row')
    expect(html.match(/discussion-avatar-face/g)).toHaveLength(3)
    expect(html).toContain('>5m<')
    expect(html).not.toContain('pinned-discussion-status')
  })

  it('puts a member at work or waiting on the user as a dot on the picture\'s corner', () => {
    const working = render({ discussions: [discussion({ members: [member(1, 'working'), member(2)] })] })
    expect(working).toContain('data-glyph="running"')
    expect(working).toContain('class="pinned-discussion-status" data-tone="working"')
    const waiting = render({ discussions: [discussion({ members: [member(1, 'awaiting'), member(2, 'working')] })] })
    expect(waiting).toContain('data-glyph="awaiting"')
    expect(waiting).toContain('data-tone="awaiting"')
  })

  it('marks the group chat in front', () => {
    expect(render()).toContain('aria-current="false"')
    expect(render({ current: id(1) })).toContain('aria-current="true"')
  })

  it('folds, and a search opens it', () => {
    usePreferences.setState({ foldedConversationGroups: ['pinnedDiscussions'] })
    expect(render()).toContain('aria-expanded="false"')
    expect(render()).not.toContain('发布评审')
    expect(render({ searching: true })).toContain('发布评审')
  })

  it('shows nothing without a pinned group chat', () => {
    expect(render({ discussions: [] })).toBe('')
  })
})
