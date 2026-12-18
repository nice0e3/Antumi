import { describe, expect, it } from 'vitest'
import { AgentProfile, Conversation, Discussion, Task } from '@antumi/protocol'
import { conversationItem, discussionItem, itemMatches, taskItem, type ListItem } from './conversation-list-items'
import { arrangePinnedAgents, itemAgent } from './pinned-agent-items'

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const profile = (n: number, name: string) => AgentProfile.parse({ id: id(n), name, agent: 'claude', archivedAt: null, createdAt: 1, updatedAt: 1 })
const dev = profile(1, '开发员')
const coord = profile(2, '协调员')
const other = profile(3, '翻译员')
const conversation = (n: number, patch: Partial<Conversation> = {}) => Conversation.parse({
  id: id(n), title: `会话 ${n}`, titleLocked: false, agent: 'claude', workspacePath: '/w', projectPaths: ['/code/antumi'], managedWorkspace: false,
  sessionId: null, createdAt: n, updatedAt: n, ...patch
})
const chat = (n: number, patch: Partial<Conversation> = {}) => conversationItem(conversation(n, patch))
const task = (n: number, patch: Partial<Task> = {}) => taskItem(Task.parse({
  id: id(n), title: `任务 ${n}`, details: '', status: 'running', repos: [], dependsOn: [], agent: 'claude', conversationId: id(500 + n), createdAt: n, updatedAt: n, ...patch
}), conversation(500 + n, { createdAt: n, updatedAt: n }))
const group = (n: number) => discussionItem(Discussion.parse({
  id: id(n), title: `群聊 ${n}`, topic: '题目', projectPaths: [], members: [], chairId: id(101), maxRounds: 3, anonymous: false,
  state: 'done', step: 'summary', round: 2, lastRound: 2, pinnedAt: null, archivedAt: null, createdAt: n, updatedAt: n
}))

const ids = (items: readonly ListItem[]) => items.map((item) => item.id)
const options = { agents: [dev, coord], homes: new Map<string, Conversation>(), sort: 'recent' as const, kinds: 'all' as const, showArchived: false, query: '', found: () => true }

describe('itemAgent', () => {
  it('names the saved agent a conversation runs as, or a task is given to', () => {
    expect(itemAgent(chat(1, { profile: dev }))).toBe(dev.id)
    expect(itemAgent(chat(2))).toBeNull()
    expect(itemAgent(task(3, { profileId: dev.id }))).toBe(dev.id)
    expect(itemAgent(task(4))).toBeNull()
    expect(itemAgent(group(5))).toBeNull()
  })

  it('leaves a task given to a team to none, though its chat runs as the team\'s leader', () => {
    const squad = id(900)
    const teamTask = taskItem(Task.parse({
      id: id(6), title: '团队任务', details: '', status: 'running', repos: [], dependsOn: [], agent: 'claude', squadId: squad, conversationId: id(506), createdAt: 6, updatedAt: 6
    }), conversation(506, { profile: coord }))
    expect(itemAgent(teamTask)).toBeNull()
    expect(ids(arrangePinnedAgents([teamTask], options).rest)).toEqual([id(6)])
  })
})

describe('arrangePinnedAgents', () => {
  it('puts every row of a pinned agent under it, in pin order, and leaves the rest to the groups', () => {
    const items = [
      chat(1, { profile: dev, updatedAt: 1 }),
      chat(2, { profile: coord }),
      task(3, { profileId: dev.id, updatedAt: 30 }),
      chat(4, { profile: other }),
      chat(5),
      group(6),
      chat(7, { profile: dev, updatedAt: 70 })
    ]
    const { agents, rest } = arrangePinnedAgents(items, options)
    expect(agents.map(({ profile, items }) => [profile.name, ids(items)])).toEqual([['开发员', [id(7), id(3), id(1)]], ['协调员', [id(2)]]])
    // An agent that is not pinned keeps its rows where they were.
    expect(ids(rest)).toEqual([id(4), id(5), id(6)])
  })

  it('shows a pinned agent with nothing yet, and lists its home nowhere', () => {
    const home = conversation(9, { profile: dev, pinnedAt: 5 })
    const { agents, rest } = arrangePinnedAgents([conversationItem(home), chat(8, { profile: dev })], { ...options, homes: new Map([[dev.id, home]]) })
    expect(agents.map(({ profile, items }) => [profile.name, ids(items)])).toEqual([['开发员', [id(8)]], ['协调员', []]])
    expect(rest).toEqual([])
  })

  it('keeps its pinned rows first and its archived ones out unless they are asked for, then last', () => {
    const items = [chat(1, { profile: dev, updatedAt: 1, pinnedAt: 2 }), chat(2, { profile: dev, updatedAt: 20 }), chat(3, { profile: dev, updatedAt: 30, archivedAt: 31 }), task(4, { profileId: dev.id, status: 'done', updatedAt: 40 })]
    expect(ids(arrangePinnedAgents(items, options).agents[0]?.items ?? [])).toEqual([id(1), id(2)])
    expect(ids(arrangePinnedAgents(items, { ...options, showArchived: true }).agents[0]?.items ?? [])).toEqual([id(1), id(2), id(4), id(3)])
  })

  it('kept to tasks or group chats, drops the agents with none of them', () => {
    const items = [task(1, { profileId: coord.id })]
    expect(arrangePinnedAgents(items, { ...options, kinds: 'tasks' }).agents.map(({ profile }) => profile.name)).toEqual(['协调员'])
    expect(arrangePinnedAgents([], { ...options, kinds: 'discussions' }).agents).toEqual([])
    expect(arrangePinnedAgents([], { ...options, kinds: 'conversations' }).agents).toHaveLength(2)
  })

  it('searching, shows the agents with rows that match, and those found by name or in their home with all they hold', () => {
    const home = conversation(9, { profile: coord, title: '常驻' })
    const items = [chat(1, { profile: dev, title: '修登录' }), chat(2, { profile: dev, title: '写文档' }), chat(3, { profile: coord, title: '调研', archivedAt: 4 }), chat(4, { title: '修登录页' })]
    const search = (query: string, found: (item: ListItem) => boolean = (item) => itemMatches(item, query)) =>
      arrangePinnedAgents(items, { ...options, homes: new Map([[coord.id, home]]), query, found })
    const byLogin = search('登录')
    expect(byLogin.agents.map(({ profile, items }) => [profile.name, ids(items)])).toEqual([['开发员', [id(1)]]])
    expect(ids(byLogin.rest)).toEqual([id(4)])
    // Its name matches: all it holds, archived ones too, as a search finds them.
    expect(search('协调').agents.map(({ profile, items }) => [profile.name, ids(items)])).toEqual([['协调员', [id(3)]]])
    // What was said in its home matches.
    expect(search('部署', (item) => item.id === home.id).agents.map(({ profile }) => profile.name)).toEqual(['协调员'])
    expect(search('没有').agents).toEqual([])
  })
})
