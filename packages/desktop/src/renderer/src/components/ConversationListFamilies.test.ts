import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { AgentProfile, Conversation, createRpcClient, type RpcConnection } from '@antumi/protocol'
import { useCore } from '../core-store'
import { usePreferences } from '../preferences'
import { ConversationList } from './ConversationList'

// Read the live store instead of Zustand's fixed SSR hydration snapshot.
vi.mock('zustand', async (importOriginal) => {
  const zustand = await importOriginal<typeof import('zustand')>()
  return { ...zustand, create: <T>() => (initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const chat = (n: number, title: string, patch: Partial<Conversation> = {}) => Conversation.parse({
  id: id(n), title, titleLocked: false, agent: 'claude', workspacePath: '/w', projectPaths: ['/code/app'], managedWorkspace: false,
  sessionId: null, createdAt: n, updatedAt: n, ...patch
})

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
  const client = createRpcClient(() => {})
  const rpc: RpcConnection = { ...client, features: ['conversation-archive'], close: () => {}, closed: new Promise(() => {}) }
  useCore.setState({
    connection: 'connected', rpc,
    conversations: {
      [id(1)]: chat(1, '主会话'),
      [id(2)]: chat(2, '委派的会话', { parentConversationId: id(1) }),
      [id(3)]: chat(3, '分叉的会话', { forkedFromId: id(1) }),
      [id(4)]: chat(4, '等你的委派', { parentConversationId: id(1), sessionId: 's', chat: { turn: 'awaiting' } })
    }
  })
  usePreferences.setState({ conversationKinds: 'all', conversationGroup: 'project', conversationSort: 'created', foldedConversationGroups: [], expandedConversationFamilies: [] })
})

describe('families in the conversation list', () => {
  it('folds a family under its root, still showing the child waiting on the user', () => {
    const html = renderToStaticMarkup(createElement(ConversationList))
    expect(html).toContain('2 委派 · 1 分叉')
    expect(html).toContain('aria-expanded="false" aria-label="「主会话」的派生会话"')
    expect(html).toContain('等你的委派')
    expect(html).toContain('由此委派')
    expect(html).not.toContain('委派的会话')
    expect(html).not.toContain('分叉的会话')
    // The heading counts top rows only.
    expect(html).toMatch(/conversation-group-label[^>]*>app<\/span><span class="count">1</)
    // The fold sits beside the row, never inside its button.
    expect(html).not.toMatch(/<button[^>]*conversation-row(?:(?!<\/button>).)*conversation-family-toggle/s)
  })

  it('opens a family to show every child, each tagged by how it came from the root', () => {
    usePreferences.setState({ expandedConversationFamilies: [id(1)] })
    const html = renderToStaticMarkup(createElement(ConversationList))
    expect(html).toContain('委派的会话')
    expect(html).toContain('分叉的会话')
    expect(html).toContain('分叉自此')
    expect(html).toContain('aria-expanded="true" aria-label="「主会话」的派生会话"')
  })

  it('names the source in flat views, leaving out members that neither wait nor are open', () => {
    usePreferences.setState({ conversationGroup: 'none' })
    const html = renderToStaticMarkup(createElement(ConversationList))
    expect(html).toContain('分叉自「主会话」')
    expect(html).toContain('由「主会话」委派')
    expect(html).toContain('等你的委派')
    expect(html).not.toContain('委派的会话')
    expect(html).not.toContain('conversation-family-toggle')
  })

  it('nests what runs as a pinned agent under that agent, by where it came from', () => {
    const profile = AgentProfile.parse({ id: id(9), name: '代码审查', agent: 'claude', archivedAt: null, createdAt: 1, updatedAt: 1 })
    const client = createRpcClient(() => {})
    const rpc: RpcConnection = { ...client, features: ['conversation-archive', 'agent-profiles'], close: () => {}, closed: new Promise(() => {}) }
    useCore.setState({
      rpc, agentProfiles: { [profile.id]: profile },
      conversations: {
        ...useCore.getState().conversations,
        [id(5)]: chat(5, '审查会话', { profile }),
        [id(6)]: chat(6, '审查的分叉', { profile, forkedFromId: id(5) }),
        [id(7)]: chat(7, '审查的委派', { profile, parentConversationId: id(1) })
      }
    })
    usePreferences.setState({ pinnedAgentIds: [profile.id] })
    let html = renderToStaticMarkup(createElement(ConversationList))
    const section = html.slice(html.indexOf('pinned-agent-section'), html.indexOf('</section>', html.indexOf('pinned-agent-section')))
    expect(section).toContain('审查会话')
    expect(section).toContain('aria-expanded="false" aria-label="「审查会话」的派生会话"')
    expect(html).not.toContain('审查的分叉')
    // A member running as the agent goes under it, shown only where it explains itself, as elsewhere.
    expect(html).not.toContain('审查的委派')
    // The project's family is left as it was.
    expect(html).toContain('2 委派 · 1 分叉')

    usePreferences.setState({ expandedConversationFamilies: [id(5)] })
    html = renderToStaticMarkup(createElement(ConversationList))
    expect(html).toContain('审查的分叉')
    expect(html).toContain('分叉自此')
  })
})
