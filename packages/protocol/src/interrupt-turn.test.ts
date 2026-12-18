import { describe, expect, it } from 'vitest'
import { rpcMethods } from './rpc'

const id = 'a0000000-0000-4000-8000-000000000001'
const target = { id, sessionId: 'agent-session', interruptTurnKey: '2' }

describe('turn-scoped interruption', () => {
  it('accepts a legacy interrupt but never treats a partial target as an unscoped request', () => {
    const interrupt = rpcMethods['conversations.interrupt'].params
    expect(interrupt.parse({ id })).toEqual({ id })
    expect(interrupt.parse(target)).toEqual(target)
    for (const partial of [{ id, sessionId: target.sessionId }, { id, interruptTurnKey: target.interruptTurnKey }]) {
      expect(interrupt.safeParse(partial).success).toBe(false)
    }
  })

  it('requires both identifiers for the confirmed stop', () => {
    const stop = rpcMethods['conversations.stopInterruptedTurn'].params
    expect(stop.parse(target)).toEqual(target)
    for (const bad of [{ id }, { ...target, sessionId: '' }, { ...target, interruptTurnKey: '' }]) {
      expect(stop.safeParse(bad).success).toBe(false)
    }
  })
})
