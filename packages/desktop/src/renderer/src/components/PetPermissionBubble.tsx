import { useEffect, useMemo, type JSX } from 'react'
import type { ChatItem, Conversation, Task } from '@antumi/protocol'
import type { ActionableTarget } from '../attention'
import { pathShortener } from '../chat-state'
import { useWatchedChat } from '../chat-watch'
import { dismissError, perform, useCore } from '../core-store'
import { t, useLocale } from '../i18n'
import { agentLabel } from '../labels'
import { usePreferences } from '../preferences'
import { projectName } from '../project-names'
import { popupKind, popupLabel, type PopupEntry, type PopupKind } from '../request-popup'
import { ChatSurfaceContext, type ChatSurface } from './chat-surface'
import { hasUnfinishedDependencies } from './task-plan-actions'
import { PendingRequests } from './ChatDock'
import { ChatRoots } from './ChatMarkdown'
import type { RequestItem } from './ChatRequestCards'
import { ChatPaths } from './ChatToolCard'
import { scheduleErrorToastDismiss } from './ErrorToast'
import { ProfileAvatar } from './AgentAvatar'
import { AgentIcon, ChevronRightIcon, CloseIcon, DocumentIcon, HelpIcon, LockIcon, PopInIcon } from './icons'
import './pet-companion.css'

type StateItem = Extract<ChatItem, { kind: 'state' }>
const KIND_ICON: Record<PopupKind, JSX.Element> = {
  question: <HelpIcon />,
  plan: <DocumentIcon />,
  permission: <LockIcon />
}

function buildSurface(entry: PopupEntry, conversation: Conversation | undefined, tasks: Record<string, Task>, onOpenTarget: (target: ActionableTarget) => void): ChatSurface {
  const open = () => onOpenTarget(entry.target)
  const { target } = entry
  const task = target.kind === 'task' ? tasks[target.id] : undefined
  return {
    inspector: target.kind === 'task' ? 'task' : 'conversation',
    showPlan: open,
    showChanges: open,
    showFileChange: open,
    inProject: () => false,
    showBrowser: open,
    changes: null,
    changesHint: '',
    prepareSend: async () => false,
    sendBlocker: null,
    planSaveReason: task && conversation?.planOnly && hasUnfinishedDependencies(task, tasks) ? 'dependencies' : undefined,
    savePlan: target.kind === 'task' && conversation?.planOnly
      ? async (item) => {
          await perform((rpc) => rpc.call('tasks.savePlan', { id: target.id, stageId: item.stageId, requestId: item.requestId }))
        }
      : null,
    planNote: () => null,
    handoff: null,
    fork: null
  }
}

export function PetPermissionBubble({
  queue,
  pickedId,
  onPick,
  onOpenTarget,
  onDismiss
}: {
  queue: readonly PopupEntry[]
  pickedId: string | null
  onPick(conversationId: string): void
  onOpenTarget(target: ActionableTarget): void
  onDismiss(entry: PopupEntry): void
}) {
  const locale = useLocale((s) => s.locale)
  const conversations = useCore((s) => s.conversations)
  const agentProfiles = useCore((s) => s.agentProfiles)
  const tasks = useCore((s) => s.tasks)
  const error = useCore((s) => s.error)
  const fontSize = usePreferences((s) => s.chatFontSize)

  const at = Math.max(0, queue.findIndex((each) => each.conversationId === pickedId))
  const entry = queue[at]
  const conversation = entry ? conversations[entry.conversationId] : undefined
  const items = useWatchedChat(entry?.conversationId ?? null)

  const pending = useMemo(
    () => items.filter((item): item is RequestItem => (item.kind === 'approval' || item.kind === 'question') && item.resolution === null),
    [items, locale]
  )
  const tools = useMemo(
    () => new Map(items.flatMap((item) => (item.kind === 'tool' ? [[item.id, item] as const] : []))),
    [items, locale]
  )
  const state = useMemo(
    () => items.findLast((item): item is StateItem => item.kind === 'state') ?? null,
    [items, locale]
  )
  const roots = useMemo(
    () => (conversation ? (conversation.projectPaths.length ? conversation.projectPaths : [conversation.workspacePath]) : []),
    [conversation, locale]
  )
  const shorten = useMemo(() => pathShortener(roots), [roots, locale])
  const surface = useMemo(
    () => (entry ? buildSurface(entry, conversation, tasks, onOpenTarget) : null),
    [entry, conversation, tasks, onOpenTarget, locale]
  )

  useEffect(() => (error ? scheduleErrorToastDismiss(dismissError).cancel : undefined), [error])

  if (!entry || !conversation || !surface) return null

  const ownerTask = conversation.taskId ? tasks[conversation.taskId] : undefined
  const projectPath = conversation.projectPaths[0] ?? ownerTask?.repos[0]?.path ?? null
  const agentName = (conversation.profile ? agentProfiles[conversation.profile.id]?.name ?? conversation.profile.name : null) ?? agentLabel(conversation.agent)
  const step = (by: number) => {
    const next = queue[(at + by + queue.length) % queue.length]
    if (next) onPick(next.conversationId)
  }

  return (
    <section
      key={entry.conversationId}
      className="chat-view pet-permission-card"
      data-pet-interactive
      data-font-size={fontSize}
      aria-label={t('Pet.permissionBubbleLabel')}
    >
      <header className="pet-permission-header">
        <span className="pet-permission-kind" role="img" aria-label={popupLabel(entry.request)} title={popupLabel(entry.request)}>
          {KIND_ICON[popupKind(entry.request)]}
        </span>
        <div className="pet-permission-meta">
          <div className="pet-permission-title-row">
            <span className="pet-permission-title" title={entry.title}>{entry.title}</span>
          </div>
          <div className="pet-permission-sub">
            <span className="pet-permission-agent">
              {conversation.profile ? <ProfileAvatar profile={conversation.profile} /> : <AgentIcon agent={conversation.agent} />}
              <span>{agentName}</span>
            </span>
            {projectPath && (
              <>
                <span aria-hidden="true">/</span>
                <span className="pet-permission-project" title={projectPath}>{projectName(projectPath)}</span>
              </>
            )}
          </div>
        </div>
        {queue.length > 1 && (
          <span className="request-popup-pager">
            <button type="button" className="request-popup-step" data-direction="previous" aria-label={t('ChatRequestCards.previous')} onClick={() => step(-1)}>
              <ChevronRightIcon />
            </button>
            <span className="request-popup-count">{at + 1} / {queue.length}</span>
            <button type="button" className="request-popup-step" aria-label={t('ChatRequestCards.next')} onClick={() => step(1)}>
              <ChevronRightIcon />
            </button>
          </span>
        )}
        <button
          type="button"
          className="request-popup-open"
          aria-label={t('Pet.permissionOpenInAntumi')}
          title={t('Pet.permissionOpenInAntumi')}
          onClick={() => onOpenTarget(entry.target)}
        >
          <PopInIcon />
        </button>
        <button
          type="button"
          className="request-popup-close"
          aria-label={t('Pet.permissionCollapse')}
          title={t('Pet.permissionCollapse')}
          onClick={() => onDismiss(entry)}
        >
          <CloseIcon />
        </button>
      </header>
      {error && <p className="request-popup-error" role="alert">{error}</p>}
      <div className="pet-permission-body">
        <ChatSurfaceContext.Provider value={surface}>
          <ChatPaths.Provider value={shorten}>
            <ChatRoots.Provider value={roots}>
              {pending.length > 0
                ? <PendingRequests conversation={conversation} pending={pending} tools={tools} modes={state?.permissionModes ?? []} escapeToSkip={false} autoFocus={false} />
                : <p className="request-popup-loading">{t('DashboardPanel.loading')}</p>}
            </ChatRoots.Provider>
          </ChatPaths.Provider>
        </ChatSurfaceContext.Provider>
      </div>
    </section>
  )
}
