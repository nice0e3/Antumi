import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { Conversation, createRpcClient, type RpcConnection, type SourceInbox } from '@antumi/protocol'
import { useCore } from '../core-store'
import { InvestigationPreparing } from './InvestigationPreparing'

// Read the live store instead of Zustand's fixed SSR hydration snapshot.
vi.mock('zustand', async (importOriginal) => {
  const zustand = await importOriginal<typeof import('zustand')>()
  return { ...zustand, create: <T>() => (initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

beforeEach(() => useCore.setState(useCore.getInitialState(), true))

it('shows the retry schedule and connection state for the matching automatic conversation', () => {
  const client = createRpcClient(() => {})
  const rpc: RpcConnection = { ...client, features: [], close: () => {}, closed: new Promise(() => {}) }
  const id = '11111111-1111-4111-8111-111111111111'
  const source = { provider: 'github', instance: 'default', name: 'GitHub', key: 'acme/app#42', url: 'https://github.com/acme/app/issues/42' }
  const conversation = Conversation.parse({
    id, autoInvestigationId: id, source, title: 'Bug', titleLocked: true, agent: 'claude',
    workspacePath: '/w', projectPaths: [], managedWorkspace: false, sessionId: null, createdAt: 0, updatedAt: 0,
    preparing: { step: 'issue', error: '插件握手超时', reason: 'source-request-failed' }
  })
  const item = {
    key: source.key, title: 'Bug', url: source.url, status: 'Open', statusCategory: 'todo' as const, type: 'Issue', priority: null, updatedAt: null, conversationId: id,
    autoInvestigation: { ...source, id, conversationId: id, title: 'Bug', status: 'retry-wait' as const, attempts: 1, retryAt: Date.now() + 60_000,
      reason: 'source-request-failed', message: null, createdAt: 0, updatedAt: 0, startedAt: null, canRetry: false }
  }
  const card = (patch: Partial<SourceInbox>) => {
    const inbox: SourceInbox = { provider: 'github', instance: 'default', active: true, items: [item], dismissed: [], refreshedAt: 0, refreshing: false, problem: null, ...patch }
    useCore.setState({ connection: 'connected', rpc, inboxes: { 'github/default': inbox } })
    return renderToStaticMarkup(createElement(InvestigationPreparing, { conversation }))
  }
  expect(card({})).toContain('acme/app#42 没拉取到：连不上（插件握手超时）')
  expect(card({})).toMatch(/预计 \d{2}:\d{2} 自动重试/)
  expect(card({})).toContain('>立即重试</button>')
  expect(card({})).not.toContain('disabled')
  expect(card({ problem: { code: 'request-failed', message: 'timeout' } })).toContain('GitHub 同步失败')
  expect(card({ active: false })).toContain('disabled')
  expect(card({ items: [] })).not.toContain('自动重试')
})
