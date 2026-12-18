import { useState } from 'react'
import type { Conversation, DelegationWriter } from '@antumi/protocol'
import { askConfirm } from '../confirm-dialog'
import { perform, useCore } from '../core-store'
import { t } from '../i18n'
import { reasonText } from '../labels'
import { projectName } from '../project-names'
import { ClockIcon } from './icons'
import './chat-delegation.css'

function formatWaitingDir(dir: string, projects: readonly string[]): string {
  for (const project of projects) {
    if (dir === project) return projectName(project)
    const separator = dir.charAt(project.length)
    if (dir.startsWith(project) && (separator === '/' || separator === '\\')) {
      return `${projectName(project)}/${dir.slice(project.length + 1)}`
    }
  }
  return projectName(dir)
}

export function waitingWritersText(writers: readonly DelegationWriter[], projects: readonly string[]): { short: string; full: string } {
  if (!writers.length) return { short: '', full: '' }
  const short = writers.map((writer) => t('DelegationDelivery.writerEditing', {
    name: writer.name,
    dirs: writer.roots.map((dir) => formatWaitingDir(dir, projects)).join(' · ')
  })).join('；')
  const full = writers.map((writer) => t('DelegationDelivery.writerEditing', {
    name: writer.name,
    dirs: writer.roots.join(' · ')
  })).join('；')
  return { short, full }
}

export function DelegationDeliveryWaiting({ conversation }: { conversation: Conversation }) {
  const waiting = conversation.delegationWaiting
  const external = waiting?.writers.filter((writer) => !writer.own) ?? []
  if (!waiting || !external.length) return null
  const detail = waitingWritersText(external, conversation.projectPaths)
  return (
    <div className="chat-queue chat-queue-one chat-delegation-waiting" data-held role="status">
      <ClockIcon />
      <span className="chat-queue-label">{t('DelegationDelivery.waitingForDirectory')}</span>
      {detail.short && <span className="chat-queued-text" title={detail.full}>{detail.short}</span>}
    </div>
  )
}

export function DelegationDeliveryWaitingNote({ waiting, callId, projects }: {
  waiting: Conversation['delegationWaiting']
  callId: string
  projects: readonly string[]
}) {
  if (!waiting?.callIds.includes(callId)) return null
  const external = waiting.writers.filter((writer) => !writer.own)
  const own = waiting.writers.filter((writer) => writer.own)
  const shown = external.length ? external : own
  const detail = waitingWritersText(shown, projects)
  const heading = t(external.length || !own.length ? 'DelegationDelivery.waitingForDirectoryCard' : 'DelegationDelivery.waitingForOwnWriterCard')
  return <p className={external.length ? 'chat-delegation-hint chat-delegation-waiting-note' : 'chat-delegation-hint'} role="status" title={detail.full || undefined}>
    {detail.short ? `${heading} · ${detail.short}` : heading}
  </p>
}

export function DelegationDelivery({ id, callId }: { id: string; callId: string }) {
  const delivery = useCore((state) => state.conversations[id]?.delegationDelivery)
  const waiting = useCore((state) => state.conversations[id]?.delegationWaiting)
  const projects = useCore((state) => state.conversations[id]?.projectPaths)
  const [busy, setBusy] = useState(false)
  if (!delivery?.callIds.includes(callId)) {
    return <DelegationDeliveryWaitingNote waiting={waiting} callId={callId} projects={projects ?? []} />
  }

  const uncertain = delivery.state === 'uncertain'
  const label = t(uncertain ? 'DelegationDelivery.markHandled' : 'DelegationDelivery.retry')
  const resolve = async () => {
    setBusy(true)
    try {
      if (uncertain && !await askConfirm({ message: t('DelegationDelivery.markHandledConfirm'), confirm: label })) return
      await perform((rpc) => rpc.call('conversations.resolveDelegationDelivery', {
        id, batchId: delivery.batchId, action: uncertain ? 'markHandled' : 'retry'
      }))
    } finally {
      setBusy(false)
    }
  }
  const reason = delivery.reason ? reasonText(delivery.reason, '') : ''
  return <div className="chat-delegation-actions">
    <span className="chat-delegation-error" role="status">{uncertain
      ? t('DelegationDelivery.uncertain')
      : `${t('DelegationDelivery.paused')} · ${reason || t('DelegationDelivery.failed')}`}</span>
    <button className="link-button" type="button" disabled={busy} onClick={() => void resolve()}>{label}</button>
  </div>
}
