import { AppState, PermissionsAndroid, Platform } from 'react-native'
import { requireOptionalNativeModule } from 'expo'
import { create } from 'zustand'
import { quotaAlertText, quotaTarget, MobileWebPushSubscription, type QuotaAlert } from '@antumi/protocol'
import type { MobileConnection } from '@antumi/protocol/mobile'
import type { Computer } from './storage'

// The phone's own pushes (docs/MOBILE.md, 通知): UnifiedPush through a distributor app such as
// ntfy, one registration per paired computer, signed for with that computer's VAPID key. The
// native module (modules/antumi-push) receives, decrypts and shows them with the app closed; here
// the user turns them on, and each computer is given its endpoint when the phone connects.

type Native = {
  distributors(): string[]
  distributor(): string | null
  useDistributor(): Promise<boolean>
  register(instance: string, vapid: string): void
  unregister(instance: string): void
  stop(): void
  registration(instance: string): Record<string, unknown> | null
  failurePayloadVersion?(): number
  supportsTaskReview?(): boolean
  quotaAllowed?(): boolean
  quotaEnabled?(): boolean
  setQuotaEnabled?(enabled: boolean): void
  quotaPairing?(computer: string, pairedAt: number): void
  showQuota?(computer: string, pairedAt: number, key: string, id: string, title: string, zh: string, en: string): void
  setOnScreen(conversation: string | null): void
  notificationsAllowed(): boolean
  openAppSettings(): void
  addListener(event: 'changed', listener: (event: { instance: string }) => void): { remove(): void }
}

// Absent on iOS, and from a build made before the module.
const native = Platform.OS === 'android' ? requireOptionalNativeModule<Native>('AntumiPush') : null

// Pushes are on only once the connected computer has saved this phone's subscription.
export type PushState = { kind: 'off' } | { kind: 'pending' } | { kind: 'on'; computerKey: string } | { kind: 'failed'; reason: string } | { kind: 'unsupported' }

export const quotaNotices = {
  available: Boolean(native?.showQuota),
  async allowed(request = false): Promise<boolean> {
    if (request && Number(Platform.Version) >= 33) await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)
    return native?.quotaAllowed?.() === true
  },
  enabled: () => native?.quotaEnabled?.() === true,
  set: (value: boolean) => native?.setQuotaEnabled?.(value),
  show(computer: Computer, alert: QuotaAlert) {
    native?.showQuota?.(computer.key, computer.pairedAt, quotaTarget(alert), alert.id, alert.subject, quotaAlertText(alert, true).body, quotaAlertText(alert, false).body)
  }
}

// Picking a distributor is only the first step. Each computer must accept its subscription.
export const usePush = create<{ state: PushState }>()(() => ({ state: native?.distributor() ? { kind: 'pending' } : { kind: 'off' } }))

let pushRequest: { computerKey: string } | null = null

// Only a subscription this computer accepted can deliver. Until then, or once refused or gone, the
// phone tells of it itself: an alert twice beats none, as with an ntfy never opened.
export function pushOwnsAlert(link: MobileConnection, computerKey: string): boolean {
  const { state } = usePush.getState()
  return Boolean(native?.distributor()) && link.welcome.features.includes('mobile-push') && state.kind === 'on' && state.computerKey === computerKey
}

export function pushAvailable(): boolean {
  return native !== null
}

function registration(instance: string): MobileWebPushSubscription | { failed: string } | null {
  const raw = native?.registration(instance)
  if (!raw) return null
  if (typeof raw.failed === 'string') return { failed: raw.failed }
  return MobileWebPushSubscription.safeParse(raw).data ?? { failed: 'INVALID' }
}

// Asks for what pushes need, then takes the distributor. null once on, else why not.
export async function startPush(): Promise<'no-distributor' | 'denied' | 'cancelled' | null> {
  if (!native) return 'cancelled'
  if (Platform.OS === 'android' && Platform.Version >= 33) {
    const answer = await PermissionsAndroid.request('android.permission.POST_NOTIFICATIONS')
    if (answer !== PermissionsAndroid.RESULTS.GRANTED) return 'denied'
  }
  if (!native.distributors().length) return 'no-distributor'
  return (await native.useDistributor()) ? null : 'cancelled'
}

// Every registration ends; the connected computer is told now, others find their endpoint gone.
export async function stopPush(link: MobileConnection | null): Promise<void> {
  pushRequest = null
  usePush.setState({ state: { kind: 'off' } })
  native?.stop()
  if (link?.welcome.features.includes('mobile-push')) await link.call('mobile.setPush', { subscription: null }).catch(() => {})
}

// On each connection (register), and whenever the distributor answers: hand the computer the
// endpoint, or register with its key when there is none. Only a connection registers, so a
// distributor that keeps failing is not asked again in a loop.
export async function syncPush(link: MobileConnection, computer: Pick<Computer, 'key' | 'pairedAt'>, register: boolean, isCurrent: () => boolean): Promise<void> {
  if (!native || !isCurrent()) return
  const computerKey = computer.key
  native.quotaPairing?.(computerKey, computer.pairedAt)
  const request = { computerKey }
  pushRequest = request
  const distributor = native.distributor()
  if (!distributor) return usePush.setState({ state: { kind: 'off' } })
  if (!link.welcome.features.includes('mobile-push')) return usePush.setState({ state: { kind: 'unsupported' } })
  const active = () => isCurrent() && pushRequest === request && native.distributor() === distributor
  const current = registration(computerKey)
  if (current && !('failed' in current)) {
    usePush.setState({ state: { kind: 'pending' } })
    const sameEndpoint = () => {
      const latest = registration(computerKey)
      return latest && !('failed' in latest) && latest.endpoint === current.endpoint
        && latest.p256dh === current.p256dh && latest.auth === current.auth
    }
    try {
      const version = link.welcome.features.includes('mobile-push-failure-v2') ? native.failurePayloadVersion?.() : undefined
      const taskReviewPush = link.welcome.features.includes('mobile-push-task-review') && native.supportsTaskReview?.() === true
      const subscription = { ...current, ...(quotaNotices.enabled() && link.welcome.features.includes('quota-alerts') && { quotaPairedAt: computer.pairedAt }), ...(version === 2 && { failurePayloadVersion: version }), ...(taskReviewPush && { taskReviewPairedAt: computer.pairedAt }) }
      await link.call('mobile.setPush', { subscription })
      if (active() && sameEndpoint()) usePush.setState({ state: { kind: 'on', computerKey } })
    } catch {
      if (active() && sameEndpoint()) usePush.setState({ state: { kind: 'failed', reason: 'REGISTRATION_REJECTED' } })
    }
    return
  }
  if (current && (!register || current.failed === 'ACTION_REQUIRED')) return usePush.setState({ state: { kind: 'failed', reason: current.failed } })
  usePush.setState({ state: { kind: 'pending' } })
  if (!register) {
    // The distributor has unregistered this instance: the computer stops pushing to its endpoint.
    await link.call('mobile.setPush', { subscription: null })
    return
  }
  const { key } = await link.call('mobile.pushKey', {})
  if (active()) native.register(computerKey, key)
}

// A computer unpaired or that revoked this phone: its registration goes too.
export function forgetPush(computerKey: string): void {
  if (pushRequest?.computerKey === computerKey) pushRequest = null
  native?.unregister(computerKey)
  const state = usePush.getState().state
  if (state.kind === 'on' && state.computerKey === computerKey) {
    usePush.setState({ state: native?.distributor() ? { kind: 'pending' } : { kind: 'off' } })
  }
}

export function onPushChanged(listener: (computerKey: string) => void): () => void {
  const subscription = native?.addListener('changed', ({ instance }) => listener(instance))
  return () => subscription?.remove()
}

export function openAppSettings(): void {
  native?.openAppSettings()
}

// No push for the conversation the user is looking at, while the app is in front.
let onScreen: string | null = null
export function showingConversation(id: string | null): void {
  onScreen = id
  native?.setOnScreen(AppState.currentState === 'active' ? id : null)
}
export function conversationOnScreen(): string | null {
  return AppState.currentState === 'active' ? onScreen : null
}
if (native) AppState.addEventListener('change', (state) => native.setOnScreen(state === 'active' ? onScreen : null))
