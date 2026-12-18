import type { DiscussionFormat } from '@antumi/protocol'
import { t } from './i18n'

export type MemberRole = 'chair' | 'author' | 'reviewer' | 'researcher'

// What a member does in a format, as its card's badge says. A round table's others have no part
// of their own, and a free chat has no chair.
export function memberRole(format: DiscussionFormat, index: number, chair: number): MemberRole | null {
  if (format === 'free') return null
  if (index === chair) return format === 'review' ? 'author' : 'chair'
  if (format === 'review') return 'reviewer'
  if (format === 'research') return 'researcher'
  return null
}

// A step of how a group chat goes, as the new page draws it: who takes it, by member index (none
// for the user's own step), and what it is. `inTurn`: they go one after another rather than together.
export type FlowStep = { members: number[]; text: string; inTurn?: true }

// The steps a format takes with `count` members, the chair picked and the rounds (a review's
// revisions) picked. A round table of one round has no responses.
export function flowSteps(format: DiscussionFormat, count: number, chair: number, rounds: number): FlowStep[] {
  const all = Array.from({ length: count }, (_, index) => index)
  const others = all.filter((index) => index !== chair)
  if (format === 'review') {
    return [
      { members: [chair], text: t('discussionFlow.draft') },
      { members: others, text: t('discussionFlow.review') },
      { members: [chair], text: t('discussionFlow.revise', { count: rounds }) },
      { members: [], text: t('discussionFlow.final') }
    ]
  }
  if (format === 'research') {
    return [
      { members: [chair], text: t('discussionFlow.split') },
      { members: others, text: t('discussionFlow.lookInto') },
      { members: [chair], text: t('discussionFlow.report') }
    ]
  }
  if (format === 'free') {
    return [
      { members: [], text: t('discussionFlow.post') },
      { members: all, text: t('discussionFlow.inTurn'), inTurn: true },
      { members: [], text: t('discussionFlow.mention') }
    ]
  }
  return [
    { members: [], text: t('discussionFlow.raise') },
    { members: all, text: t('discussionFlow.firstRound') },
    ...(rounds > 1 ? [{ members: all, text: t('discussionFlow.respond', { count: rounds - 1 }) }] : []),
    { members: [chair], text: t('discussionFlow.chairSums') }
  ]
}
