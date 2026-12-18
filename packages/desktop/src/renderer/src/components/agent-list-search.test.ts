import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { AgentProfile, DiscussionPreset, Squad, createRpcClient, type RpcConnection } from '@antumi/protocol'
import { useCore } from '../core-store'
import { setLocale } from '../i18n'
import { DEFAULT_PREFERENCES, usePreferences } from '../preferences'
import { AgentsView } from './AgentProfiles'
import { SquadsView } from './Squads'

vi.hoisted(() => {
  const matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('window', { antumi: undefined, matchMedia, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('matchMedia', matchMedia)
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})

// Server rendering reads zustand's initial state; read the live one so each test controls its data.
// Both create(initializer) and create()(initializer) are used across the renderer.
vi.mock('zustand', async (importOriginal) => {
  const zustand = await importOriginal<typeof import('zustand')>()
  const create = <T>(initializer?: StateCreator<T>) => {
    const wrap = (init: StateCreator<T>) => {
      const store = zustand.create(init)
      return Object.assign((selector?: (state: T) => unknown) => selector ? selector(store.getState()) : store.getState(), store)
    }
    return initializer ? wrap(initializer) : wrap
  }
  return { ...zustand, create }
})

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const profile = AgentProfile.parse({ id: id(1), name: 'Reviewer', description: 'Checks API changes', agent: 'claude', archivedAt: null, createdAt: 0, updatedAt: 1 })
const squad = Squad.parse({
  id: id(2), name: 'Review team', description: 'Code review and acceptance', archivedAt: null, createdAt: 0, updatedAt: 1, leaderId: id(21),
  members: [
    { id: id(21), name: 'Lead', agent: 'claude', capability: 'readOnly' },
    { id: id(22), name: 'Dev', agent: 'codex', capability: 'develop' }
  ]
})
const preset = DiscussionPreset.parse({
  id: id(3),
  name: '架构评审团',
  description: '多模型联合评审',
  members: [
    { agent: 'claude', name: 'Security', role: 'Check security' },
    { agent: 'codex', model: 'gpt-5', effort: 'high', name: 'Architect', role: 'Check architecture' }
  ],
  chair: 1,
  format: 'review',
  maxRounds: 3,
  anonymous: true,
  requirements: 'Keep feedback actionable',
  createdAt: 0,
  updatedAt: 5
})

const send = vi.fn()
const connection = (features: readonly string[]): RpcConnection => ({ ...createRpcClient(send), features, close() {}, closed: Promise.resolve() })

beforeEach(() => {
  send.mockClear()
  useCore.setState({ ...useCore.getInitialState(), connection: 'connected', rpc: connection(['agent-profiles', 'squads']), agentProfilesTab: 'profiles' }, true)
  usePreferences.setState(DEFAULT_PREFERENCES, true)
  setLocale('zh-CN')
})

describe('agent list search boxes', () => {
  it('names the search above my agents and keeps the original empty state', () => {
    let html = renderToStaticMarkup(createElement(AgentsView))
    expect(html).toContain('aria-label="搜索我的智能体"')
    expect(html).toContain('placeholder="按名称或描述搜索"')
    expect(html).toContain('还没有智能体。从模板或空白新建一个。')
    expect(html).not.toContain('群聊配置')

    useCore.setState({ agentProfiles: { [profile.id]: profile } })
    html = renderToStaticMarkup(createElement(AgentsView))
    expect(html).toContain('Reviewer')
    expect(html).not.toContain('还没有智能体。从模板或空白新建一个。')
  })

  it('names the search above teams and keeps the new-team card', () => {
    let html = renderToStaticMarkup(createElement(SquadsView))
    expect(html).toContain('aria-label="搜索团队"')
    expect(html).toContain('placeholder="按名称或描述搜索"')
    expect(html).toContain('新建团队')

    useCore.setState({ squads: { [squad.id]: squad } })
    html = renderToStaticMarkup(createElement(SquadsView))
    expect(html).toContain('Review team')
  })

  it('shows group chat configs tab with empty state, search, and ordered preset cards when supported', () => {
    useCore.setState({
      rpc: connection(['agent-profiles', 'squads', 'discussion-presets']),
      agentProfilesTab: 'discussions'
    })
    let html = renderToStaticMarkup(createElement(AgentsView))
    expect(html).toContain('群聊配置')
    expect(html).toContain('aria-label="搜索群聊配置"')
    expect(html).toContain('还没有保存的群聊配置')
    expect(html).toContain('新建配置')

    useCore.setState({ discussionPresets: [preset] })
    html = renderToStaticMarkup(createElement(AgentsView))
    expect(html).toContain('架构评审团')
    expect(html).toContain('多模型联合评审')
    expect(html).toContain('发起群聊')
    expect(html).toContain('Security')
    expect(html).toContain('data-lead="true"')
    expect(html).not.toContain('还没有保存的群聊配置')
  })
})
