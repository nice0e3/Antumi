import { connectRpc, conversationAlert, coreUrl, type Conversation, type RpcConnection, type Task } from '@antumi/protocol'
import type { BackendLocation } from '../../shared/backend-location'
import { serverName } from './backend-location-labels'
import { readBackendLocation, useBackendLocation } from './backend-location-state'
import { canNotify, notify, watchedBackendEndpoint } from './desktop-bridge'
import { t } from './i18n'
import { usePreferences } from './preferences'
import type { ActionableTarget } from './attention'

// The backend the app was on before it switched. Main keeps its tunnel and hands this window the
// endpoint; the window reads it by the rules of notifications.ts, so a turn that starts waiting
// is told of the same way whichever backend it is on.

export type WatchedNotice = { title: string; body: string; target: ActionableTarget }

// Why the watched backend's turn is worth a system notification, and what it is about. Null when
// the change is not news: a first sighting, a conversation still as it was, or a routine's chat
// (its runs are told of by the app, not here).
export function watchedNotice(
  before: Conversation | undefined,
  conversation: Conversation,
  tasks: Readonly<Record<string, Task>>,
  where: string
): WatchedNotice | null {
  const alert = conversationAlert(before, conversation, (taskId) => Boolean(tasks[taskId]?.squadId))
  if (!alert) return null
  const task = conversation.taskId ? tasks[conversation.taskId] : undefined
  const name = task?.title || conversation.title || t('WatchedNotifications.untitled')
  const target: ActionableTarget = task ? { kind: 'task', id: task.id } : { kind: 'conversation', id: conversation.id }
  const body = alert === 'waiting'
    ? t('WatchedNotifications.needsAttention', { name })
    : alert === 'finishedAsking'
      ? t('WatchedNotifications.finishedAsking', { name })
      : alert === 'finished'
        ? t('WatchedNotifications.finished', { name })
        : t('WatchedNotifications.exited', { name, code: conversation.lastExit?.code ?? t('WatchedNotifications.unknownCode') })
  return { title: `Antumi · ${where}`, body, target }
}

// A team task the leader put in review is done as far as the agents go, and waits on the user.
export function watchedTaskNotice(before: Task | undefined, task: Task, where: string): WatchedNotice | null {
  if (!before || before.status === task.status || task.status !== 'review' || !task.squadId) return null
  return { title: `Antumi · ${where}`, body: t('WatchedNotifications.deliveredForReview', { name: task.title }), target: { kind: 'task', id: task.id } }
}

// A watcher that cannot reach the old backend starts by trying again this often, then waits
// longer each time, up to the cap: a server that is off for the night costs no probe every ten
// seconds. Main answers only once it knows what this start left behind, so there is no race to
// retry quickly for.
const RETRY_MS = 10_000
const RETRY_MAX_MS = 5 * 60_000
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export function retryDelay(previous: number): number {
  return Math.min(previous * 2, RETRY_MAX_MS)
}

function where(location: BackendLocation): string {
  if (location.kind === 'ssh') {
    const state = useBackendLocation.getState().state
    return state ? serverName(state, location.host) ?? location.host : location.host
  }
  return location.kind === 'local' ? t('BackendLocation.local') : t('BackendLocation.wsl', { distro: location.distro })
}

function show(location: BackendLocation, notice: WatchedNotice): void {
  if (!usePreferences.getState().notifications) return
  notify({ ...notice, body: `${notice.body}\n${t('WatchedNotifications.clickToSwitch')}`, watched: location })
}

// Only the main window starts this: the request popup and the pet read core too, but must not
// tell of the same backend twice.
export function startWatchedNotifications(): void {
  if (!canNotify()) return
  let stopped = false
  let rpc: RpcConnection | null = null
  const stop = (): void => {
    stopped = true
    rpc?.close()
    rpc = null
  }
  window.addEventListener('beforeunload', stop, { once: true })
  const toldFailures = new Set<string>()

  const watch = async (location: BackendLocation, connection: RpcConnection): Promise<void> => {
    let conversations = new Map<string, Conversation>()
    let tasks: Record<string, Task> = {}
    // A baseline first: what waits when the window leaves is not news, and the first reading is
    // the whole list arriving. Changes between this and the subscriptions below are a moment apart.
    try {
      const [listed, taskList] = await Promise.all([
        connection.call('conversations.list', { includeTasks: true }),
        connection.call('tasks.list', {})
      ])
      conversations = new Map(listed.map((conversation) => [conversation.id, conversation]))
      tasks = Object.fromEntries(taskList.map((task) => [task.id, task]))
    } catch {
      return
    }
    if (stopped) return
    connection.on('conversations.changed', ({ conversation }) => {
      const before = conversations.get(conversation.id)
      conversations.set(conversation.id, conversation)
      const notice = watchedNotice(before, conversation, tasks, where(location))
      if (notice) show(location, notice)
    })
    connection.on('conversations.deleted', ({ id }) => {
      conversations.delete(id)
    })
    connection.on('tasks.changed', ({ task }) => {
      const before = tasks[task.id]
      tasks[task.id] = task
      const notice = watchedTaskNotice(before, task, where(location))
      if (notice) show(location, notice)
    })
    connection.on('tasks.deleted', ({ id }) => {
      delete tasks[id]
    })
    // A team member's work failing is told of here too: the member may be on a server this window
    // is not showing, and the request it leaves behind is on that member's chat.
    connection.on('conversations.workFailed', (failure) => {
      if (toldFailures.has(failure.id)) return
      toldFailures.add(failure.id)
      if (toldFailures.size > 500) {
        const oldest = toldFailures.values().next().value
        if (oldest) toldFailures.delete(oldest)
      }
      const conversation = conversations.get(failure.conversationId)
      if (!conversation) return
      const task = conversation.taskId ? tasks[conversation.taskId] : undefined
      const name = task?.title || conversation.title || t('WatchedNotifications.untitled')
      const what = t(failure.kind === 'member' ? 'WatchedNotifications.memberFailed' : 'WatchedNotifications.agentFailed')
      const why = failure.reason === 'model-unavailable' ? t('WatchedNotifications.modelUnavailable')
        : failure.reason === 'credentials-invalid' ? t('WatchedNotifications.credentialsInvalid') : ''
      show(location, {
        title: `Antumi · ${where(location)}`,
        body: t('WatchedNotifications.failure', { name, what, why }),
        target: task ? { kind: 'task', id: task.id } : { kind: 'conversation', id: conversation.id }
      })
    })
    await connection.closed
  }

  const run = async (): Promise<void> => {
    // The names of saved servers, for the title: read once before the first connection.
    if (!useBackendLocation.getState().state) await readBackendLocation().catch(() => {})
    let wait = RETRY_MS
    while (!stopped) {
      const watched = await watchedBackendEndpoint().catch(() => null)
      // Nothing was left behind this run: the usual start, which then costs nothing more.
      if (watched === 'none') return
      if (!watched || stopped) {
        await sleep(wait)
        wait = retryDelay(wait)
        continue
      }
      let opened: RpcConnection
      try {
        opened = await connectRpc(coreUrl(watched.endpoint))
      } catch {
        await sleep(wait)
        wait = retryDelay(wait)
        continue
      }
      if (stopped) {
        opened.close()
        return
      }
      wait = RETRY_MS
      rpc = opened
      try {
        await watch(watched.location, opened)
      } finally {
        opened.close()
        if (rpc === opened) rpc = null
      }
      if (!stopped) {
        await sleep(wait)
        wait = retryDelay(wait)
      }
    }
  }

  void run()
}
