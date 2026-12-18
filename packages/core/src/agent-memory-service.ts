import path from 'node:path'
import { MAX_MEMORY_CHARS, savesMemoryDirectly, MAX_PENDING_MEMORIES, MAX_REVIEW_PENDING, isHelper, isLocked, memoryCapacity, memoryUse, type AgentMemory, type AgentMemorySource, type AgentProfile, type Conversation, type ConversationMemory, type MemoryScope, type MemoryWrite } from '@antumi/protocol'
import type { AgentMemoryNote, AgentMemoryStore, MemoryFields } from './agent-memory-store'
import { redact } from './channel-output'
import { mainCheckout } from './git-workspaces'
import { Rejection } from './rejection'

// Whoever a conversation answers to is named and cannot be asked.
const LOST = Symbol('lost')

// Git's own word on why it failed, on one line: what it calls fatal, ahead of the advice it adds.
function gitFailure(error: unknown): string {
  const stderr = error instanceof Error && 'stderr' in error ? String(error.stderr).trim() : ''
  const lines = (stderr || (error instanceof Error ? error.message : String(error))).split('\n').map((line) => line.trim()).filter(Boolean)
  return lines.find((line) => /^(fatal|error):/.test(line)) ?? lines[0] ?? ''
}

// What the rules ask of the rest of core.
export type MemoryDeps = {
  chats: { get(id: string): Conversation; isUnattended(id: string): boolean }
  profiles: { saved(id: string): AgentProfile | null; available(conversationId: string): AgentProfile[] }
  // Whether the task's text was written outside Antumi: a tracker's issue, a chat platform's asker.
  taskFromOutside(taskId: string): boolean
  // The squad run a member's conversation names: its task, and its leader's conversation.
  squadRun(runId: string): { taskId: string; leaderConversationId: string | null } | null
  // The conversation that called the team working on the task (SquadCall.parentId); null for a
  // task no conversation handed to a team.
  teamCaller(taskId: string): string | null
  changed(profileId: string): void
  // Git could not say which repository a conversation's project is in, so its agent goes without
  // that project's entries.
  unreadable?: (directory: string, reason: string) => void
  // A test names a folder's repository without making one.
  mainCheckout?: (directory: string) => Promise<string | null>
}

// unreadable: why git could not say where the project's entries are kept; they are then neither
// given nor written, and project is null.
type Place = Pick<ConversationMemory, 'project' | 'defaultScope'> & { unreadable: string | null }
type Entry = Omit<MemoryFields, 'profileId'>

// What a review of an agent's memory is shown and goes by (AgentMemoryReviews): the entries that
// apply where the user spoke, with when each was last changed, what the user deleted of earlier
// proposals, and how many more it may propose. Read before the model is asked, held against what
// is kept when its answer comes back.
export type ReviewBasis = { profileId: string; name: string; project: string | null; epoch: number; entries: AgentMemory[]; dismissed: string[]; room: number }
// What the review's model proposes: a new entry, or one in use rewritten. quote: the user's words
// it is drawn from.
export type ReviewProposal = { op: 'add'; text: string; scope: MemoryScope; quote: string } | { op: 'update'; id: string; text: string; quote: string }

// Shortest a quote may be and still say which words it is.
const MIN_QUOTE_CHARS = 4
const flat = (text: string) => text.replace(/\s+/g, ' ').trim()

// What takes no room on the line a reader is shown and can still say something to a model, told
// by what Unicode says of a character and not by a list of them. \p{C}: all that is no character
// to draw, controls, format marks (zero-width and bidi marks, soft hyphens), private use, lone
// surrogates and every code point not assigned, as this runtime's Unicode has it. Default
// ignorable: all a renderer leaves out, the variation selectors, the Hangul fillers and the whole
// tag block that spells ASCII out of sight among them. Then the few that are neither and still
// draw as nothing: the blank Braille cell, the object placeholder, the null notehead. Stricter
// than withoutInvisible, which serves Markdown someone else wrote, shown fenced off as theirs,
// where a joiner or a selector is part of an emoji or a word: an entry is one short line a model
// later reads as its own notes, and the user accepts it by what they can see of it.
const UNSEEN = /[\p{C}\p{Default_Ignorable_Code_Point}\u2800\uFFFC\u{1D159}]/gu

// Marks stacked on one character: no script in ordinary use writes more than these in a row, and
// past them they draw as a smear over the lines around, or as nothing a reader can tell apart.
const MAX_STACKED_MARKS = 4
const STACKED = new RegExp(`(\\p{M}{${MAX_STACKED_MARKS}})\\p{M}+`, 'gu')

// Something to read: a line of punctuation, symbols or marks alone says nothing worth keeping.
const WORDS = /[\p{L}\p{N}]/u

// One line, with nothing in it a reader would not see. White space becomes a space first, so a
// line break or a tab still parts the words either side of it; all but the zero-width one, which
// goes with the rest. Marks are counted once what stood between them is gone.
const oneLine = (text: string) => text.replace(/[^\S\uFEFF]+/g, ' ').replace(UNSEEN, '').replace(STACKED, '$1').replace(/ {2,}/g, ' ').trim()

// Every rule of a saved agent's memory: which conversations run with one, what may be written to
// it and by whom, and what waits for the user first. Core is its only writer, so an agent reaches
// it through here whatever CLI it runs in. The limits hold at each write, so whatever is kept and
// in use is exactly what an agent is given.
export class AgentMemoryService {
  private readonly checkout: (directory: string) => Promise<string | null>
  constructor(private readonly store: AgentMemoryStore, private readonly deps: MemoryDeps) {
    this.checkout = deps.mainCheckout ?? mainCheckout
  }

  // ---- which conversations run with a memory

  // The saved agent whose memory the conversation runs with, or null: only a profile still found
  // among the saved ones has one (what a direct call runs as has an id too, and an inline squad
  // member has no profile), never where it is locked down for a chat platform or helps another
  // conversation, and not while the user has it off. One in a group chat reads it and writes
  // nothing (readsOnly).
  profileOf(conversation: Conversation): string | null {
    if (isLocked(conversation) || isHelper(conversation) || !conversation.profile) return null
    const profile = this.deps.profiles.saved(conversation.profile.id)
    return profile && this.store.settings(profile.id).enabled ? profile.id : null
  }

  // A group chat member reads its agent's memory and keeps nothing from there: members talk each
  // other round, and what one is talked into is no word of the user's. Waiting for the user would
  // only hand them that to sort out.
  readsOnly(conversation: Pick<Conversation, 'discussionId'>): boolean {
    return Boolean(conversation.discussionId)
  }

  // Where git cannot say which repository its project is in, the conversation runs with what
  // applies everywhere alone: its project reads as none.
  async of(conversationId: string, conversation = this.deps.chats.get(conversationId)): Promise<ConversationMemory | null> {
    const profileId = this.profileOf(conversation)
    if (!profileId) return null
    const { project, defaultScope } = await this.place(conversation)
    if (this.profileOf(conversation) !== profileId) return null
    return { profileId, project, defaultScope, epoch: this.store.settings(profileId).epoch }
  }

  // What an agent starting there is given: the entries in use that apply everywhere, then its project's.
  inUse(memory: Pick<ConversationMemory, 'profileId' | 'project'>): AgentMemory[] {
    const active = this.store.list(memory.profileId).filter((each) => each.status === 'active')
    return [...active.filter((each) => each.project === null), ...active.filter((each) => each.project !== null && each.project === memory.project)]
  }

  // A project's entries are kept under its repository's main checkout, so a worktree's are its
  // repository's; a folder outside git is its own project. Where git fails there is no telling
  // which of the two it is, and so no key: filed under the folder, no other checkout would find them.
  async projectKey(directory: string): Promise<string> {
    if (!path.isAbsolute(directory)) throw new Rejection('invalid-params', '项目路径必须是绝对路径')
    let checkout: string | null
    try {
      checkout = await this.checkout(directory)
    } catch (error) {
      throw new Rejection('memory-project-unreadable', `Git 现在读不出 ${directory} 属于哪个仓库（${gitFailure(error)}），这个项目的记忆暂时不能保存`)
    }
    return checkout ?? path.resolve(directory)
  }

  // Reference projects are read, not worked in: they count only when it has no other.
  private async place(conversation: Conversation): Promise<Place> {
    const reference = conversation.referencePaths ?? []
    const own = conversation.projectPaths.filter((each) => !reference.includes(each))
    const projects = own.length ? own : conversation.projectPaths
    const first = projects[0]
    const defaultScope = projects.length === 1 ? 'project' : 'everywhere'
    if (!first) return { project: null, defaultScope, unreadable: null }
    try {
      return { project: await this.projectKey(first), defaultScope, unreadable: null }
    } catch (error) {
      if (!(error instanceof Rejection) || error.reason !== 'memory-project-unreadable') throw error
      this.deps.unreadable?.(first, error.message)
      return { project: null, defaultScope, unreadable: error.message }
    }
  }

  // ---- as the user reads and edits it

  list(profileId: string): { memories: AgentMemory[]; enabled: boolean; review: boolean } {
    this.profile(profileId)
    const { enabled, review } = this.store.settings(profileId)
    return { memories: this.store.list(profileId), enabled, review }
  }

  // The user's own entry, in use at once: a new one, or the one named rewritten, which keeps where
  // it first came from.
  async save(profileId: string, text: string, project: string | null, id?: string): Promise<AgentMemory> {
    this.profile(profileId)
    const clean = this.clean(text)
    const scope = project === null ? null : await this.projectKey(project)
    const existing = id === undefined ? null : this.store.get(id)
    if (existing && existing.profileId !== profileId) throw new Rejection('memory-not-found', '这条记忆已经不在了')
    return this.write(profileId, { text: clean, project: scope, origin: 'user', status: 'active', source: existing?.source ?? null, quote: null }, existing).memory
  }

  // A proposal of the review the user deletes is one it does not make again.
  remove(id: string): void {
    const memory = this.store.get(id)
    this.store.remove(id)
    if (memory.origin === 'review' && memory.status === 'pending') this.store.dismiss(memory.profileId, memory.text)
    this.deps.changed(memory.profileId)
  }

  // A waiting entry put to use, if its scope has room for it once the entry it was written to
  // replace is gone, which it is in the same step. The one place a waiting entry takes another's:
  // the user reads which on its row before accepting it.
  accept(id: string): AgentMemory {
    const memory = this.store.get(id)
    if (memory.status === 'active') return memory
    const replaced = this.replacedBy(memory)
    this.requireRoom(this.store.list(memory.profileId), memory.project, memory.text.length, replaced?.id)
    const accepted = this.store.update(id, { status: 'active', replaces: null }, replaced?.id)
    this.deps.changed(memory.profileId)
    return accepted
  }

  // Everything goes, and the epoch moves on: a run still holding what it read before may write it
  // back, and that must not pass for new.
  clear(profileId: string): void {
    this.profile(profileId)
    this.store.clear(profileId)
    this.deps.changed(profileId)
  }

  // Off keeps the entries; its conversations start without them and cannot write. review: whether
  // the review proposes entries for it.
  configure(profileId: string, settings: { enabled?: boolean; review?: boolean }): void {
    this.profile(profileId)
    if (settings.enabled !== undefined) this.store.setEnabled(profileId, settings.enabled)
    if (settings.review !== undefined) this.store.setReview(profileId, settings.review)
    this.deps.changed(profileId)
  }

  // ---- as the review proposes entries from what the user said

  // What a review of the agent's memory goes by, for entries that apply where the conversation
  // works; null where it does not run: the agent is gone, its memory or its review is off, or as
  // many of its proposals already wait as may.
  async reviewBasis(profileId: string, conversationId: string): Promise<ReviewBasis | null> {
    const profile = this.deps.profiles.saved(profileId)
    const settings = this.store.settings(profileId)
    if (!profile || !settings.enabled || !settings.review) return null
    const all = this.store.list(profileId)
    const room = MAX_REVIEW_PENDING - all.filter((each) => each.origin === 'review' && each.status === 'pending').length
    if (room <= 0) return null
    const place = await this.place(this.deps.chats.get(conversationId))
    const entries = all.filter((each) => each.project === null || each.project === place.project)
    return { profileId, name: profile.name, project: place.project, epoch: settings.epoch, entries, dismissed: this.store.dismissed(profileId), room }
  }

  // What the review's model proposed, kept where it holds up, each waiting for the user. It holds
  // up when it quotes words the user said (said), is not what the user deleted before, and, for a
  // rewrite, names an entry in use the user did not write and nobody changed since the basis was
  // read. Nothing is kept once the user cleared the memory or turned it or the review off.
  proposed(basis: ReviewBasis, source: AgentMemorySource, said: readonly string[], proposals: readonly ReviewProposal[]): AgentMemory[] {
    const settings = this.store.settings(basis.profileId)
    if (!this.deps.profiles.saved(basis.profileId) || !settings.enabled || !settings.review || settings.epoch !== basis.epoch) return []
    const heard = said.map(flat)
    const dismissed = new Set(this.store.dismissed(basis.profileId))
    const kept: AgentMemory[] = []
    for (const proposal of proposals) {
      if (kept.length >= basis.room) break
      const quote = oneLine(proposal.quote)
      if (quote.length < MIN_QUOTE_CHARS || !heard.some((each) => each.includes(flat(quote)))) continue
      let text: string
      try { text = this.clean(proposal.text) } catch { continue }
      if (dismissed.has(text)) continue
      const entry = { text, origin: 'review' as const, status: 'pending' as const, source, quote: quote.slice(0, MAX_MEMORY_CHARS) }
      let replacing: AgentMemory | null = null
      let project = proposal.op === 'add' && proposal.scope === 'project' ? basis.project : null
      if (proposal.op === 'update') {
        const read = basis.entries.find((each) => each.id === proposal.id)
        const now = this.store.find(proposal.id)
        if (!read || !now || now.profileId !== basis.profileId || now.status !== 'active' || now.origin === 'user' || now.updatedAt !== read.updatedAt) continue
        replacing = now
        project = now.project
      }
      try {
        const written = this.write(basis.profileId, { ...entry, project }, replacing)
        if (written.outcome !== 'folded') kept.push(written.memory)
      } catch (error) {
        if (error instanceof Rejection && error.reason === 'memory-pending-full') break
        if (!(error instanceof Rejection)) throw error
      }
    }
    return kept
  }

  // ---- as an agent writes it, for the conversation it runs in

  // replaces: an entry of its own this one takes the place of, in that entry's scope unless one is
  // given. Whether it read the memory before the user cleared it is told by the note the
  // conversation was last given, never by what the caller says. A write that waits takes no
  // entry's place itself: it names the one in use it would replace, for the user to accept, and
  // not even that of an entry the user wrote, which only the user rewrites.
  async remember(conversationId: string, input: { text: string; scope?: MemoryScope; replaces?: string }): Promise<MemoryWrite> {
    const conversation = this.deps.chats.get(conversationId)
    const profileId = this.profileOf(conversation)
    if (!profileId) throw new Rejection('memory-unavailable', '这个会话没有可用的智能体记忆')
    if (this.readsOnly(conversation)) throw new Rejection('memory-read-only', '群聊里不记记忆：要记下的，请用户在这个智能体的「记忆」页里添加')
    const text = this.clean(input.text)
    const named = input.replaces === undefined ? null : this.store.find(input.replaces)
    // Another agent's entry reads as one that is gone.
    const replacing = named?.profileId === profileId ? named : null
    const place = await this.place(conversation)
    const project = input.scope || !replacing ? this.scoped(place, input.scope ?? place.defaultScope) : replacing.project
    const status = this.waits(conversation, profileId) ? 'pending' : 'active'
    const source = { conversationId, ...(conversation.agentCallId ? { callId: conversation.agentCallId } : {}) }
    // kept: the entry in use it names, which this write leaves as it reads.
    const kept = status === 'pending' && replacing?.status === 'active' ? replacing : null
    const written = this.write(profileId, { text, project, origin: 'agent', status, source }, kept?.origin === 'user' ? null : replacing)
    if (kept && written.memory.replaces !== kept.id) return { ...written, outcome: 'replace-refused' }
    return input.replaces !== undefined && !replacing && written.outcome === 'saved' ? { ...written, outcome: 'replaced-missing' } : written
  }

  // Where its write would wait for the user it may take back what waits, never an entry in use:
  // whatever could put words in its mouth there could as well have it delete what the user wrote.
  // Answers with the entry that went, whose words the call did not carry.
  forget(conversationId: string, id: string): AgentMemory {
    const conversation = this.deps.chats.get(conversationId)
    const profileId = this.profileOf(conversation)
    if (!profileId) throw new Rejection('memory-unavailable', '这个会话没有可用的智能体记忆')
    if (this.readsOnly(conversation)) throw new Rejection('memory-read-only', '群聊里不删记忆：要删的，请用户在这个智能体的「记忆」页里删掉')
    const memory = this.store.find(id)
    if (!memory || memory.profileId !== profileId) throw new Rejection('memory-not-found', `没有 id 为 ${id} 的记忆，可能已经删掉了`)
    if (memory.status === 'active' && this.waits(conversation, profileId)) {
      throw new Rejection('memory-forget-held', '这次运行里不能删除已经生效的记忆（没有人看着、任务来自外部、这次运行、它的上级或它派出的委派读过外部内容（内置浏览器里的网页，或别的会话、任务里来自外部的记录），或记忆在这之后被清空过）；等用户确认的那些可以删。确实该删的，在回复里告诉用户：用户可以在这个智能体的「记忆」页里删掉它')
    }
    this.store.remove(id)
    this.deps.changed(profileId)
    return memory
  }

  // A caller leaving an entry for an agent it may call: what the user said of that agent's work is
  // said where the caller hears it, not the agent. Whoever cannot delegate cannot leave one.
  async note(conversationId: string, profileId: string, input: { text: string; scope?: MemoryScope }): Promise<MemoryWrite> {
    const conversation = this.deps.chats.get(conversationId)
    if (!this.deps.profiles.available(conversationId).some((each) => each.id === profileId)) throw new Rejection('agent-call-forbidden', '此会话不能调用这个智能体，也就不能给它留记忆')
    if (!this.store.settings(profileId).enabled) throw new Rejection('memory-off', '这个智能体的记忆已关闭')
    const text = this.clean(input.text)
    const place = await this.place(conversation)
    const project = this.scoped(place, input.scope ?? place.defaultScope)
    return this.write(profileId, { text, project, origin: 'caller', status: this.held(conversation, profileId) ? 'pending' : 'active', source: { conversationId } }, null)
  }

  // ---- what reached a conversation from outside

  // Core served the conversation's agent outside content: a page of the built-in browser. Said of
  // it and of every conversation it answers to, at once and for good: what it read goes back up
  // that way, and neither the tab nor the history a later look could go by lasts.
  readOutside(conversationId: string): void {
    let above: Conversation[] = []
    // A conversation core no longer has is marked all the same.
    try { above = this.answersTo(this.deps.chats.get(conversationId)).chain } catch { above = [] }
    for (const id of [conversationId, ...above.map((each) => each.id)]) this.store.markOutside(id)
  }

  // Its agent was handed what other conversations said, or what tasks say of themselves
  // (history_read). Where any of that came from outside, a tracker's task, a conversation opened
  // on outside text or one outside content reached, it reached this conversation as a page would.
  // One that is gone by now is taken for one that had.
  readHistory(conversationId: string, read: { conversations?: readonly string[]; tasks?: readonly string[] }): void {
    const outside = (read.tasks ?? []).some((id) => this.deps.taskFromOutside(id)) || (read.conversations ?? []).some((id) => {
      try { return this.holdsOutside(this.deps.chats.get(id)) } catch { return true }
    })
    if (outside) this.readOutside(conversationId)
  }

  // A fork goes on from its source's chat, with whatever had reached the source in it. Said of the
  // fork as it is made and not asked of the source later: what reaches the source from then on is
  // not in the fork, and the source may be deleted.
  forked(sourceId: string, forkId: string): void {
    let outside: boolean
    try { outside = this.holdsOutside(this.deps.chats.get(sourceId)) } catch { outside = true }
    if (outside) this.store.markOutside(forkId)
  }

  // The conversation is gone, and what was kept by its id goes with it.
  forgetConversation(conversationId: string): void {
    this.store.dropOutside(conversationId)
  }

  // ---- the note a conversation's agent was last given (see AgentMemoryNote)

  frozenNote(conversationId: string): AgentMemoryNote | null { return this.store.note(conversationId) }
  freezeNote(note: AgentMemoryNote): void { this.store.saveNote(note) }
  dropNote(conversationId: string): void { this.store.dropNote(conversationId) }

  // ---- the rules of a write

  private profile(id: string): AgentProfile {
    const profile = this.deps.profiles.saved(id)
    if (!profile) throw new Rejection('profile-not-found', '智能体不存在')
    return profile
  }

  // What is kept is what a model later reads as its own notes: one line of bounded length with
  // words in it, and nothing that looks like a secret, which is refused rather than kept with a
  // hole in it.
  private clean(text: string): string {
    const clean = oneLine(text)
    if (!WORDS.test(clean)) throw new Rejection('invalid-params', '记忆内容不能为空：去掉看不见的字符后，里面没有文字或数字')
    if (clean.length > MAX_MEMORY_CHARS) throw new Rejection('memory-too-long', `一条记忆最多 ${MAX_MEMORY_CHARS} 字，这条有 ${clean.length} 字。写成一句话，或拆成几条分别保存`)
    if (redact(clean).redacted) throw new Rejection('memory-secret', '这条内容里有像密钥或令牌的文字，不能存进记忆。去掉后再保存')
    return clean
  }

  // A project's entry is refused where git cannot say which project that is, rather than filed
  // where it would not be found again.
  private scoped(place: Place, scope: MemoryScope): string | null {
    if (scope === 'everywhere') return null
    if (place.unreadable !== null) throw new Rejection('memory-project-unreadable', `${place.unreadable}。稍后再试；确实在哪个项目都适用的，可以存为处处适用的记忆（scope: everywhere）`)
    if (place.project === null) throw new Rejection('memory-no-project', '这个会话没有项目，只能存为处处适用的记忆（scope: everywhere）')
    return place.project
  }

  // Whether what the conversation's agent writes to this agent's memory now waits for the user: it
  // read the memory before the user cleared it (the profile's epoch now, against the one kept with
  // the note the conversation was last given), or nothing vouches for what it has been told since.
  private waits(conversation: Conversation, profileId: string): boolean {
    const { epoch } = this.store.settings(profileId)
    return (this.store.note(conversation.id)?.epoch ?? epoch) < epoch || this.held(conversation, profileId)
  }

  // Whether a write to this agent's memory waits because nothing vouches for what the conversation
  // was told (unconfirmed): not where the user has its writes take effect at once
  // (AgentPermissions.memory), who then answers for what gets in.
  private held(conversation: Conversation, profileId: string): boolean {
    const profile = this.deps.profiles.saved(profileId)
    return this.unconfirmed(conversation) && !(profile && savesMemoryDirectly(profile))
  }

  // Whether what its agent writes waits for the user. It does when, of the conversation or of any
  // it answers to: nobody watches it; it was opened on text from outside (an issue, an automatic
  // investigation, a chat platform's asker, a task from a tracker or a chat platform); or outside content reached it: a page
  // of the built-in browser served to it or to whoever reports back to it (readOutside), the
  // record of a conversation or task that holds such text (readHistory), or the chat of one it was
  // forked from (forked). And when one it answers to is gone, with whatever was known of it. Any
  // of them can put words in an agent's mouth, and memory is where they would last.
  private unconfirmed(conversation: Conversation): boolean {
    return this.holdsOutside(conversation) || [conversation, ...this.answersTo(conversation).chain].some((each) => this.deps.chats.isUnattended(each.id))
  }

  // Whether what the conversation has been told holds text from outside: it or one it answers to
  // was opened on such text or reached by outside content, or one it answers to is gone. Unlike
  // nobody watching, which passes, this stays true of what it wrote and of whatever reads that.
  private holdsOutside(conversation: Conversation): boolean {
    const { chain, lost } = this.answersTo(conversation)
    return lost || [conversation, ...chain].some((each) => this.fromOutside(each) || this.store.outside(each.id))
  }

  // Every conversation it answers to, nearest first. lost: one of them is named and not to be found.
  private answersTo(conversation: Conversation): { chain: Conversation[]; lost: boolean } {
    const chain: Conversation[] = []
    const seen = new Set([conversation.id])
    for (let current = conversation; ;) {
      const id = this.above(current)
      if (id === LOST) return { chain, lost: true }
      if (id === null || seen.has(id)) return { chain, lost: false }
      seen.add(id)
      try { current = this.deps.chats.get(id) } catch { return { chain, lost: true } }
      chain.push(current)
    }
  }

  // Who it answers to: the conversation that delegated to it, its squad's leader, or, for the
  // leader of a team a conversation called, that conversation. LOST: a squad's member whose run,
  // or whose run's leader, is not there to ask.
  private above(conversation: Conversation): string | null | typeof LOST {
    if (conversation.parentConversationId) return conversation.parentConversationId
    if (conversation.squadRunId) return this.deps.squadRun(conversation.squadRunId)?.leaderConversationId ?? LOST
    return conversation.taskId ? this.deps.teamCaller(conversation.taskId) : null
  }

  private fromOutside(conversation: Conversation): boolean {
    if (conversation.source || conversation.autoInvestigationId || conversation.channel) return true
    const taskId = conversation.taskId ?? (conversation.squadRunId ? this.deps.squadRun(conversation.squadRunId)?.taskId : null)
    return Boolean(taskId && this.deps.taskFromOutside(taskId))
  }

  // The entry a waiting one was written to take the place of, if it is still there to go when the
  // user accepts it: its own agent's, and not itself.
  private replacedBy(memory: AgentMemory): AgentMemory | null {
    const replaced = memory.replaces ? this.store.find(memory.replaces) : null
    return replaced && replaced.profileId === memory.profileId && replaced.id !== memory.id ? replaced : null
  }

  // except: entries the write does away with, whose room is its to use.
  private requireRoom(memories: readonly AgentMemory[], project: string | null, length: number, ...except: (string | undefined)[]): void {
    const used = memoryUse(memories.filter((each) => !except.includes(each.id)), project)
    const capacity = memoryCapacity(project)
    if (used + length > capacity) {
      throw new Rejection('memory-full', `${project === null ? '处处适用的记忆' : '这个项目的记忆'}最多 ${capacity} 字，已用 ${used} 字，这条 ${length} 字放不下。先把相近的几条合并成一条，或删掉过时的，再保存`)
    }
  }

  // One write, checked against what is kept at this moment: nothing is awaited between the checks
  // and the row, so two agents writing at once cannot both take the last of the room. The same text
  // already kept in that scope is the entry returned, put to use if this write is. replacing: the
  // entry that becomes this one, unless the write waits for the user and that entry is in use:
  // it then stays as it reads, and the new one waits with its name (AgentMemory.replaces), to take
  // its place when the user accepts it (accept) and by no other way. A waiting entry that comes
  // into use here, rewritten by the user or written again where the write is vouched for, does so
  // without the name: nobody was shown what it would have removed.
  private write(profileId: string, entry: Entry, replacing: AgentMemory | null): MemoryWrite {
    this.profile(profileId)
    const all = this.store.list(profileId)
    const held = replacing !== null && entry.status === 'pending' && replacing.status === 'active' ? replacing : null
    const target = held ? null : replacing
    const twin = all.find((each) => each.id !== target?.id && each.project === entry.project && each.text === entry.text)
    if (twin) {
      const promoted = twin.status === 'pending' && entry.status === 'active'
      if (promoted) this.requireRoom(all, entry.project, entry.text.length, target?.id)
      if (target) this.store.remove(target.id)
      // The same words already wait. They wait to replace what this write names only where the same
      // conversation left them: no other says what another's entry removes.
      const linked = held !== null && twin.status === 'pending' && twin.replaces !== held.id && twin.source !== null && twin.source.conversationId === entry.source?.conversationId
      const memory = promoted ? this.store.update(twin.id, { status: 'active', origin: entry.origin, source: entry.source, replaces: null, quote: entry.quote ?? null })
        : linked ? this.store.update(twin.id, { replaces: held.id }) : twin
      if (promoted || linked || target) this.deps.changed(profileId)
      return { memory, outcome: 'folded' }
    }
    if (entry.status === 'active') this.requireRoom(all, entry.project, entry.text.length, target?.id)
    else if (all.filter((each) => each.status === 'pending' && each.id !== target?.id).length >= MAX_PENDING_MEMORIES) {
      throw new Rejection('memory-pending-full', `已有 ${MAX_PENDING_MEMORIES} 条记忆在等用户确认，先不要再记，等用户处理后再保存`)
    }
    const memory = target ? this.store.update(target.id, entry.status === 'active' ? { ...entry, replaces: null, quote: entry.quote ?? null } : { ...entry, quote: entry.quote ?? null })
      : this.store.add({ profileId, ...entry, replaces: held?.id ?? null })
    this.deps.changed(profileId)
    return { memory, outcome: target ? 'replaced' : held ? 'replace-held' : 'saved' }
  }
}
