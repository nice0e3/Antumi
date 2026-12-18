import { describe, expect, it } from 'vitest'
import type { Conversation } from '@antumi/protocol'
import { memberModeSwitchable, offeredPermissionModes, optionLocks } from './conversation-options'

const conversation: Conversation = {
  id: 'conversation', title: '', titleLocked: false, agent: 'codex', workspacePath: '/project', projectPaths: ['/project'],
  managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0, chat: { turn: 'idle' }
}

describe('what a conversation options sheet lets the user change', () => {
  it('leaves an idle agent free, and its next start before it runs', () => {
    expect(optionLocks(conversation, true, false)).toEqual({ permissionMode: false, model: false, note: null })
    expect(optionLocks({ ...conversation, chat: null }, false, false)).toEqual({ permissionMode: false, model: false, note: null })
  })

  it('takes a mode but not a model while a turn runs, where the agent allows it', () => {
    const running = { ...conversation, chat: { turn: 'running' as const } }
    expect(optionLocks(running, true, false)).toEqual({ permissionMode: false, model: true, note: 'optionsAfterTurn' })
    const other = { ...running, agent: 'gemini' as const }
    expect(optionLocks(other, true, false)).toEqual({ permissionMode: true, model: true, note: 'optionsAfterTurn' })
  })

  it('allows a model between turns, and locks everything while switching', () => {
    const between = { ...conversation, chat: { turn: 'running' as const, betweenTurns: true } }
    expect(optionLocks(between, true, false).model).toBe(false)
    expect(optionLocks(conversation, true, true)).toEqual({ permissionMode: true, model: true, note: 'optionsUpdating' })
  })

  it('keeps a task or team the owner of its options', () => {
    for (const fields of [{ squadRunId: 'run' }, { parentConversationId: 'parent' }, { workspaceReadOnly: true }]) {
      expect(optionLocks({ ...conversation, ...fields }, true, false)).toMatchObject({ permissionMode: true, model: true, note: 'optionsManaged' })
    }
  })

  it('leaves a team member\'s mode the user\'s where the computer takes it, and its model the team\'s', () => {
    const member = { ...conversation, squadRunId: 'run' }
    const features = ['squad-member-mode-switch']
    expect(memberModeSwitchable(member, features)).toBe(true)
    expect(optionLocks(member, true, false, true)).toEqual({ permissionMode: false, model: true, note: 'optionsTeamModel' })
    expect(offeredPermissionModes(member, ['ask', 'acceptEdits', 'plan', 'bypass'], true)).toEqual(['ask', 'acceptEdits', 'bypass'])
    // Not on an older computer, for a member fenced to read only, or for one a member called.
    expect(memberModeSwitchable(member, [])).toBe(false)
    expect(memberModeSwitchable({ ...member, workspaceReadOnly: true }, features)).toBe(false)
    expect(memberModeSwitchable({ ...member, parentConversationId: 'parent' }, features)).toBe(false)
    expect(memberModeSwitchable(conversation, features)).toBe(false)
  })

  it('offers a helper any mode but planning', () => {
    const modes = ['ask', 'acceptEdits', 'plan']
    expect(offeredPermissionModes(conversation, modes)).toEqual(modes)
    expect(offeredPermissionModes({ helperOf: 'parent' }, modes)).toEqual(['ask', 'acceptEdits'])
  })
})
