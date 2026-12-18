import { describe, expect, it } from 'vitest'
import { Conversation } from '@antumi/protocol'
import { isListedMobileConversation } from './listed-conversations'

const waitingChat = {
  turn: 'awaiting',
  request: { requestId: 'r1', kind: 'approval', tool: 'Bash', title: 'npm test', decisions: ['allow', 'deny'], open: 1 }
}

const askingChat = {
  turn: 'idle',
  request: { requestId: 'q1', kind: 'question', tool: null, title: 'Confirm?', decisions: [], open: 1, async: true }
}

const chat = (changes: Record<string, unknown> = {}) => Conversation.parse({
  id: crypto.randomUUID(), title: 'Chat', titleLocked: false, agent: 'codex',
  workspacePath: '/work', projectPaths: [], managedWorkspace: false,
  sessionId: 's1', createdAt: 1, updatedAt: 1, ...changes
})

describe('mobile main conversation list visibility', () => {
  it('shows ordinary and task conversations unless archived', () => {
    expect(isListedMobileConversation(chat())).toBe(true)
    expect(isListedMobileConversation(chat({ taskId: crypto.randomUUID() }))).toBe(true)
    expect(isListedMobileConversation(chat({ archivedAt: 10 }))).toBe(false)
  })

  it.each(['done', 'abandoned'] as const)('removes a task chat from the main list when the task becomes %s', (status) => {
    const conversation = chat({ taskId: crypto.randomUUID() })
    expect(isListedMobileConversation(conversation, 'review')).toBe(true)
    expect(isListedMobileConversation(conversation, status)).toBe(false)
  })

  it('always excludes helpers, archived conversations and locked chat platform conversations even when waiting', () => {
    expect(isListedMobileConversation(chat({ helperOf: crypto.randomUUID(), chat: waitingChat }))).toBe(false)
    expect(isListedMobileConversation(chat({ archivedAt: 10, squadRunId: crypto.randomUUID(), chat: waitingChat }))).toBe(false)
    expect(isListedMobileConversation(chat({ archivedAt: 10, discussionId: crypto.randomUUID(), chat: waitingChat }))).toBe(false)
    expect(isListedMobileConversation(chat({ channel: { channelId: crypto.randomUUID(), platform: 'slack', asker: 'U1', place: 'C1' }, chat: waitingChat }))).toBe(false)
  })

  it('lists an agent\'s open platform conversations', () => {
    expect(isListedMobileConversation(chat({ channel: { channelId: crypto.randomUUID(), platform: 'slack', asker: 'U1', place: 'C1', open: true } }))).toBe(true)
  })

  it.each(['parentConversationId', 'squadRunId', 'discussionId'] as const)(
    'shows %s members only while they wait on approval or an open async question',
    (field) => {
      const owner = crypto.randomUUID()
      expect(isListedMobileConversation(chat({ [field]: owner, chat: { turn: 'running' } }))).toBe(false)
      expect(isListedMobileConversation(chat({ [field]: owner, chat: { turn: 'idle' } }))).toBe(false)
      expect(isListedMobileConversation(chat({ [field]: owner, sessionId: null, chat: waitingChat }))).toBe(false)
      expect(isListedMobileConversation(chat({ [field]: owner, chat: waitingChat }))).toBe(true)
      expect(isListedMobileConversation(chat({ [field]: owner, chat: askingChat }))).toBe(true)
    }
  )
})
