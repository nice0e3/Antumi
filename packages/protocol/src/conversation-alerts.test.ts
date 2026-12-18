import { describe, expect, it } from 'vitest'
import { Conversation } from './conversation'
import { conversationAlert, waitingCount } from './conversation-alerts'
import { CORE_FEATURES, rpcSchemas } from './rpc'

const base = Conversation.parse({ id: crypto.randomUUID(), title: 'Member', titleLocked: false, agent: 'claude', workspacePath: '/p', projectPaths: ['/p'],
  managedWorkspace: false, sessionId: 's', createdAt: 1, updatedAt: 1, parentConversationId: crypto.randomUUID(), agentCallId: crypto.randomUUID(), chat: { turn: 'running' } })
const waiting = { ...base, chat: { turn: 'awaiting' as const, request: { requestId: 'r', kind: 'approval' as const, tool: 'Bash', title: 'rm', decisions: ['allow' as const, 'deny' as const], open: 1 } } }
const asking = { turn: 'idle' as const, request: { requestId: 'q', kind: 'question' as const, tool: null, title: 'Ship it?', decisions: [], open: 1, async: true } }

describe('a delegated member\'s request reaching the user', () => {
  // Desktop notifications and phone pushes both go by this: nobody need watch the caller.
  it('is told of when the member comes to wait on the user, and not when it only finishes', () => {
    expect(conversationAlert(base, waiting, () => false)).toBe('waiting')
    expect(conversationAlert(waiting, waiting, () => false)).toBeNull()
    expect(conversationAlert(base, { ...base, chat: { turn: 'idle' } }, () => false)).toBeNull()
  })
})

describe('waiting-members protocol compatibility and waitingCount alignment', () => {
  it('announces waiting-members and keeps includeWaitingMembers optional on conversations.list', () => {
    expect(CORE_FEATURES).toContain('waiting-members')
    expect(rpcSchemas['conversations.list'].params.parse({})).toEqual({})
    expect(rpcSchemas['conversations.list'].params.parse({ includeTasks: true, includeDelegates: true, includeWaitingMembers: true })).toEqual({
      includeTasks: true, includeDelegates: true, includeWaitingMembers: true
    })
    expect(rpcSchemas['conversations.list'].params.safeParse({ includeWaitingMembers: 'yes' }).success).toBe(false)
  })

  it('counts waiting squad, group chat, delegated and open platform conversations while ignoring helpers, archived and locked ones', () => {
    const plain = (changes: Partial<Conversation> = {}): Conversation => ({
      ...base, id: crypto.randomUUID(), parentConversationId: null, agentCallId: null, ...changes
    })
    expect(waitingCount([
      plain({ squadRunId: crypto.randomUUID(), chat: waiting.chat }),
      plain({ discussionId: crypto.randomUUID(), chat: asking }),
      waiting,
      plain({ channel: { channelId: crypto.randomUUID(), platform: 'slack', asker: 'U1', place: 'C1', open: true }, chat: waiting.chat }),
      // Excluded: not waiting, stopped, archived, helper, or locked chat platform conversation.
      plain({ squadRunId: crypto.randomUUID(), chat: { turn: 'running' } }),
      plain({ discussionId: crypto.randomUUID(), chat: { turn: 'idle' } }),
      plain({ squadRunId: crypto.randomUUID(), sessionId: null, chat: waiting.chat }),
      plain({ squadRunId: crypto.randomUUID(), archivedAt: 10, chat: waiting.chat }),
      plain({ helperOf: crypto.randomUUID(), chat: waiting.chat }),
      plain({ channel: { channelId: crypto.randomUUID(), platform: 'slack', asker: 'U1', place: 'C1' }, chat: waiting.chat })
    ])).toBe(4)
  })
})
