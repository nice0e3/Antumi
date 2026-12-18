import type { Conversation } from './conversation'
import type { ModelProvider } from './usage'
import { providerServes } from './usage'
import { say } from './words'

// What a conversation's options let the user change now, as the Android app's
// conversation-options.ts and provider-choice.ts: what a task or team settles is not the user's,
// and a turn in progress takes a new model and effort only once it ends.

// note: the string resource saying why, '' for nothing to say.
export interface OptionLocks {
  permissionMode: boolean
  model: boolean
  note: string
}

// Agents that take a new permission mode while a turn runs (their descriptor's optionsWhileBusy).
const OPTIONS_WHILE_BUSY: string[] = ['claude', 'codex', 'zcode']
// The modes a team runs in (protocol's squadTeamModes, bypass allowed).
const TEAM_MODES: string[] = ['ask', 'acceptEdits', 'auto', 'bypass']

export function takesOptionsWhileBusy(agent: string): boolean {
  return OPTIONS_WHILE_BUSY.indexOf(agent) >= 0
}

// Fenced to read only, rather than told so by its brief.
function readOnlyFence(conversation: Conversation): boolean {
  return conversation.workspaceReadOnly && !conversation.readOnlyByInstruction
}

// A member of a running team, whose mode the computer lets the user switch for the rest of the run
// (supported: it says squad-member-mode-switch); one fenced to read only stays as it is.
export function memberModeSwitchable(conversation: Conversation, supported: boolean): boolean {
  return supported && conversation.squadRunId !== null && conversation.parentId === null && !readOnlyFence(conversation)
}

// live: an agent attached to answer. switching: a change of the user's still on its way.
// memberMode: memberModeSwitchable, which leaves the mode the user's while the model stays the team's.
export function optionLocks(conversation: Conversation, live: boolean, switching: boolean, memberMode: boolean = false): OptionLocks {
  const readOnlyManaged = readOnlyFence(conversation) || (conversation.workspaceReadOnly && conversation.taskId !== null)
  const managed = conversation.squadRunId !== null || conversation.parentId !== null || readOnlyManaged
  const modeManaged = managed && !memberMode
  const idle = !live || conversation.turn === 'idle' || conversation.betweenTurns
  const waiting = switching || conversation.starting
  let note = ''
  if (modeManaged) note = 'options_managed'
  else if (waiting) note = 'options_updating'
  else if (managed) note = 'options_team_model'
  else if (!idle) note = 'options_after_turn'
  return {
    permissionMode: modeManaged || waiting || (!idle && !takesOptionsWhileBusy(conversation.agent)),
    model: managed || waiting || !idle,
    note: note
  }
}

export function optionsNoteText(note: string): string {
  if (note === 'options_managed') return say('options_managed')
  if (note === 'options_team_model') return say('options_team_model')
  if (note === 'options_after_turn') return say('options_after_turn')
  return note === 'options_updating' ? say('options_updating') : ''
}

// A helper does small things rather than plan one, and a team member takes only what a team runs in.
export function offeredPermissionModes(conversation: Conversation, modes: string[], memberMode: boolean = false): string[] {
  return modes.filter((mode: string) => (!conversation.helper || mode !== 'plan') && (!memberMode || TEAM_MODES.indexOf(mode) >= 0))
}

// The providers an agent can start on: ones with a key that serve it.
export function servingProviders(providers: ModelProvider[], agent: string): ModelProvider[] {
  return providers.filter((provider: ModelProvider) => providerServes(provider, agent))
}

// Whether there is a provider to pick at all: on its own configuration with none serving the agent
// there is nothing to choose. One still on a provider, even one gone since, keeps the choice so the
// user can switch back.
export function providerChoiceShown(value: string | null, serving: ModelProvider[]): boolean {
  return value !== null || serving.length > 0
}

// A pick shows at once, then gives way as soon as the computer reports another value than it did
// when the pick was made, so a slow confirmation does not read as a missed tap.
export interface OptionPick {
  value: string
  reported: string | null
}

export function shownOption(pick: OptionPick | null, reported: string | null): string | null {
  return pick !== null && pick.reported === reported ? pick.value : reported
}
