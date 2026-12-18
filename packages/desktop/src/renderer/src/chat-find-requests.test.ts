import { describe, expect, it } from 'vitest'
import { findTarget, pendingChatFind, requestChatFind, takeChatFindRequest } from './chat-find-requests'

describe('chat find requests', () => {
  it('holds the latest request for its conversation until that chat takes it', () => {
    requestChatFind('a', '部署')
    requestChatFind('b', '回滚', { stageId: 's', ref: 'r', role: 'assistant' })
    expect(pendingChatFind('a')).toBeNull()
    takeChatFindRequest('a')
    expect(pendingChatFind('b')).toEqual({ query: '回滚', target: { entryKey: 'item:s/u:r', role: 'assistant' } })
    takeChatFindRequest('b')
    expect(pendingChatFind('b')).toBeNull()
  })

  it('drops a blank query', () => {
    requestChatFind('a', '部署')
    requestChatFind('a', '  ')
    expect(pendingChatFind('a')).toBeNull()
  })

  it('starts anywhere when the search did not say which message', () => {
    expect(findTarget(undefined)).toBeNull()
    expect(findTarget({ stageId: 's', ref: 'r', role: 'user' })).toEqual({ entryKey: 'item:s/u:r', role: 'user' })
  })
})
