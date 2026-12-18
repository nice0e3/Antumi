import { describe, expect, it } from 'vitest'
import { CallerQuestion } from '@antumi/protocol'
import { waiterShows } from './agent-requests'

const asked = (answer: string | null) => ({
  state: 'awaiting', attempt: 1,
  questions: [CallerQuestion.parse({ id: '00000000-0000-4000-8000-000000000001', attempt: 1, text: '最多写几条？', askedAt: 1, answer })]
})

describe('waiterShows', () => {
  it('shows the open question of a delegation, not a permanent loading note, since the member has no request of its own', () => {
    expect(waiterShows(0, asked(null))).toBe('question')
    expect(waiterShows(1, asked(null))).toBe('question')
  })
  it('shows the approvals of its own chat, and only waits for them where there is neither', () => {
    expect(waiterShows(2, undefined)).toBe('requests')
    expect(waiterShows(1, asked('3 条'))).toBe('requests')
    expect(waiterShows(0, asked('3 条'))).toBe('loading')
    expect(waiterShows(0, undefined)).toBe('loading')
  })
})
