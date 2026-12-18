import { describe, expect, it } from 'vitest'
import { stopTurn, type TurnStopDeps } from './turn-stop'

describe('stopTurn', () => {
  const deps = (conversation: { agentCallId?: string; parentConversationId?: string }, leads = false) => {
    const calls: string[] = []
    const stops: TurnStopDeps = {
      conversations: { get: () => conversation, interrupt: async (id) => { calls.push(`interrupt ${id}`) } },
      profiles: { cancel: async (parent, call) => { calls.push(`cancel ${parent} ${call}`) }, cancelForParent: async (id) => { calls.push(`calls of ${id}`) } },
      squads: { roster: (id) => leads ? { id: 'run', leaderConversationId: id, state: 'running' } : null, control: async (id, action) => { calls.push(`${action} ${id}`) } }
    }
    return { calls, stops }
  }

  it('cancels what the turn delegated before stopping it, so no call starts for its end', async () => {
    const { calls, stops } = deps({})
    await stopTurn(stops, 'c')
    expect(calls).toEqual(['calls of c', 'interrupt c'])
  })

  it('stops the squad a leader runs', async () => {
    const { calls, stops } = deps({}, true)
    await stopTurn(stops, 'c')
    expect(calls).toEqual(['calls of c', 'stop run'])
  })

  it('cancels a delegated member through its caller', async () => {
    const { calls, stops } = deps({ agentCallId: 'call', parentConversationId: 'parent' })
    await stopTurn(stops, 'c')
    expect(calls).toEqual(['cancel parent call'])
  })
})
