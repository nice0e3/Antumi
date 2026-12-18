import { describe, expect, it } from 'vitest'
import type { AgentProfileFields } from '@antumi/protocol'
import { channelAgentChoices, channelBlocker, newlyAllowed, openChannelRun, opensConnection, withMemory, withMode, withUnattendedDelegation } from './agent-permission-fields'

const developer: Pick<AgentProfileFields, 'capability' | 'delegationMode' | 'permissions'> = { capability: 'develop' }

describe('agent permission fields', () => {
  it('names the mode in both fields, and none in either', () => {
    expect(withMode(developer, 'acceptEdits')).toEqual({ capability: 'develop', delegationMode: 'acceptEdits', permissions: { mode: 'acceptEdits' } })
    expect(withMode({ ...developer, delegationMode: 'bypass', permissions: { mode: 'bypass', memory: 'direct' } }, null))
      .toEqual({ capability: 'develop', delegationMode: null, permissions: { memory: 'direct' } })
    // An agent with nothing opened carries null, so core knows the writer knows permissions.
    expect(withMode({ ...developer, delegationMode: 'ask' }, null)).toEqual({ capability: 'develop', delegationMode: null, permissions: null })
  })

  it('keeps only what is open', () => {
    expect(withMemory(developer, true).permissions).toEqual({ memory: 'direct' })
    expect(withMemory({ ...developer, permissions: { memory: 'direct', channels: 'locked', unattendedDelegation: false } }, false).permissions).toBeNull()
    // What the agent had of chat platforms before each connection chose goes back as it came.
    expect(withMemory({ ...developer, permissions: { mode: 'auto', channels: 'open' } }, false).permissions).toEqual({ mode: 'auto', channels: 'open' })
  })

  it('opens delegating with nobody watching on its own', () => {
    expect(withUnattendedDelegation(developer, true).permissions).toEqual({ unattendedDelegation: true })
    expect(withUnattendedDelegation({ ...developer, permissions: { mode: 'bypass', unattendedDelegation: true } }, false).permissions).toEqual({ mode: 'bypass' })
  })

  it('says what a save opens that was closed as last saved', () => {
    const open = withMemory(withMode(developer, 'bypass'), true)
    expect(newlyAllowed(null, open)).toEqual({ bypass: true, memory: true })
    expect(newlyAllowed(developer, open)).toEqual({ bypass: true, memory: true })
    expect(newlyAllowed(open, open)).toEqual({ bypass: false, memory: false })
    expect(newlyAllowed(withMemory(developer, true), open)).toEqual({ bypass: true, memory: false })
    expect(newlyAllowed(developer, withMemory(developer, true))).toEqual({ bypass: false, memory: true })
    expect(newlyAllowed(open, withMode(open, 'auto'))).toEqual({ bypass: false, memory: false })
    // Set for delegation before there were permissions, it was allowed everything already.
    expect(newlyAllowed({ ...developer, delegationMode: 'bypass' }, withMode(developer, 'bypass'))).toEqual({ bypass: false, memory: false })
  })

  it.each([
    ['a new connection, open', null, true, true],
    ['a new connection, locked', null, false, false],
    ['a locked one, opened', { open: false }, true, true],
    ['one saved without the choice, opened', {}, true, true],
    ['an open one, saved open', { open: true }, true, false],
    ['an open one, locked', { open: true }, false, false]
  ] as const)('says aloud saving %s: %s', (_name, saved, open, said) => {
    expect(opensConnection(saved, open)).toBe(said)
  })

  it.each([
    ['with no connection, on an agent kind that can be locked down', 'claude', [], null],
    ['with no connection, on one that can only be opened', 'opencode', [], null],
    ['with no connection, on one that can be neither', 'cursor', [], 'agent-no-lockdown'],
    ['locked down, on one that cannot be', 'opencode', [false], 'agent-no-lockdown'],
    ['open, on one that runs with nobody watching', 'opencode', [true], null],
    ['open and locked, on one that can be both', 'claude', [true, false], null],
    ['open, on one that cannot run with nobody watching', 'cursor', [true], 'agent-unattended-unsupported'],
    ['open and only reading, on one with no read-only mode', 'hermes', [true], null],
    ['as a core that cannot open one', 'opencode', null, 'agent-no-lockdown']
  ] as const)('says what keeps an agent %s from chat platforms', (_name, agent, opens, blocker) => {
    expect(channelBlocker({ agent, capability: agent === 'hermes' ? 'readOnly' : 'develop' }, opens)).toBe(blocker)
  })

  it('offers every agent kind for a chat platform, each with what keeps it off', () => {
    expect(channelAgentChoices(developer, ['cursor', 'opencode', 'claude'], [])).toEqual([
      { agent: 'cursor', blocker: 'agent-no-lockdown' }, { agent: 'opencode', blocker: null }, { agent: 'claude', blocker: null }
    ])
    expect(channelAgentChoices(developer, ['cursor', 'mcode'], []).map((choice) => choice.agent)).toEqual(['cursor', 'mcode'])
  })

  it.each([
    ['held to no mode runs everything allowed', 'claude', 'develop', null, { kind: 'allowed', modeSet: false }],
    ['allowed everything runs so', 'claude', 'develop', { mode: 'bypass' as const }, { kind: 'allowed', modeSet: true }],
    ['held to a mode that asks waits in it', 'claude', 'develop', { mode: 'acceptEdits' as const }, { kind: 'waits', mode: 'acceptEdits' }],
    ['held to a mode its agent lacks waits in the next one down', 'codex', 'develop', { mode: 'auto' as const }, { kind: 'waits', mode: 'acceptEdits' }],
    ['that only reads runs allowed everything, told to read', 'hermes', 'readOnly', null, { kind: 'reads' }],
    ['that only reads, held to a mode that asks, waits in it', 'claude', 'readOnly', { mode: 'acceptEdits' as const }, { kind: 'waits', mode: 'acceptEdits' }]
  ] as const)('says an agent %s on a connection the user opened', (_name, agent, capability, permissions, run) => {
    expect(openChannelRun({ agent, capability, permissions })).toEqual(run)
  })
})
