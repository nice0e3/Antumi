import { describe, expect, it } from 'vitest'
import { agentAvatarMotion, callAvatarMotion } from './avatar-motion'

describe('agentAvatarMotion', () => {
  it.each([
    ['running', false, 'running'],
    ['awaiting', false, 'awaiting'],
    ['idle', false, undefined],
    ['idle', true, 'done'],
    ['running', true, 'running'],
    ['awaiting', true, 'awaiting']
  ] as const)('%s, just finished %s, moves as %s', (state, finished, motion) => {
    expect(agentAvatarMotion(state, finished)).toBe(motion)
  })
})

describe('callAvatarMotion', () => {
  it.each([
    ['queued', false, false, undefined],
    ['starting', false, false, 'running'],
    ['running', false, false, 'running'],
    ['running', true, false, 'awaiting'],
    ['awaiting', false, false, 'awaiting'],
    ['completed', false, false, undefined],
    ['completed', false, true, 'done'],
    ['failed', false, false, 'failed'],
    ['failed', false, true, 'failed'],
    ['cancelled', false, true, undefined]
  ] as const)('%s, asking %s, just finished %s, moves as %s', (state, asking, finished, motion) => {
    expect(callAvatarMotion({ state }, asking, finished)).toBe(motion)
  })
})
