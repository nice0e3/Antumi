import { describe, expect, it } from 'vitest'
import { AgentProfileFields } from './agent-profile'
import { ALLOW_EVERYTHING, agentMode, allowsEverything, answersAttended, answersUnattended, delegatesUnattended, heldMode, savedPermissions, savesMemoryDirectly } from './agent-permissions'

describe('agent permissions', () => {
  it('leaves them out of a profile saved before there were any, and takes null for none', () => {
    expect(AgentProfileFields.parse({ name: 'a', agent: 'claude' }).permissions).toBeUndefined()
    expect(AgentProfileFields.parse({ name: 'a', agent: 'claude', permissions: null }).permissions).toBeNull()
    expect(AgentProfileFields.safeParse({ name: 'a', agent: 'claude', permissions: { mode: 'plan' } }).success).toBe(false)
  })

  it('reads the mode the user set, from either field, an agent that only reads included', () => {
    expect(agentMode({ capability: 'develop' })).toBeNull()
    expect(agentMode({ capability: 'develop', delegationMode: 'acceptEdits' })).toBe('acceptEdits')
    expect(agentMode({ capability: 'develop', delegationMode: 'acceptEdits', permissions: { mode: 'bypass' } })).toBe('bypass')
    expect(agentMode({ capability: 'readOnly', delegationMode: 'bypass', permissions: { mode: 'bypass' } })).toBe('bypass')
    expect(agentMode({ capability: 'readOnly' })).toBeNull()
  })

  it('holds it to the mode set where its agent has it, and to the next one down where it does not', () => {
    const allowed = { capability: 'develop', permissions: { mode: 'bypass' } } as const
    expect(heldMode(allowed, ['ask', 'acceptEdits', 'plan', 'bypass'])).toBe('bypass')
    expect(heldMode(allowed, ['ask', 'acceptEdits', 'auto'])).toBe('auto')
    expect(heldMode({ capability: 'develop', permissions: { mode: 'auto' } }, ['ask', 'acceptEdits', 'bypass'])).toBe('acceptEdits')
    expect(heldMode({ capability: 'develop', permissions: { mode: 'ask' } }, ['acceptEdits', 'plan'])).toBeNull()
    expect(heldMode({ capability: 'develop' }, ['ask', 'bypass'])).toBeNull()
  })

  it('answers for the user in a run nobody watches unless the user holds the agent to a mode that asks', () => {
    expect(answersUnattended({ capability: 'develop' })).toBe(true)
    expect(answersUnattended({ capability: 'develop', permissions: { mode: 'bypass' } })).toBe(true)
    expect(answersUnattended({ capability: 'readOnly' })).toBe(true)
    for (const mode of ['ask', 'acceptEdits', 'auto'] as const) expect(answersUnattended({ capability: 'develop', permissions: { mode } }), mode).toBe(false)
    expect(answersUnattended({ capability: 'develop', delegationMode: 'ask' })).toBe(false)
  })

  it('answers where someone watches only for an agent allowed everything that has no mode for it, in its widest', () => {
    const hermes = { agent: 'hermes', capability: 'develop', permissions: { mode: 'bypass' } } as const
    const offered = ['ask', 'acceptEdits', 'auto']
    expect(answersAttended(hermes, 'auto', offered)).toBe(true)
    // The user turned it down in this conversation.
    expect(answersAttended(hermes, 'ask', offered)).toBe(false)
    expect(answersAttended(hermes, null, offered)).toBe(false)
    // An agent with such a mode is simply started in it: in another, even one started without it on offer, the user put it there.
    expect(answersAttended({ ...hermes, agent: 'codex' }, 'acceptEdits', ['ask', 'acceptEdits', 'bypass'])).toBe(false)
    expect(answersAttended({ ...hermes, agent: 'openclaw' }, 'ask', ['ask'])).toBe(false)
    expect(answersAttended({ ...hermes, agent: 'claude' }, 'auto', ['ask', 'acceptEdits', 'auto'])).toBe(false)
    expect(answersAttended({ ...hermes, permissions: { mode: 'auto' } }, 'auto', offered)).toBe(false)
    expect(answersAttended({ ...hermes, permissions: null }, 'auto', offered)).toBe(false)
  })

  it('reads each of the rest as closed until the user opens it', () => {
    for (const read of [delegatesUnattended, savesMemoryDirectly]) {
      expect(read({})).toBe(false)
      expect(read({ permissions: null })).toBe(false)
      expect(read({ permissions: { unattendedDelegation: false, memory: 'confirm' } })).toBe(false)
      expect(read({ permissions: ALLOW_EVERYTHING })).toBe(true)
    }
    expect(allowsEverything({ capability: 'develop', permissions: ALLOW_EVERYTHING })).toBe(true)
    expect(allowsEverything({ capability: 'develop', permissions: { ...ALLOW_EVERYTHING, memory: 'confirm' } })).toBe(false)
    expect(allowsEverything({ capability: 'readOnly', permissions: ALLOW_EVERYTHING })).toBe(true)
    // Chat platforms are each connection's: an agent allowed everything before, open there or not, still is.
    expect(allowsEverything({ capability: 'develop', permissions: { ...ALLOW_EVERYTHING, channels: 'open' } })).toBe(true)
    expect(allowsEverything({ capability: 'develop', permissions: { ...ALLOW_EVERYTHING, channels: 'locked' } })).toBe(true)
  })

  describe('savedPermissions', () => {
    const open = { unattendedDelegation: true, memory: 'direct' } as const

    it('takes what a writer that knows them names, with both modes the same', () => {
      expect(savedPermissions(null, { capability: 'develop', delegationMode: null, permissions: ALLOW_EVERYTHING })).toEqual({ delegationMode: 'bypass', permissions: ALLOW_EVERYTHING })
      expect(savedPermissions({ capability: 'develop', delegationMode: 'bypass', permissions: ALLOW_EVERYTHING }, { capability: 'develop', delegationMode: null, permissions: open }))
        .toEqual({ delegationMode: null, permissions: open })
      expect(savedPermissions({ capability: 'develop', permissions: ALLOW_EVERYTHING }, { capability: 'develop', delegationMode: null, permissions: null })).toEqual({ delegationMode: null, permissions: null })
      // Named in delegationMode alone, as an import does.
      expect(savedPermissions(null, { capability: 'develop', delegationMode: 'acceptEdits', permissions: null })).toEqual({ delegationMode: 'acceptEdits', permissions: { mode: 'acceptEdits' } })
    })

    it('keeps the agent\'s for a writer that does not know them, which changes the mode alone', () => {
      const had = { capability: 'develop', delegationMode: 'bypass', permissions: ALLOW_EVERYTHING } as const
      expect(savedPermissions(had, { capability: 'develop', delegationMode: 'bypass' })).toEqual({ delegationMode: 'bypass', permissions: ALLOW_EVERYTHING })
      expect(savedPermissions(had, { capability: 'develop', delegationMode: 'ask' })).toEqual({ delegationMode: 'ask', permissions: { ...ALLOW_EVERYTHING, mode: 'ask' } })
      expect(savedPermissions(had, { capability: 'develop', delegationMode: null })).toEqual({ delegationMode: null, permissions: { unattendedDelegation: true, memory: 'direct' } })
      expect(savedPermissions(null, { capability: 'develop', delegationMode: 'auto' })).toEqual({ delegationMode: 'auto', permissions: { mode: 'auto' } })
      expect(savedPermissions(null, { capability: 'develop' })).toEqual({ delegationMode: null, permissions: null })
    })

    it('keeps the mode too for a writer that names neither it nor the permissions, and drops it only on null', () => {
      const had = { capability: 'develop', delegationMode: 'bypass', permissions: ALLOW_EVERYTHING } as const
      expect(savedPermissions(had, { capability: 'develop' })).toEqual({ delegationMode: 'bypass', permissions: ALLOW_EVERYTHING })
      // An agent saved before permissions has its mode in delegationMode alone.
      expect(savedPermissions({ capability: 'develop', delegationMode: 'ask', permissions: null }, { capability: 'develop' })).toEqual({ delegationMode: 'ask', permissions: { mode: 'ask' } })
      // Permissions named without a mode are all of them: none is left over from before.
      expect(savedPermissions(had, { capability: 'develop', permissions: { memory: 'direct' } })).toEqual({ delegationMode: null, permissions: { memory: 'direct' } })
      expect(savedPermissions(had, { capability: 'develop', delegationMode: null })).toEqual({ delegationMode: null, permissions: { unattendedDelegation: true, memory: 'direct' } })
      // Made to only read, it keeps the mode the user set: reading is said, not a mode.
      expect(savedPermissions(had, { capability: 'readOnly' })).toEqual({ delegationMode: 'bypass', permissions: ALLOW_EVERYTHING })
    })

    it.each([
      ['a writer that names it open', 'locked', { channels: 'open' }, 'locked'],
      ['a writer that names it locked', 'open', { channels: 'locked' }, 'open'],
      ['a writer that leaves it out', 'open', { memory: 'direct' }, 'open'],
      ['a writer that takes every permission away', 'open', null, 'open'],
      ['a writer that does not know permissions', 'open', undefined, 'open'],
      ['a new agent, named open', undefined, { channels: 'open' }, undefined]
    ] as const)('keeps what the agent had of chat platforms, whatever %s sends', (_writer, had, permissions, kept) => {
      const existing = had ? { capability: 'develop', permissions: { channels: had } } as const : null
      expect(savedPermissions(existing, { capability: 'develop', permissions }).permissions?.channels).toBe(kept)
    })

    it('keeps the mode of an agent that only reads, as it is the user\'s', () => {
      expect(savedPermissions(null, { capability: 'readOnly', delegationMode: 'bypass', permissions: ALLOW_EVERYTHING }))
        .toEqual({ delegationMode: 'bypass', permissions: ALLOW_EVERYTHING })
    })
  })
})
