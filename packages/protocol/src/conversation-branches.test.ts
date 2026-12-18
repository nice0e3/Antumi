import { describe, expect, it } from 'vitest'
import { AgentProfile } from './agent-profile'
import { checkEditAdditionalProjects, checkMoveConversationProject, checkSwitchBranch } from './conversation'

describe('checkSwitchBranch', () => {
  const conversation = { taskId: null, sessionId: null, chat: null }

  it('switches while no agent works in the folder: none open, or one idle', () => {
    expect(checkSwitchBranch(conversation)).toBeNull()
    expect(checkSwitchBranch({ ...conversation, sessionId: 's', chat: { turn: 'idle' } })).toBeNull()
  })

  it('waits for the agent to finish, and leaves a task\'s branch alone', () => {
    expect(checkSwitchBranch({ ...conversation, sessionId: 's', chat: { turn: 'running' } })).toBe('chat-busy')
    expect(checkSwitchBranch({ ...conversation, sessionId: 's', chat: { turn: 'awaiting' } })).toBe('chat-busy')
    expect(checkSwitchBranch({ ...conversation, taskId: 't' })).toBe('task-conversation')
  })
})

describe('checkMoveConversationProject', () => {
  const conversation = { taskId: null, managedWorkspace: false, sessionId: null }
  const profile = AgentProfile.parse({ id: '44444444-4444-4444-8444-444444444444', name: 'Writer', agent: 'claude', archivedAt: null, createdAt: 0, updatedAt: 0 })

  it('moves an independent conversation, one whose agent is idle too, or one that works without a project', () => {
    expect(checkMoveConversationProject(conversation)).toBeNull()
    expect(checkMoveConversationProject({ ...conversation, sessionId: 's', chat: { turn: 'idle' } })).toBeNull()
    expect(checkMoveConversationProject({ ...conversation, managedWorkspace: true })).toBeNull()
  })

  it('leaves a task, a group chat, a routine, a delegated member, a helper, a channel and a saved agent alone', () => {
    expect(checkMoveConversationProject({ ...conversation, taskId: 't' })).toBe('task-conversation')
    expect(checkMoveConversationProject({ ...conversation, discussionId: 'd' })).toBe('discussion-member')
    expect(checkMoveConversationProject({ ...conversation, squadRunId: 'r' })).toBe('squad-managed')
    expect(checkMoveConversationProject({ ...conversation, routineId: 'r' })).toBe('squad-managed')
    expect(checkMoveConversationProject({ ...conversation, parentConversationId: 'p' })).toBe('squad-managed')
    expect(checkMoveConversationProject({ ...conversation, helperOf: 'h' })).toBe('squad-managed')
    expect(checkMoveConversationProject({ ...conversation, channel: { channelId: 'c', platform: 'slack', asker: 'U1', place: 'C1' } })).toBe('channel-managed')
    expect(checkMoveConversationProject({ ...conversation, profile })).toBe('profile-managed')
  })

  it('waits for an archived, still preparing or busy conversation', () => {
    expect(checkMoveConversationProject({ ...conversation, archivedAt: 1 })).toBe('conversation-archived')
    expect(checkMoveConversationProject({ ...conversation, starting: true })).toBe('conversation-running')
    expect(checkMoveConversationProject({ ...conversation, preparing: { step: 'issue', error: null } })).toBe('conversation-running')
    expect(checkMoveConversationProject({ ...conversation, sessionId: 's', chat: { turn: 'running' } })).toBe('chat-busy')
    expect(checkMoveConversationProject({ ...conversation, sessionId: 's', chat: { turn: 'awaiting' } })).toBe('chat-busy')
  })
})

describe('checkEditAdditionalProjects', () => {
  const conversation = { taskId: null, sessionId: null, chat: null, managedWorkspace: false }

  it('changes them while no agent runs, or one is idle and can restart on its session', () => {
    expect(checkEditAdditionalProjects(conversation)).toBeNull()
    expect(checkEditAdditionalProjects({ ...conversation, sessionId: 's', chat: { turn: 'idle' } })).toBeNull()
  })

  it('waits for a busy agent, and leaves a task\'s and a projectless conversation\'s alone', () => {
    expect(checkEditAdditionalProjects({ ...conversation, sessionId: 's', chat: { turn: 'running' } })).toBe('chat-busy')
    expect(checkEditAdditionalProjects({ ...conversation, taskId: 't' })).toBe('task-conversation')
    expect(checkEditAdditionalProjects({ ...conversation, managedWorkspace: true })).toBe('managed-workspace')
  })
})
