import { agentDescriptor, hasReadOnlyFence, helperAllowsMode, isHelper, readOnlyManaged, squadTeamModes, type Conversation } from '@antumi/protocol'

// What a conversation's options let the user change now: what a task or team settles is not the
// user's, and a turn in progress takes a new model and effort only once it ends.
export type OptionLocks = {
  permissionMode: boolean
  model: boolean
  note: 'optionsManaged' | 'optionsTeamModel' | 'optionsUpdating' | 'optionsAfterTurn' | null
}

// A member of a running team, whose mode the computer lets the user switch for the rest of the run
// (squad-member-mode-switch); one fenced to read only stays as it is.
export function memberModeSwitchable(conversation: Pick<Conversation, 'squadRunId' | 'parentConversationId' | 'workspaceReadOnly' | 'readOnlyByInstruction'>, features: readonly string[]): boolean {
  return features.includes('squad-member-mode-switch') && Boolean(conversation.squadRunId) && !conversation.parentConversationId && !hasReadOnlyFence(conversation)
}

// memberMode: memberModeSwitchable, which leaves the mode the user's while the model stays the team's.
export function optionLocks(conversation: Conversation, live: boolean, switching: boolean, memberMode = false): OptionLocks {
  const managed = Boolean(conversation.squadRunId || conversation.parentConversationId || readOnlyManaged(conversation))
  const modeManaged = managed && !memberMode
  const idle = !live || conversation.chat?.turn === 'idle' || Boolean(conversation.chat?.betweenTurns)
  const waiting = switching || Boolean(conversation.starting)
  return {
    permissionMode: modeManaged || waiting || (!idle && !agentDescriptor(conversation.agent).capabilities.optionsWhileBusy),
    model: managed || waiting || !idle,
    note: modeManaged ? 'optionsManaged' : waiting ? 'optionsUpdating' : managed ? 'optionsTeamModel' : !idle ? 'optionsAfterTurn' : null
  }
}

// A helper does small things rather than plan one, and a team member takes only what a team runs in.
export function offeredPermissionModes(conversation: Pick<Conversation, 'helperOf'>, modes: readonly string[], memberMode = false): string[] {
  const team: readonly string[] = squadTeamModes(true)
  return modes.filter((mode) => (!isHelper(conversation) || helperAllowsMode(mode)) && (!memberMode || team.includes(mode)))
}
