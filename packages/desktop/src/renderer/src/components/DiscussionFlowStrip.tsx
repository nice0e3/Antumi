import { Fragment } from 'react'
import type { AgentKind } from '@antumi/protocol'
import type { FlowStep } from '../discussion-flow'
import { t } from '../i18n'
import { DiscussionMemberMark } from './DiscussionMemberMark'

// How a new group chat will go, step by step, each with the faces of the members who take it.
export function DiscussionFlowStrip({ steps, members, names }: {
  steps: readonly FlowStep[]
  members: readonly { key: string; agent: AgentKind; profileId?: string | null }[]
  names: readonly string[]
}) {
  return (
    <ol className="discussion-draft-flow" aria-label={t('discussionFlow.label')}>
      {steps.map((step, index) => (
        <li key={index} className="discussion-draft-flow-step">
          {step.members.length > 0 && (
            <span className="discussion-draft-flow-faces" data-in-turn={step.inTurn || undefined}>
              {step.members.map((at, order) => {
                const member = members[at]
                if (!member) return null
                return (
                  <Fragment key={member.key}>
                    {step.inTurn && order > 0 && <span className="discussion-draft-flow-next" aria-hidden="true">›</span>}
                    <span className="discussion-draft-face" title={names[at]}><DiscussionMemberMark member={member} /></span>
                  </Fragment>
                )
              })}
            </span>
          )}
          <span>{step.text}</span>
        </li>
      ))}
    </ol>
  )
}
