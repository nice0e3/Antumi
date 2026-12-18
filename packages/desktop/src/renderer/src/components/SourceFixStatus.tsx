import { useEffect, useState, type ReactNode } from 'react'
import { SOURCE_RUN_AWAITING_REPLY, SOURCE_RUN_STOPPED, type AutoInvestigationRun, type SourceFixInfo } from '@antumi/protocol'
import { selectTask, useCore } from '../core-store'
import { t } from '../i18n'
import { SourceRunStopNotice } from './SourceRunStop'
import { AnalysisQuestion, SourceQuestionNotice } from './SourceQuestion'
import { autoInvestigationReason, autoInvestigationStatus } from './AutoInvestigationSettings'
import { automationGroup, fixStateText, fixTone, reworkFacts, settledText, type AutomationTone } from '../source-automation'

// Where an automatic run stands, read in one order wherever it shows: the state, what went on
// after the handover beside it, why on the lines below, and the ways on last.
export function AutomationStatus({ tone, state, facts = [], children }: { tone: AutomationTone; state: string; facts?: readonly string[]; children?: ReactNode }) {
  return <div className="source-fix-status" data-tone={tone} role="status">
    <div className="source-fix-head">
      <span className="source-fix-state">{state}</span>
      {facts.map((fact) => <span key={fact} className="source-fix-fact">{fact}</span>)}
    </div>
    {children}
  </div>
}

// runId: the run the task belongs to, so a stop for the issue's change can be gone on from here.
export function SourceFixStatus({ info, showTaskLink = true, runId, onContinued }: { info: SourceFixInfo; showTaskLink?: boolean; runId?: string; onContinued?: (run: AutoInvestigationRun) => void }) {
  const stop = runId && info.state === 'waiting-user' ? info.stop : undefined
  // Waiting on a reply to what it asked on the issue: told as such, not as needing the user.
  const asked = info.state === 'waiting-user' && !stop && info.question?.state === 'asked' ? info.question : undefined
  // No longer followed in review: why, in place of the message that said so.
  const settled = info.state === 'ready' && info.settled ? info.settled : undefined
  const tone = fixTone(info)
  const taskLink = showTaskLink && info.taskId
  const links = (taskLink || info.urls.length > 0) && <>
    {taskLink && <button type="button" className="link-button" onClick={() => selectTask(info.taskId)}>{t('SourceFix.openTask')}</button>}
    {info.urls.map((url) => <a key={url} className="link-button" href={url} target="_blank" rel="noreferrer">{url}</a>)}
  </>
  return <AutomationStatus tone={tone} state={fixStateText(info)} facts={reworkFacts(info)}>
    {stop && runId ? <SourceRunStopNotice runId={runId} stop={stop} message={info.message} onContinued={onContinued}>{links}</SourceRunStopNotice>
      : asked ? <SourceQuestionNotice question={asked} updates={info.taskId ? { kind: 'task', id: info.taskId } : undefined}>{links}</SourceQuestionNotice>
      : <>
        {settled ? <p className="source-fix-reason" data-attention={settled.attention || undefined}>{settledText(settled, info.message)}</p>
          : info.message && <p className="source-fix-reason" data-attention={tone === 'attention' || undefined} title={info.message}>{info.message}</p>}
        {links && <div className="source-fix-actions">{links}</div>}
      </>}
  </AutomationStatus>
}

// An analysis stopped for the issue's change, with the way on; nothing for any other state.
export function AnalysisStop({ run, onContinued }: { run: AutoInvestigationRun; onContinued?: (run: AutoInvestigationRun) => void }) {
  if (run.status !== 'waiting-user' || run.reason !== SOURCE_RUN_STOPPED || !run.stop) return null
  return <SourceRunStopNotice runId={run.id} stop={run.stop} message={run.message} onContinued={onContinued} />
}

// An analysis where it stands, with why when it waits on someone and the way on when it stopped.
export function AnalysisStatus({ run, onContinued }: { run: AutoInvestigationRun; onContinued?: (run: AutoInvestigationRun) => void }) {
  const tone = automationGroup(run) ?? 'idle'
  const waiting = run.status === 'waiting-user' && (run.reason === SOURCE_RUN_STOPPED || run.reason === SOURCE_RUN_AWAITING_REPLY)
  const reason = !waiting && tone === 'attention' ? autoInvestigationReason(run.reason, run.message, run) : null
  // A reply nobody can be told the author of is on the user, so the state says so, not 「等回复」.
  const state = tone === 'attention' && run.reason === SOURCE_RUN_AWAITING_REPLY ? t('AutoInvestigation.waiting-user') : autoInvestigationStatus(run.status, run.reason)
  return <AutomationStatus tone={tone} state={state}>
    <AnalysisStop run={run} onContinued={onContinued} />
    <AnalysisQuestion run={run} />
    {reason && <p className="source-fix-reason" data-attention title={reason}>{reason}</p>}
  </AutomationStatus>
}

// The automatic run of a conversation or of the task it became: where its task is, and a stop for
// the issue's change in either stage. A core without source-run-reconcile tells of the task alone.
export function ConversationSourceFix({ id, showTaskLink }: { id: string; showTaskLink?: boolean }) {
  const rpc = useCore((state) => state.rpc)
  const [info, setInfo] = useState<SourceFixInfo | null>(null)
  const [run, setRun] = useState<AutoInvestigationRun | null>(null)
  useEffect(() => {
    setInfo(null); setRun(null)
    if (!rpc?.features.includes('source-auto-fix')) return
    let live = true
    const whole = rpc.features.includes('source-run-reconcile')
    if (whole) void rpc.call('sources.autoInvestigation', { id }).then((value) => { if (live) { setRun(value); setInfo(value?.fix ?? null) } }, () => {})
    else void rpc.call('sources.fix', { id }).then((value) => { if (live) setInfo(value) }, () => {})
    const unsubscribe = rpc.on('sources.autoInvestigationChanged', ({ run }) => {
      if (run?.id !== id) return
      if (whole) setRun(run)
      if (run.fix) setInfo(run.fix)
    })
    return () => { live = false; unsubscribe() }
  }, [rpc, id])
  const continued = (next: AutoInvestigationRun) => { setRun(next); if (next.fix) setInfo(next.fix) }
  const waiting = run?.status === 'waiting-user' && (run.reason === SOURCE_RUN_STOPPED || run.reason === SOURCE_RUN_AWAITING_REPLY)
  return <>
    {run && waiting && <AnalysisStatus run={run} onContinued={continued} />}
    {info && <SourceFixStatus info={info} showTaskLink={showTaskLink} runId={run ? id : undefined} onContinued={continued} />}
  </>
}
