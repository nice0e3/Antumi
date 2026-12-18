import { describe, expect, it } from 'vitest'
import { AgentProfile, Conversation, type ConversationRequest } from '@antumi/protocol'
import { activityText, agentActivity } from './agent-activity'
import { fill, strings } from './i18n'

const PROFILE = '00000000-0000-4000-8000-0000000000aa'
const profile = AgentProfile.parse({ id: PROFILE, name: 'Releaser', agent: 'claude', archivedAt: null, createdAt: 1, updatedAt: 1 })
const approval: ConversationRequest = { requestId: 'r1', kind: 'approval', tool: 'Bash', title: 'pnpm publish', decisions: ['allow', 'deny'], open: 1 }

const chat = (changes: Record<string, unknown> = {}) => Conversation.parse({
  id: crypto.randomUUID(), title: 'Chat', titleLocked: false, agent: 'claude',
  workspacePath: '/work/app', projectPaths: ['/work/app'], managedWorkspace: false,
  sessionId: 's1', createdAt: 1, updatedAt: 1, profile, ...changes
})

describe('what a saved agent is doing', () => {
  it('says nothing for an agent the phone holds no conversation of', () => {
    expect(agentActivity(PROFILE, [chat({ profile: null })])).toBeNull()
    expect(agentActivity(PROFILE, [chat({ archivedAt: 5 })])).toBeNull()
  })

  it('leads with what waits on the user, naming the request', () => {
    const asking = chat({ chat: { turn: 'awaiting', request: approval }, updatedAt: 2 })
    const activity = agentActivity(PROFILE, [chat({ chat: { turn: 'running' }, updatedAt: 9 }), asking])
    expect(activity).toMatchObject({ status: 'waiting', count: 1, at: 9 })
    expect(activity?.lead.id).toBe(asking.id)
    expect(activity && activityText(activity)).toBe(`${strings.needsApproval} · pnpm publish`)
  })

  it('counts several waiting places instead of naming one', () => {
    const activity = agentActivity(PROFILE, [chat({ chat: { turn: 'awaiting', request: approval } }), chat({ chat: { turn: 'awaiting', request: approval } })])
    expect(activity && activityText(activity)).toBe(fill(strings.agentWaitingMany, { count: 2 }))
  })

  it('then what it is at, then idle', () => {
    const running = agentActivity(PROFILE, [chat({ chat: { turn: 'running', doing: { tool: null, title: 'Reviewing #312' } } })])
    expect(running && activityText(running)).toBe(`${strings.stateWorking} · Reviewing #312`)
    const idle = agentActivity(PROFILE, [chat({ updatedAt: 4 })])
    expect(idle).toMatchObject({ status: 'idle', at: 4 })
    expect(idle && activityText(idle)).toBe(strings.stateIdle)
  })
})
