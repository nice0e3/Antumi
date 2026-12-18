import { describe, expect, it } from 'vitest'
import type { Conversation } from '@antumi/protocol'
import { canArchiveConversation, canManageConversation, composerBusy, turnRunning } from './conversation-actions'

const conversation: Conversation = {
  id: 'conversation', title: '', titleLocked: false, agent: 'codex', workspacePath: '/project', projectPaths: ['/project'],
  managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0, chat: { turn: 'idle' }
}

describe('mobile conversation actions', () => {
  it('leaves task and managed member conversations with their owner', () => {
    for (const field of ['taskId', 'parentConversationId', 'squadRunId', 'discussionId', 'helperOf'] as const) {
      for (const turn of ['idle', 'awaiting'] as const) {
        const member = { ...conversation, [field]: 'owner', chat: { turn } }
        expect(canManageConversation(member), `${field}:${turn}`).toBe(false)
        expect(canArchiveConversation(member), `${field}:${turn}`).toBe(false)
      }
    }
  })

  it('offers deletion during work but waits for an idle agent before archiving', () => {
    expect(canArchiveConversation(conversation)).toBe(true)
    expect(canArchiveConversation({ ...conversation, sessionId: null, chat: null })).toBe(true)
    for (const turn of ['running', 'awaiting'] as const) {
      const busy = { ...conversation, chat: { turn } }
      expect(canManageConversation(busy)).toBe(true)
      expect(canArchiveConversation(busy)).toBe(false)
    }
    expect(canArchiveConversation({ ...conversation, starting: true })).toBe(false)
    expect(canArchiveConversation({ ...conversation, chat: null })).toBe(false)
  })
})

describe('a conversation at work, as the composer reads it', () => {
  const delegating = { open: 1, awaiting: 1, writing: false }

  it('follows the turn alone, so an open delegation on an idle conversation is not busy', () => {
    const idle = { ...conversation, delegation: delegating }
    expect(turnRunning(idle)).toBe(false)
    expect(composerBusy(idle)).toBe(false)
    expect(composerBusy({ ...conversation, chat: null })).toBe(false)
  })

  it.each(['running', 'awaiting'] as const)('is busy in a turn that is %s, delegating or not', (turn) => {
    for (const delegation of [undefined, delegating]) {
      const busy = { ...conversation, chat: { turn }, delegation }
      expect(turnRunning(busy)).toBe(true)
      expect(composerBusy(busy)).toBe(true)
    }
  })

  it('leaves a message to start the next turn where only background work runs between turns', () => {
    const between = { ...conversation, chat: { turn: 'running' as const, betweenTurns: true } }
    expect(turnRunning(between)).toBe(true)
    expect(composerBusy(between)).toBe(false)
  })
})
