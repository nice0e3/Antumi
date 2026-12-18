import { localized, t } from './i18n'
import { create } from 'zustand'
import { checkDiscussionProfile, researchRound, reviewRound, type AgentKind, type AgentProfile, type Discussion, type DiscussionAction, type DiscussionAttachmentInput, type DiscussionCreate, type DiscussionFormat, type DiscussionMemberFields, type DiscussionMemberStatus, type DiscussionPost, type DiscussionPreset, type DiscussionPresetFields, type DiscussionState } from '@antumi/protocol'
import { perform, useCore } from './core-store'
import type { FormatChoice } from './discussion-formats'
import { agentLabel } from './labels'

// Each open group chat's posts, by discussion id: fetched when its page opens, kept up by
// discussions.posts after. A discussion not fetched yet has no entry, so a post or two arriving
// for it is not mistaken for all of them.
export const useDiscussionPosts = create<Record<string, DiscussionPost[]>>()(() => ({}))

export function receiveDiscussionPosts(discussionId: string, posts: readonly DiscussionPost[]): void {
  useDiscussionPosts.setState((all) => {
    const known = all[discussionId]
    if (!known) return all
    return { ...all, [discussionId]: mergePosts(known, posts) }
  })
}

// Newer revisions replace older ones by id; the list stays in sequence order.
export function mergePosts(known: readonly DiscussionPost[], incoming: readonly DiscussionPost[]): DiscussionPost[] {
  const byId = new Map(known.map((post) => [post.id, post]))
  for (const post of incoming) {
    const held = byId.get(post.id)
    if (!held || held.updatedAt <= post.updatedAt) byId.set(post.id, post)
  }
  return [...byId.values()].sort((a, b) => a.sequence - b.sequence)
}

export function forgetDiscussionPosts(discussionId: string): void {
  useDiscussionPosts.setState((all) => {
    const { [discussionId]: _gone, ...rest } = all
    return rest
  }, true)
}

export async function loadDiscussionPosts(discussionId: string): Promise<void> {
  const posts = await perform((rpc) => rpc.call('discussions.posts', { id: discussionId }))
  // What arrived while asking is newer than the answer, or the same.
  if (posts) useDiscussionPosts.setState((all) => ({ ...all, [discussionId]: mergePosts(posts, all[discussionId] ?? []) }))
}

export function createDiscussion(fields: DiscussionCreate): Promise<Discussion | null> {
  return perform((rpc) => rpc.call('discussions.create', fields))
}

export async function saveDiscussionPreset(fields: DiscussionPresetFields, id?: string): Promise<DiscussionPreset | null> {
  const preset = await perform((rpc) => rpc.call('discussionPresets.save', { ...fields, ...(id ? { id } : {}) }))
  if (preset) {
    useCore.setState((state) => ({
      discussionPresets: [preset, ...state.discussionPresets.filter((item) => item.id !== preset.id)]
    }))
  }
  return preset
}

export async function saveDiscussionPresetFromDiscussion(discussionId: string, name: string, description = ''): Promise<DiscussionPreset | null> {
  const preset = await perform((rpc) => rpc.call('discussionPresets.saveFromDiscussion', { discussionId, name, description }))
  if (preset) {
    useCore.setState((state) => ({
      discussionPresets: [preset, ...state.discussionPresets.filter((item) => item.id !== preset.id)]
    }))
  }
  return preset
}

export async function deleteDiscussionPreset(id: string): Promise<{ ok: true } | null> {
  const result = await perform((rpc) => rpc.call('discussionPresets.delete', { id }))
  if (result) {
    useCore.setState((state) => ({
      discussionPresets: state.discussionPresets.filter((item) => item.id !== id)
    }))
  }
  return result
}

// A member as picked: name is null while it follows the agent and model; permissionMode is unset
// until its picker settles on the agent's initial mode. profileId: the saved agent it is, whose name
// and agent, model and provider it goes with whatever the rest says (memberAsJoining).
export type DiscussionMemberDraft = {
  key: string
  profileId?: string
  agent: AgentKind
  modelProvider?: string
  model?: string
  effort?: string
  permissionMode?: DiscussionMemberFields['permissionMode']
  name: string | null
  role: string
}

// rounds: null while the format's own default applies.
export type DiscussionDraftSettings = {
  choice: FormatChoice
  members: DiscussionMemberDraft[]
  chair: number
  rounds: number | null
  anonymous: boolean
  requirements: string
}

// Copies a saved group chat config into independent draft settings so temporary edits never mutate
// or overwrite the saved preset.
export function discussionPresetDraftSettings(
  preset: Pick<DiscussionPreset, 'members' | 'chair' | 'format' | 'maxRounds' | 'anonymous' | 'requirements'>,
  createKey: () => string = () => crypto.randomUUID()
): DiscussionDraftSettings {
  return {
    choice: preset.format,
    members: preset.members.map((member) => ({
      key: createKey(),
      ...(member.profileId ? { profileId: member.profileId } : {}),
      agent: member.agent,
      ...(member.modelProvider ? { modelProvider: member.modelProvider } : {}),
      ...(member.model ? { model: member.model } : {}),
      ...(member.effort ? { effort: member.effort } : {}),
      ...(member.permissionMode ? { permissionMode: member.permissionMode } : {}),
      name: member.name,
      role: member.role
    })),
    chair: Math.min(Math.max(0, preset.chair), Math.max(0, preset.members.length - 1)),
    rounds: preset.maxRounds,
    anonymous: preset.anonymous,
    requirements: preset.requirements
  }
}

// A member as it will join: one that is a saved agent goes by the agent as it is now, as core will
// have it; one whose agent is gone shows as it was picked.
export function memberAsJoining(member: DiscussionMemberDraft, profiles: Readonly<Record<string, AgentProfile>>): DiscussionMemberDraft {
  const profile = member.profileId ? profiles[member.profileId] : undefined
  if (!profile) return member
  const { modelProvider: _provider, model: _model, effort: _effort, ...rest } = member
  return {
    ...rest, agent: profile.agent, name: profile.name,
    ...(profile.modelProvider ? { modelProvider: profile.modelProvider } : {}),
    ...(profile.model ? { model: profile.model } : {}),
    ...(profile.effort ? { effort: profile.effort } : {})
  }
}

// Whether a member is a saved agent that can no longer sit in a group chat: it holds the start back.
export function memberProfileUnavailable(member: DiscussionMemberDraft, profiles: Readonly<Record<string, AgentProfile>>): boolean {
  return Boolean(member.profileId) && checkDiscussionProfile(member.profileId ? profiles[member.profileId] : null) !== null
}

export function addDiscussionMember(id: string, member: DiscussionMemberFields): Promise<Discussion | null> {
  return perform((rpc) => rpc.call('discussions.addMember', { id, member }))
}

export function removeDiscussionMember(id: string, memberId: string): Promise<Discussion | null> {
  return perform((rpc) => rpc.call('discussions.removeMember', { id, memberId }))
}

export function setDiscussionProjects(id: string, projectPaths: readonly string[]): Promise<Discussion | null> {
  return perform((rpc) => rpc.call('discussions.setProjects', { id, projectPaths: [...projectPaths] }))
}

export function postToDiscussion(id: string, text: string, mentions: readonly string[], attachments: DiscussionAttachmentInput = {}): Promise<DiscussionPost | null> {
  return perform((rpc) => rpc.call('discussions.post', { id, text, mentions: [...mentions], ...attachments }))
}

export function newDiscussionTopic(id: string, text: string, attachments: DiscussionAttachmentInput = {}): Promise<DiscussionPost | null> {
  return perform((rpc) => rpc.call('discussions.newTopic', { id, text, ...attachments }))
}

export function controlDiscussion(id: string, action: DiscussionAction): Promise<Discussion | null> {
  return perform((rpc) => rpc.call('discussions.control', { id, action }))
}

export function renameDiscussion(id: string, title: string): Promise<Discussion | null> {
  return perform((rpc) => rpc.call('discussions.rename', { id, title }))
}

export function setDiscussionPinned(id: string, pinned: boolean): Promise<Discussion | null> {
  return perform((rpc) => rpc.call('discussions.setPinned', { id, pinned }))
}

export function archiveDiscussion(id: string, archived: boolean): Promise<Discussion | null> {
  return perform((rpc) => rpc.call('discussions.setArchived', { id, archived }))
}

export function deleteDiscussion(id: string): Promise<{ ok: true } | null> {
  return perform((rpc) => rpc.call('discussions.delete', { id }))
}

export const DISCUSSION_STATE_LABEL: Record<DiscussionState, string> = localized(() => ({
  running: t('discussions.discussing'),
  pausing: t('discussions.pauseAfterThisRound'),
  paused: t('SquadWorkPanel.paused'),
  done: t('discussions.summarized')
}))

export const MEMBER_STATUS_LABEL: Record<DiscussionMemberStatus, string> = localized(() => ({
  idle: t('SquadWorkPanel.idle'),
  working: t('discussions.speaking'),
  awaiting: t('ChatPlan.awaitingYourApproval')
}))

// Where the discussion stands, in a few words for its header and its row.
// Rounds count from the topic now discussed.
export function discussionProgress(discussion: Pick<Discussion, 'state' | 'step' | 'round' | 'lastRound' | 'topicStart'> & { format?: DiscussionFormat }): string {
  if (discussion.format === 'review') return reviewProgress(discussion)
  if (discussion.format === 'research') return researchProgress(discussion)
  if (discussion.format === 'free') return freeProgress(discussion)
  if (discussion.state === 'done') return DISCUSSION_STATE_LABEL.done
  const { round, lastRound, topicStart } = discussion
  const where = discussion.step === 'summary' ? t('DiscussionView.summary') : round > topicStart ? t('discussions.round', { value1: round - topicStart, value2: Math.max(round, lastRound) - topicStart }) : t('SquadWorkPanel.preparing')
  return discussion.state === 'running' ? where : `${where} · ${DISCUSSION_STATE_LABEL[discussion.state]}`
}

// A review by the draft it is on and what is being done with it.
function reviewProgress(discussion: Pick<Discussion, 'state' | 'step' | 'round'>): string {
  if (discussion.state === 'done') return t('discussions.reviewDone')
  const { stage, version } = reviewRound(Math.max(discussion.round, 1))
  const where = discussion.step === 'summary' ? t('discussions.reviewFinishing') : stage === 'review' ? t('discussions.reviewReviewing', { version }) : stage === 'draft' ? t('discussions.reviewDrafting') : t('discussions.reviewRevising', { version })
  return discussion.state === 'running' ? where : `${where} · ${DISCUSSION_STATE_LABEL[discussion.state]}`
}

// A free chat has no rounds and no end: members are answering, the chair is summing up, or it waits.
function freeProgress(discussion: Pick<Discussion, 'state' | 'step'>): string {
  if (discussion.state !== 'running' && discussion.state !== 'pausing') return t('discussions.freeIdle')
  return discussion.step === 'summary' ? t('discussions.freeSumming') : t('discussions.freeAnswering')
}

function researchProgress(discussion: Pick<Discussion, 'state' | 'step' | 'round'>): string {
  if (discussion.state === 'done') return t('discussions.researchDone')
  const stage = researchRound(Math.max(discussion.round, 1))
  const where = stage === 'split' ? t('discussions.researchSplitting') : stage === 'research' ? t('discussions.researchResearching') : t('discussions.researchReporting')
  return discussion.state === 'running' ? where : `${where} · ${DISCUSSION_STATE_LABEL[discussion.state]}`
}

// A member's name until the user gives it one: its agent, and the model where one is picked.
export function defaultMemberName(agent: AgentKind, model: string | null): string {
  return model ? `${agentLabel(agent)} · ${model}` : agentLabel(agent)
}

// Names every member at once: each answers now, rather than all in the next round as an unnamed post does.
export const EVERYONE = '所有人'

// The names the composer's @ picks members by, longest first so a name that starts another wins.
export function mentionedMembers(text: string, members: readonly Pick<Discussion['members'][number], 'id' | 'name'>[]): string[] {
  if (text.includes(`@${EVERYONE}`) || /@everyone\b/i.test(text)) return members.map((member) => member.id)
  const sorted = [...members].sort((a, b) => b.name.length - a.name.length)
  const found = new Set<string>()
  let rest = text
  for (const member of sorted) {
    const tag = `@${member.name}`
    if (rest.includes(tag)) {
      found.add(member.id)
      rest = rest.split(tag).join(' ')
    }
  }
  return members.filter((member) => found.has(member.id)).map((member) => member.id)
}

// The @ being typed at the caret: where it starts and what follows it, while that is one word.
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret)
  const at = before.lastIndexOf('@')
  if (at < 0 || (at > 0 && !/\s/.test(before[at - 1] ?? ''))) return null
  const query = before.slice(at + 1)
  return /\s/.test(query) ? null : { start: at, query }
}

// What the @ list offers for a query: everyone first, then the members whose names hold it.
export function mentionChoices<M extends Pick<Discussion['members'][number], 'name'>>(members: readonly M[], query: string): Array<M | typeof EVERYONE> {
  const needle = query.toLowerCase()
  const choices: Array<M | typeof EVERYONE> = (EVERYONE.includes(needle) || 'everyone'.includes(needle)) ? [EVERYONE] : []
  return [...choices, ...members.filter((member) => member.name.toLowerCase().includes(needle))]
}
