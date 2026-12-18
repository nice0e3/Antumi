import { describe, expect, it } from 'vitest'
import { savedAgentName } from './saved-agent-name'

const agents = [
  { id: 'fb17b355-1111-4111-8111-111111111111', name: '审阅员' },
  { id: 'fb17b355-2222-4222-8222-222222222222', name: '开发员' },
  { id: '0c0c0c0c-3333-4333-8333-333333333333', name: '协调员' }
]

describe('savedAgentName', () => {
  it.each([
    ['the whole id', '0c0c0c0c-3333-4333-8333-333333333333', '协调员'],
    ['the whole id in capitals', 'FB17B355-1111-4111-8111-111111111111', '审阅员'],
    ['its start cut off', '0c0c0c0c-…', '协调员'],
    ['its start cut off with dots', '0c0c0c0c-3333...', '协调员'],
    ['a start two agents share', 'fb17b355-…', 'fb17b355-…'],
    ['an id nobody has', '99999999-9999-4999-8999-999999999999', '99999999-9999-4999-8999-999999999999'],
    ['a name', 'reviewer', 'reviewer'],
    ['a reference', 'r1', 'r1'],
    ['a short start', '0c0c', '0c0c'],
    ['nothing', '', '']
  ])('reads %s', (_name, subject, shown) => {
    expect(savedAgentName(subject, agents)).toBe(shown)
  })

  it('leaves the id where the agent is not saved any more', () => {
    expect(savedAgentName('0c0c0c0c-3333-4333-8333-333333333333', [])).toBe('0c0c0c0c-3333-4333-8333-333333333333')
  })
})
