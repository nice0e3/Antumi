import { describe, expect, it } from 'vitest'
import { ALLOW_EVERYTHING } from './agent-permissions'
import { checkRoutineProfile, routineProfileRun, routineReads } from './routine-profile'

const developer = { agent: 'claude', capability: 'develop', archivedAt: null, audience: 'user' } as const
const run = { into: 'new' } as const

describe('checkRoutineProfile', () => {
  it('lets a routine run an agent that is there, the user\'s to call, on an agent that works unattended', () => {
    expect(checkRoutineProfile(developer, run)).toBeNull()
    expect(checkRoutineProfile({ ...developer, capability: 'readOnly' }, run)).toBeNull()
    expect(checkRoutineProfile({ ...developer, audience: 'both' }, run)).toBeNull()
    expect(checkRoutineProfile(null, run)).toBe('profile-not-found')
    expect(checkRoutineProfile({ ...developer, archivedAt: 1 }, run)).toBe('profile-archived')
    expect(checkRoutineProfile({ ...developer, audience: 'channels' }, run)).toBe('profile-for-channels')
    expect(checkRoutineProfile({ ...developer, agent: 'cursor' }, run)).toBe('agent-unattended-unsupported')
  })

  it('runs one that only looks on any agent, as looking is said rather than fenced', () => {
    expect(checkRoutineProfile({ ...developer, agent: 'hermes' }, run)).toBeNull()
    // Only looking is a line in the run's message, which any agent can take.
    expect(checkRoutineProfile({ ...developer, agent: 'hermes' }, { ...run, readOnly: true })).toBeNull()
    expect(checkRoutineProfile({ ...developer, agent: 'gemini', capability: 'readOnly' }, run)).toBeNull()
    expect(checkRoutineProfile(developer, { ...run, readOnly: true })).toBeNull()
  })

  it('sends a run into the agent\'s home conversation only where core has one', () => {
    expect(checkRoutineProfile(developer, { into: 'home' })).toBe('routine-home-unsupported')
    expect(checkRoutineProfile(developer, { into: 'home' }, true)).toBeNull()
    expect(checkRoutineProfile({ ...developer, capability: 'readOnly' }, { into: 'home' }, true)).toBeNull()
  })

  it('lets a run into the home only look, as that is a line in its message', () => {
    expect(checkRoutineProfile(developer, { into: 'home', readOnly: true }, true)).toBeNull()
    expect(checkRoutineProfile({ ...developer, capability: 'readOnly' }, { into: 'home', readOnly: true }, true)).toBeNull()
  })
})

describe('routineProfileRun', () => {
  it('tells an agent that only reads, or a run asked to, to only look, in the mode it would run in anyway', () => {
    expect(routineReads({ capability: 'readOnly' }, {})).toBe(true)
    expect(routineReads({ capability: 'develop' }, { readOnly: true })).toBe(true)
    expect(routineReads({ capability: 'develop' }, {})).toBe(false)
    expect(routineProfileRun({ capability: 'readOnly', permissions: ALLOW_EVERYTHING }, {})).toEqual({ kind: 'allowed', mode: 'bypass' })
    expect(routineProfileRun({ capability: 'develop', permissions: ALLOW_EVERYTHING }, { readOnly: true })).toEqual({ kind: 'allowed', mode: 'bypass' })
    expect(routineProfileRun({ capability: 'develop', permissions: { mode: 'ask' } }, { readOnly: true })).toEqual({ kind: 'waits', mode: 'ask' })
    expect(routineProfileRun({ capability: 'readOnly', permissions: { mode: 'ask' } }, {})).toEqual({ kind: 'waits', mode: 'ask' })
  })

  it('allows everything for an agent held to no mode, or to that one, as a run of a bare agent is', () => {
    expect(routineProfileRun({ capability: 'develop' }, {})).toEqual({ kind: 'allowed', mode: 'bypass' })
    expect(routineProfileRun({ capability: 'develop', permissions: { mode: 'bypass' } }, {})).toEqual({ kind: 'allowed', mode: 'bypass' })
  })

  it('waits for the user in the mode they hold the agent to, when it is one that asks', () => {
    for (const mode of ['ask', 'acceptEdits', 'auto'] as const) expect(routineProfileRun({ capability: 'develop', permissions: { mode } }, {})).toEqual({ kind: 'waits', mode })
    expect(routineProfileRun({ capability: 'develop', delegationMode: 'ask' }, {})).toEqual({ kind: 'waits', mode: 'ask' })
  })
})
