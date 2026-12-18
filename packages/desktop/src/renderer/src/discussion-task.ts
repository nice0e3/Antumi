import { MAX_DETAILS_LENGTH, type Discussion, type DiscussionMember, type DiscussionPost } from '@antumi/protocol'
import type { NewTaskDraft } from './core-store'
import { t } from './i18n'

// A group chat's conclusion as the task form's opening values: the user still picks who develops it,
// including a team, before the task exists.
export function summaryTaskDraft(discussion: Discussion, topic: string, summary: DiscussionPost): NewTaskDraft {
  const details = [t('DiscussionView.conclusionsFromGroupChat', { value1: discussion.title }), '', t('DiscussionView.discussionTopic'), topic, '', summary.text]
    .join('\n').slice(0, MAX_DETAILS_LENGTH)
  return {
    title: discussion.title,
    details,
    repos: discussion.projectPaths,
    agent: discussion.members.find((member) => member.id === discussion.chairId)?.agent ?? null
  }
}

// A member's answer as the task form's opening values, named after the question it answers.
export function replyTaskDraft(discussion: Discussion, member: DiscussionMember | undefined, question: DiscussionPost | undefined, reply: DiscussionPost): NewTaskDraft {
  const asked = question?.text.replace(/@\S+/g, '').trim() ?? ''
  const name = member?.name ?? t('DiscussionDraft.members')
  const title = (asked.split('\n').find((line) => line.trim()) ?? discussion.title).trim().slice(0, 80) || discussion.title
  const details = [t('DiscussionView.sAnswerToYouInGroupChat', { value1: discussion.title, name }), ...(asked ? ['', t('DiscussionView.yourQuestion'), asked] : []), '', t('DiscussionView.sAnswer', { name }), reply.text]
    .join('\n').slice(0, MAX_DETAILS_LENGTH)
  return { title, details, repos: discussion.projectPaths, agent: member?.agent ?? null }
}
