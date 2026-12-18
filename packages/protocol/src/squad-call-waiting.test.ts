import { describe, expect, it } from 'vitest'
import { Squad } from './squad'
import { teamCallsStopped, teamCallsWaitingOnUser, type SquadCall } from './squad-call'

const LEADER = '11111111-1111-4111-8111-111111111111'
const DEV = '22222222-2222-4222-8222-222222222222'
const squad = Squad.parse({ id: '55555555-5555-4555-8555-555555555555', name: 'Delivery', leaderId: LEADER, archivedAt: null, createdAt: 0, updatedAt: 0, members: [
  { id: LEADER, name: 'Leader', agent: 'claude', capability: 'readOnly' }, { id: DEV, name: 'Developer', agent: 'codex', capability: 'develop' }
] })
const call = (state: SquadCall['state'], waiting?: SquadCall['waiting']): Pick<SquadCall, 'state' | 'squad' | 'waiting'> => ({ state, squad, waiting })

describe('who of a team waits on the user', () => {
  it('names each waiting conversation by its member, only while the call is open', () => {
    const a = '33333333-3333-4333-8333-333333333333'
    const b = '44444444-4444-4444-8444-444444444444'
    const open = call('awaiting', [{ conversationId: a, memberId: LEADER }, { conversationId: b, memberId: DEV }, { conversationId: b, memberId: 'gone' }])
    expect(teamCallsWaitingOnUser([open]).map(({ conversationId, member }) => [conversationId, member.name])).toEqual([[a, 'Leader'], [b, 'Developer']])
    expect(teamCallsWaitingOnUser([call('review', [{ conversationId: a, memberId: LEADER }])])).toEqual([])
    // From an older core, which says nothing of it.
    expect(teamCallsWaitingOnUser([call('awaiting')])).toEqual([])
  })

  it('finds a team waiting with nothing to answer in place, only where core says who waits', () => {
    const a = '33333333-3333-4333-8333-333333333333'
    const stopped = call('awaiting', [])
    const paused = call('paused', [])
    expect(teamCallsStopped([stopped, paused, call('awaiting', [{ conversationId: a, memberId: LEADER }]), call('running', []), call('awaiting')])).toEqual([stopped, paused])
  })
})
