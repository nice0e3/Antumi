import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { AgentProfile, Conversation, Task, createRpcClient, type RpcConnection } from '@antumi/protocol'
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
const profile = AgentProfile.parse({ id: id(9), name: '代码审查', agent: 'claude', archivedAt: null, createdAt: 1, updatedAt: 1 })
const chat = (n: number, title: string, patch: Partial<Conversation> = {}) => Conversation.parse({
  id: id(n), title, titleLocked: false, agent: 'claude', workspacePath: '/w', projectPaths: ['/code/app'], managedWorkspace: false,
  sessionId: null, createdAt: n, updatedAt: n, profile, ...patch
})
const task = (n: number) => Task.parse({
  id: id(n), title: '审查任务', details: '', status: 'running', repos: [{ path: '/code/app', worktreePath: null, branch: null }],
  dependsOn: [], agent: 'claude', createdAt: n, updatedAt: n, conversationId: id(n)
})

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
  const client = createRpcClient(() => {})
  const rpc: RpcConnection = { ...client, features: ['conversation-archive', 'agent-profiles', 'task-conversation-summaries', 'task-conversation-rows'], close: () => {}, closed: new Promise(() => {}) }
  useCore.setState({ connection: 'connected', rpc, agentProfiles: { [profile.id]: profile } })
  usePreferences.setState({ conversationKinds: 'all', conversationGroup: 'none', conversationSort: 'created', foldedConversationGroups: [], expandedConversationFamilies: [] })
})

function row(html: string, attribute: string, value: string): string {
  const start = html.indexOf(`${attribute}="${value}"`)
  const end = html.indexOf('</button>', start)
  return html.slice(start, end)
}

describe('an agent\'s face in the conversation list', () => {
  it('draws a saved agent\'s own face, and still says which agent it runs on', () => {
    useCore.setState({
      conversations: { [id(1)]: chat(1, '审查会话'), [id(2)]: chat(2, '审查任务') },
      tasks: { [id(2)]: task(2) }
    })
    const html = renderToStaticMarkup(createElement(ConversationList))
    // A chat's row leads with the face, its meta line names the agent.
    const chatRow = row(html, 'data-conversation-id', id(1))
    expect(chatRow).toContain('class="agent-avatar"')
    expect(chatRow).toContain('agent-mark-claude')
    // A task's row leads with the board's icon, so its meta line shows the face.
    const taskRow = row(html, 'data-task-id', id(2))
    expect(taskRow).toContain('class="agent-avatar"')
    expect(taskRow).not.toContain('agent-mark-claude')
  })
})
