import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { AgentProfile, Conversation, createRpcClient, type RpcConnection } from '@antumi/protocol'
import { useCore } from '../core-store'
import { AgentsView, editAgentProfile, openAgentProfile } from './AgentProfiles'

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

const HOME = '22222222-2222-4222-8222-222222222222'
const profile = AgentProfile.parse({ id: '11111111-1111-4111-8111-111111111111', name: '值班', agent: 'claude', capability: 'develop', archivedAt: null, createdAt: 1, updatedAt: 1 })
const home = Conversation.parse({ id: HOME, title: '值班', titleLocked: false, agent: 'claude', workspacePath: '/work/shop', projectPaths: ['/work/shop'], managedWorkspace: false, sessionId: null, createdAt: 1, updatedAt: 1 })
const features = ['agent-profiles', 'agent-memory', 'agent-permissions', 'agent-home', 'agent-work', 'routine-profiles', 'agent-patrol', 'channels']
const rpc: RpcConnection = { ...createRpcClient(() => {}), features, close() {}, closed: new Promise(() => {}) }
const page = () => renderToStaticMarkup(createElement(AgentsView))
const listed = (markup: string) => [...markup.matchAll(/<nav class="profile-editor-nav"[\s\S]*?<\/nav>/g)].flatMap(([nav]) => [...nav.matchAll(/<strong>([^<]+)<\/strong>/g)].map(([, title]) => title))
const current = (markup: string) => /<button type="button" aria-current="page">.*?<strong>([^<]+)<\/strong>/.exec(markup)?.[1]
const EVERY = ['配置', '常驻会话', '工作', '定时任务', '平台接入', '记忆']

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
  useCore.setState({ rpc, agentProfiles: { [profile.id]: profile } })
})

it('shows an agent being made as one form with its other settings folded, and a saved one with every section', () => {
  editAgentProfile({ name: '新的', agent: 'claude' })
  const made = page()
  expect(listed(made)).toEqual([])
  expect(made).toContain('更多设置')
  expect(made).toContain('用 Claude Code · 默认模型')
  expect(made).toContain('接到聊天平台、定时任务、记忆，保存后再设置。')
  expect(made).toContain('保存并试一下')
  expect(made).not.toContain('这个智能体给谁用')
  openAgentProfile(profile.id)
  const saved = page()
  expect(listed(saved)).toEqual(EVERY)
  expect(current(saved)).toBe('配置')
  expect(saved).toContain('还没有')
  expect(saved).not.toContain('保存并试一下')
  expect(saved).not.toContain('用 Claude Code · 默认模型')
})

it('warns an agent that only dispatches that it has no one to dispatch to', () => {
  useCore.setState({ rpc: { ...rpc, features: [...features, 'agent-coordinator'] }, agentProfiles: { [profile.id]: { ...profile, coordinator: true } } })
  openAgentProfile(profile.id)
  expect(page()).toContain('还没有可调用的智能体或团队')
  const helper = AgentProfile.parse({ ...profile, id: '33333333-3333-4333-8333-333333333333', name: '帮手', coordinator: false })
  useCore.setState({ agentProfiles: { [profile.id]: { ...profile, coordinator: true, callableProfiles: [helper.id] }, [helper.id]: helper } })
  openAgentProfile(profile.id)
  expect(page()).not.toContain('还没有可调用的智能体或团队')
})

it('lets a profile choose one compatible fallback agent for a content refusal', () => {
  const helper = AgentProfile.parse({ ...profile, id: '33333333-3333-4333-8333-333333333333', name: '帮手' })
  const reader = AgentProfile.parse({ ...profile, id: '44444444-4444-4444-8444-444444444444', name: '只读帮手', capability: 'readOnly' })
  useCore.setState({ agentProfiles: { [profile.id]: { ...profile, fallbackProfileId: helper.id }, [helper.id]: helper, [reader.id]: reader } })
  openAgentProfile(profile.id)
  const markup = page()
  expect(markup).toContain('被拒答后交给谁兜底')
  const picker = /<select[^>]*aria-label="被拒答后交给谁兜底"[^>]*>[\s\S]*?<\/select>/.exec(markup)?.[0] ?? ''
  expect(picker).toContain('不设兜底')
  expect(picker).toContain('帮手')
  expect(picker).not.toContain('只读帮手')
  expect(picker).toContain(`value="${helper.id}"`)

  useCore.setState({ agentProfiles: { [profile.id]: { ...profile, fallbackProfileId: '55555555-5555-4555-8555-555555555555' } } })
  expect(page()).toContain('不可用作兜底')
})

it('keeps each permission with what it governs: the mode by the agent and model, delegating unattended by the agents it may call, saving to memory in memory', () => {
  openAgentProfile(profile.id)
  const markup = page()
  const at = (text: string) => markup.indexOf(text)
  expect(at('执行时要不要问我')).toBeGreaterThan(at('它做什么'))
  expect(at('我不在时可以找其他智能体帮忙')).toBeGreaterThan(at('执行时要不要问我'))
  expect(markup).not.toContain('恢复默认')
  // Saving to memory sits among its memory's switches, shown once they are read; an agent being
  // made sets it after its first save, with its memory.
  editAgentProfile({ name: '新的', agent: 'claude' })
  const made = page()
  expect(made).toContain('我不在时可以找其他智能体帮忙')
  expect(made).not.toContain('记下的直接生效')
})

it('opens on the home conversation where it has one, and says how it stands', () => {
  useCore.setState({ agentProfiles: { [profile.id]: { ...profile, homeConversationId: HOME } }, conversations: { [HOME]: home } })
  openAgentProfile(profile.id)
  const markup = page()
  expect(listed(markup)).toEqual(EVERY)
  expect(current(markup)).toBe('常驻会话')
  expect(markup).toContain('重开常驻会话')
})

it('keeps every section for an agent that only answers on chat platforms, pointing at where it is used', () => {
  useCore.setState({ agentProfiles: { [profile.id]: { ...profile, audience: 'channels' } } })
  openAgentProfile(profile.id, 'home')
  const markup = page()
  expect(listed(markup)).toEqual(['配置', '常驻会话', '工作', '定时任务', '平台接入'])
  expect(current(markup)).toBe('常驻会话')
  expect(markup).toContain('只在聊天平台上回答的智能体没有常驻会话。')
  expect(markup).toContain('去「平台接入」')
  // Who it is for is set among its chat platforms, not at the top of its configuration.
  expect(markup.indexOf('这个智能体给谁用')).toBeGreaterThan(markup.indexOf('它做什么'))
})

it('says an agent cannot take library skills rather than offer a picker that does nothing, and marks a picked skill that is gone', () => {
  const repo = { id: 'tools', url: 'https://example.com/tools', commit: 'a'.repeat(40), previousCommit: null, installedAt: 1, updatedAt: 1, plugin: null, skills: [{ name: 'kept', description: '', dir: 'kept', problem: null }] }
  const gemini = AgentProfile.parse({ ...profile, agent: 'gemini', skills: [{ repo: 'tools', skill: 'kept' }] })
  useCore.setState({ agentProfiles: { [gemini.id]: gemini }, skillRepos: [repo] })
  openAgentProfile(gemini.id)
  const unsupported = page()
  expect(unsupported).toContain('Gemini CLI 暂不支持技能库里的技能')
  expect(unsupported).not.toContain('和 Gemini CLI 里的一样</label><div class="grouped-checklist"')

  const claude = AgentProfile.parse({ ...profile, skills: [{ repo: 'tools', skill: 'kept' }, { repo: 'tools', skill: 'gone' }] })
  useCore.setState({ agentProfiles: { [claude.id]: claude } })
  openAgentProfile(claude.id)
  const markup = page()
  expect(markup).toContain('tools/gone（已不可用）')
  expect(markup).not.toContain('kept（已不可用）')
})
