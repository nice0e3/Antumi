import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { AgentMemory, AgentProfile, Conversation, createRpcClient, type RpcConnection } from '@antumi/protocol'
import { useCore } from '../core-store'
import { AgentMemories } from './AgentMemories'
import { AgentsView, openAgentProfile } from './AgentProfiles'

vi.hoisted(() => {
  vi.stubGlobal('window', { antumi: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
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

const profile = AgentProfile.parse({ id: '11111111-1111-4111-8111-111111111111', name: '代码审查', agent: 'claude', archivedAt: null, createdAt: 1, updatedAt: 1 })
const source = Conversation.parse({ id: '22222222-2222-4222-8222-222222222222', title: '审查订单改动', titleLocked: false, agent: 'claude', workspacePath: '/work/shop-web', projectPaths: ['/work/shop-web'], managedWorkspace: false, sessionId: null, createdAt: 1, updatedAt: 1 })
const GONE = '33333333-3333-4333-8333-333333333333'
const memory = (id: string, fields: Partial<AgentMemory> = {}): AgentMemory =>
  AgentMemory.parse({ id, profileId: profile.id, project: null, text: `条目 ${id}`, origin: 'agent', status: 'active', source: null, createdAt: 1, updatedAt: 1, ...fields })
const rpc: RpcConnection = { ...createRpcClient(() => {}), features: ['agent-memory'], close() {}, closed: new Promise(() => {}) }
const render = () => renderToStaticMarkup(createElement(AgentMemories, { profile }))
const show = (memories: AgentMemory[], enabled = true) => useCore.setState({ agentMemories: { [profile.id]: { memories, enabled } } })

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
  useCore.setState({ rpc, conversations: { [source.id]: source } })
})

it('waits for core before offering anything, then says how entries get here', () => {
  const loading = render()
  expect(loading).toContain('正在读取')
  expect(loading).toContain('role="switch"')
  expect(loading).not.toContain('添加记忆')
  show([])
  const empty = render()
  expect(empty).toContain('还没有记忆')
  expect(empty).toContain('添加记忆')
  expect(empty).not.toContain('清空')
  expect(empty).toMatch(/role="switch"[^>]*checked/)
})

it('says why core could not list it and offers to ask again, rather than wait for good', () => {
  useCore.setState({ agentMemoryProblems: { [profile.id]: '数据库被锁住了' } })
  const failed = render()
  expect(failed).toContain('没能读取记忆：数据库被锁住了')
  expect(failed).toMatch(/<button[^>]*>重试<\/button>/)
  expect(failed).not.toContain('正在读取')
  expect(failed).not.toContain('添加记忆')
  // A listing that came back is shown, whatever went wrong before it.
  show([memory('a')])
  const listed = render()
  expect(listed).toContain('条目 a')
  expect(listed).not.toContain('没能读取记忆')
})

it('puts what waits for the user first, each to accept or delete, never to rewrite', () => {
  show([memory('kept'), memory('held', { status: 'pending', project: '/work/shop-web', source: { conversationId: source.id } })])
  const html = render()
  expect(html.indexOf('待确认')).toBeLessThan(html.indexOf('通用</h4>'))
  expect(html).toContain('接受前不会被使用')
  expect(html.match(/>接受</g)).toHaveLength(1)
  // Where a waiting entry would apply is said on it: it is in no group yet.
  expect(html).toContain('<span title="/work/shop-web">shop-web</span>')
  expect(html).toContain('data-memory-remove="held"')
  expect(html).not.toContain('data-memory-edit="held"')
  expect(html).toContain('data-memory-edit="kept"')
})

it('says on a waiting entry which entry in use accepting it replaces, and nothing once that one is gone', () => {
  const kept = memory('kept', { text: '依赖用 npm 安装' })
  const held = memory('held', { status: 'pending', text: '依赖用 pnpm 安装', replaces: 'kept' })
  show([kept, held, memory('new', { status: 'pending' })])
  const html = render()
  // Its words whole on hover: the line itself is cut short to fit.
  expect(html).toContain('<p class="agent-memory-replaces" title="依赖用 npm 安装">接受后替换：依赖用 npm 安装</p>')
  expect(html.match(/接受后替换/g)).toHaveLength(1)
  show([held])
  expect(render()).not.toContain('接受后替换')
  // Only ever beside 接受: an entry in use that still names one says nothing of replacing it.
  show([kept, memory('used', { replaces: 'kept' }), held])
  const rows = render().split('<li ').slice(1)
  expect(rows.filter((row) => row.includes('接受后替换'))).toHaveLength(1)
  expect(rows.filter((row) => row.includes('接受后替换')).every((row) => row.includes('>接受</button>') && !row.includes('data-memory-edit'))).toBe(true)
})

it('gives each entry\'s words a place for focus to land that deletes nothing', () => {
  show([memory('a'), memory('b', { status: 'pending' })])
  const html = render()
  expect(html).toContain('<p class="agent-memory-text" tabindex="-1" data-memory-text="a">条目 a</p>')
  expect(html).toContain('<p class="agent-memory-text" tabindex="-1" data-memory-text="b">条目 b</p>')
})

it('tells two projects whose folders share a name apart, in the groups and on a waiting entry', () => {
  show([
    memory('a', { project: '/work/acme/web' }),
    memory('b', { project: '/clients/globex/web' }),
    memory('c', { project: '/work/shop-web' }),
    memory('d', { status: 'pending', project: '/clients/globex/web' })
  ])
  const html = render()
  expect(html).toContain('<h4 title="/work/acme/web">acme/web</h4>')
  expect(html).toContain('<h4 title="/clients/globex/web">globex/web</h4>')
  expect(html).toContain('<h4 title="/work/shop-web">shop-web</h4>')
  expect(html).toContain('<span title="/clients/globex/web">globex/web</span>')
  expect(html).toContain('aria-label="acme/web"')
})

it('groups what is in use by where it applies, each with how much of its limit is taken', () => {
  show([
    memory('a', { text: 'x'.repeat(40), origin: 'user' }),
    memory('b', { project: '/work/shop-web', text: 'y'.repeat(2_800), origin: 'caller' }),
    memory('c', { status: 'pending', text: 'z'.repeat(300) })
  ])
  const html = render()
  expect(html).toContain('40 / 2,000 字')
  expect(html).toContain('<h4 title="/work/shop-web">shop-web</h4>')
  expect(html).toContain('2,800 / 3,000 字，快满了')
  // Who wrote each.
  expect(html).toContain('<span>你</span>')
  expect(html).toContain('<span>主会话</span>')
  expect(html).toContain('<span>智能体</span>')
  expect(html).toContain('清空')
})

it('opens the conversation an entry came from, and only names one that is gone', () => {
  show([memory('here', { source: { conversationId: source.id } }), memory('gone', { source: { conversationId: GONE } }), memory('typed', { origin: 'user' })])
  const html = render()
  expect(html.match(/来源会话<\/button>/g)).toHaveLength(2)
  expect(html).toContain('title="审查订单改动"')
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*title="来源会话已删除"/)
})

it('keeps the entries of a memory that is off, and says they are not in use', () => {
  show([memory('a')], false)
  const html = render()
  expect(html).toContain('记忆已关闭')
  expect(html).toContain('条目 a')
  expect(html).not.toMatch(/role="switch"[^>]*checked/)
})

it('shows nothing of it on a core that keeps no memory', () => {
  useCore.setState({ rpc: { ...rpc, features: [] } })
  show([memory('a')])
  expect(render()).not.toContain('条目 a')
})

it('opens an agent\'s page on its memory for whatever leads there about it, and on its configuration otherwise', () => {
  useCore.setState({ rpc: { ...rpc, features: ['agent-profiles', 'agent-memory'] }, agentProfiles: { [profile.id]: profile } })
  show([memory('a')])
  const current = () => /<button type="button" aria-current="page">.*?<strong>([^<]+)<\/strong>/.exec(renderToStaticMarkup(createElement(AgentsView)))?.[1]
  openAgentProfile(profile.id, 'memory')
  expect(current()).toBe('记忆')
  openAgentProfile(profile.id)
  expect(current()).toBe('配置')
  // An agent that only answers on chat platforms has no memory to open on.
  useCore.setState({ agentProfiles: { [profile.id]: { ...profile, audience: 'channels' } } })
  openAgentProfile(profile.id, 'memory')
  expect(current()).toBe('配置')
})

it('offers the review\'s switch only where core runs one and the memory is on, and says what a proposal stood on', () => {
  show([memory('a')])
  expect(render()).not.toContain('自动整理')
  useCore.setState({ agentMemories: { [profile.id]: { memories: [memory('a')], enabled: false, review: true } } })
  expect(render()).not.toContain('自动整理')
  const proposal = memory('b', { origin: 'review', status: 'pending', quote: '以后都要连真库跑', text: '测试连真实数据库' })
  useCore.setState({ agentMemories: { [profile.id]: { memories: [proposal], enabled: true, review: false } } })
  const shown = render()
  expect(shown).toContain('<h4 id="')
  expect(shown).toMatch(/自动整理<span class="agent-profile-info[^"]*"[^>]*><svg[\s\S]*?<\/span><\/h4>/)
  expect(shown.match(/role="switch"/g)).toHaveLength(2)
  expect(shown).toContain('依据：「以后都要连真库跑」')
  // Who wrote it reads as the review.
  expect(shown).toMatch(/<span>自动整理<\/span>/)
})
