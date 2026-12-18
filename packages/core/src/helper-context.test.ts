import { describe, expect, it } from 'vitest'
import { Conversation, type ConversationMessage } from '@antumi/protocol'
import { buildHelperContext } from './helper-context'

const id = '00000000-0000-4000-8000-000000000001'
const parent = Conversation.parse({ id, title: 'Build', titleLocked: false, agent: 'claude', workspacePath: '/p', projectPaths: ['/p'], managedWorkspace: false, sessionId: null, createdAt: 0, updatedAt: 0 })
const message = (sequence: number, role: 'user' | 'assistant', text: string): ConversationMessage =>
  ({ sequence, conversationId: id, stageId: id, role, agent: 'claude', text, eventKey: String(sequence), complete: true, createdAt: 0 })

describe('buildHelperContext', () => {
  it('lists the messages oldest first, under the parent title', () => {
    const text = buildHelperContext(parent, [message(1, 'user', 'first'), message(2, 'assistant', 'second')])
    expect(text).toContain('「Build」')
    expect(text.indexOf('first')).toBeLessThan(text.indexOf('second'))
    expect(text).not.toContain('更早的消息未包含')
  })

  it('keeps the newest messages within the budget, the one it runs out in by its end', () => {
    const text = buildHelperContext(parent, [message(1, 'user', 'old'.repeat(10)), message(2, 'assistant', `${'x'.repeat(20)}END`), message(3, 'user', 'newest')], 15)
    expect(text).toContain('newest')
    expect(text).toContain('…xxxxxxEND')
    expect(text).not.toContain('old')
    expect(text).toContain('更早的消息未包含')
  })
})
