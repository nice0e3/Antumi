import type { SourceComment, SourceOwnership, SourceUser, WritebackPerson } from '@antumi/protocol'

// An automatic run asking on its issue and waiting for the answer (docs/SOURCE-AUTO-INVESTIGATION.md,
// 在事项上提问): whether it may ask, whom it mentions, and which reply takes it on.

// Fixed rather than settings: three tries a cycle and three days are enough to tell a question
// nobody will answer from one somebody will.
export const QUESTIONS_PER_CYCLE = 3
export const REPLY_WINDOW_MS = 72 * 60 * 60_000

export type AskVerdict = { ask: true; mentions: SourceUser[] } | { ask: false; reason: string }

// What the issue says of who is on it, and who besides its reporter may answer. The reporter is
// whom a question is for; with none known, only responders' replies could ever take it on.
export function askable({ ownership, reporter, viewer, assignees, responders }: {
  ownership: SourceOwnership
  reporter: SourceUser | null | undefined
  viewer: SourceUser | undefined
  assignees: readonly SourceUser[] | undefined
  responders: readonly WritebackPerson[]
}): AskVerdict {
  if (ownership === 'other') return { ask: false, reason: `事项现在归 ${(assignees ?? []).map((user) => user.name || user.id).join('、')}，不归你，没有在事项上提问` }
  if (reporter && viewer && reporter.id === viewer.id) return { ask: false, reason: '事项是你自己报告的，没有在事项上提问' }
  if (!reporter && responders.length === 0) return { ask: false, reason: '不知道事项的报告人，也没有设置能唤醒 Agent 的人，没有在事项上提问' }
  return { ask: true, mentions: reporter ? [reporter] : [] }
}

// Text core posts never mentions anyone by itself: an @ the agent wrote (an issue's words may steer
// it there) is broken with a zero-width space, so only the mentions core hands the plugin notify.
export const withoutMentions = (text: string) => text.replace(/(^|[^\p{L}\p{N}_])@(?=[\p{L}\p{N}_])/gu, '$1@\u200b')

// Whom a question is for where the plugin cannot write mentions: by name, never after an @, which a
// tracker that reads plain @ (GitHub, GitLab) may take for someone else's login.
export const addressed = (mentions: readonly SourceUser[], text: string) =>
  mentions.length ? `致 ${withoutMentions(mentions.map((user) => user.name || user.id).join('、'))}：${text}` : text

export type AskedQuestion = {
  // When it was asked by this machine's clock, and by the tracker's once its comment came back.
  askedAt: number
  postedAt?: number | undefined
  reporter: SourceUser | null
  mentions: readonly SourceUser[]
}
export type ReplyPolicy = { own: ReadonlySet<string>; responders: readonly Pick<WritebackPerson, 'id'>[] }
type Reply = Pick<SourceComment, 'id' | 'createdAt' | 'authorId' | 'bot'>

const after = (comment: Reply, question: AskedQuestion) => comment.createdAt > (question.postedAt ?? question.askedAt)

// Whether a comment is the answer that takes the agent on: written after the question, not by
// Antumi, not by a bot, and by someone the question was for or the source trusts. One whose author
// cannot be told never is, as a plugin from before comment authors gives none.
export function wakes(comment: Reply, question: AskedQuestion, policy: ReplyPolicy): boolean {
  return after(comment, question) && !policy.own.has(comment.id) && heard(comment, question, policy)
}

// Whether the comment is by someone the question may hear from, whenever it was written.
export function heard(comment: Pick<SourceComment, 'authorId' | 'bot'>, question: Pick<AskedQuestion, 'reporter' | 'mentions'>, policy: Pick<ReplyPolicy, 'responders'>): boolean {
  if (comment.bot || !comment.authorId) return false
  const allowed = [question.reporter?.id, ...question.mentions.map((user) => user.id), ...policy.responders.map((user) => user.id)]
  return allowed.includes(comment.authorId)
}

// The first reply that wakes the agent, and whether one came that could not be told whose it is.
export function replies<C extends Reply>(comments: readonly C[], question: AskedQuestion, policy: ReplyPolicy): { wake: C | null; unattributed: boolean } {
  const wake = comments.find((comment) => wakes(comment, question, policy)) ?? null
  const unattributed = !wake && comments.some((comment) => after(comment, question) && !policy.own.has(comment.id) && !comment.bot && !comment.authorId)
  return { wake, unattributed }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const entity = (whole: string, name: string) => {
  const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : name.startsWith('#') ? parseInt(name.slice(1), 10) : NaN
  return Number.isNaN(code) ? ENTITIES[name.toLowerCase()] ?? whole : code > 0x10ffff ? whole : String.fromCodePoint(code)
}
// A comment's words with nothing the tracker may add or change when it gives the comment back:
// HTML entities and tags, links made of bare addresses (or their text kept), backslash escapes,
// spacing, Markdown marks, zero-width spaces and mentions.
export const plain = (text: string) => text
  .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, entity)
  .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
  .replace(/<(https?:\/\/[^>\s]+)>/g, '$1')
  .replace(/<\/?[a-z][^>]*>/gi, '')
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/https?:\/\/[^\s)\]>]+/g, '')
  .replace(/\\(.)/g, '$1')
  .replace(/@\S+/g, '')
  .replace(/[\s*_`>#~\-[\]()!|\\]/g, '')
  .toLowerCase()

// Whether a comment synced from the issue is the question whose post had no answer: by the
// account core writes as (where the plugin says who wrote it), with the question's words, written
// once the post was tried. A minute's slack lets the tracker's clock run behind this machine's.
export function postedQuestion(comment: Pick<SourceComment, 'authorId' | 'createdAt' | 'markdown'>, question: { text: string; viewerId?: string | undefined; sentAt: number }): boolean {
  if (comment.authorId && question.viewerId && comment.authorId !== question.viewerId) return false
  if (comment.createdAt < question.sentAt - 60_000) return false
  const words = plain(question.text)
  return words.length > 0 && plain(comment.markdown).includes(words)
}
