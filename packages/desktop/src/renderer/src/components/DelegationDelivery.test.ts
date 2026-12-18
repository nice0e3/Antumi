import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { Conversation } from '@antumi/protocol'
import { DelegationDeliveryWaiting, DelegationDeliveryWaitingNote, waitingWritersText } from './DelegationDelivery'

vi.hoisted(() => {
  vi.stubGlobal('window', { antumi: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})

const conversationId = '10000000-0000-4000-8000-000000000001'
const callId = '20000000-0000-4000-8000-000000000001'

function makeConversation(patch: Partial<Conversation> = {}): Conversation {
  return Conversation.parse({
    id: conversationId,
    title: 'Multi-project parent',
    titleLocked: false,
    agent: 'claude',
    workspacePath: '/work/project-a',
    projectPaths: ['/work/project-a', '/work/project-b'],
    managedWorkspace: false,
    sessionId: 'session-1',
    createdAt: 1,
    updatedAt: 1,
    ...patch
  })
}

describe('DelegationDelivery waiting state', () => {
  it('formats overlapping project names and nested directories concisely with full paths for tooltip', () => {
    const text = waitingWritersText(
      [{ name: 'Developer', roots: ['/work/project-b', '/work/project-b/src'] }],
      ['/work/project-a', '/work/project-b']
    )
    expect(text.short).toContain('Developer')
    expect(text.short).toContain('project-b')
    expect(text.short).toContain('project-b/src')
    expect(text.full).toContain('/work/project-b/src')
  })

  it('renders a waiting status bar in the dock only for other conversations occupying directories', () => {
    const externalOnly = makeConversation({
      delegationWaiting: {
        callIds: [callId],
        reason: 'agent-call-writing',
        writers: [
          { name: 'LocalDev', roots: ['/work/project-a'], own: true },
          { name: 'Developer', roots: ['/work/project-b'] }
        ]
      }
    })
    const html = renderToStaticMarkup(createElement(DelegationDeliveryWaiting, { conversation: externalOnly }))
    expect(html).toContain('等待目录释放后自动续跑')
    expect(html).toContain('Developer 正在修改 project-b')
    expect(html).not.toContain('LocalDev')
    expect(html).toContain('title="Developer 正在修改 /work/project-b"')

    const ownOnly = makeConversation({
      delegationWaiting: {
        callIds: [callId],
        reason: 'agent-call-writing',
        writers: [{ name: 'LocalDev', roots: ['/work/project-a'], own: true }]
      }
    })
    expect(renderToStaticMarkup(createElement(DelegationDeliveryWaiting, { conversation: ownOnly }))).toBe('')
  })

  it('renders nothing in the dock when nothing is waiting', () => {
    const html = renderToStaticMarkup(createElement(DelegationDeliveryWaiting, { conversation: makeConversation() }))
    expect(html).toBe('')
  })

  it('renders distinct waiting hints on the matching delegation card for external vs own writers', () => {
    const projects = ['/work/project-a', '/work/project-b']
    const externalWaiting = {
      callIds: [callId],
      reason: 'agent-call-writing',
      writers: [{ name: 'Developer', roots: ['/work/project-b'] }]
    }
    const externalHtml = renderToStaticMarkup(createElement(DelegationDeliveryWaitingNote, { waiting: externalWaiting, callId, projects }))
    expect(externalHtml).toContain('chat-delegation-waiting-note')
    expect(externalHtml).toContain('等待目录释放后自动回传')
    expect(externalHtml).toContain('Developer 正在修改 project-b')
    expect(renderToStaticMarkup(createElement(DelegationDeliveryWaitingNote, { waiting: externalWaiting, callId: 'other-call', projects }))).toBe('')

    const ownWaiting = {
      callIds: [callId],
      reason: 'agent-call-writing',
      writers: [{ name: 'LocalDev', roots: ['/work/project-a'], own: true }]
    }
    const ownHtml = renderToStaticMarkup(createElement(DelegationDeliveryWaitingNote, { waiting: ownWaiting, callId, projects }))
    expect(ownHtml).not.toContain('chat-delegation-waiting-note')
    expect(ownHtml).toContain('等待当前会话其他委派完成后自动回传')
    expect(ownHtml).toContain('LocalDev 正在修改 project-a')
  })
})
