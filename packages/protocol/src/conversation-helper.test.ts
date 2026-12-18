import { describe, expect, it } from 'vitest'
import type { ConversationChannel } from './channel'
import { canHaveHelper, canReuseConversation, Conversation } from './conversation'

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const conversation = (fields: Partial<Conversation>): Conversation => Conversation.parse({
  id: id(1), title: 't', titleLocked: false, agent: 'claude', workspacePath: '/p', projectPaths: ['/p'],
  managedWorkspace: false, sessionId: null, createdAt: 0, updatedAt: 0, ...fields
})
const channel: ConversationChannel = { channelId: id(2), platform: 'slack', asker: 'U1', place: 'C1' }

describe('canHaveHelper', () => {
  it.each([
    ['a plain conversation', {}, true],
    ['an open platform conversation', { channel: { ...channel, open: true } }, true],
    ['a locked platform conversation', { channel }, false],
    ['a platform conversation marked not open', { channel: { ...channel, open: false } }, false],
    ['an archived open platform conversation', { channel: { ...channel, open: true }, archivedAt: 1 }, false],
    ['a routine\'s run', { routineId: id(3) }, false],
    ['a helper', { helperOf: id(3) }, false]
  ] satisfies Array<[string, Partial<Conversation>, boolean]>)('%s', (_name, fields, expected) => {
    expect(canHaveHelper(conversation(fields))).toBe(expected)
  })

  it('keeps an open platform conversation from being reused, as a locked one', () => {
    expect(canReuseConversation(conversation({ channel: { ...channel, open: true } }))).toBe(false)
    expect(canReuseConversation(conversation({ channel }))).toBe(false)
  })
})
