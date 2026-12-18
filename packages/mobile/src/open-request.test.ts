import { describe, expect, it } from 'vitest'
import { ChatItem } from '@antumi/protocol'
import { openRequest } from './open-request'

const base = { stageId: 'stage', at: 1, revision: 0 }
const question = (id: string, extra: object = {}) => ChatItem.parse({
  ...base, kind: 'question', id, requestId: id, questions: [{ id: 'q', header: '', question: 'Which?', options: [{ label: 'A', description: null }], multiSelect: false }], answers: null, resolution: null, ...extra
})
const approval = (id: string, extra: object = {}) => ChatItem.parse({
  ...base, kind: 'approval', id, requestId: id, tool: 'Bash', title: 'ls', detail: null, decisions: ['allow', 'deny'], resolution: null, ...extra
})

describe('the request answered in the dock', () => {
  it('docks a question asked in passing when nothing holds the agent up', () => {
    expect(openRequest([question('async', { async: true })])?.id).toBe('async')
  })

  it('answers a blocking approval or question first, however much newer the async question is', () => {
    expect(openRequest([approval('approval'), question('async', { async: true })])?.id).toBe('approval')
    expect(openRequest([question('blocking'), question('async', { async: true })])?.id).toBe('blocking')
  })

  it('moves on to the async question once the blocking one is answered', () => {
    expect(openRequest([question('async', { async: true }), approval('approval', { resolution: 'allowed' })])?.id).toBe('async')
  })

  it('takes the newest open request of a kind and skips answered ones', () => {
    expect(openRequest([approval('old'), approval('new')])?.id).toBe('new')
    expect(openRequest([question('a', { async: true }), question('b', { async: true }), question('c', { async: true, resolution: 'answered', answers: {} })])?.id).toBe('b')
    expect(openRequest([question('done', { resolution: 'answered', answers: {} })])).toBeNull()
  })
})
