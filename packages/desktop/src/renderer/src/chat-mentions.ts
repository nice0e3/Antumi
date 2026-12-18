import { t } from './i18n'
import { agentDescriptor, chatReferencesFor, conversationReference, type AgentGroup, type ChatReference, type ChatReferenceTarget, type AgentKind, type Conversation, type ProjectFileMatch } from '@antumi/protocol'
import { UNGROUPED, groupSections } from './agent-groups'

const MAX_PROJECTS = 8
// Section id for direct external agents alongside saved agent groups; UUIDs never collide with it.
export const ENGINE_GROUP = 'engine'
const GROUP_QUERY_SEPARATORS = /[\s\-/:：]+/g
const GROUP_QUERY_SPLIT = /[\s\-/:：]+/
// What a copy out of the input carries beside its text: the mentions in it.
export const CLIPBOARD_TYPE = 'application/x-antumi-references'

// The stand-in path of a long paste a draft holds until its conversation exists to keep it.
const HELD_PASTE = 'antumi-held-paste:'
export const heldPastePath = (id: string) => `${HELD_PASTE}${id}`
export const isHeldPaste = (target: MentionTarget) => target.kind === 'file' && target.path.startsWith(HELD_PASTE)

// The @word the caret is in: an @ not right after a letter or digit of a word (an address like
// me@host is no mention, but Chinese runs straight into one: 看看@README), what follows it up to the
// caret being both the query and what a pick replaces so text to the right of the caret stays put.
export type MentionRange = { start: number; end: number; query: string }

export function mentionQuery(text: string, caret: number, mentions: readonly Pick<Mention, 'start' | 'end'>[] = []): MentionRange | null {
  const end = Math.max(0, Math.min(caret, text.length))
  const match = /(?:^|[^\w.-])@(\S*)$/.exec(text.slice(0, end))
  if (!match) return null
  const query = match[1] ?? ''
  const start = end - query.length - 1
  if (mentions.some((mention) => mention.start < end && mention.end > start)) return null
  return { start, end, query }
}

// What a mention points at. `relative` is set only inside the agent's working folder, where the
// shorter path reads the same to it.
export type MentionTarget = ChatReferenceTarget

export function fileTarget(match: ProjectFileMatch, cwd: string | null): MentionTarget {
  return { kind: match.kind, path: match.path, relative: match.root === cwd ? match.relative : null }
}

// A file or folder dropped on the input, by its path on disk.
export function pathTarget(path: string, kind: 'file' | 'directory', cwd: string | null): MentionTarget {
  const inside = cwd !== null && (path.startsWith(`${cwd}/`) || path.startsWith(`${cwd}\\`))
  return { kind, path, relative: inside ? path.slice(cwd.length + 1) : null }
}

// Claude Code reads `@path` itself, attaching the file (a folder's listing); Codex has no file
// mentions, so it gets the path to read. A project is only named, for either. A long paste is a
// path for every agent: attached whole, it would be the long message it was taken out of.
export function mentionText(target: MentionTarget, agent: AgentKind): string {
  if (target.kind === 'conversation') return conversationReference(target.id, target.title)
  if (target.kind === 'agent') return `@${target.name}`
  if (target.kind === 'squad') return conversationReference(target.id, `@${target.name}`).replace('antumi://conversation/', 'antumi://squad/')
  const shown = target.relative ?? target.path
  const written = target.kind === 'directory' ? `${shown}/` : shown
  const spaced = /\s/.test(written)
  if (agentDescriptor(agent).capabilities.pathMentions && target.kind !== 'project' && !(target.kind === 'file' && target.pasted)) return spaced ? `@"${written}"` : `@${written}`
  return spaced ? `\`${written}\`` : written
}

// The text with the mention word replaced, and where the caret goes: past the space after it, so
// the menu does not open again on what was just put in. A folder being opened gets no space after.
// A space goes before it too where it follows other text: Claude takes @ only as a word's start.
export function insertMention(text: string, range: MentionRange, inserted: string, closing: boolean): { text: string; caret: number } {
  const before = text.slice(0, range.start)
  const lead = before === '' || /\s$/.test(before) ? before : `${before} `
  const after = text.slice(range.end)
  if (!closing) return { text: lead + inserted + after, caret: lead.length + inserted.length }
  const spaced = /^\s/.test(after) ? after : ` ${after}`
  return { text: lead + inserted + spaced, caret: lead.length + inserted.length + 1 }
}

// A pick as the input holds it: its short name over [start, end) of the text, and what
// it stands for, written out for the agent only as the message goes (see writeMentions).
export type Mention = ChatReference
export type MentionedText = { text: string; mentions: readonly Mention[] }

// The name a pick shows in the input: the file's, folder's or project's own, a folder's with a slash.
export function mentionLabel(target: MentionTarget): string {
  if (target.kind === 'agent' || target.kind === 'squad') return target.name
  if (target.kind === 'conversation') return target.title.replace(/\s+/g, ' ').trim() || target.id
  // What a plugin gave is named for what it is; the chip says whose.
  if (target.kind === 'file' && target.pasted?.origin) return target.pasted.origin.title
  if (target.kind === 'file' && target.pasted) return t('chatMentions.pastedText', { lines: target.pasted.lines })
  // Core stores an uploaded file under a content hash and a safe name; the phone's own name is the one to show.
  if (target.kind === 'file' && target.uploaded) return target.uploaded.name
  const name = target.path.split(/[\\/]/).filter(Boolean).at(-1) ?? target.path
  return target.kind === 'directory' ? `${name}/` : name
}

// The mentions once [from, to) of the text is replaced by `inserted` characters: those before it
// stay, those after move with it, and any it reaches into go, their name no longer whole.
function spliceMentions(mentions: readonly Mention[], from: number, to: number, inserted: number): Mention[] {
  const delta = inserted - (to - from)
  return mentions.flatMap((mention) => mention.end <= from ? [mention]
    : mention.start >= to ? [{ ...mention, start: mention.start + delta, end: mention.end + delta }]
      : [])
}

// The mentions carried from one text to the next, the change found between their common ends. A
// caret after the change (where typing leaves it) settles which of a run of equal characters was
// the one typed: the change ends at the caret, not further along.
export function shiftMentions(mentions: readonly Mention[], before: string, after: string, caret: number | null): Mention[] {
  if (mentions.length === 0 || before === after) return [...mentions]
  const most = Math.min(before.length, after.length)
  const suffixLimit = caret === null ? most : Math.max(0, Math.min(most, after.length - caret))
  let suffix = 0
  while (suffix < suffixLimit && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++
  let prefix = 0
  while (prefix < most - suffix && before[prefix] === after[prefix]) prefix++
  return spliceMentions(mentions, prefix, before.length - suffix, after.length - suffix - prefix)
}

// The input with the @word replaced by a pick's name, as insertMention places text, and where the
// caret goes.
export function placeMention(value: MentionedText, range: MentionRange, target: MentionTarget): { value: MentionedText; caret: number } {
  const label = mentionLabel(target)
  const placed = insertMention(value.text, range, label, true)
  const start = placed.caret - 1 - label.length
  const kept = spliceMentions(value.mentions, range.start, range.end, placed.text.length - value.text.length + (range.end - range.start))
  const mentions = [...kept, { start, end: start + label.length, target }].sort((a, b) => a.start - b.start)
  return { value: { text: placed.text, mentions }, caret: placed.caret }
}

// The input with picks put over [from, to), one after another as placeMention spaces them, and
// where the caret goes: past the last.
export function placeTargets(value: MentionedText, from: number, to: number, targets: readonly MentionTarget[]): { value: MentionedText; caret: number } {
  let placed = { value, caret: from }
  let range: MentionRange = { start: from, end: to, query: '' }
  for (const target of targets) {
    placed = placeMention(placed.value, range, target)
    range = { start: placed.caret, end: placed.caret, query: '' }
  }
  return placed
}

// The message as the agent reads it: each name written out as mentionText has it, set apart from
// text running into it, since Claude takes an @path to the next space.
export function writeMentionedText(value: MentionedText, agent: AgentKind): { text: string; references: ChatReference[] } {
  let written = ''
  const references: ChatReference[] = []
  let at = 0
  for (const mention of [...value.mentions].sort((a, b) => a.start - b.start)) {
    written += value.text.slice(at, mention.start)
    const next = value.text[mention.end]
    const lead = written === '' || /\s$/.test(written) ? '' : ' '
    const trail = next === undefined || /\s/.test(next) ? '' : ' '
    written += lead
    const start = written.length
    written += mentionText(mention.target, agent)
    references.push({ start, end: written.length, target: mention.target })
    written += trail
    at = mention.end
  }
  return { text: written + value.text.slice(at), references }
}

export function writeMentions(value: MentionedText, agent: AgentKind): string {
  return writeMentionedText(value, agent).text
}

export function messageReferences(written: { text: string; references: readonly ChatReference[] }, message: string): ChatReference[] {
  return chatReferencesFor(written.text, message, written.references)
}

// Restore short names when a queued message or fork is put back into the composer.
export function readMentionedText(text: string, references: readonly ChatReference[] = []): MentionedText {
  let shown = ''
  let at = 0
  const mentions: Mention[] = []
  for (const reference of references) {
    shown += text.slice(at, reference.start)
    const start = shown.length
    shown += mentionLabel(reference.target)
    mentions.push({ start, end: shown.length, target: reference.target })
    at = reference.end
  }
  return { text: shown + text.slice(at), mentions }
}

// Where a caret come to rest inside a mention (a click, a word's step) goes, as a mention is one
// piece: to its nearer end.
export function caretOutside(mentions: readonly Mention[], caret: number): number {
  const inside = mentions.find((mention) => mention.start < caret && caret < mention.end)
  if (!inside) return caret
  return caret - inside.start <= inside.end - caret ? inside.start : inside.end
}

// The mention a step from the caret (forward: to the right) would go into, which an arrow key steps
// over and Backspace or Delete takes whole.
export function mentionBeside(mentions: readonly Mention[], caret: number, forward: boolean): Mention | null {
  return mentions.find((mention) => (forward ? mention.start : mention.end) === caret) ?? null
}

// The text in runs for drawing: each a mention's name, part of what an input method is composing
// (`composing`, which the input marks itself only while its own text shows), or neither.
export type MarkedRun = { text: string; mention: boolean; composing: boolean }

export function markedRuns(text: string, mentions: readonly Mention[], composing: { start: number; end: number } | null): MarkedRun[] {
  const clamp = (at: number) => Math.max(0, Math.min(text.length, at))
  const edges = new Set([0, text.length])
  for (const mention of mentions) edges.add(clamp(mention.start)).add(clamp(mention.end))
  if (composing) edges.add(clamp(composing.start)).add(clamp(composing.end))
  const sorted = [...edges].sort((a, b) => a - b)
  const runs: MarkedRun[] = []
  for (let index = 0; index < sorted.length - 1; index++) {
    const from = sorted[index]!
    const to = sorted[index + 1]!
    if (from === to) continue
    runs.push({
      text: text.slice(from, to),
      mention: mentions.some((mention) => mention.start <= from && to <= mention.end),
      composing: composing !== null && composing.start <= from && to <= composing.end
    })
  }
  return runs
}

// Projects whose folder name starts with the query, then those with it anywhere in their path.
export function matchProjects(paths: readonly string[], query: string): string[] {
  const needle = query.toLowerCase()
  const rank = (projectPath: string) => {
    const name = (projectPath.split(/[\\/]/).filter(Boolean).at(-1) ?? projectPath).toLowerCase()
    if (name.startsWith(needle)) return 0
    return projectPath.toLowerCase().includes(needle) ? 1 : -1
  }
  return paths
    .map((projectPath, index) => ({ projectPath, index, rank: rank(projectPath) }))
    .filter((each) => each.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, MAX_PROJECTS)
    .map((each) => each.projectPath)
}

// Match only conversations history_read can resolve; private member chats belong to their owner.
export function matchConversations(conversations: readonly Conversation[], query: string, self?: string): Conversation[] {
  const needle = query.toLocaleLowerCase()
  return conversations.filter((conversation) => conversation.id !== self && !conversation.taskId && !conversation.discussionId
    && !conversation.squadRunId && !conversation.parentConversationId && !conversation.helperOf
    && `${conversation.title} ${conversation.id} ${agentDescriptor(conversation.agent).label} ${agentDescriptor(conversation.agent, 'en').label} ${conversation.projectPaths.join(' ')}`.toLocaleLowerCase().includes(needle))
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
    .slice(0, 50)
}

export type MentionAgentItem<P, D> =
  | { kind: 'profile'; item: P }
  | { kind: 'direct'; item: D }

export type MentionAgentSection<T> = {
  id: string
  label: string | null
  items: T[]
}

// Group saved agents under their groups (sorted by name, ungrouped last) and external agents
// under their own section. When none of the saved agents is in a group, return one flat section
// with no heading so the menu stays identical to before.
export function partitionMentionAgents<P extends { groupId?: string | null }, D>(
  profiles: readonly P[],
  direct: readonly D[],
  groups: readonly AgentGroup[],
  labels: { ungrouped: string; engine: string }
): MentionAgentSection<MentionAgentItem<P, D>>[] {
  const grouped = groupSections(profiles, (profile) => profile.groupId, groups, labels.ungrouped)
  if (!grouped.some((section) => section.id !== UNGROUPED)) {
    const items: MentionAgentItem<P, D>[] = [
      ...profiles.map((item): MentionAgentItem<P, D> => ({ kind: 'profile', item })),
      ...direct.map((item): MentionAgentItem<P, D> => ({ kind: 'direct', item }))
    ]
    return items.length > 0 ? [{ id: UNGROUPED, label: null, items }] : []
  }
  const sections: MentionAgentSection<MentionAgentItem<P, D>>[] = grouped.map((section) => ({
    id: section.id,
    label: section.label,
    items: section.items.map((item): MentionAgentItem<P, D> => ({ kind: 'profile', item }))
  }))
  if (direct.length > 0) {
    sections.push({
      id: ENGINE_GROUP,
      label: labels.engine,
      items: direct.map((item): MentionAgentItem<P, D> => ({ kind: 'direct', item }))
    })
  }
  return sections
}

// The name a section is searched by: a real group's, never the ungrouped or external headings,
// which would match nearly every row on a single letter.
export function mentionGroupName(section: Pick<MentionAgentSection<unknown>, 'id' | 'label'>): string | null {
  return section.id === UNGROUPED || section.id === ENGINE_GROUP ? null : section.label
}

// Match an agent by its name, its group's name, or both separated by space, -, / or :
// (e.g. "前端", "前端-审查", "前端 审查"). Without a group label, only the agent's name matches.
export function matchesMentionAgent(name: string, groupLabel: string | null, query: string): boolean {
  if (query.trim() === '') return true
  const raw = query.trimStart().toLocaleLowerCase()
  const nameLower = name.toLocaleLowerCase()
  if (nameLower.includes(raw)) return true
  if (!groupLabel) return false
  const groupLower = groupLabel.toLocaleLowerCase()
  if (groupLower.includes(raw)) return true
  if (raw.startsWith(groupLower) && nameLower.includes(raw.slice(groupLower.length).trim())) return true
  for (const match of raw.matchAll(GROUP_QUERY_SEPARATORS)) {
    const index = match.index
    if (index === undefined) continue
    const groupPart = raw.slice(0, index).trim()
    const namePart = raw.slice(index + match[0].length).trim()
    if (!groupPart || !groupLower.includes(groupPart)) continue
    if (namePart === '' || nameLower.includes(namePart)) return true
    const tokens = namePart.split(GROUP_QUERY_SPLIT).filter(Boolean)
    if (tokens.length > 0 && tokens.every((token) => nameLower.includes(token))) return true
  }
  return false
}

// Extends mentionQuery to allow a space after an existing agent group name (e.g. "@前端 审查" or
// a group name that itself holds spaces) while keeping ordinary "@word next" prose closed.
export function mentionAgentQuery(
  text: string,
  caret: number,
  mentions: readonly Pick<Mention, 'start' | 'end'>[],
  groupNames: readonly string[],
  hasMatch: (query: string) => boolean
): MentionRange | null {
  const plain = mentionQuery(text, caret, mentions)
  if (plain || groupNames.length === 0) return plain
  const end = Math.max(0, Math.min(caret, text.length))
  const before = text.slice(0, end)
  const lineStart = before.lastIndexOf('\n') + 1
  const at = before.lastIndexOf('@')
  if (at < lineStart) return null
  if (at > 0 && /[\w.-]/.test(before[at - 1] ?? '')) return null
  const query = before.slice(at + 1)
  if (!query || !/\s/.test(query)) return null
  if (mentions.some((mention) => mention.start < end && mention.end > at)) return null
  const queryLower = query.toLocaleLowerCase()
  const names = [...groupNames].sort((a, b) => b.length - a.length)
  const matchesGroupPrefix = names.some((groupName) => {
    const groupLower = groupName.toLocaleLowerCase()
    if (groupLower.startsWith(queryLower)) return true
    if (queryLower.startsWith(`${groupLower} `)) return !/\s/.test(queryLower.slice(groupLower.length + 1))
    return false
  })
  if (!matchesGroupPrefix || !hasMatch(query)) return null
  return { start: at, end, query }
}
