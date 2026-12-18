import { useId, useState } from 'react'
import { openQuestion, type CallerQuestion, type QuestionedWork } from '@antumi/protocol'

// What was handed out that may ask its caller: a delegation, or a task (feature task-calls), whose
// questions the same answer goes to.
type Questioned = Pick<QuestionedWork, 'state' | 'attempt' | 'questions'> & { id: string; parentId: string }
import { perform, useCore } from '../core-store'
import { t } from '../i18n'
import './agent-call-questions.css'

// Whether this client shows what members asked: only on a core that keeps the questions.
export function useCallQuestions(): boolean {
  return useCore((state) => state.rpc?.features.includes('agent-call-questions') ?? false)
}

function Answered({ question }: { question: CallerQuestion }) {
  return <li className="agent-call-question" data-answered="">
    <p className="agent-call-question-text">{question.text}</p>
    <p className="agent-call-question-answer"><span className="agent-call-question-by">{t(question.answeredBy === 'user' ? 'AgentCallQuestions.byUser' : 'AgentCallQuestions.byCaller')}</span>{question.answer}</p>
  </li>
}

// A member's questions to its caller and the answers. The one still open can be answered here by
// the user, in the caller's place; earlier ones show only on the record (all) or, on the card, the
// latest of them.
export function AgentCallQuestions({ call, name, all = false }: { call: Questioned; name: string; all?: boolean }) {
  const shown = useCallQuestions()
  const open = openQuestion(call)?.question ?? null
  const answered = (call.questions ?? []).filter((question) => question.answer !== null)
  const earlier = all ? answered : answered.slice(-1)
  if (!shown || (!open && !earlier.length)) return null
  return <section className="agent-call-questions" aria-label={t('AgentCallQuestions.label')}>
    {earlier.length > 0 && <ol className="agent-call-question-list">{earlier.map((question) => <Answered key={question.id} question={question} />)}</ol>}
    {open && <OpenQuestion call={call} name={name} question={open} />}
  </section>
}

function OpenQuestion({ call, name, question }: { call: Questioned; name: string; question: CallerQuestion }) {
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)
  const field = useId()
  const send = async (text: string) => {
    if (busy || !text.trim()) return
    setBusy(true)
    const done = await perform((rpc) => rpc.call('agentCalls.reply', { id: call.parentId, callId: call.id, questionId: question.id, answer: text.trim() }))
    setBusy(false)
    if (done) setAnswer('')
  }
  return <form className="agent-call-question" data-open="" onSubmit={(event) => { event.preventDefault(); void send(answer) }}>
    <p className="agent-call-question-heading">{t('AgentCallQuestions.asks', { name })}</p>
    <p className="agent-call-question-text">{question.text}</p>
    {question.options.length > 0 && <div className="agent-call-question-options">
      {question.options.map((option) => <button key={option} type="button" className="button ghost" disabled={busy} onClick={() => void send(option)}>{option}</button>)}
    </div>}
    <label className="visually-hidden" htmlFor={field}>{t('AgentCallQuestions.answer')}</label>
    <div className="agent-call-question-reply">
      <textarea id={field} className="input" rows={2} maxLength={4000} placeholder={t('AgentCallQuestions.placeholder')} value={answer} disabled={busy}
        onChange={(event) => setAnswer(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(answer) } }} />
      <button type="submit" className="button primary" disabled={busy || !answer.trim()}>{t('AgentCallQuestions.send')}</button>
    </div>
    <p className="agent-call-question-hint">{t('AgentCallQuestions.hint')}</p>
  </form>
}
