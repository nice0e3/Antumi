import { localized, t } from './i18n'
import { DEFAULT_DISCUSSION_REVISIONS, DEFAULT_DISCUSSION_ROUNDS, type DiscussionFormat } from '@antumi/protocol'

// How a new group chat goes, as the page offers it: auto, which takes the format what was written
// asks for, or one the user picked. Review and research need feature discussion-formats, free
// discussion-free; auto never picks free.
export const FORMAT_CHOICES = ['auto', 'roundtable', 'review', 'research', 'free'] as const
export type FormatChoice = (typeof FORMAT_CHOICES)[number]

// Why auto took a format: the topic asks for a document, for something to be found out, or for
// views to be weighed; none while nothing is written.
export type FormatReason = 'draft' | 'research' | 'discuss' | null

const DRAFT = /起草|草拟|拟一|拟定|撰写|写一[份篇版个]|写个|写份|文案|文档|稿|提案|PRD|RFC|\bdraft\b|\bwrite (?:a|an|the|up)\b|\bproposal\b|\bspec\b/i
const RESEARCH = /为什么|为何|原因|排查|调研|查一下|查清|查查|摸底|盘点|哪些地方|瓶颈|根因|\bwhy\b|\binvestigate\b|\blook into\b|\broot cause\b|\baudit\b/i

// What a topic asks for, by its words: whichever kind of word comes first wins, so 「为什么要写文档」
// is research. Plain rules, cheap and instant, shown until the small model's judgement comes in
// (discussion-format-suggestion.ts); a wrong guess is one click to change.
export function recommendFormat(topic: string, available: readonly DiscussionFormat[]): { format: DiscussionFormat; reason: FormatReason } {
  if (!topic.trim()) return { format: 'roundtable', reason: null }
  const draft = available.includes('review') ? topic.search(DRAFT) : -1
  const research = available.includes('research') ? topic.search(RESEARCH) : -1
  if (draft >= 0 && (research < 0 || draft <= research)) return { format: 'review', reason: 'draft' }
  if (research >= 0) return { format: 'research', reason: 'research' }
  return { format: 'roundtable', reason: 'discuss' }
}

// Why a format suits, for one the small model judged without saying why.
export const REASON_OF: Readonly<Record<DiscussionFormat, Exclude<FormatReason, null>>> = { roundtable: 'discuss', review: 'draft', research: 'research', free: 'discuss' }

// The formats a new group chat may take, by what core runs.
export function availableFormats(features: { formats: boolean; free: boolean }): DiscussionFormat[] {
  if (!features.formats) return ['roundtable']
  return features.free ? ['roundtable', 'review', 'research', 'free'] : ['roundtable', 'review', 'research']
}

// The format a start runs: the one picked, or the one recommended for auto, among those core runs.
export function chosenFormat(choice: FormatChoice, recommended: DiscussionFormat, available: readonly DiscussionFormat[]): DiscussionFormat {
  const format = choice === 'auto' ? recommended : choice
  return available.includes(format) ? format : 'roundtable'
}

// Rounds for a round table, revisions for a review; research has none to pick.
export function defaultRounds(format: DiscussionFormat): number {
  return format === 'review' ? DEFAULT_DISCUSSION_REVISIONS : DEFAULT_DISCUSSION_ROUNDS
}

// `about`: the line under the new page's format cards, saying how the picked one goes.
export const DISCUSSION_FORMATS: Readonly<Record<DiscussionFormat, { label: string; description: string; about: string }>> = localized(() => ({
  roundtable: { label: t('discussionFormats.roundtable'), description: t('discussionFormats.roundtableDescription'), about: t('discussionFormats.roundtableAbout') },
  review: { label: t('discussionFormats.review'), description: t('discussionFormats.reviewDescription'), about: t('discussionFormats.reviewAbout') },
  research: { label: t('discussionFormats.research'), description: t('discussionFormats.researchDescription'), about: t('discussionFormats.researchAbout') },
  free: { label: t('discussionFormats.free'), description: t('discussionFormats.freeDescription'), about: t('discussionFormats.freeAbout') }
}))

export const FORMAT_REASON: Readonly<Record<Exclude<FormatReason, null>, string>> = localized(() => ({
  draft: t('discussionFormats.reasonDraft'),
  research: t('discussionFormats.reasonResearch'),
  discuss: t('discussionFormats.reasonDiscuss')
}))
