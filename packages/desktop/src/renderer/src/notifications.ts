import type { AutoInvestigationRun } from '@antumi/protocol'
import { quotaAlertText } from '@antumi/protocol'
import { getLocale, t } from './i18n'
import { attentionCount, noticesBetween, unseenConversations, type Notice } from './attention'
import { openConversationTarget, openUsageCard, setSettingsOpen, selectTask, setInboxOpen, setInboxTab, setInspectorOpen, setRoutinesOpen, setTaskInspectorTab, useCore } from './core-store'
import { pluginNotice } from './plugin-notification'
import { prNoticesBetween } from './pr-notices'
import { canNotify, canShowDesktopPet, canShowIsland, canShowRequestPopup, notify, onNotificationClick, onWatchedNotificationClick, setBackendLocation, setBadge, setRequestPopupMode, takePendingOpen, tellRequestPopupAttention, wantRequestPopup } from './desktop-bridge'
import { useBackendLocation } from './backend-location-state'
import { confirmSwitch } from './components/BackendLocationSettings'
import { inboxNoticesBetween } from './inbox-news'
import { currentInstalledAgents } from './installed-agents'
import { usePreferences, type Preferences } from './preferences'
import { quotaNoticesBetween } from './quota-notices'
import { newlyWaiting } from './request-popup'
import { routineNoticesBetween } from './routines'
import { scheduleNoticesBetween } from './schedules'
import { activeInboxes } from './source-inboxes'
import { REWORK_TOLD_MAX, untoldReworkNotices, type ReworkTold } from './source-automation'
import { expiredQuestion, noticeTarget, runNotice, runStopNotice } from './source-run-stop'

// Tells the user what happened while they were away: a system notification when the window is
// not in front, and the count of what waits on them on the dock icon; an agent held up on them,
// on the card at the top of the screen (request-popup.ts) when that is on. Reads the store from
// outside React, so a change is told of once however many views show it.
export function startNotifications(): void {
  startRequestPopup()
  // Where a notification click leads. A notification from a backend this window was not on hands
  // its target over when the window gets there, so the same opening serves both.
  const openTarget = (target: Notice['target']): void => {
    if (target.kind === 'none') return
    // A task from a backend the window was not on may have gone by the time it gets there.
    if (target.kind === 'task' && !useCore.getState().tasks[target.id]) return
    if (target.kind === 'task') selectTask(target.id)
    else if (target.kind === 'pullRequest') { selectTask(target.taskId); setInspectorOpen(true); setTaskInspectorTab('pullRequest') }
    else if (target.kind === 'conversation') openConversationTarget(target.id)
    else if (target.kind === 'providers') setSettingsOpen(true, 'model-providers')
    else if (target.kind === 'usage') openUsageCard(target.agent)
    else if (target.kind === 'inbox') {
      setInboxOpen(true)
      setInboxTab(target.key)
    } else setRoutinesOpen(true, 'routines')
  }
  // The switch already restarted the app; the target is waiting in main once core answers.
  let pendingTaken = false
  useCore.subscribe((next) => {
    if (pendingTaken || next.connection !== 'connected') return
    pendingTaken = true
    void takePendingOpen().then((target) => { if (target) openTarget(target) })
  })
  if (!canNotify()) return
  const toldTurns = new Set<string>()
  const toldFailures = new Set<string>()
  const toldStops = new Set<string>()
  let prev = useCore.getState()
  let badge = -1
  useCore.subscribe((next) => {
    if (next.conversations !== prev.conversations || next.tasks !== prev.tasks || next.unseen !== prev.unseen || next.routines !== prev.routines || next.squadRuns !== prev.squadRuns) {
      const count = attentionCount(next)
      if (count !== badge) {
        badge = count
        setBadge(count)
      }
    }
    const away = usePreferences.getState().notifications && !document.hasFocus()
    if (away && next.quotaAlert && next.quotaAlert !== prev.quotaAlert && usePreferences.getState().quotaAdvice) {
      const alert = next.quotaAlert
      notify({ ...quotaAlertText(alert, getLocale() !== 'en'), target: alert.target.kind === 'agent' ? { kind: 'usage', agent: alert.target.agent } : { kind: 'providers' } })
    }
    // Only what the user allowed notifications for, and told of once however many windows are open.
    if (next.pluginNotification && next.pluginNotification !== prev.pluginNotification && usePreferences.getState().notifications) notify(pluginNotice(next.pluginNotification, next.plugins))
    const failure = next.workFailure
    if (failure && failure !== prev.workFailure && !toldFailures.has(failure.id)) {
      toldFailures.add(failure.id)
      if (toldFailures.size > 500) toldFailures.delete(toldFailures.values().next().value!)
      if (away) {
        const label = t(failure.kind === 'member' ? 'attention.teamMemberFailed' : 'attention.turnFailed')
        const reason = failure.reason === 'model-unavailable' ? t('attention.modelUnavailable')
          : failure.reason === 'credentials-invalid' ? t('attention.credentialsInvalid') : ''
        notify({ title: 'Antumi', body: reason ? `${label} · ${reason}` : label,
          target: { kind: 'conversation', id: failure.conversationId } })
      }
    }
    // Core tells of a stopped run again with each change to it while it waits: once is enough.
    const changed = next.sourceRunStopped && next.sourceRunStopped !== prev.sourceRunStopped ? next.sourceRunStopped : null
    const stopped = changed && (runStopNotice(changed) || expiredQuestion(changed)) ? runNotice(changed) : null
    if (stopped && !toldStops.has(stopped.key)) {
      toldStops.add(stopped.key)
      if (toldStops.size > 500) toldStops.delete(toldStops.values().next().value!)
      if (away) notify(stopped.notice)
    } else if (changed && !stopped) tellRework([changed])
    // Back in touch with core: what it did on its own meanwhile, or while the app was closed.
    if (next.connection === 'connected' && prev.connection !== 'connected' && next.rpc?.features.includes('source-rework')) void catchUpRework(next)
    if ((next.conversations !== prev.conversations || next.tasks !== prev.tasks || next.squadRuns !== prev.squadRuns) && away) {
      for (const notice of noticesBetween(prev, next, !popupOn(), !islandUp())) {
        if (notice.turnKey) {
          if (toldTurns.has(notice.turnKey)) continue
          toldTurns.add(notice.turnKey)
          if (toldTurns.size > 500) toldTurns.delete(toldTurns.values().next().value!)
        }
        notify(notice)
      }
    }
    if (next.schedules !== prev.schedules && away) {
      scheduleNoticesBetween(prev.schedules, next.schedules).forEach(notify)
    }
    if (next.routines !== prev.routines && away) {
      routineNoticesBetween(prev.routines, next.routines).forEach(notify)
    }
    if (next.inboxes !== prev.inboxes && away) {
      inboxNoticesBetween(prev.inboxes, activeInboxes(next.sources, next.inboxes)).forEach(notify)
    }
    if (next.pullRequests !== prev.pullRequests && away) {
      prNoticesBetween(prev.pullRequests, next.pullRequests, next.tasks).forEach(notify)
    }
    // Advice seen while the window is in front counts as told: the usage bar shows it there.
    if (next.usage !== prev.usage && usePreferences.getState().quotaAdvice) {
      const notices = quotaNoticesBetween(next.rpc?.features.includes('quota-alerts') ? null : prev.usage, next.usage, Date.now(), sentAdvice, currentInstalledAgents())
      saveSentAdvice()
      if (away) notices.forEach(notify)
    }
    prev = next
  })
  onNotificationClick(openTarget)
  // A notification from the backend left behind: bring the window there only once the user agrees,
  // as a switch from the picker does. The target rides the restart that follows.
  onWatchedNotificationClick(({ location, target }) => {
    void (async () => {
      if (!await confirmSwitch(location, useBackendLocation.getState().state ?? undefined)) return
      await setBackendLocation(location, target)
    })()
  })
}

// The quota advice already told of, kept across restarts so a relaunch does not tell it again.
// Only a convenience: without storage it is told again once per launch.
const SENT_ADVICE_KEY = 'antumi.quotaAdviceSent'
const SENT_ADVICE_MAX = 200
const sentAdvice = loadSentAdvice()

function loadSentAdvice(): Set<string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(SENT_ADVICE_KEY) ?? '[]')
    return new Set(Array.isArray(saved) ? saved.filter((key) => typeof key === 'string') : [])
  } catch {
    return new Set()
  }
}

function saveSentAdvice(): void {
  try {
    localStorage.setItem(SENT_ADVICE_KEY, JSON.stringify([...sentAdvice].slice(-SENT_ADVICE_MAX)))
  } catch {
    // Storage is blocked or full; the set in memory still holds for this launch.
  }
}

// What core did on its own after a handover (accepting, reworking, handing back, giving up), told
// once each whether or not the window is in front: nothing else on screen calls it out. Kept
// across launches, so what came while the app was closed is told once it is back.
const REWORK_TOLD_KEY = 'antumi.reworkNoticesTold'
const reworkTold = loadReworkTold()

function loadReworkTold(): ReworkTold {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(REWORK_TOLD_KEY) ?? 'null')
    if (saved && typeof saved === 'object' && 'since' in saved && typeof saved.since === 'number' && 'keys' in saved && Array.isArray(saved.keys)) {
      return { since: saved.since, keys: saved.keys.filter((key): key is string => typeof key === 'string') }
    }
  } catch {
    // Unreadable: start from now, as on a first launch.
  }
  const fresh = { since: Date.now(), keys: [] }
  saveReworkTold(fresh)
  return fresh
}

function saveReworkTold(told: ReworkTold): void {
  try {
    localStorage.setItem(REWORK_TOLD_KEY, JSON.stringify(told))
  } catch {
    // Storage is blocked or full; what is in memory still holds for this launch.
  }
}

function tellRework(runs: readonly AutoInvestigationRun[]): void {
  if (!usePreferences.getState().notifications) return
  const untold = untoldReworkNotices(runs, reworkTold)
  if (untold.length === 0) return
  for (const notice of untold) {
    const run = runs.find((each) => notice.key.startsWith(`${each.id}:`))
    if (run) notify({ title: notice.title, body: notice.body, target: noticeTarget(run) })
  }
  reworkTold.keys = [...reworkTold.keys, ...untold.map((notice) => notice.key)].slice(-REWORK_TOLD_MAX)
  saveReworkTold(reworkTold)
}

// The latest runs of every source with automation on, read again after a reconnect; a source that
// cannot be read is left for the next time.
async function catchUpRework(state: ReturnType<typeof useCore.getState>): Promise<void> {
  const rpc = state.rpc
  if (!rpc) return
  const instances = (state.sources ?? []).flatMap((source) => source.instances.filter((entry) => entry.autoInvestigation?.config.enabled).map((entry) => ({ provider: source.provider, instance: entry.instance })))
  const pages = await Promise.all(instances.map((ref) => rpc.call('sources.autoInvestigations', { ...ref, limit: 100 }).catch(() => null)))
  tellRework(pages.flatMap((page) => page?.items ?? []))
}

const popupOn = () => canShowRequestPopup() && usePreferences.getState().island !== 'off'
// The island is up at the notch, showing what waits and what replied: those need no notification.
const islandUp = () => canShowIsland() && usePreferences.getState().island === 'always'

export function desktopPetHandlesPermissions(): boolean {
  const p = usePreferences.getState()
  return canShowDesktopPet() && p.petMode === 'desktop' && p.petShowPermissionBubble && !p.petDnd && p.island === 'requests'
}

// The card comes up for a request that arrives while the user is elsewhere, and goes when the
// setting is turned off; main puts it away when the window is back in front. Kept always, main
// holds the island up by itself and the card only expands it; the island hears from here which
// replies the user has not looked at, since only this window knows what it showed them.
function startRequestPopup(): void {
  if (!canShowRequestPopup()) return
  const tell = (island: Preferences['island']) => setRequestPopupMode(island === 'always' ? 'always' : 'requests')
  tell(usePreferences.getState().island)
  let told = ''
  const tellUnseen = (s: Parameters<typeof unseenConversations>[0]) => {
    const unseen = unseenConversations(s)
    const key = unseen.join('\n')
    if (key === told) return
    told = key
    tellRequestPopupAttention(unseen)
  }
  tellUnseen(useCore.getState())
  useCore.subscribe((next, prev) => {
    if (next.conversations !== prev.conversations && popupOn() && !document.hasFocus() && newlyWaiting(prev.conversations, next.conversations)) {
      if (!desktopPetHandlesPermissions()) wantRequestPopup(true)
    }
    if (next.conversations !== prev.conversations || next.unseen !== prev.unseen || next.tasks !== prev.tasks || next.squadRuns !== prev.squadRuns) tellUnseen(next)
  })
  usePreferences.subscribe((next, prev) => {
    if (next.island === prev.island) return
    tell(next.island)
    if (next.island === 'off') wantRequestPopup(false)
  })
}
