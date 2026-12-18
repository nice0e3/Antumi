import { useEffect, useState } from 'react'
import type { SourceFixInfo, Task } from '@antumi/protocol'
import { useCore } from '../core-store'
import { t } from '../i18n'
import { taskAlertKind } from '../source-automation'

export function hasTaskAlerts(task: Task): boolean {
  return taskAlertKind(task) !== null
}

// The automatic run's task as it stands, for a task waiting on its agent; nothing for any other.
function useTaskFix(task: Task): SourceFixInfo | null {
  const rpc = useCore((state) => state.rpc)
  const id = hasTaskAlerts(task) ? task.sourceInvestigationConversationId : null
  const [info, setInfo] = useState<SourceFixInfo | null>(null)
  useEffect(() => {
    setInfo(null)
    if (!rpc || !id || !rpc.features.includes('source-auto-fix')) return
    let live = true
    const own = (fix: SourceFixInfo | undefined) => fix?.taskId === task.id ? fix : null
    void rpc.call('sources.autoInvestigation', { id }).then((run) => { if (live) setInfo(own(run?.fix)) }, () => {})
    const unsubscribe = rpc.on('sources.autoInvestigationChanged', ({ run }) => { if (run?.id === id) setInfo(own(run.fix)) })
    return () => { live = false; unsubscribe() }
  }, [rpc, id, task.id])
  return info
}

export function TaskAlertTag({ task, fix }: { task: Pick<Task, 'status' | 'awaitingInput'>; fix?: SourceFixInfo | null }) {
  const kind = taskAlertKind(task, fix)
  if (!kind) return null
  const [label, title] = kind === 'attention' ? [t('TaskAlerts.needsYourAttention'), t('TaskAlerts.automationStoppedAwaitsYou')]
    : kind === 'unattributed' ? [t('TaskAlerts.needsYourAttention'), t('TaskAlerts.unattributedReplyAwaitsYou')]
    : kind === 'awaiting-reply' ? [t('TaskAlerts.awaitingIssueReply'), t('TaskAlerts.askedOnIssueAwaitsReply')]
    : [t('TaskAlerts.waitingForYourReply'), t('TaskAlerts.agentFinishedThisTurnAndAwaitsYourReply')]
  return <span className="task-tag task-tag-awaiting" data-alert={kind} title={title}>{label}</span>
}

// What needs the user's eye beyond the status: an agent waiting on them.
export function TaskAlerts({ task }: { task: Task }) {
  return <TaskAlertTag task={task} fix={useTaskFix(task)} />
}
