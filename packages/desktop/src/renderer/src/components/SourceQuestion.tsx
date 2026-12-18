import type { ReactNode } from 'react'
import { SOURCE_RUN_AWAITING_REPLY, type AutoInvestigationRun, type SourceRunQuestion, type SourceUpdateTarget } from '@antumi/protocol'
import { selectConversation, selectTask, showSourceUpdates } from '../core-store'
import { t } from '../i18n'

// Where a reply nobody can be told the author of is sent on: the issue's comment updates.
function openUpdates(target: SourceUpdateTarget) {
  if (target.kind === 'task') selectTask(target.id)
  else selectConversation(target.id)
  showSourceUpdates(target)
}

// What a run asked on its issue while it waits for the answer: whom, and where the question is,
// first among the run's other links. updates: where a reply it cannot attribute is sent on from.
export function SourceQuestionNotice({ question, updates, children }: { question: SourceRunQuestion; updates?: SourceUpdateTarget; children?: ReactNode }) {
  const names = question.mentions.map((user) => user.name || user.id).join('、')
  const unattributed = question.unattributed && updates
  return <div className="source-question">
    {question.unattributed ? <p className="source-fix-reason" data-attention>{t('SourceQuestion.unattributed')}</p>
      : <p className="source-fix-reason">{names ? t('SourceQuestion.waiting', { names }) : t('SourceQuestion.waitingAnyone')}</p>}
    {(question.url || unattributed || children) && <div className="source-fix-actions">
      {unattributed && <button type="button" className="button" onClick={() => openUpdates(updates)}>{t('SourceQuestion.openUpdates')}</button>}
      {question.url && <a className="link-button" href={question.url} target="_blank" rel="noreferrer">{t('SourceQuestion.view')}</a>}
      {children}
    </div>}
  </div>
}

// The question an analysis waits on, if it waits on one; nothing for any other state.
export function AnalysisQuestion({ run }: { run: AutoInvestigationRun }) {
  if (run.status !== 'waiting-user' || run.reason !== SOURCE_RUN_AWAITING_REPLY) return null
  return run.question?.state === 'asked' ? <SourceQuestionNotice question={run.question} updates={run.conversationId ? { kind: 'conversation', id: run.conversationId } : undefined} /> : <div className="source-question"><p className="source-fix-reason">{t('SourceQuestion.asking')}</p></div>
}
