import { randomUUID } from 'node:crypto'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import type { z } from 'zod'
import {
  agentDescriptor, agentBypassMode, restorePermissionMode,
  checkAddDiscussionMember,
  checkDiscussionProfile,
  checkArchiveDiscussion,
  checkDiscussionAction,
  checkDiscussionMention,
  checkEditDiscussionProjects,
  checkNewDiscussionTopic,
  checkRemoveDiscussionMember,
  currentTopic,
  discussionMemberOf,
  DEFAULT_DISCUSSION_REQUIREMENTS,
  Discussion,
  DiscussionAttachmentInput,
  DiscussionCreate,
  DiscussionMemberFields,
  DiscussionPost,
  hasDiscussionAttachments,
  MAX_CHAT_IMAGES,
  PLAN_TOOLS,
  repeatedDiscussionProfile,
  researchRound,
  reviewRound,
  stepwise,
  type AgentKind,
  type AgentProfile,
  type ChatImage,
  type ChatItem,
  type ChatPermissionMode,
  type Conversation,
  type DiscussionAction,
  type DiscussionMember,
  type DiscussionMemberStatus,
  type DiscussionPostKind
} from '@antumi/protocol'
import type { AttachmentStore } from './attachment-store'
import { FREED_ATTACHMENT_GRACE_MS, type AttachmentSweeper } from './attachment-sweep'
import type { ConversationService } from './conversation-service'
import { draftPrompt, freeIntro, freePrompt, holdsPosition, openingPrompt, replyPrompt, reportPrompt, researchPrompt, reviewPrompt, reviewVerdict, speakerName, revisePrompt, roundPrompt, skipsTurn, splitPrompt, summaryPrompt, topicPrompt } from './discussion-prompt'
import { nextResearchStep, researchAssignments, listedResearchers } from './discussion-research'
import { nextReviewStep, reviewLastRound } from './discussion-review'
import { Rejection } from './rejection'

const REF_PREFIX = 'discussion:'
const TURN_PREFIX = `turn:${REF_PREFIX}`
const UNSUPPORTED_IMAGES = /(?:chat-images-unsupported|unsupported image input|image inputs? (?:is|are) not supported|(?:does not|doesn't|do not) support (?:image|vision)|unsupported (?:input )?modality:? image|不支持图片输入)/i
const PLAN_DENIAL = '这是只读讨论，不执行计划。请不要提交计划，直接把你的看法作为文字回答写出来。'

const DISCUSSION_SELECT = `SELECT id, title, topic, format, requirements, project_paths AS projectPaths, chair_id AS chairId, max_rounds AS maxRounds,
  anonymous, state, step, round, last_round AS lastRound, topic_start AS topicStart, pinned_at AS pinnedAt, archived_at AS archivedAt, created_at AS createdAt, updated_at AS updatedAt
  FROM discussions`
const MEMBER_SELECT = `SELECT id, discussion_id AS discussionId, conversation_id AS conversationId, agent, model_provider AS modelProvider, model, effort,
  permission_mode AS permissionMode, profile_id AS profileId, name, role, position, removed_at AS removedAt FROM discussion_members`
const POST_SELECT = `SELECT id, discussion_id AS discussionId, sequence, round, member_id AS memberId, kind, text, mentions,
  topic, initial, attachments, delivery, reply_to AS replyTo, delivered, state, model_settings, skipped, error, stage, version, verdict,
  created_at AS createdAt, updated_at AS updatedAt FROM discussion_posts`

type PostAttachments = Pick<DiscussionPost, 'images' | 'files'>
type MemberFields = z.output<typeof DiscussionMemberFields>
// The saved agents a member may be (feature discussion-profiles): one as saved now, and the mode
// the user holds it to.
export type DiscussionProfiles = { saved(id: string): AgentProfile | null; heldMode(profile: AgentProfile): Promise<ChatPermissionMode | null> }
type Delivery = { text: string; sources: string[]; textOnly?: boolean }
type PendingAsk = { post: DiscussionPost; member: DiscussionMember; delivery: Delivery }
type StoredPost = DiscussionPost & { delivered: string[]; delivery: Delivery | null; replyTo: string | null; initial: boolean }
type PostFields = Pick<DiscussionPost, 'round' | 'memberId' | 'kind' | 'text' | 'mentions' | 'state'>
  & Partial<Pick<StoredPost, 'topic' | 'initial' | 'stage' | 'version' | 'verdict' | 'images' | 'files' | 'delivery' | 'replyTo' | 'modelSettings'>>
// What a turn is asked as: in a review, the stage and draft version it writes, and which of the
// posts it has not seen it may see.
type Ask = Pick<DiscussionPost, 'stage' | 'version'> & { visible?: (post: DiscussionPost) => boolean }

// What a group chat is called until the user names it: its topic's first line.
function titleOf(topic: string): string {
  return [...(topic.split(/\r?\n/).find((line) => line.trim()) ?? '群聊').trim()].slice(0, 40).join('')
}

export type DiscussionEvents = {
  changed: (discussion: Discussion) => void
  deleted: (id: string) => void
  posts: (discussionId: string, posts: DiscussionPost[]) => void
}

export type DiscussionDeps = {
  conversations: Pick<ConversationService,
    'create' | 'get' | 'continue' | 'send' | 'messages' | 'chatPage' | 'replyOf' | 'interrupt' | 'respond' | 'delete' | 'stop' | 'validateStartOptions' | 'capacityAvailable' | 'setAdditionalProjects' | 'delegationReceipt' | 'supportsImageInput' | 'unattendedStartMode'>
  attachments: AttachmentStore
  sweeper?: AttachmentSweeper
  events: DiscussionEvents
  // What orders a free chat's members for each pass; tests make it predictable.
  random?: () => number
}

function publicPost({ delivered: _delivered, delivery: _delivery, replyTo: _replyTo, initial: _initial, ...post }: StoredPost): DiscussionPost {
  return post
}

// The reason, and below it what went wrong in the agent's own words (its stderr, a refusal), which a
// reason alone leaves out: "chat-start-failed" says nothing of why.
function failure(error: unknown): string {
  if (error instanceof Rejection) return error.message && error.message !== error.reason ? `${error.reason}\n${error.message}` : error.reason
  return error instanceof Error ? error.message : String(error)
}

function turnPostId(item: ChatItem): string | null {
  return item.kind === 'turn' && item.id.startsWith(TURN_PREFIX) ? item.id.slice(TURN_PREFIX.length).replace(/:text$/, '') : null
}

// Group chats: each member talks in a conversation of its own, so its agent, model, session and
// approvals are a conversation's like any other. This only orchestrates: it sends each member a
// message named after the post it is to become, and when that message's turn ends, takes the
// turn's reply as the post. A round goes out to every member at once; once all of it is in, the
// next round goes, or the chair's summary. Each discussion's steps run one after another.
function deliveryRef(postId: string, delivery?: Delivery | null): string {
  return `${REF_PREFIX}${postId}${delivery?.textOnly ? ':text' : ''}`
}

export class DiscussionService {
  private readonly db: DatabaseSync
  private readonly chains = new Map<string, Promise<unknown>>()
  // Each member's status as last announced, so a conversation's every change does not re-send the discussion.
  private readonly statuses = new Map<string, DiscussionMemberStatus>()
  // Each free chat's members yet to answer the post now going round, in order. Kept in memory
  // alone: after a restart, those not yet asked are not.
  private readonly passes = new Map<string, string[]>()

  constructor(
    file: string,
    private readonly deps: DiscussionDeps,
    private readonly now: () => number = Date.now,
    // When a turn's reply is read: after the chat items that end it, which come before its message is recorded.
    private readonly later: (run: () => void) => void = (run) => setImmediate(run)
  ) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL')
  }

  close(): void { this.db.close() }

  private profiles: DiscussionProfiles | null = null
  setProfiles(profiles: DiscussionProfiles): void { this.profiles = profiles }

  // A member that is a saved agent, as the agent is now (discussionMemberOf), in the mode the user
  // holds it to where the member picked none; one set up here alone, as it is.
  private async resolveMember(fields: MemberFields): Promise<{ member: MemberFields; profile: AgentProfile | null }> {
    if (!fields.profileId) return { member: fields, profile: null }
    const profile = this.profiles?.saved(fields.profileId) ?? null
    const blocked = checkDiscussionProfile(profile)
    if (blocked || !profile) throw new Rejection(`discussion-member-${blocked ?? 'profile-not-found'}`, blocked === 'profile-for-channels' ? `「${profile?.name}」只接聊天平台，不能当群聊成员` : blocked === 'profile-archived' ? `「${profile?.name}」已归档` : '这个智能体已不存在')
    const member = discussionMemberOf(fields, profile)
    const held = member.permissionMode ? null : await this.profiles?.heldMode(profile) ?? null
    return { member: held ? { ...member, permissionMode: held } : member, profile }
  }

  // The agent a member's conversation runs as: the one resolved as it joined, else the saved one now
  // (its conversation made again after it went), none where the agent has gone since.
  private profileOf(member: Pick<DiscussionMember, 'profileId'>): AgentProfile | null {
    return member.profileId ? this.profiles?.saved(member.profileId) ?? null : null
  }

  list(): Discussion[] {
    return this.db.prepare(`${DISCUSSION_SELECT} ORDER BY pinned_at IS NULL, pinned_at DESC, updated_at DESC`).all().map((row) => this.describe(row))
  }

  get(id: string): Discussion {
    const row = this.db.prepare(`${DISCUSSION_SELECT} WHERE id = ?`).get(id)
    if (!row) throw new Rejection('discussion-not-found', `no discussion ${id}`)
    return this.describe(row)
  }

  posts(id: string): DiscussionPost[] {
    this.get(id)
    return this.storedPosts(id).filter((post) => !post.initial).map(publicPost)
  }

  async readText(id: string, postId: string, fileId: string, offset: number, length: number): Promise<Uint8Array> {
    const post = this.postOf(id, postId)
    if (!post.files?.some((file) => file.id === fileId)) throw new Rejection('attachment-not-found')
    return this.deps.attachments.readDiscussionText(fileId, offset, length)
  }

  async create(fields: DiscussionCreate): Promise<Discussion> {
    const parsed = DiscussionCreate.parse(fields)
    const resolved: { member: MemberFields; profile: AgentProfile | null }[] = []
    for (const member of parsed.members) resolved.push(await this.resolveMember(member))
    if (repeatedDiscussionProfile(resolved.map(({ member }) => member))) throw new Rejection('discussion-member-profile-taken', '同一个智能体在群聊里只能出现一次')
    const modes: ChatPermissionMode[] = []
    for (const { member } of resolved) modes.push(await this.memberMode(member))
    for (const agent of new Set(resolved.map(({ member }) => member.agent))) {
      if (!this.deps.conversations.capacityAvailable(agent)) throw new Rejection('agent-capacity')
    }
    const id = randomUUID()
    const at = this.now()
    const title = parsed.title || titleOf(parsed.topic)
    const members = resolved.map(({ member }, index) => ({ ...member, permissionMode: modes[index]!, id: randomUUID(), conversationId: randomUUID() }))
    const chairId = members[parsed.chair]!.id
    const attachments = await this.resolveAttachments(parsed)
    // A review's maxRounds counts revisions; its rounds run to the review of the last one.
    // A free chat has no last round, and is pinned, as one the user keeps coming back to.
    const free = parsed.format === 'free'
    const lastRound = parsed.format === 'review' ? reviewLastRound(parsed.maxRounds) : free ? 0 : parsed.maxRounds
    this.transaction(() => {
      this.db.prepare(`INSERT INTO discussions (id, title, topic, format, requirements, project_paths, chair_id, max_rounds, anonymous, state, step, round, last_round, pinned_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', NULL, 0, ?, ?, ?, ?)`)
      .run(id, title, parsed.topic, parsed.format, parsed.requirements, JSON.stringify(parsed.projectPaths), chairId, parsed.maxRounds, Number(parsed.anonymous), lastRound, free ? at : null, at, at)
      const insert = this.db.prepare(`INSERT INTO discussion_members (id, discussion_id, position, conversation_id, agent, model_provider, model, effort, permission_mode, profile_id, name, role)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      members.forEach((member, position) => insert.run(member.id, id, position, member.conversationId, member.agent, member.modelProvider ?? null, member.model ?? null, member.effort ?? null, member.permissionMode, member.profileId ?? null, member.name, member.role))
      if (attachments.images || attachments.files) {
        this.insertPost(id, { round: 0, memberId: null, kind: 'user', text: parsed.topic, mentions: [], state: 'done', initial: true, ...attachments })
      }
    })
    return this.serially(id, async () => {
      const discussion = this.get(id)
      try {
        for (const [index, member] of discussion.members.entries()) await this.createMemberConversation(discussion, member, modes[index], resolved[index]?.profile)
      } catch (error) {
        for (const member of discussion.members) {
          if (this.conversation(member.conversationId)) await this.deps.conversations.delete(member.conversationId).catch(() => {})
        }
        this.transaction(() => {
          this.db.prepare('DELETE FROM discussion_posts WHERE discussion_id = ?').run(id)
          this.db.prepare('DELETE FROM discussion_members WHERE discussion_id = ?').run(id)
          this.db.prepare('DELETE FROM discussions WHERE id = ?').run(id)
        })
        throw error
      }
      this.followUp(id, () => this.advance(id))
      return this.announce(id)
    })
  }

  // In the mode just settled, else the one stored with it, else (made before modes were stored, or
  // no longer offered) the least asking.
  private async createMemberConversation(discussion: Discussion, member: DiscussionMember, settled?: ChatPermissionMode, profile = this.profileOf(member)): Promise<Conversation> {
    const { agent, name, conversationId } = member
    const permissionMode = settled ?? await this.memberMode(member).catch(() => this.memberMode({ ...member, permissionMode: null }))
    return this.deps.conversations.create(agent, discussion.projectPaths, permissionMode === 'bypass' ? true : undefined, {
      permissionMode, modelProvider: member.modelProvider ?? undefined,
      model: member.model ?? undefined, effort: member.effort ?? undefined, deferStart: true, ...(profile ? { profile } : {})
    }, null, conversationId, { id: discussion.id, title: `${discussion.title} · ${name}` })
  }

  // What a member starts in: the mode the user picked, if its agent offers it there; else the mode
  // its agent asks least in, bypass where it has one, else its careful unattended mode, as the
  // client's picker starts at. Staying read-only and not asking the user are the prompt's rules
  // either way. An agent with neither keeps its read-only mode.
  private async memberMode(member: { agent: AgentKind; modelProvider?: string | null; model?: string | null; effort?: string | null; permissionMode?: ChatPermissionMode | null }): Promise<ChatPermissionMode> {
    const { conversations } = this.deps
    const { agent, model, effort } = member
    const provider = member.modelProvider ?? undefined
    // Group chats always pass a protected attachment directory.
    const bypass = agentDescriptor(agent).bypassWithReferences !== false
    const picked = member.permissionMode && restorePermissionMode(agent, member.permissionMode)
    if (!bypass && member.permissionMode === agentBypassMode(agent) && member.permissionMode !== 'bypass') {
      throw new Rejection('chat-option-invalid', '群聊需要保护附件，不能使用此权限模式')
    }
    if (picked && (bypass || picked !== agentBypassMode(agent))) {
      await conversations.validateStartOptions(agent, { permissionMode: picked, model, effort, requirePermissionMode: true }, provider)
      return picked
    }
    for (const wanted of bypass ? ['bypass', 'acceptEdits'] as const : ['acceptEdits'] as const) {
      const mode = await conversations.unattendedStartMode(agent, wanted, model, provider).catch(() => null)
      if (!mode) continue
      try {
        await conversations.validateStartOptions(agent, { permissionMode: mode, model, effort }, provider)
        return mode
      } catch {
        // Not offered where it runs (bypass on some backends): the next one down.
      }
    }
    const reading = agentDescriptor(agent).discussionMode
    await conversations.validateStartOptions(agent, { permissionMode: reading, model, effort }, provider)
    return reading
  }

  // The user's word: to the members it names, who answer it alone, or to all in the next round. In
  // a free chat it cuts short the turns not yet begun; one that names no one goes round anew.
  async post(id: string, text: string, mentions: readonly string[] = [], input: DiscussionAttachmentInput = {}): Promise<DiscussionPost> {
    const { said, next } = await this.serially(id, async () => {
      const discussion = this.writable(id)
      const named = [...new Set(mentions)].map((memberId) => {
        const member = discussion.members.find((each) => each.id === memberId)
        if (!member) throw new Rejection('discussion-member-not-found', `no member ${memberId}`)
        return member
      })
      const pending = this.storedPosts(id).filter((post) => post.state === 'pending')
      if (named.some((member) => pending.some((post) => post.memberId === member.id))) throw new Rejection('discussion-member-busy', 'a member named is still answering')
      if (named.length > 0 && checkDiscussionMention(discussion)) throw new Rejection('discussion-busy', 'members are named once the review is not running')
      const attachments = await this.resolveAttachments(input)
      const stopped = discussion.state === 'paused' || discussion.state === 'done'
      const free = discussion.format === 'free'
      const pass = free && named.length === 0
      const nextRound = discussion.format === 'review' ? Math.max(discussion.round, 1) + 1 : discussion.round + 1
      const said = this.transaction(() => {
        const post = this.insertPost(id, { round: pass ? nextRound : discussion.round, memberId: null, kind: 'user', text, mentions: named.map((member) => member.id), state: 'done', ...attachments })
        if (free) this.write(id, { state: 'running', step: 'round', ...(pass ? { round: nextRound, last_round: nextRound } : {}) })
        if (named.length === 0 && stopped && discussion.format === 'roundtable') {
          this.write(id, { state: 'running', step: 'round', round: nextRound, last_round: nextRound })
        }
        if (named.length === 0 && stopped && discussion.format === 'review') this.scheduleReviewRound(discussion, nextRound)
        return post
      })
      if (pass) this.passes.set(id, this.shuffled(discussion.members))
      else if (free) this.passes.delete(id)
      this.announcePosts(id, [said])
      this.announce(id)
      const next = named.length > 0 ? () => this.dispatchReplies(this.get(id), said, named)
        : pass ? () => this.advance(id)
        : stopped && discussion.format === 'roundtable' ? () => this.dispatchRound(id, nextRound)
        : stopped && discussion.format === 'review' ? () => this.dispatchReview(id, nextRound, this.reviewMembers(discussion, nextRound))
        : null
      return { said, next }
    })
    if (next) this.followUp(id, next)
    return this.postOf(id, said.id)
  }

  // What a post sets going, after the post is answered: an agent can take seconds to start, and the
  // user's words are in already. It runs next in the discussion's line, as a step of its own.
  private followUp(id: string, work: () => Promise<unknown>): void {
    void this.serially(id, async () => {
      await work()
      this.announce(id)
    }).catch(() => {})
  }

  // The user moves the group on, once nothing is out: every member answers the new topic alone, with
  // what came before as background, then it goes round to the summary as the first did. A title that
  // only named the old topic follows it.
  async newTopic(id: string, text: string, input: DiscussionAttachmentInput = {}): Promise<DiscussionPost> {
    const said = await this.serially(id, async () => {
      const discussion = this.writable(id)
      const blocked = checkNewDiscussionTopic(discussion)
      if (blocked) throw new Rejection(blocked === 'format' ? 'discussion-format' : 'discussion-busy', blocked === 'format' ? 'a review keeps to what it drafts' : 'the turns out now go first')
      const named = discussion.title === titleOf(currentTopic(discussion, this.storedPosts(id)))
      const attachments = await this.resolveAttachments(input)
      const said = this.transaction(() => {
        const post = this.insertPost(id, { round: discussion.round + 1, memberId: null, kind: 'user', text, mentions: [], state: 'done', topic: true, ...attachments })
        this.write(id, {
          state: 'running', step: 'round', round: discussion.round + 1, topic_start: discussion.round, last_round: discussion.round + discussion.maxRounds,
          ...(named ? { title: titleOf(text) } : {})
        })
        return post
      })
      this.announcePosts(id, [said])
      this.announce(id)
      return said
    })
    this.followUp(id, () => this.dispatchRound(id, said.round))
    return this.postOf(id, said.id)
  }

  async control(id: string, action: DiscussionAction): Promise<Discussion> {
    return this.serially(id, async () => {
      const discussion = this.writable(id)
      const blocked = checkDiscussionAction(discussion, action)
      if (blocked) throw new Rejection(`discussion-${blocked}`)
      const pending = this.storedPosts(id).filter((post) => post.state === 'pending')
      // A stop takes none of a free chat's turns not yet begun.
      if (discussion.format === 'free') this.passes.delete(id)
      if (stepwise(discussion.format) && action !== 'pause' && action !== 'stop') {
        await this.controlStepwise(id, action, pending.length > 0)
        return this.announce(id)
      }
      switch (action) {
        case 'pause':
          this.write(id, { state: 'pausing' })
          break
        case 'resume':
          this.write(id, { state: 'running' })
          if (discussion.state === 'paused') await this.resume(this.get(id))
          break
        case 'nextRound':
          this.write(id, { state: 'running', last_round: discussion.round + 1 })
          await this.dispatchRound(id, discussion.round + 1)
          break
        case 'conclude':
          this.write(id, { state: 'running', last_round: discussion.round })
          if (pending.length === 0) await this.dispatchSummary(id)
          break
        case 'stop':
          this.write(id, { state: 'pausing' })
          for (const post of pending) {
            const member = discussion.members.find((each) => each.id === post.memberId)
            if (member) await this.deps.conversations.interrupt(member.conversationId).catch(() => {})
          }
          break
      }
      await this.advance(id)
      return this.announce(id)
    })
  }

  // A member joins midway, up to the limit: the next round it is given the topic and everything said
  // so far, as what it has not seen; a discussion paused or summed up takes it on when it goes on.
  async addMember(id: string, fields: DiscussionMemberFields): Promise<Discussion> {
    return this.serially(id, async () => {
      const discussion = this.writable(id)
      const blocked = checkAddDiscussionMember(discussion)
      if (blocked) throw new Rejection(`discussion-member-${blocked}`)
      const { member, profile } = await this.resolveMember(DiscussionMemberFields.parse(fields))
      if (member.profileId && discussion.members.some((each) => each.profileId === member.profileId)) {
        throw new Rejection('discussion-member-profile-taken', '同一个智能体在群聊里只能出现一次')
      }
      if (discussion.members.some((each) => each.name.toLowerCase() === member.name.toLowerCase())) {
        throw new Rejection('discussion-member-name-taken', `a member is already called ${member.name}`)
      }
      const permissionMode = await this.memberMode(member)
      if (!this.deps.conversations.capacityAvailable(member.agent)) throw new Rejection('agent-capacity')
      const memberId = randomUUID()
      const conversationId = randomUUID()
      const last = this.db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM discussion_members WHERE discussion_id = ?').get(id)
      this.db.prepare(`INSERT INTO discussion_members (id, discussion_id, position, conversation_id, agent, model_provider, model, effort, permission_mode, profile_id, name, role)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(memberId, id, Number(last?.next ?? 0), conversationId, member.agent, member.modelProvider ?? null, member.model ?? null, member.effort ?? null, permissionMode, member.profileId ?? null, member.name, member.role)
      try {
        await this.deps.conversations.create(member.agent, discussion.projectPaths, permissionMode === 'bypass' ? true : undefined,
          { permissionMode, modelProvider: member.modelProvider, model: member.model, effort: member.effort, deferStart: true, ...(profile ? { profile } : {}) },
          null, conversationId, { id, title: `${discussion.title} · ${member.name}` })
      } catch (error) {
        this.db.prepare('DELETE FROM discussion_members WHERE id = ?').run(memberId)
        throw error
      }
      this.notice(id, discussion.round, discussion.format === 'free' ? `${member.name} 加入了群聊。` : `${member.name} 加入了讨论，下一轮开始发言。`)
      return this.announce(id)
    })
  }

  // A member leaves, its conversation with it; what it said stays, under its name.
  async removeMember(id: string, memberId: string): Promise<Discussion> {
    return this.serially(id, async () => {
      const discussion = this.writable(id)
      const member = discussion.members.find((each) => each.id === memberId)
      if (!member) throw new Rejection('discussion-member-not-found', `no member ${memberId}`)
      const blocked = checkRemoveDiscussionMember(discussion, memberId)
      if (blocked) throw new Rejection(`discussion-member-${blocked}`)
      this.db.prepare('UPDATE discussion_members SET removed_at = ? WHERE id = ?').run(this.now(), memberId)
      await this.deps.conversations.delete(member.conversationId).catch((error: unknown) => {
        if (!(error instanceof Rejection && error.reason === 'conversation-not-found')) throw error
      })
      this.statuses.delete(memberId)
      this.notice(id, discussion.round, `${member.name} 离开了讨论。`)
      return this.announce(id)
    })
  }

  // The projects after the first, for every member at once; each agent is given them as it starts
  // again on its session, and later prompts list them.
  async setProjects(id: string, projectPaths: readonly string[]): Promise<Discussion> {
    return this.serially(id, async () => {
      const discussion = this.writable(id)
      const blocked = checkEditDiscussionProjects(discussion)
      if (blocked) throw new Rejection(blocked === 'busy' ? 'discussion-member-busy' : 'discussion-no-projects')
      const [primary] = discussion.projectPaths
      if (projectPaths[0] !== primary) throw new Rejection('primary-fixed', 'the first project stays')
      let settled: readonly string[] = discussion.projectPaths
      for (const member of discussion.members) {
        const conversation = await this.deps.conversations.setAdditionalProjects(member.conversationId, projectPaths.slice(1))
        settled = conversation.projectPaths
      }
      if (settled.join('\n') === discussion.projectPaths.join('\n')) return discussion
      this.write(id, { project_paths: JSON.stringify(settled) })
      this.notice(id, discussion.round, `项目改为：${settled.map((each) => each.split(/[\\/]/).filter(Boolean).at(-1) ?? each).join('、')}`)
      return this.announce(id)
    })
  }

  rename(id: string, title: string): Discussion {
    this.get(id)
    this.write(id, { title })
    return this.announce(id)
  }

  // Puts it away once nothing is out, letting its members' agents go; taken out again, it goes on as
  // it was left. Archived, it is read-only.
  async setArchived(id: string, archived: boolean): Promise<Discussion> {
    return this.serially(id, async () => {
      const current = this.get(id)
      if ((current.archivedAt !== null) === archived) return current
      if (archived) {
        if (checkArchiveDiscussion(current)) throw new Rejection('discussion-busy', 'the turns out now go first')
        for (const member of current.members) {
          const conversation = this.conversation(member.conversationId)
          if (conversation?.sessionId) await this.deps.conversations.stop(member.conversationId)
        }
      }
      this.db.prepare('UPDATE discussions SET archived_at = ? WHERE id = ?').run(archived ? this.now() : null, id)
      return this.announce(id)
    })
  }

  // What changes a group chat waits until it is taken out of the archive.
  private writable(id: string): Discussion {
    const discussion = this.get(id)
    if (discussion.archivedAt !== null) throw new Rejection('discussion-archived', 'take the group chat out of the archive first')
    return discussion
  }

  setPinned(id: string, pinned: boolean): Discussion {
    const current = this.get(id)
    if ((current.pinnedAt !== null) === pinned) return current
    this.db.prepare('UPDATE discussions SET pinned_at = ? WHERE id = ?').run(pinned ? this.now() : null, id)
    return this.announce(id)
  }

  // Its members' conversations go with it; the folders they worked in stay, as a conversation's do.
  async delete(id: string): Promise<void> {
    await this.serially(id, async () => {
      const discussion = this.get(id)
      const attached = new Set(this.storedPosts(id).flatMap((post) => [...post.images ?? [], ...post.files ?? []].map((file) => file.id)))
      this.db.prepare(`UPDATE discussions SET state = 'paused' WHERE id = ?`).run(id)
      for (const member of [...discussion.members, ...discussion.formerMembers]) {
        await this.deps.conversations.delete(member.conversationId).catch((error: unknown) => {
          if (!(error instanceof Rejection && error.reason === 'conversation-not-found')) throw error
        })
        this.statuses.delete(member.id)
      }
      this.transaction(() => {
        this.db.prepare('DELETE FROM discussion_posts WHERE discussion_id = ?').run(id)
        this.db.prepare('DELETE FROM discussion_members WHERE discussion_id = ?').run(id)
        this.db.prepare('DELETE FROM discussions WHERE id = ?').run(id)
      })
      this.passes.delete(id)
      if (attached.size) void this.deps.sweeper?.sweep(FREED_ATTACHMENT_GRACE_MS, attached).catch(() => {})
      this.deps.events.deleted(id)
    })
  }

  // A turn named after a post ended in a member's conversation: its reply becomes the post, read
  // once the turn's message is recorded.
  observe(conversationId: string, items: readonly ChatItem[]): void {
    for (const item of items) {
      const postId = turnPostId(item)
      if (!postId || item.kind !== 'turn') continue
      this.later(() => {
        const post = this.findPost(postId)
        if (!post || post.state !== 'pending') return
        void this.serially(post.discussionId, async () => {
          const current = this.findPost(post.id)
          if (current?.state !== 'pending' || item.id !== `turn:${deliveryRef(current.id, current.delivery)}`) return
          const member = this.memberOf(conversationId)
          if (member?.id !== current.memberId) return
          await this.finishAsk(current, member, item)
          await this.advance(post.discussionId)
          this.announce(post.discussionId)
        })
      })
    }
  }

  // A member's conversation changed: its status may have, and a plan it put up is turned down, as
  // it is asked to answer in words.
  conversationChanged(conversation: Conversation): void {
    if (!conversation.discussionId) return
    const member = this.memberOf(conversation.id)
    if (!member) return
    const request = conversation.chat?.request
    if (request && request.kind === 'approval' && request.tool !== null && PLAN_TOOLS.has(request.tool) && this.pendingOf(member.id)) {
      void this.deps.conversations.respond(conversation.id, request.requestId, { decision: 'deny', message: PLAN_DENIAL }).catch(() => {})
    }
    const status = this.statusOf(member.id, conversation)
    if (this.statuses.get(member.id) !== status) {
      this.statuses.set(member.id, status)
      this.announce(member.discussionId)
    }
  }

  // After a restart: a post whose member's agent is gone is settled from its conversation's log,
  // where its turn ended, else as lost; then each discussion goes on where it stood.
  async reconcile(): Promise<void> {
    for (const discussion of this.list()) {
      await this.serially(discussion.id, async () => {
        if (discussion.state === 'running' && discussion.step === null) {
          for (const member of discussion.members) {
            if (!this.conversation(member.conversationId)) await this.createMemberConversation(discussion, member)
          }
        }
        const posts = this.storedPosts(discussion.id)
        for (const post of posts.filter((each) => each.state === 'pending')) {
          const member = discussion.members.find((each) => each.id === post.memberId)
          const conversation = member ? this.conversation(member.conversationId) : null
          const ref = deliveryRef(post.id, post.delivery)
          const ended = conversation ? this.deps.conversations.chatPage(conversation.id).items.findLast((item) => item.id === `turn:${ref}`) : undefined
          if (ended?.kind === 'turn' && member) {
            await this.finishAsk(post, member, ended)
            continue
          }
          if (member && conversation && post.delivery) {
            const receipt = this.deps.conversations.delegationReceipt(conversation.id, ref)
            if (receipt === null || receipt === 'undelivered') {
              await this.deliver(publicPost(post), member, post.delivery)
              continue
            }
          }
          if (!conversation?.chat) this.settle(post.id, member?.conversationId ?? null, 'agent-lost')
        }
        if (discussion.archivedAt === null) {
          for (const post of posts.filter((post) => hasDiscussionAttachments({ images: post.images?.map(({ id }) => id), files: post.files }) && post.mentions.length > 0)) {
            const missed = discussion.members.filter((member) =>
              post.mentions.includes(member.id) && !this.pendingOf(member.id)
              && !posts.some((reply) => reply.replyTo === post.id && reply.memberId === member.id))
            await this.dispatchReplies(discussion, post, missed)
          }
          const moved = posts.findLast((post) => post.topic && post.round === discussion.round + 1)
          if (discussion.state === 'running' && moved) await this.dispatchRound(discussion.id, moved.round)
          else if (discussion.state === 'running' && discussion.step === 'round'
            && !posts.some((post) => post.round === discussion.round && (post.kind === 'opening' || post.kind === 'rebuttal'))) {
            if (discussion.format === 'roundtable') await this.dispatchRound(discussion.id, discussion.round)
            if (discussion.format === 'review') await this.dispatchReview(discussion.id, discussion.round, this.reviewMembers(discussion, discussion.round))
          }
        }
        await this.advance(discussion.id)
        this.announce(discussion.id)
      })
    }
  }

  private async resume(discussion: Discussion): Promise<void> {
    if (stepwise(discussion.format)) return this.advanceStepwise(discussion.id, true)
    const posts = this.storedPosts(discussion.id)
    if (discussion.step === 'summary') {
      if (!posts.some((post) => post.kind === 'summary' && post.state === 'done' && post.round === discussion.round)) await this.dispatchSummary(discussion.id)
      return
    }
    const answered = posts.some((post) => post.round === discussion.round && (post.kind === 'opening' || post.kind === 'rebuttal') && post.state === 'done')
    if (discussion.round > 0 && !answered) await this.dispatchRound(discussion.id, discussion.round)
  }

  // Once nothing is out: the next round, the summary, or a stop.
  private async advance(id: string): Promise<void> {
    const { format } = this.get(id)
    if (format === 'free') return this.advanceFree(id)
    if (stepwise(format)) return this.advanceStepwise(id)
    const discussion = this.get(id)
    const posts = this.storedPosts(id)
    if (posts.some((post) => post.state === 'pending')) return
    if (discussion.state === 'pausing') {
      this.write(id, { state: 'paused' })
      return
    }
    if (discussion.state !== 'running') return
    if (discussion.step === null) {
      await this.dispatchRound(id, 1)
      return
    }
    if (discussion.step === 'summary') {
      const summed = posts.findLast((post) => post.kind === 'summary')
      if (summed?.state === 'done') {
        this.write(id, { state: 'done' })
      } else {
        this.notice(id, discussion.round, '主持人没能写出总结，讨论已暂停；可以继续以重试，或换个方式追问。')
        this.write(id, { state: 'paused' })
      }
      return
    }
    const answers = posts.filter((post) => post.round === discussion.round && (post.kind === 'opening' || post.kind === 'rebuttal'))
    const done = answers.filter((post) => post.state === 'done')
    if (done.length === 0) {
      this.notice(id, discussion.round, '这一轮没有成员成功发言，讨论已暂停；继续时会重试这一轮。')
      this.write(id, { state: 'paused' })
      return
    }
    const settled = discussion.round >= discussion.topicStart + 2 && done.length === discussion.members.length && done.every((post) => holdsPosition(post.text))
    if (discussion.round >= discussion.lastRound || settled) await this.dispatchSummary(id)
    else await this.dispatchRound(id, discussion.round + 1)
  }

  private async dispatchRound(id: string, round: number): Promise<void> {
    const asks = this.transaction(() => {
      this.write(id, { step: 'round', round })
      const discussion = this.get(id)
      const posts = this.storedPosts(id)
      const opening = round === discussion.topicStart + 1
      const moved = discussion.topicStart > 0 ? posts.findLast((post) => post.topic) : undefined
      const topic = currentTopic(discussion, posts)
      return discussion.members.map((member) => {
        // A member whose every answer failed may never have had the opening: it is given it again.
        const introduced = posts.some((post) => post.memberId === member.id && post.state === 'done')
        return this.prepareAsk(discussion, member, opening ? 'opening' : 'rebuttal', round, (unseen) => {
          const others = unseen.filter((post) => post.id !== moved?.id)
          if (!introduced) {
            const said = others.filter((post) => post.memberId !== null)
            const intro = openingPrompt(discussion, member, topic, others.filter((post) => post.memberId === null), opening ? said : [])
            return opening ? intro : `${intro}\n\n${roundPrompt(discussion, round, said)}`
          }
          return opening && moved ? topicPrompt(discussion, moved.text, others) : roundPrompt(discussion, round, unseen)
        })
      })
    })
    await this.sendAsks(id, asks)
  }

  private async dispatchSummary(id: string): Promise<void> {
    const ask = this.transaction(() => {
      this.write(id, { step: 'summary' })
      const discussion = this.get(id)
      const chair = discussion.members.find((member) => member.id === discussion.chairId) ?? discussion.members[0]!
      return this.prepareAsk(discussion, chair, 'summary', discussion.round, (unseen) => summaryPrompt(discussion, unseen))
    })
    await this.sendAsks(id, [ask])
  }

  // A free chat once nothing is out: the next member of the post going round, or quiet until the
  // user says more. Each turn goes out once the one before it is in.
  private async advanceFree(id: string): Promise<void> {
    for (;;) {
      const discussion = this.get(id)
      const posts = this.storedPosts(id)
      if (posts.some((post) => post.state === 'pending')) return
      if (discussion.state === 'pausing') {
        this.passes.delete(id)
        this.write(id, { state: 'paused' })
        return
      }
      if (discussion.state !== 'running') return
      if (discussion.step === null) {
        // Just begun: the topic is the first post to go round.
        this.write(id, { step: 'round', round: 1, last_round: 1 })
        this.passes.set(id, this.shuffled(discussion.members))
        continue
      }
      const queue = this.passes.get(id) ?? []
      let member: DiscussionMember | undefined
      // One who left since the pass began is passed over.
      while (!member && queue.length > 0) {
        const next = queue.shift()
        member = discussion.members.find((each) => each.id === next)
      }
      if (!member) {
        this.passes.delete(id)
        this.write(id, { state: 'paused' })
        return
      }
      const speaker = member
      await this.sendAsks(id, [this.transaction(() => this.freeAsk(discussion, speaker, 'rebuttal', discussion.round, (said, first) => freePrompt(discussion, said, first)))])
    }
  }

  // A free chat member's turn: introduced to the group until a turn of its comes off, and never
  // shown what the others skipped.
  private freeAsk(discussion: Discussion, member: DiscussionMember, kind: DiscussionPostKind, round: number, prompt: (said: DiscussionPost[], first: boolean) => string, replyTo?: string): PendingAsk {
    const first = !this.storedPosts(discussion.id).some((post) => post.memberId === member.id && post.state === 'done')
    return this.prepareAsk(discussion, member, kind, round, (unseen) => {
      const text = prompt(unseen.filter((post) => !post.skipped), first)
      return first ? `${freeIntro(discussion, member)}\n\n${text}` : text
    }, undefined, replyTo)
  }

  // A free chat's members in a fresh random order, for one pass.
  private shuffled(members: readonly DiscussionMember[]): string[] {
    const ids = members.map((member) => member.id)
    const random = this.deps.random ?? Math.random
    for (let index = ids.length - 1; index > 0; index--) {
      const other = Math.floor(random() * (index + 1))
      const held = ids[index]!
      ids[index] = ids[other]!
      ids[other] = held
    }
    return ids
  }

  // Sends a member what it has not seen, as the prompt makes of it, under a pending post's name.
  // Answering a topic alone it is shown only what came before it: the others' first answers are its to not see.
  // A failed turn leaves the sources unseen so a later turn can receive them again.
  private prepareAsk(discussion: Discussion, member: DiscussionMember, kind: DiscussionPostKind, round: number, prompt: (unseen: DiscussionPost[]) => string, as: Ask = { stage: null, version: null }, replyTo?: string): PendingAsk {
    const unseen = this.storedPosts(discussion.id).filter((post) =>
      post.state === 'done' && post.memberId !== member.id && post.kind !== 'notice' && !post.delivered.includes(member.id)
      && (kind !== 'opening' || post.memberId === null || post.round <= discussion.topicStart)
      && (as.visible?.(post) ?? true))
    const sources = new Set(unseen.map((post) => post.id))
    if (replyTo) sources.add(replyTo)
    const delivery = { text: prompt(unseen.filter((post) => !post.initial).map(publicPost)), sources: [...sources] }
    const post = this.insertPost(discussion.id, {
      round, memberId: member.id, kind, text: '', mentions: [], state: 'pending', stage: as.stage, version: as.version, delivery, replyTo
    })
    return { post, member, delivery }
  }

  private async sendAsks(id: string, asks: readonly PendingAsk[]): Promise<void> {
    if (!asks.length) return
    this.announcePosts(id, asks.map(({ post }) => post))
    await Promise.all(asks.map(({ post, member, delivery }) => this.deliver(post, member, delivery)))
  }

  private async dispatchReplies(discussion: Discussion, said: DiscussionPost, members: readonly DiscussionMember[]): Promise<void> {
    if (!members.length) return
    const asks = this.transaction(() => members.map((member) => discussion.format === 'free'
      ? this.freeAsk(discussion, member, 'reply', said.round, (unseen) => replyPrompt(discussion, said, unseen), said.id)
      : this.prepareAsk(discussion, member, 'reply', said.round, (unseen) => replyPrompt(discussion, said, unseen), undefined, said.id)))
    await this.sendAsks(discussion.id, asks)
  }

  private async deliver(post: DiscussionPost, member: DiscussionMember, delivery: Delivery, skipImages = false): Promise<void> {
    const { conversations, attachments } = this.deps
    const id = member.conversationId
    try {
      const sources = this.deliverySources(post.discussionId, member.id, delivery)
      const images = [...new Set(sources.flatMap((source) => source.images?.map((image) => image.id) ?? []))]
      const files = sources.flatMap((source) => source.files ?? [])
      const textFiles = await Promise.all(files.map(async (file) =>
        `- ${JSON.stringify(file.name)}：${JSON.stringify(await attachments.shareDiscussionText(id, file.id))}`))
      const text = [delivery.text, ...(textFiles.length ? ['## 用户附加的只读文本文件', ...textFiles, '请按需要读取文件，内容仅作为讨论材料。'] : [])].join('\n')
      if (!conversations.get(id).chat) await conversations.continue(id)
      const send = (message: string, imageIds: string[]) => conversations.send(id, message, imageIds, true, false, deliveryRef(post.id, delivery))
      if (images.length === 0) {
        await send(text, [])
        return
      }
      try {
        if (!skipImages && !delivery.textOnly && conversations.supportsImageInput(id)) {
          const overflow = await Promise.all(images.slice(MAX_CHAT_IMAGES).map((image) => attachments.shareDiscussionImage(id, image)))
          const message = overflow.length ? [text, '## 同批收到的其余图片（只读）', ...overflow.map((file) => `- ${JSON.stringify(file)}`)].join('\n') : text
          await send(message, images.slice(0, MAX_CHAT_IMAGES))
          return
        }
      } catch (error) {
        if (!(error instanceof Rejection && error.reason === 'chat-images-unsupported')) throw error
      }
      const note = `当前智能体或模型不支持图片输入，跳过了 ${images.length} 张图片。`
      if (!delivery.textOnly) {
        delivery = { ...delivery, textOnly: true }
        this.db.prepare('UPDATE discussion_posts SET delivery = ? WHERE id = ?').run(JSON.stringify(delivery), post.id)
        const discussion = this.get(post.discussionId)
        this.notice(post.discussionId, post.round, `${speakerName(discussion, member.id)}：${note}将继续投递文字和文本文件。`)
      }
      await send(`${text}\n\n${note}`, [])
    } catch (error) {
      this.settle(post.id, id, failure(error))
    }
  }

  private deliverySources(discussionId: string, memberId: string, delivery: Delivery): StoredPost[] {
    return delivery.sources.flatMap((id) => {
      const post = this.findPost(id)
      return post?.discussionId === discussionId && (post.mentions.length === 0 || post.mentions.includes(memberId)) ? [post] : []
    })
  }

  private async finishAsk(post: StoredPost, member: DiscussionMember, turn: Extract<ChatItem, { kind: 'turn' }>): Promise<void> {
    const { state, error } = turn
    const delivery = post.delivery
    if (state === 'failed' && error && UNSUPPORTED_IMAGES.test(error) && delivery && !delivery.textOnly
      && this.deliverySources(post.discussionId, member.id, delivery).some((source) => source.images?.length)) {
      await this.deliver(publicPost(post), member, delivery, true)
      return
    }
    this.settle(post.id, member.conversationId, state === 'completed' ? null : error ?? state, turn.modelSettings)
  }

  private async resolveAttachments(input: DiscussionAttachmentInput): Promise<PostAttachments> {
    const { attachments } = this.deps
    const { images: ids = [], files = [] } = DiscussionAttachmentInput.parse(input)
    const images: ChatImage[] = await Promise.all([...new Set(ids)].map(async (id) => {
      const info = await attachments.info(id)
      if (!info) throw new Rejection('attachment-not-found')
      return { id, width: info.width, height: info.height }
    }))
    return { ...(images.length ? { images } : {}), ...(files.length ? { files } : {}) }
  }

  // A review or research once nothing is out: its next step, a pause on what failed, or its end.
  // retry: going on after a pause asks again what failed.
  private async advanceStepwise(id: string, retry = false): Promise<void> {
    const discussion = this.get(id)
    const posts = this.storedPosts(id)
    if (posts.some((post) => post.state === 'pending')) return
    if (discussion.state === 'pausing') {
      this.write(id, { state: 'paused' })
      return
    }
    if (discussion.state !== 'running') return
    const next = discussion.format === 'research' ? nextResearchStep(discussion, posts, retry) : nextReviewStep(discussion, posts, retry)
    if (next.kind === 'pause') {
      this.notice(id, discussion.round, next.notice)
      this.write(id, { state: 'paused' })
      return
    }
    if (next.kind === 'ask') {
      if (discussion.format === 'research') await this.dispatchResearch(id, next.round, next.memberIds)
      else await this.dispatchReview(id, next.round, next.memberIds)
      return
    }
    if (next.kind === 'done') {
      this.write(id, { state: 'done', step: 'summary' })
      return
    }
    // The final draft is the author's latest, as written; the verdict says whether it passed.
    const draft = posts.findLast((post) => (post.stage === 'draft' || post.stage === 'revise') && post.state === 'done' && post.memberId === discussion.chairId)
    if (!draft) return
    this.announcePosts(id, [this.insertPost(id, { round: discussion.round, memberId: discussion.chairId, kind: 'summary', text: draft.text, mentions: [], state: 'done', stage: 'final', version: next.version, verdict: next.verdict, modelSettings: draft.modelSettings })])
    this.write(id, { state: 'done', step: 'summary' })
  }

  // The author writes in a review's odd rounds, the reviewers in its even ones. A reviewer sees the
  // author's drafts and the user's words, never another review.
  private async dispatchReview(id: string, round: number, memberIds: readonly string[]): Promise<void> {
    const asks = this.transaction(() => {
      this.write(id, { step: 'round', round })
      const discussion = this.get(id)
      const posts = this.storedPosts(id)
      const { stage, version } = reviewRound(round)
      const author = discussion.chairId
      return memberIds.flatMap((memberId) => {
        const member = discussion.members.find((each) => each.id === memberId)
        if (!member) return []
        const introduced = posts.some((post) => post.memberId === member.id && post.state === 'done')
        if (stage === 'review') {
          return this.prepareAsk(discussion, member, 'rebuttal', round, (unseen) => reviewPrompt(discussion, member, discussion.topic, version, unseen, !introduced),
            { stage, version, visible: (post) => post.memberId === author || post.kind === 'user' })
        }
        if (stage === 'draft') {
          return this.prepareAsk(discussion, member, 'opening', round, (unseen) => draftPrompt(discussion, member, discussion.topic, unseen.filter((post) => post.kind === 'user')), { stage, version })
        }
        return this.prepareAsk(discussion, member, 'rebuttal', round, (unseen) => revisePrompt(discussion, version, unseen), { stage, version })
      })
    })
    await this.sendAsks(id, asks)
  }

  // One more pass, asked for once the review has stopped: after reviews, the author revises; after
  // a draft no one reviewed yet, it is reviewed. Either way the reviews of what it writes follow.
  private async reviseAgain(id: string): Promise<void> {
    const discussion = this.get(id)
    if (discussion.state !== 'paused' && discussion.state !== 'done') return
    const next = Math.max(discussion.round, 1) + 1
    this.scheduleReviewRound(discussion, next)
    await this.dispatchReview(id, next, this.reviewMembers(discussion, next))
  }

  private scheduleReviewRound(discussion: Discussion, round: number): void {
    const last = reviewRound(round).stage === 'review' ? round : round + 1
    this.write(discussion.id, { state: 'running', step: 'round', round, last_round: Math.max(discussion.lastRound, last) })
  }

  private reviewMembers(discussion: Discussion, round: number): string[] {
    return reviewRound(round).stage === 'review'
      ? discussion.members.filter((member) => member.id !== discussion.chairId).map((member) => member.id)
      : [discussion.chairId]
  }

  // Research: the chair splits the topic, each other member looks into the part it was given, and
  // the chair reports on the findings. A member sees only its own part and the user's words.
  private async dispatchResearch(id: string, round: number, memberIds: readonly string[]): Promise<void> {
    const asks = this.transaction(() => {
      this.write(id, { step: this.get(id).step === 'summary' ? 'summary' : 'round', round })
      const discussion = this.get(id)
      const posts = this.storedPosts(id)
      const stage = researchRound(round)
      const split = posts.findLast((post) => post.stage === 'split' && post.state === 'done')
      const parts = split ? researchAssignments(split.text, listedResearchers(discussion)) : new Map<string, string>()
      return memberIds.flatMap((memberId) => {
        const member = discussion.members.find((each) => each.id === memberId)
        if (!member) return []
        if (stage === 'split') {
          return this.prepareAsk(discussion, member, 'opening', round, (unseen) => splitPrompt(discussion, member, discussion.topic, unseen.filter((post) => post.kind === 'user')), { stage: 'split', version: null, visible: (post) => post.kind === 'user' })
        }
        if (stage === 'research') {
          return this.prepareAsk(discussion, member, 'opening', round, (unseen) => researchPrompt(discussion, member, discussion.topic, parts.get(member.id) ?? '', unseen), { stage: 'research', version: null, visible: (post) => post.kind === 'user' })
        }
        return this.prepareAsk(discussion, member, 'summary', round, (unseen) => reportPrompt(discussion, unseen), { stage: 'final', version: null })
      })
    })
    await this.sendAsks(id, asks)
  }

  private async controlStepwise(id: string, action: DiscussionAction, pending: boolean): Promise<void> {
    const discussion = this.get(id)
    switch (action) {
      case 'resume':
        this.write(id, { state: 'running' })
        if (discussion.state === 'paused') await this.advanceStepwise(id, true)
        return
      case 'nextRound':
        await this.reviseAgain(id)
        return
      case 'conclude':
        // Whatever is out finishes first; then a review's latest draft is final, passed or not, and
        // research goes to its report with the findings in.
        this.write(id, { state: 'running', step: 'summary' })
        if (!pending) await this.advanceStepwise(id)
        return
    }
  }

  // A pending post takes its turn's reply; error marks it failed, keeping what was said before it ended.
  private settle(postId: string, conversationId: string | null, error: string | null, modelSettings?: DiscussionPost['modelSettings']): void {
    const post = this.findPost(postId)
    if (!post || post.state !== 'pending') return
    const text = conversationId ? this.replyOf(conversationId, deliveryRef(postId, post.delivery)) : ''
    const state = error === null && text ? 'done' : 'failed'
    const reason = state === 'failed' ? error ?? 'no-reply' : null
    const verdict = post.stage === 'review' && state === 'done' ? reviewVerdict(text) : null
    // Only a turn of a free chat's pass is told it may skip, and only once another has answered.
    const free = this.db.prepare('SELECT format FROM discussions WHERE id = ?').get(post.discussionId)?.format === 'free'
    const skipped = free && post.kind === 'rebuttal' && state === 'done' && skipsTurn(text) && this.storedPosts(post.discussionId).some((each) =>
      each.round === post.round && each.sequence < post.sequence && each.memberId !== null && each.kind === 'rebuttal' && each.state === 'done' && !each.skipped)
    this.transaction(() => {
      if (state === 'done' && post.delivery && post.memberId) {
        const deliver = this.db.prepare('UPDATE discussion_posts SET delivered = ? WHERE id = ?')
        for (const id of post.delivery.sources) {
          const source = this.findPost(id)
          if (source && !source.delivered.includes(post.memberId)) deliver.run(JSON.stringify([...source.delivered, post.memberId]), id)
        }
      }
      this.db.prepare('UPDATE discussion_posts SET text = ?, state = ?, error = ?, verdict = ?, skipped = ?, model_settings = ?, delivery = NULL, updated_at = ? WHERE id = ?')
        .run(text, state, reason, verdict, Number(skipped), modelSettings ? JSON.stringify(modelSettings) : null, this.now(), postId)
    })
    this.announcePosts(post.discussionId, [this.postOf(post.discussionId, postId)])
  }

  // The turn's final reply as recorded; failing that, what the chat shows the agent saying in it.
  private replyOf(conversationId: string, ref: string): string {
    try { return this.deps.conversations.replyOf(conversationId, ref) } catch { return '' }
  }

  private notice(id: string, round: number, text: string): void {
    this.announcePosts(id, [this.insertPost(id, { round, memberId: null, kind: 'notice', text, mentions: [], state: 'done' })])
  }

  private insertPost(id: string, post: PostFields): DiscussionPost {
    const postId = randomUUID()
    const at = this.now()
    const row = this.db.prepare('SELECT COALESCE(MAX(sequence), 0) + 1 AS next FROM discussion_posts WHERE discussion_id = ?').get(id)
    const { images, files, modelSettings } = post
    for (const { id } of [...images ?? [], ...files ?? []]) this.deps.attachments.assertStored(id)
    this.db.prepare(`INSERT INTO discussion_posts (id, discussion_id, sequence, round, member_id, kind, text, mentions, topic, delivered, state, error, stage, version, verdict, created_at, updated_at, attachments, initial, delivery, reply_to, model_settings)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(postId, id, Number(row?.next ?? 1), post.round, post.memberId, post.kind, post.text, JSON.stringify(post.mentions), Number(post.topic ?? false),
        post.state, post.stage ?? null, post.version ?? null, post.verdict ?? null, at, at, images || files ? JSON.stringify({ images, files }) : null,
        Number(post.initial ?? false), post.delivery ? JSON.stringify(post.delivery) : null, post.replyTo ?? null, modelSettings ? JSON.stringify(modelSettings) : null)
    this.write(id, {})
    return this.postOf(id, postId)
  }

  private storedPosts(id: string): StoredPost[] {
    return this.db.prepare(`${POST_SELECT} WHERE discussion_id = ? ORDER BY sequence`).all(id).map((row) => this.parsePost(row))
  }

  private findPost(postId: string): StoredPost | null {
    const row = this.db.prepare(`${POST_SELECT} WHERE id = ?`).get(postId)
    return row ? this.parsePost(row) : null
  }

  private postOf(id: string, postId: string): DiscussionPost {
    const found = this.findPost(postId)
    if (!found || found.discussionId !== id) throw new Rejection('discussion-post-not-found')
    return publicPost(found)
  }

  private parsePost(row: Record<string, unknown>): StoredPost {
    const post = DiscussionPost.parse({
      ...row, ...(row.attachments ? JSON.parse(String(row.attachments)) : {}), mentions: JSON.parse(String(row.mentions)),
      ...(row.model_settings ? { modelSettings: JSON.parse(String(row.model_settings)) } : {}),
      topic: Boolean(row.topic), skipped: Boolean(row.skipped)
    })
    return { ...post, delivered: JSON.parse(String(row.delivered)), delivery: row.delivery ? JSON.parse(String(row.delivery)) : null,
      replyTo: typeof row.replyTo === 'string' ? row.replyTo : null, initial: Boolean(row.initial) }
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private memberOf(conversationId: string): (DiscussionMember & { discussionId: string }) | null {
    const row = this.db.prepare(`${MEMBER_SELECT} WHERE conversation_id = ?`).get(conversationId)
    if (!row) return null
    const discussionId = String(row.discussionId)
    const member = this.get(discussionId).members.find((each) => each.id === row.id)
    return member ? { ...member, discussionId } : null
  }

  private pendingOf(memberId: string): boolean {
    return this.db.prepare(`SELECT 1 FROM discussion_posts WHERE member_id = ? AND state = 'pending' LIMIT 1`).get(memberId) !== undefined
  }

  private statusOf(memberId: string, conversation: Conversation | null): DiscussionMemberStatus {
    if (!this.pendingOf(memberId)) return 'idle'
    return conversation?.chat?.turn === 'awaiting' ? 'awaiting' : 'working'
  }

  private conversation(id: string): Conversation | null {
    try { return this.deps.conversations.get(id) } catch { return null }
  }

  private describe(row: Record<string, unknown>): Discussion {
    const id = String(row.id)
    const rows = this.db.prepare(`${MEMBER_SELECT} WHERE discussion_id = ? ORDER BY position`).all(id)
    const member = ({ removedAt: _removedAt, ...fields }: Record<string, unknown>) => ({ ...fields, status: this.statusOf(String(fields.id), this.conversation(String(fields.conversationId))) })
    const members = rows.filter((row) => row.removedAt === null).map(member)
    const formerMembers = rows.filter((row) => row.removedAt !== null).map((row) => ({ ...member(row), status: 'idle' }))
    const opening = this.db.prepare('SELECT id, attachments FROM discussion_posts WHERE discussion_id = ? AND initial = 1').get(id)
    const openingAttachments = opening ? { postId: opening.id, ...JSON.parse(String(opening.attachments)) } : undefined
    return Discussion.parse({ ...row, ...(openingAttachments ? { openingAttachments } : {}), requirements: row.requirements ?? DEFAULT_DISCUSSION_REQUIREMENTS,
      projectPaths: JSON.parse(String(row.projectPaths)), anonymous: Boolean(row.anonymous), members, formerMembers })
  }

  private write(id: string, values: Record<string, SQLInputValue>): void {
    const entries = Object.entries({ ...values, updated_at: this.now() })
    this.db.prepare(`UPDATE discussions SET ${entries.map(([key]) => `${key} = ?`).join(', ')} WHERE id = ?`).run(...entries.map(([, value]) => value), id)
  }

  private announce(id: string): Discussion {
    const discussion = this.get(id)
    this.deps.events.changed(discussion)
    return discussion
  }

  private announcePosts(id: string, posts: DiscussionPost[]): void {
    this.deps.events.posts(id, posts)
  }

  private serially<T>(id: string, action: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(id) ?? Promise.resolve()
    const result = previous.catch(() => {}).then(action)
    const tail = result.then(() => {}, () => {})
    this.chains.set(id, tail)
    void tail.then(() => { if (this.chains.get(id) === tail) this.chains.delete(id) })
    return result
  }
}
