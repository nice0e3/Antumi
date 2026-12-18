import { requireOptionalNativeModule, type NativeModule } from 'expo'
import { PermissionsAndroid, Platform } from 'react-native'
import type { ConversationAlert, WorkFailureNotice } from '@antumi/protocol'
import type { ConversationNoticeTarget, NotificationTarget, TaskReviewTarget } from './conversation-notifications'
import { t } from './i18n'

type ServiceEvent = { owner: number; type: 'started' | 'failed' | 'stopped' | 'network' }
export type NetworkSnapshot = { available: boolean; revision: number }
type Events = {
  timer: (event: { id: number }) => void
  connectionService: (event: ServiceEvent) => void
  conversationNoticeTapped: () => void
  network: (event: NetworkSnapshot) => void
}

declare class AntumiAndroidModule extends NativeModule<Events> {
  scheduleTimer(id: number, delay: number): void
  cancelTimer(id: number): void
  startConnection(owner: number, channel: string, title: string, body: string): Promise<boolean>
  stopConnection(owner: number): Promise<void>
  canNotify(channel: string): Promise<boolean>
  showNotice(computer: string, pairedAt: number, conversation: string, channel: string, title: string, body: string): Promise<void>
  showFailureNotice(computer: string, pairedAt: number, conversation: string, channel: string, body: string, id: string): Promise<void>
  showTaskReview(computer: string, pairedAt: number, task: string, channel: string, id: string): Promise<void>
  clearNotices(computer: string, conversation: string): Promise<void>
  takeNotice(): Promise<NotificationTarget | null>
  installUpdate(contentUri: string): Promise<void>
  canNotifyComputer(channel: string): Promise<boolean>
  showComputerNotice(pairing: string, channel: string, title: string, body: string, token: string, offline: boolean): Promise<string | null>
  recoverComputerNotice(pairing: string, channel: string, title: string, body: string, token: string, offlineToken: string): Promise<string | null>
  restoreComputerNotice(pairing: string): Promise<string | null>
  finishComputerOutage(pairing: string): Promise<string | null>
  discardComputerNotices(pairing: string): Promise<void>
  configureComputerPush(pairing: string, enabled: boolean, recovery: boolean, revision: number, title: string, lastOnlineAt: number): Promise<void>
  closeComputerPushThrough(pairing: string, round: number): Promise<void>
  cancelComputerNotice(pairing: string, token: string | null): Promise<void>
  networkAvailable(): Promise<NetworkSnapshot>
}

const native = Platform.OS === 'android' ? requireOptionalNativeModule<AntumiAndroidModule>('AntumiAndroid') : null
export const installApk = native?.installUpdate?.bind(native)
const timers = new Map<number, () => void>()
let nextTimer = 0
native?.addListener('timer', ({ id }) => {
  const callback = timers.get(id)
  timers.delete(id)
  callback?.()
})

// RN's JavaTimerManager pauses when the Activity leaves the foreground.
export function scheduleLink(callback: () => void, delay: number): () => void {
  if (!native) {
    const timeout = setTimeout(callback, delay)
    return () => clearTimeout(timeout)
  }
  const id = ++nextTimer
  timers.set(id, callback)
  native.scheduleTimer(id, delay)
  return () => { if (timers.delete(id)) native.cancelTimer(id) }
}

export const backgroundService = {
  available: native !== null,
  start: (owner: number) => native?.startConnection(owner, t('backgroundConnection'), t('appName'), t('backgroundServiceBody')) ?? Promise.resolve(false),
  stop: (owner: number) => { void native?.stopConnection(owner).catch(() => {}) },
  listen: (onEvent: (event: ServiceEvent) => void) => native?.addListener('connectionService', onEvent)
}

const noticeText = { waiting: 'noticeWaiting', crashed: 'noticeCrashed', finished: 'noticeFinished', finishedAsking: 'noticeFinishedAsking' } as const
export const androidNotices = {
  available: Boolean(native?.canNotify),
  async allowed(request = false): Promise<boolean> {
    if (!native?.canNotify) return false
    if (request && Number(Platform.Version) >= 33) {
      const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
      if (!await PermissionsAndroid.check(permission)) await PermissionsAndroid.request(permission)
    }
    return native.canNotify(t('conversationAlerts'))
  },
  show(target: ConversationNoticeTarget, alert: ConversationAlert, title: string): void {
    void native?.showNotice?.(target.computer, target.pairedAt, target.conversation, t('conversationAlerts'), title.slice(0, 200) || t('appName'), t(noticeText[alert])).catch(() => {})
  },
  showFailure(target: ConversationNoticeTarget, notice: WorkFailureNotice): void {
    const failure = t(notice.kind === 'member' ? 'noticeMemberFailed' : 'noticeTurnFailed')
    const reason = notice.reason === 'model-unavailable' ? t('noticeModelUnavailable') : notice.reason === 'credentials-invalid' ? t('noticeCredentialsInvalid') : ''
    const body = reason ? `${failure} · ${reason}` : failure
    void native?.showFailureNotice?.(target.computer, target.pairedAt, target.conversation, t('conversationAlerts'), body, notice.id).catch(() => {})
  },
  showTaskReview(target: TaskReviewTarget, id: string): void {
    void native?.showTaskReview?.(target.computer, target.pairedAt, target.task, t('conversationAlerts'), id).catch(() => {})
  },
  clear(computer = '', conversation = ''): void {
    void native?.clearNotices?.(computer, conversation).catch(() => {})
  },
  take: () => native?.takeNotice?.() ?? Promise.resolve(null),
  listen: (onTap: () => void) => native?.addListener('conversationNoticeTapped', onTap)
}

// The computer's own offline and recovery notices, in a channel apart from conversation alerts.
export const computerNotices = {
  available: Boolean(native?.canNotifyComputer),
  pushAvailable: Boolean(native?.configureComputerPush),
  async allowed(request = false): Promise<boolean> {
    if (!native?.canNotifyComputer) return false
    if (request && Number(Platform.Version) >= 33) {
      const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
      if (!await PermissionsAndroid.check(permission)) await PermissionsAndroid.request(permission)
    }
    return native.canNotifyComputer(t('offlineAlerts'))
  },
  show(pairing: string, title: string, body: string, token: string, offline: boolean): Promise<string | null> {
    return native?.showComputerNotice?.(pairing, t('offlineAlerts'), title, body, token, offline).catch(() => null) ?? Promise.resolve(null)
  },
  recover(pairing: string, title: string, body: string, token: string, offlineToken: string): Promise<string | null> {
    if (!native?.recoverComputerNotice) return this.show(pairing, title, body, token, false)
    return native.recoverComputerNotice(pairing, t('offlineAlerts'), title, body, token, offlineToken).catch(() => null)
  },
  restore(pairing: string): Promise<string | null> {
    return native?.restoreComputerNotice?.(pairing).catch(() => null) ?? Promise.resolve(null)
  },
  finish(pairing: string): Promise<string | null> {
    return native?.finishComputerOutage?.(pairing).then((token) => token ?? null).catch(() => null) ?? Promise.resolve(null)
  },
  discard(pairing: string): void {
    void native?.discardComputerNotices?.(pairing).catch(() => {})
  },
  configurePush(pairing: string, enabled: boolean, recovery: boolean, revision: number, title: string, lastOnlineAt: number): Promise<void> {
    return native?.configureComputerPush?.(pairing, enabled, recovery, revision, title, lastOnlineAt) ?? Promise.resolve()
  },
  closePushThrough(pairing: string, round: number): void {
    void native?.closeComputerPushThrough?.(pairing, round).catch(() => {})
  },
  clear(pairing: string, token: string | null = null): void {
    void native?.cancelComputerNotice?.(pairing, token).catch(() => {})
  }
}

// The system's own default-network callback, for a caller that must not mistake a just-lost network
// for a computer gone. On iOS there is none.
export const networkChanges = {
  available: Boolean(native?.networkAvailable),
  listen: (onChange: (snapshot: NetworkSnapshot) => void) => native?.addListener('network', onChange)
}

// null when the platform cannot say (iOS); the caller then assumes a network.
export function networkNow(): Promise<NetworkSnapshot | null> {
  return native?.networkAvailable?.().catch(() => null) ?? Promise.resolve(null)
}
