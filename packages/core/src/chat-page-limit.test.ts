import { describe, expect, it } from 'vitest'
import { limitChatPage } from './chat-page-limit'
describe('limitChatPage', () => {
  it('leaves a page within the limit alone', () => {
    expect(limitChatPage([[1, 2], [3]], 4, 5)).toEqual({ items: [1, 2, 3], first: 4, truncated: false })
  })
  it('drops whole old stages, which the next page back still reaches', () => {
    expect(limitChatPage([[1, 2], [3, 4]], 4, 2)).toEqual({ items: [3, 4], first: 5, truncated: false })
  })
  it('cuts the oldest stage kept, and says where it goes on', () => {
    expect(limitChatPage([[1, 2], [3, 4, 5]], 2, 2)).toEqual({ items: [4, 5], first: 3, truncated: true, resume: 4 })
    expect(limitChatPage([[1, 2, 3]], 0, 1)).toEqual({ items: [3], first: 0, truncated: true, resume: 3 })
  })
  it('keeps what a stage cut short must hold, in its place', () => {
    // A long stage's state item comes first: it stays, ahead of the newest items.
    expect(limitChatPage([['state', 'a', 'b', 'c', 'd']], 0, 2, (item) => item === 'state')).toEqual({ items: ['state', 'c', 'd'], first: 0, truncated: true, resume: 'c' })
    // A stage dropped whole is the next page's, state and all.
    expect(limitChatPage([['state', 'a'], ['state', 'b', 'c', 'd']], 0, 2, (item) => item === 'state')).toEqual({ items: ['state', 'c', 'd'], first: 1, truncated: true, resume: 'c' })
  })
})
