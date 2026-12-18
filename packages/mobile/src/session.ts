import { AppState, Platform } from 'react-native'
import * as Application from 'expo-application'
import * as Device from 'expo-device'
import { randomUUID } from 'expo-crypto'
import { create } from 'zustand'
import {
  AGENT_READS,
  ATTACHMENT_CHUNK_BYTES,
  AgentKind,
  ChatItem,
  Conversation,
  MAX_ATTACHMENT_BYTES,
  MAX_CHAT_FILES,
  MAX_CHAT_IMAGES,
  RPC_ERROR,
  RpcError,
  usageAccount, USAGE_WINDOW_KINDS,
  appendChatText,
  conversationAlert,
  conversationAsking,
  conversationWaiting,
  base64Url,
  chatReferencesIn,
  decodePairingCode,
  mergeChatItems,
  normalizeProjectColors,
  prependChatItems,
  replaceChatStage,
  shiftChatReferences,
  type AgentCall,
  type AgentProfile,
  type AgentWork,
  type AttachmentInfo,
  type ChatCatalog,
  type ChatDecision,
  type ChatOption,
  type AgentUsage,
  type ChatPermissionMode,
  type ChatReference,
  type MobileAccess,
  type MobileHello,
  type ProjectColor,
  type RoutineSummary,
  type RpcMethod,
  type RpcParams,
  type RpcResult,
  type Task,
  type TaskCall,
  type TodoGroup,
  type ModelProvider,
  AGENT_KINDS, agentReadiness, isLocked
} from '@antumi/protocol'
import { connectMobile, MobileConnectError, type MobileConnection, type MobileWelcome, type NoiseKeyPair } from '@antumi/protocol/mobile'
import { clock, t } from './i18n'
import { requestModelCatalog } from './model-catalog'
import { androidNotices, backgroundService, computerNotices, networkChanges, networkNow, scheduleLink, type NetworkSnapshot } from './android-connection'
import { LiveListUpdates, routeNotification, samePairing, type ConversationNoticeTarget, type NotificationTarget } from './conversation-notifications'
import { OfflineAlerts } from './offline-alerts'
import { offlinePreference } from './offline-preferences'
import { push, reset, useNavigation, type Route } from './navigation'
import { reconcileDeliveries, type ChatDelivery } from './chat-deliveries'
import { requestFailure as failure } from './request-failure'
import { quotaProviders } from './quota-text'
import { quotaNotices, conversationOnScreen, forgetPush, onPushChanged, pushOwnsAlert, stopPush, syncPush } from './push'
import { appearanceOf, paletteOf, type AppearanceChoice, type PaletteName } from './appearance-choice'
import { applyLook } from './theme'
import { computerLabel, dropCache, dropDrafts, loadComputers, loadSettings, phoneKey, readCache, readDrafts, saveComputers, saveSettings, writeCache, writeDrafts, type Computer, type ProjectFilterTab, type Settings } from './storage'
import { draftHasContent, EMPTY_DRAFT, mergeRestoredDrafts, type Draft, type DraftImage, type StoredDrafts } from './chat-drafts'
import { todosShown } from './conversation-todos'
import { closeSshTunnel, forgetSshPassword, listSshKeys, openSshTunnel, runSshHelper, saveSshPassword, sshAvailable, sshError, type SshTunnelInfo } from './ssh'
import type { SshConfig, SshEndpoint } from './ssh-config'
import { computerUrls, connectWithSsh, tunnelUrl } from './ssh-connection'
import { helperEvents, helperFailure, pairingUri, SshPairingError } from './ssh-pairing'
import { appendUploadedFiles, textWithoutUploadedFiles, uploadedFiles, type UploadedFile } from './uploaded-files'

// The phone's one link to a computer at a time, and what it holds of it. After every connect it
// reads everything again rather than catching up (docs/MOBILE.md, 断线恢复与冲突).

export type LinkStatus = 'idle' | 'connecting' | 'online' | 'offline' | 'disconnected' | 'revoked'
export type ChatView = { items: ChatItem[]; before: string | null; truncated: boolean }
export { EMPTY_DRAFT, type Draft, type DraftImage }

type State = {
  ready: boolean
  locked: boolean
  settings: Settings
  computers: Computer[]
  current: string | null
  status: LinkStatus
  backgroundState: 'stopped' | 'starting' | 'running' | 'failed'
  welcome: MobileWelcome | null
  conversations: Record<string, Conversation>
  routines: RoutineSummary[] | null
  tasks: Record<string, Task>
  // Both conversation and task snapshots have arrived for this refresh of the online link.
  listsReady: boolean
  chats: Record<string, ChatView>
  providers: ModelProvider[]
  // Undefined until the current connection supplies its default; null means no global default.
  defaultPermissionMode: ChatPermissionMode | null | undefined
  // Project folder colours synced from the connected computer, by projectColorKey.
  projectColors: Readonly<Record<string, ProjectColor>>
  // Agents turned off on the connected computer; undefined until synced when supported.
  disabledAgents: readonly AgentKind[] | undefined
  // Each agent's usage limits on this computer; null until it says, or when it cannot.
  usage: AgentUsage[] | null
  // The computer's saved agents (agent-mobile); null until it says, or where it cannot.
  agents: AgentProfile[] | null
  // What the user wrote in a chat and has not sent, by conversation, while the app runs.
  drafts: Record<string, Draft>
  deliveries: Record<string, ChatDelivery[]>
  // A short message for the user, shown once.
  notice: string | null
}

export const useSession = create<State>()(() => ({
  ready: false,
  locked: false,
  settings: { lock: false, backgroundConnection: false, conversationAlerts: false },
  computers: [],
  current: null,
  status: 'idle',
  backgroundState: 'stopped',
  welcome: null,
  conversations: {},
  routines: null,
  tasks: {},
  listsReady: false,
  chats: {},
  providers: [],
  defaultPermissionMode: undefined,
  projectColors: {},
  disabledAgents: undefined,
  usage: null,
  agents: null,
  drafts: {},
  deliveries: {},
  notice: null
}))

const PAGE_LIMIT = 200
const RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000]

let key: NoiseKeyPair | null = null
let connection: MobileConnection | null = null
// The SSH tunnel behind the current link, when it came through one.
let tunnel: SshTunnelInfo | null = null
let handshake: AbortController | null = null
// A password the user chose not to save lives only in this process, for connections now.
const sshPasswords = new Map<string, { endpoint?: string; jump?: string }>()
let pairing: { computer: string; cancel: () => void } | null = null
// An SSH pairing is not this session's own connect; a boot retry must not close its tunnel.
let sshPairing = false
let cancelRetry: (() => void) | undefined
let cancelProbe: (() => void) | undefined
let probing: MobileConnection | null = null
let service: { owner: number; computer: string; cancelStart: () => void } | null = null
let serviceOwner = 0
let generation = 0
let attempt = 0
let cacheTimer: ReturnType<typeof setTimeout> | null = null
let draftTimer: ReturnType<typeof setTimeout> | null = null
let pendingDraftComputer: string | null = null
let draftRestore: { computerKey: string; reading: Promise<StoredDrafts>; dirty: boolean } | null = null
const draftTimes = new Map<string, number>()
const draftTouched = new Set<string>()
const draftEpochs = new Map<string, number>()
const draftWrites = new Map<string, Promise<void>>()
let backgroundAt: number | null = null
// A conversation can be open in more than one place at once: a chat screen and the caller's
// handed-out card. Only the last watcher may stop the server-side watch.
const watched = new Map<string, number>()
const opened: string[] = []
let computerWrites = Promise.resolve()
let settingWrites = Promise.resolve()
let conversationUpdates = new LiveListUpdates<Conversation>()
let taskUpdates = new LiveListUpdates<Task>()
type TaskNotice = { target: ConversationNoticeTarget; alert: 'finished' | 'finishedAsking'; title: string }
const taskNotices = new Map<string, TaskNotice[]>()
let refreshId = 0
// A refresh must leave any setting change received while its snapshot was in flight intact.
let chatDefaultsRevision = 0
let agentsRevision = 0
let routeTarget: NotificationTarget | null = null
let pushRevocation = 0
let resolvingTarget: NotificationTarget | null = null
const forgetting = new Set<string>()
let offlineTimer: (() => void) | undefined
let networkRead = 0
let networkRevision = 0
let onlineNetwork: boolean | null = null
const offlineLoads = new Map<string, Promise<void> | null>()

function offlinePairing(computer: Computer): string {
  return `${computer.key}:${computer.pairedAt}`
}

function offlinePushPreferences(computer: Computer) {
  const enabled = !computer.paused && computer.offlineAlerts === true
  return { enabled, recovery: enabled && computer.offlineRecovery === true,
    pairedAt: computer.pairedAt, revision: computer.offlinePushRevision ?? computer.pairedAt }
}

async function configureComputerPush(computer: Computer): Promise<void> {
  if (!computerNotices.pushAvailable) return
  const preference = offlinePushPreferences(computer)
  await computerNotices.configurePush(offlinePairing(computer), preference.enabled, preference.recovery,
    preference.revision, computerLabel(computer), computer.lastOnlineAt ?? 0)
}

async function syncOfflinePush(link: MobileConnection, computer: Computer): Promise<void> {
  if (!computerNotices.pushAvailable) return
  const latest = computerOf()
  if (!latest || !samePairing({ computer: computer.key, pairedAt: computer.pairedAt }, latest)) return
  await configureComputerPush(latest)
  if (!link.welcome.features.includes('mobile-offline-alerts')) return
  const current = computerOf()
  if (connection !== link || !current || !samePairing({ computer: latest.key, pairedAt: latest.pairedAt }, current)) return
  const preference = offlinePushPreferences(latest)
  if (JSON.stringify(offlinePushPreferences(current)) !== JSON.stringify(preference)) return
  const { closedThrough } = await link.call('mobile.setOfflineAlerts', preference)
  if (connection === link) computerNotices.closePushThrough(offlinePairing(latest), closedThrough)
}

function updateOfflinePush(computer: Computer): void {
  const latest = computerOf()
  if (!latest || latest.key !== computer.key) return
  if (connection) void syncOfflinePush(connection, latest).catch(() => {})
  else void configureComputerPush(latest).catch(() => {})
}

// One notice per outage, after the computer stays gone past the grace; and a recovery only after
// one was shown. The phone's own network loss pauses the judgement (offline-alerts.ts).
const offline = new OfflineAlerts({
  token: randomUUID,
  show: (notice) => {
    const computer = useSession.getState().computers.find((each) => offlinePairing(each) === notice.computer)
    const name = computer ? computerLabel(computer) : ''
    return notice.kind === 'recovery'
      ? computerNotices.recover(notice.computer, name, t('offlineNoticeRecovered'), notice.token, notice.offlineToken)
      : computerNotices.show(notice.computer, name, t('offlineNoticeBody', { when: clock(notice.lastOnlineAt) }), notice.token, true)
  },
  cancel: (pairing, token) => computerNotices.clear(pairing, token)
})

function loadOfflineNotice(computer: Computer): Promise<void> | null {
  const pairing = offlinePairing(computer)
  const known = offlineLoads.get(pairing)
  if (known !== undefined) return known
  if (!offlinePreference(computer).alerts) {
    computerNotices.discard(pairing)
    offlineLoads.set(pairing, null)
    return null
  }
  const reading = computerNotices.restore(pairing).then((token) => {
    if (offlineLoads.get(pairing) !== reading) return
    if (token !== null) offline.restore(pairing, token)
    offlineLoads.set(pairing, null)
    scheduleOfflineCheck()
  })
  offlineLoads.set(pairing, reading)
  return reading
}

function discardOfflineNotice(computer: Computer): void {
  const pairing = offlinePairing(computer)
  offlineLoads.delete(pairing)
  offline.discard(pairing)
  if (computerNotices.pushAvailable) void computerNotices.configurePush(pairing, false, false, 0, '', 0).catch(() => {})
  computerNotices.discard(pairing)
}

function clearOfflineTimer(): void {
  offlineTimer?.()
  offlineTimer = undefined
}

function scheduleOfflineCheck(): void {
  clearOfflineTimer()
  const state = useSession.getState()
  const computer = computerOf(state)
  if (!computer || !canCheckOffline()) return
  const pairing = offlinePairing(computer)
  if (offlineLoads.get(pairing) !== null) return
  const wait = offline.nextCheckIn(pairing)
  if (wait === null) return
  // Switching computers or reconnecting invalidates a countdown that belongs to the old link.
  const owner = generation
  const key = computer.key
  offlineTimer = scheduleLink(() => {
    offlineTimer = undefined
    if (owner !== generation || useSession.getState().current !== key || !canCheckOffline()) return
    if (!offline.check(pairing)) scheduleOfflineCheck()
  }, wait)
}

function canCheckOffline(): boolean {
  const state = useSession.getState()
  const computer = computerOf(state)
  return Boolean(computer && !computer.paused &&
    state.status !== 'disconnected' && state.status !== 'revoked' && mayConnect())
}

// This pairing's stored choice, applied on boot, on connect and after each change.
function applyOfflineSettings(at = Date.now()): void {
  const computer = computerOf()
  if (!computer) return
  const preference = offlinePreference(computer)
  offline.configure(offlinePairing(computer), preference.alerts, preference.recovery, at)
  scheduleOfflineCheck()
}

// A link that ended or failed to open: the computer is unreachable from now until it answers again.
function markUnreachable(): void {
  const computer = computerOf()
  if (!computer || computer.paused) return
  const owner = generation
  offline.disconnected(offlinePairing(computer), Date.now(), computer.lastOnlineAt ?? null)
  refreshNetwork(() => owner === generation)
  scheduleOfflineCheck()
}

function networkChanged({ available, revision }: NetworkSnapshot): void {
  if (revision <= networkRevision) return
  networkRevision = revision
  if (available === onlineNetwork) return
  onlineNetwork = available
  offline.networkChanged(available)
  const state = useSession.getState()
  const computer = computerOf(state)
  if (!canCheckOffline() && computer) offline.suspend(offlinePairing(computer))
  if (!available) {
    clearOfflineTimer()
    return
  }
  if (state.status === 'online' && connection) probe(connection)
  else if (state.status === 'offline' || state.status === 'idle') resumeLink()
  scheduleOfflineCheck()
}

// Subscribe before reading, and drop a snapshot that a callback has already overtaken.
function refreshNetwork(current = () => true): void {
  const read = ++networkRead
  void networkNow().then((snapshot) => {
    if (snapshot && read === networkRead && current()) networkChanged(snapshot)
  })
}

function hello(): MobileHello {
  return {
    reads: AGENT_READS,
    name: Device.deviceName ?? Device.modelName ?? 'Phone',
    platform: Platform.OS === 'android' ? 'android' : Platform.OS === 'ios' ? 'ios' : 'other',
    app: Application.nativeApplicationVersion ?? ''
  }
}

export function computerOf(state: State = useSession.getState()): Computer | null {
  return state.computers.find((computer) => computer.key === state.current) ?? null
}

export function isCurrentPairing(computer: Computer, state = useSession.getState()): boolean {
  return state.status !== 'revoked' && state.status !== 'disconnected' &&
    samePairing({ computer: computer.key, pairedAt: computer.pairedAt }, computerOf(state) ?? undefined)
}

// What the computer lets this phone do: as this link was told, or as last saved while offline.
function access(): MobileAccess | null {
  const state = useSession.getState()
  return state.welcome?.access ?? computerOf(state)?.access ?? null
}

export function canOperate(): boolean {
  return access() === 'operate'
}

export function viewsOnly(): boolean {
  return access() === 'view'
}

function say(text: string): void {
  useSession.setState({ notice: text })
}

async function updateComputers(change: (computers: Computer[]) => Computer[]): Promise<void> {
  const computers = change(useSession.getState().computers)
  useSession.setState({ computers })
  computerWrites = computerWrites.catch(() => {}).then(() => saveComputers(computers))
  await computerWrites
}

// A reinstall takes the key files with it while the computers still remember which key they used.
// With one key back on the phone, that key is the only one they could mean: select it so a connect
// from the list works without opening the SSH settings first. Several keys stay a user's choice.
async function repairMissingSshKeys(): Promise<void> {
  if (!sshAvailable) return
  let ids: Set<string>
  try {
    const keys = await listSshKeys()
    if (keys.length !== 1) return
    ids = new Set(keys.map((key) => key.id))
  } catch {
    return
  }
  const id = [...ids][0]!
  const computers = useSession.getState().computers
  const repaired = computers.map((computer) => {
    const ssh = computer.ssh
    if (!ssh) return computer
    const repair = (endpoint: SshEndpoint): SshEndpoint =>
      endpoint.auth.kind === 'key' && !ids.has(endpoint.auth.keyId)
        ? { ...endpoint, auth: { kind: 'key', keyId: id } }
        : endpoint
    const endpoint = repair(ssh.endpoint)
    const jump = ssh.jump ? repair(ssh.jump) : undefined
    return endpoint === ssh.endpoint && jump === ssh.jump
      ? computer
      : { ...computer, ssh: { ...ssh, endpoint, ...(jump ? { jump } : {}) } }
  })
  if (repaired.every((computer, index) => computer === computers[index])) return
  await updateComputers(() => repaired).catch(() => {})
}

export async function setSshConfig(computerKey: string, ssh: SshConfig | undefined): Promise<void> {
  await updateComputers((computers) => computers.map((each) => each.key === computerKey ? { ...each, ssh } : each))
}

// Passwords the user did not save, kept only while the app runs.
export function setSshPasswords(computerKey: string, passwords: { endpoint?: string; jump?: string }): void {
  if (!passwords.endpoint && !passwords.jump) sshPasswords.delete(computerKey)
  else sshPasswords.set(computerKey, passwords)
}

export async function boot(): Promise<void> {
  key = await phoneKey()
  const [computers, settings] = await Promise.all([loadComputers(), loadSettings()])
  // Before ready, so the first screen draws in the picked look.
  applyLook(paletteOf(settings.palette), appearanceOf(settings.appearance))
  useSession.setState({ computers, settings, locked: settings.lock, ready: true })
  for (const computer of computers) void configureComputerPush(computer).catch(() => {})
  // The system's own network callback, so a lost network pauses the countdown at once even without
  // the background service. Subscribed before the first read, so a callback that arrives while the
  // snapshot is in flight wins over it.
  if (networkChanges.available) offline.networkChanged(false)
  networkChanges.listen(networkChanged)
  refreshNetwork()
  backgroundService.listen(({ type, owner }) => {
    if (service?.owner !== owner || service.computer !== useSession.getState().current) return
    if (type === 'started') {
      service.cancelStart()
      useSession.setState({ backgroundState: 'running' })
      resumeLink()
    } else if (type === 'network') {
      if (useSession.getState().backgroundState === 'running') resumeLink()
    } else {
      stopBackground(type === 'failed' ? 'failed' : 'stopped')
      if (!foreground()) suspendLink()
    }
  })
  AppState.addEventListener('change', (state) => {
    if (state === 'active') {
      if (backgroundAt !== null && useSession.getState().settings.lock && Date.now() - backgroundAt > 60_000) useSession.setState({ locked: true })
      backgroundAt = null
      startBackgroundConnection()
      refreshNetwork()
      resumeLink()
    } else {
      flushDraftsNow()
      backgroundAt ??= Date.now()
      if (Platform.OS === 'android' && !mayConnect()) suspendLink()
    }
  })
  // Repair a stale key reference before the first connect reads the computers, or that connect
  // would use the old id, fail as auth (which is not retried) and leave the app offline.
  await repairMissingSshKeys()
  const first = useSession.getState().computers[0]
  if (!first) return
  if (first.paused) {
    clearOfflineTimer()
    discardOfflineNotice(first)
    if (first.paused === 'disconnected') startDraftRestore(first.key)
    useSession.setState({ current: first.key, status: first.paused })
    if (first.paused === 'disconnected') await showCached(first.key, generation)
  } else if (mayConnect()) {
    void connectComputer(first, false)
  } else {
    startDraftRestore(first.key)
    useSession.setState({ current: first.key })
    applyOfflineSettings()
    void loadOfflineNotice(first)
    await showCached(first.key, generation)
  }
}

// Connects to a paired computer unless already on it; false when it is not paired here.
export function openComputer(computerKey: string): boolean {
  const { computers, current, status } = useSession.getState()
  if (forgetting.has(computerKey) || !computers.some((computer) => computer.key === computerKey)) return false
  if (computerKey !== current || status === 'offline' || status === 'idle') void connect(computerKey)
  return true
}

export function unlock(): void {
  useSession.setState({ locked: false })
}

export async function setConversationAlerts(enabled: boolean): Promise<void> {
  if (!enabled) clearConversationNotices()
  await updateSettings({ conversationAlerts: enabled }).catch(() => say(t('settingsSaveFailed')))
}

// This pairing's own offline notices, kept per computer: another computer's choice never changes.
export async function setOfflineAlerts(enabled: boolean): Promise<void> {
  const computer = computerOf()
  if (!computer) return
  const pairing = offlinePairing(computer)
  const recovery = enabled ? computer.offlineRecovery ?? false : false
  offline.configure(pairing, enabled, recovery)
  if (!enabled) {
    clearOfflineTimer()
    computerNotices.discard(pairing)
    offlineLoads.set(pairing, null)
  } else if (!computer.paused) {
    void loadOfflineNotice({ ...computer, offlineAlerts: enabled })
  }
  scheduleOfflineCheck()
  const saving = updateComputer(computer.key, (each) => ({ ...each, offlineAlerts: enabled, offlineRecovery: recovery,
    offlinePushRevision: Math.max(Date.now(), (each.offlinePushRevision ?? each.pairedAt) + 1) }))
    .catch(() => say(t('settingsSaveFailed')))
  updateOfflinePush(computer)
  if (connection && probing !== connection) scheduleProbe(connection)
  await saving
}

export async function setOfflineRecovery(enabled: boolean): Promise<void> {
  const computer = computerOf()
  if (!computer) return
  const saving = updateComputer(computer.key, (each) => ({ ...each, offlineRecovery: enabled }))
    .catch(() => say(t('settingsSaveFailed')))
  updateOfflinePush(computer)
  applyOfflineSettings()
  await saving
}

export async function rememberProjectFilter(computerKey: string | null, tab: ProjectFilterTab, project: string | null): Promise<void> {
  if (computerKey === null || useSession.getState().current !== computerKey) return
  await updateComputer(computerKey, (each) => ({ ...each, projectFilters: { ...each.projectFilters, [tab]: project } }))
    .catch(() => say(t('settingsSaveFailed')))
}

async function updateComputer(computerKey: string, change: (computer: Computer) => Computer): Promise<void> {
  await updateComputers((computers) => computers.map((each) => each.key === computerKey ? change(each) : each))
}

function clearConversationNotices(computer?: string, conversation?: string): void {
  for (const [taskId, notices] of taskNotices) {
    const remaining = notices.filter(({ target }) => (computer && target.computer !== computer) || (conversation && target.conversation !== conversation))
    if (remaining.length) taskNotices.set(taskId, remaining)
    else taskNotices.delete(taskId)
  }
  if ((computer || routeTarget?.quota === undefined) && (!computer || routeTarget?.computer === computer) && (!conversation || routeTarget?.conversation === conversation)) routeTarget = null
  androidNotices.clear(computer, conversation)
}

function noticeEnabled(target: NotificationTarget): boolean {
  if (target.quota !== undefined) return quotaNotices.enabled()
  return (target.task !== undefined && target.pushed) || useSession.getState().settings.conversationAlerts
}

export function startNotificationRouting(): () => void {
  if (!androidNotices.available) return () => {}
  const readTap = async () => {
    const revocation = pushRevocation
    const target = await androidNotices.take().catch(() => null)
    const { computers } = useSession.getState()
    if (target && (!("pushed" in target) || !target.pushed || revocation === pushRevocation)
      && noticeEnabled(target) && !forgetting.has(target.computer)
      && samePairing(target, computers.find((computer) => computer.key === target.computer))) routeTarget = target
    void openNotification()
  }
  const tapped = androidNotices.listen(() => void readTap())
  const resumed = AppState.addEventListener('change', (state) => { if (state === 'active') void readTap() })
  const stateChanged = useSession.subscribe((state, before) => {
    if (state.locked !== before.locked || state.status !== before.status || state.current !== before.current) queueMicrotask(() => void openNotification())
  })
  void readTap()
  return () => { tapped?.remove(); resumed.remove(); stateChanged() }
}

async function openNotification(): Promise<void> {
  const target = routeTarget
  if (!target || resolvingTarget === target) return
  const paired = () => useSession.getState().computers.find((computer) => computer.key === target.computer)
  const eligible = () => {
    const state = useSession.getState()
    if (routeTarget !== target || !noticeEnabled(target) || !samePairing(target, paired())) return 'drop'
    if (!state.ready || state.locked || !foreground() || state.current !== target.computer || state.status !== 'online' || !connection) return 'wait'
    return 'ready'
  }
  const computer = paired()
  const state = useSession.getState()
  if (computer && samePairing(target, computer) && noticeEnabled(target) && state.ready && !state.locked && foreground() && state.current !== computer.key && !handshake) {
    void connectComputer(computer, false)
    return
  }
  const link = connection
  let found: Conversation | undefined
  let task: Task | undefined
  resolvingTarget = target
  try {
    const result = await routeNotification(target, eligible, async (destination) => {
      if (!link) return false
      if (destination.quota !== undefined) {
        const target = destination.quota
        if (target.startsWith('provider/')) {
          const providers = await link.call('modelProviders.list', {})
          if (connection === link) useSession.setState({ providers })
          return quotaProviders(providers).some((provider) => 'provider/' + provider.id === target)
        }
        const usage = await link.call('usage.list', { windowKinds: [...USAGE_WINDOW_KINDS] })
        if (connection === link) useSession.setState({ usage })
        return usage.some((row) => [row.agent, usageAccount(row)].join('/') === target && row.status !== 'signed-out' && row.windows.length > 0)
      }
      if (destination.task !== undefined) {
        const before = taskUpdates.get(destination.task)
        const list = await link.call('tasks.list', {})
        const current = taskUpdates.get(destination.task)
        if (!taskUpdates.isDeleted(destination.task)) {
          task = current !== before ? current : list.find((item) => item.id === destination.task)
        }
        return Boolean(task)
      }
      found = await link.call('conversations.get', { id: destination.conversation })
      return found.id === destination.conversation && found.archivedAt == null && !isLocked(found)
    })
    if (routeTarget !== target || link !== connection || result === 'wait') return
    routeTarget = null
    if (result === 'ready' && target.quota !== undefined) {
      reset({ name: 'conversations' })
      push({ name: 'quota', target: target.quota })
    } else if (result === 'ready' && task) {
      const delivered = task
      useSession.setState((s) => ({ tasks: { ...s.tasks, [delivered.id]: delivered } }))
      reset({ name: 'tasks' })
      push({ name: 'task', id: delivered.id })
    } else if (result === 'ready' && found) {
      const conversation = found
      useSession.setState((s) => s.conversations[conversation.id] ? {} : { conversations: { ...s.conversations, [conversation.id]: conversation } })
      reset({ name: 'conversations' })
      push({ name: 'chat', id: conversation.id })
    }
  } catch (error) {
    if (routeTarget === target && link === connection) {
      routeTarget = null
      say(error instanceof RpcError && error.reason === 'conversation-not-found' ? t('noticeConversationGone') : failure(error))
    }
  } finally {
    if (resolvingTarget === target) resolvingTarget = null
    if (routeTarget && (routeTarget !== target || connection !== link)) void openNotification()
  }
}

export async function setLock(lock: boolean): Promise<void> {
  await updateSettings({ lock })
}

export async function setPalette(palette: PaletteName): Promise<void> {
  applyLook(palette, appearanceOf(useSession.getState().settings.appearance))
  await updateSettings({ palette }).catch(() => say(t('settingsSaveFailed')))
}

export async function setAppearance(appearance: AppearanceChoice): Promise<void> {
  applyLook(paletteOf(useSession.getState().settings.palette), appearance)
  await updateSettings({ appearance }).catch(() => say(t('settingsSaveFailed')))
}

async function updateSettings(change: Partial<Settings>): Promise<void> {
  const settings = { ...useSession.getState().settings, ...change }
  useSession.setState({ settings })
  settingWrites = settingWrites.catch(() => {}).then(() => saveSettings(settings))
  await settingWrites
}

function clearRetry(): void {
  cancelRetry?.()
  cancelRetry = undefined
}

function foreground(): boolean {
  return AppState.currentState === 'active' || (Platform.OS !== 'android' && AppState.currentState == null && backgroundAt === null)
}

function mayConnect(): boolean {
  return foreground() || useSession.getState().backgroundState === 'running'
}

function stopBackground(backgroundState: State['backgroundState'] = 'stopped'): void {
  const running = service
  service = null
  running?.cancelStart()
  if (running) backgroundService.stop(running.owner)
  useSession.setState({ backgroundState })
}

export function startBackgroundConnection(): void {
  const state = useSession.getState()
  const computer = computerOf(state)
  if (!backgroundService.available || !state.settings.backgroundConnection || !computer || computer.paused || service || !foreground()) return
  const owner = ++serviceOwner
  const fail = () => {
    if (service?.owner !== owner) return
    stopBackground('failed')
    if (!foreground()) suspendLink()
  }
  const cancelStart = scheduleLink(fail, 8_000)
  service = { owner, computer: computer.key, cancelStart }
  useSession.setState({ backgroundState: 'starting' })
  void backgroundService.start(owner).then((requested) => { if (!requested) fail() }, fail)
}

export async function setBackgroundConnection(enabled: boolean): Promise<void> {
  const saved = updateSettings({ backgroundConnection: enabled })
  if (enabled) startBackgroundConnection()
  else {
    stopBackground()
    clearRetry()
    if (!foreground()) suspendLink()
    else if (!connection) {
      const computer = computerOf()
      if (computer && useSession.getState().status === 'offline') retryLater(computer.key)
    } else if (!probing) clearProbe()
  }
  await saved.catch(() => say(t('settingsSaveFailed')))
}

function clearProbe(): void {
  cancelProbe?.()
  cancelProbe = undefined
}

function probe(link: MobileConnection): void {
  if (probing === link) return
  clearProbe()
  probing = link
  cancelProbe = scheduleLink(() => { if (connection === link) link.close() }, 10_000)
  // This existing read-only RPC checks the authenticated route end to end.
  void link.call('system.environment', {}).then(() => true, (error: unknown) => error instanceof RpcError).then((answered) => {
    if (connection !== link) return
    probing = null
    clearProbe()
    if (answered) {
      touchOnline(link)
      scheduleProbe(link)
    } else link.close()
  })
}

// A successful authentication or probe: the freshest "last online" for the notice's text. Only the
// write is throttled, per pairing, so one computer's recent write never hides another's.
const lastOnlineWrites = new Map<string, number>()
function touchOnline(link: MobileConnection): void {
  if (connection !== link) return
  const computer = computerOf()
  if (!computer) return
  const now = Date.now()
  offline.touched(offlinePairing(computer), now)
  if (now - (lastOnlineWrites.get(computer.key) ?? 0) < 60_000) return
  lastOnlineWrites.set(computer.key, now)
  void updateComputers((computers) => computers.map((each) => each.key === computer.key ? { ...each, lastOnlineAt: now } : each)).catch(() => {})
  void configureComputerPush({ ...computer, lastOnlineAt: now }).catch(() => {})
}

function scheduleProbe(link: MobileConnection): void {
  clearProbe()
  const state = useSession.getState()
  if (state.backgroundState === 'running' ||
      (computerNotices.available && foreground() && offlinePreference(computerOf(state)).alerts)) {
    cancelProbe = scheduleLink(() => { if (connection === link) probe(link) }, 60_000)
  }
}

function resumeLink(): void {
  if (!mayConnect() || handshake || sshPairing) return
  const state = useSession.getState()
  const computer = computerOf(state)
  if (!computer || computer.paused) return
  if (connection) probe(connection)
  else if (state.status === 'offline' || state.status === 'idle') void connectComputer(computer, false)
}

// The photo picker can pause the Activity. Its result may arrive before the foreground
// handshake finishes, even when the computer was reachable the whole time.
async function waitForLink(computer: Computer | null): Promise<MobileConnection | null> {
  const { status } = useSession.getState()
  if (!computer || !isCurrentPairing(computer)) return null
  if (connection) return connection
  if (status !== 'connecting' && status !== 'offline') return null
  return new Promise((resolve) => {
    const finish = (link: MobileConnection | null) => {
      unwatch()
      cancel()
      resolve(link)
    }
    const unwatch = useSession.subscribe((next) => {
      if (!isCurrentPairing(computer, next)) finish(null)
      else if (next.status === 'online') finish(connection)
    })
    const cancel = scheduleLink(() => finish(null), 15_000)
    if (status === 'offline' && foreground()) resumeLink()
  })
}

function retryLater(computerKey: string): void {
  clearRetry()
  if (!mayConnect()) return
  const delay = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]!
  attempt += 1
  const owner = generation
  cancelRetry = scheduleLink(() => {
    const computer = computerOf()
    if (owner === generation && computer?.key === computerKey && !computer.paused && mayConnect() && !sshPairing) void connectComputer(computer, false)
  }, delay)
}

function closeTunnel(): void {
  if (!tunnel) return
  void closeSshTunnel(tunnel.id).catch(() => {})
  tunnel = null
}

function detachLink(): MobileConnection | null {
  generation += 1
  clearRetry()
  clearProbe()
  probing = null
  handshake?.abort()
  handshake = null
  closeTunnel()
  const open = connection
  connection = null
  taskNotices.clear()
  return open
}

function closeLink(): void {
  detachLink()?.close()
}

function suspendLink(): void {
  clearRetry()
  // The app left the foreground without a background connection: nothing is owed for that.
  clearOfflineTimer()
  const computer = computerOf()
  if (computer) offline.suspend(offlinePairing(computer))
  if (!connection && !handshake) return
  closeLink()
  useSession.setState({ status: 'offline' })
}

export async function disconnect(): Promise<void> {
  pairing?.cancel()
  const computer = computerOf()
  if (computer) {
    clearConversationNotices(computer.key)
    discardOfflineNotice(computer)
  }
  clearOfflineTimer()
  closeLink()
  stopBackground()
  if (!computer || computer.paused === 'revoked') return
  useSession.setState({ status: 'disconnected', welcome: null, usage: null })
  await updateComputers((computers) => computers.map((each) => each.key === computer.key ? { ...each, paused: 'disconnected' } : each))
    .catch(() => say(t('settingsSaveFailed')))
}

async function showCached(computerKey: string, owner: number): Promise<void> {
  const restore = draftRestore
  const cachePromise = readCache(computerKey, {
    conversation: (raw) => Conversation.safeParse(raw).data ?? null,
    item: (raw) => ChatItem.safeParse(raw).data ?? null
  }).then((cached) => {
    if (generation !== owner || useSession.getState().current !== computerKey) return
    useSession.setState({
      conversations: Object.fromEntries(cached.conversations.map((conversation) => [conversation.id, conversation])),
      chats: Object.fromEntries(Object.entries(cached.chats).map(([id, items]) => [id, { items, before: null, truncated: true }]))
    })
  })
  const draftsPromise = restore?.computerKey === computerKey ? restore.reading.then((restoredDrafts) => {
    const currentState = useSession.getState()
    if (draftRestore !== restore || currentState.current !== computerKey || currentState.status === 'revoked' || forgetting.has(computerKey)) return
    useSession.setState((state) => {
      for (const [id, stored] of Object.entries(restoredDrafts)) {
        if (!draftTouched.has(id) && !(id in state.drafts)) draftTimes.set(id, stored.updatedAt)
      }
      return {
        drafts: mergeRestoredDrafts(state.drafts, restoredDrafts, draftTouched)
      }
    })
    draftRestore = null
    if (restore.dirty) flushDraftsNow(computerKey)
  }) : undefined
  await Promise.all([cachePromise, draftsPromise])
}

export async function connect(computerKey: string): Promise<void> {
  const computer = useSession.getState().computers.find((each) => each.key === computerKey)
  if (!computer || computer.paused === 'revoked' || forgetting.has(computerKey)) return
  pairing?.cancel()
  if (routeTarget?.computer !== computerKey) routeTarget = null
  if (computer.paused) {
    void updateComputers((computers) => computers.map((each) => each.key === computerKey ? { ...each, paused: undefined } : each))
      .catch(() => say(t('settingsSaveFailed')))
  }
  await connectComputer({ ...computer, paused: undefined }, true)
}

function sshNotice(error: unknown): string | null {
  if (error instanceof SshPairingError) {
    switch (error.code) {
      case 'ERR_BACKEND_MISSING': return t('sshHelperMissing')
      case 'ERR_BACKEND_START': return t('sshHelperStartFailed')
      case 'ERR_NO_NODE': return t('sshHelperNoNode')
      case 'ERR_GATEWAY': return t('sshHelperGateway')
      case 'ERR_PHONE_ACCESS_OFF': return t('sshPhoneAccessOff')
      case 'ERR_PAIRING_TIMEOUT': return t('sshPairTimeout')
      case 'ERR_PAIRING_GONE': return t('sshPairGone')
      case 'ERR_PAIRING_LINK': return t('sshPairBadLink')
      case 'ERR_HELPER': return t('sshHelperMissing')
      case 'ERR_CANCELLED': return null
      default: return t('sshErrorInternal')
    }
  }
  const failure = sshError(error)
  if (!failure) return null
  const host = failure.hostKey ? `${failure.hostKey.host}:${failure.hostKey.port}` : ''
  switch (failure.layer) {
    case 'host-key':
      return failure.code === 'ERR_HOST_KEY_CHANGED' ? t('sshHostKeyChangedNotice', { host }) : t('sshHostKeyUnknownNotice', { host })
    case 'connect': return t('sshErrorConnect')
    case 'auth': return t('sshErrorAuth')
    case 'forwarding': return t('sshErrorForwarding')
    case 'gateway': return t('sshErrorGateway')
    default: return failure.message
      ? `${t('sshErrorInternal')}${t('sshErrorDetail', { code: failure.code, message: failure.message })}`
      : t('sshErrorInternal')
  }
}

async function connectComputer(computer: Computer, explicit: boolean): Promise<void> {
  const staticKey = key
  // An automatic connect pauses while an SSH pairing runs; a tap from the user still goes ahead
  // and takes the session's generation with it.
  if (!staticKey || !mayConnect() || forgetting.has(computer.key) || (sshPairing && !explicit)) return
  const computerKey = computer.key
  const switching = useSession.getState().current !== computerKey
  const previous = computerOf()
  if (switching && previous) {
    clearConversationNotices(previous.key)
    computerNotices.clear(offlinePairing(previous))
    // The answer to a notice already asked for still belongs to that pairing's outage, so its
    // state is kept rather than reset; only its countdown pauses while it is not being watched.
    offline.suspend(offlinePairing(previous))
  }
  if (switching) clearOfflineTimer()
  closeLink()
  const owner = generation
  const abort = new AbortController()
  handshake = abort
  if (switching || explicit) attempt = 0
  if (switching) {
    flushDraftsBeforeSwitch()
    resetDraftTracking()
    startDraftRestore(computerKey)
    stopBackground()
    clearImages()
    watched.clear()
    opened.length = 0
  }
  useSession.setState({ current: computerKey, status: 'connecting', defaultPermissionMode: undefined, disabledAgents: undefined, ...(switching ? { welcome: null, conversations: {}, routines: null, tasks: {}, chats: {}, providers: [], projectColors: {}, usage: null, agents: null, drafts: {}, deliveries: {} } : {}) })
  if (switching || explicit) startBackgroundConnection()
  // The stored choice applies while the handshake runs too, so a cold start during the same outage
  // neither counts down for a notice that was already shown nor for one that is turned off.
  applyOfflineSettings()
  const reading = loadOfflineNotice(computer)
  try {
    if (switching) await showCached(computerKey, owner)
    if (reading) await reading
    if (generation !== owner) return
    const result = await connectWithSsh(computer, {
      connect: (options) => connectMobile({
        urls: options.urls,
        lateUrls: options.lateUrls,
        mode: 'connect',
        staticKey,
        computerKey: base64Url.decode(computerKey),
        hello: hello(),
        unsupportedItemText: t('unsupported'),
        signal: abort.signal,
        schedule: scheduleLink
      }),
      openTunnel: (config) => openSshTunnel(config, sshPasswords.get(computer.key)),
      closeTunnel: (opened) => { void closeSshTunnel(opened.id).catch(() => {}) },
      // The tunnel survives a reboot of the server; the backend does not. Starting it once the
      // gateway is down turns the next retry into a connection rather than another wait.
      startBackend: async (opened) => {
        const status = await runSshHelper(opened.id, 'status', undefined, 90_000)
        // Only a backend that is not running is started: one the user stopped stays stopped.
        if (helperEvents(status.stdout).some((event) => event.event === 'status' && event.running === true)) return
        await runSshHelper(opened.id, 'start', undefined, 90_000)
      }
    })
    if (generation !== owner) {
      result.link.close()
      if (result.tunnel) void closeSshTunnel(result.tunnel.id).catch(() => {})
      return
    }
    tunnel = result.tunnel
    handshake = null
    await connected(result.link, computer)
  } catch (error) {
    if (generation !== owner) return
    handshake = null
    if (error instanceof MobileConnectError && error.reason === 'rejected') {
      revoked(computerKey)
      return
    }
    const failure = sshError(error)
    const ssh = sshNotice(error)
    if (ssh) say(ssh)
    useSession.setState({ status: 'offline' })
    markUnreachable()
    // A refused login, or a host key the user has to confirm, will not fix itself; changing the
    // SSH settings reconnects.
    if (failure?.layer !== 'auth' && failure?.layer !== 'host-key') retryLater(computerKey)
  }
}

function revoked(computerKey: string): void {
  clearConversationNotices(computerKey)
  clearOfflineTimer()
  const computer = computerOf()
  if (computer) discardOfflineNotice(computer)
  closeLink()
  stopBackground()
  clearImages()
  dropCache(computerKey)
  if (useSession.getState().current === computerKey) resetDraftTracking()
  void enqueueDropDrafts(computerKey)
  forgetPush(computerKey)
  useSession.setState({ status: 'revoked', welcome: null, conversations: {}, routines: null, tasks: {}, chats: {}, providers: [], defaultPermissionMode: null, projectColors: {}, disabledAgents: [], usage: null, agents: null, drafts: {}, deliveries: {} })
  void updateComputers((computers) => computers.map((each) => each.key === computerKey ? { ...each, paused: 'revoked' } : each)).catch(() => {})
}

async function connected(link: MobileConnection, computer: Computer): Promise<void> {
  const pairing = offlinePairing(computer)
  const done = computerNotices.finish(pairing)
  offline.connected(pairing, Date.now(), computerNotices.pushAvailable ? done : undefined)
  clearOfflineTimer()
  connection = link
  const updates = new LiveListUpdates<Conversation>()
  const tasks = new LiveListUpdates<Task>()
  conversationUpdates = updates
  taskUpdates = tasks
  attempt = 0
  const { welcome } = link
  const hosts = [...new Set([...(welcome.hosts ?? []), ...computer.hosts])].slice(0, 16)
  // A computer that says which bridges it has is believed: one it left would only fail.
  const bridges = welcome.bridges ?? computer.bridges
  void updateComputers((computers) => computers.map((each) => each.key === computer.key
    ? { ...each, name: welcome.computer, deviceId: welcome.deviceId, access: welcome.access, hosts, bridges, lastOnlineAt: Date.now() }
    : each)).catch(() => {})
  link.on('conversations.workFailed', (notice) => {
    const target = { computer: computer.key, pairedAt: computer.pairedAt, conversation: notice.conversationId }
    if (connection !== link || !mayShowNotice(target.conversation) || !samePairing(target, computerOf() ?? undefined)) return
    androidNotices.showFailure(target, notice)
  })
  link.on('conversations.changed', ({ conversation, ordinaryTask }) => {
    if (connection !== link) return
    const before = updates.changed(conversation)
    alertLocally(link, computer, tasks, before, conversation, updates.hasSnapshot, ordinaryTask)
    useSession.setState((state) => ({ conversations: { ...state.conversations, [conversation.id]: conversation } }))
    saveCacheSoon()
  })
  link.on('conversations.deleted', ({ id }) => {
    if (connection !== link) return
    updates.deleted(id)
    clearConversationNotices(computer.key, id)
    let hadDraft = false
    useSession.setState((state) => {
      const { [id]: _gone, ...conversations } = state.conversations
      const { [id]: _chat, ...chats } = state.chats
      const { [id]: _deliveries, ...deliveries } = state.deliveries
      const { [id]: removedDraft, ...drafts } = state.drafts
      hadDraft = removedDraft !== undefined
      return { conversations, chats, deliveries, ...(hadDraft ? { drafts } : {}) }
    })
    draftTimes.delete(id)
    draftTouched.add(id)
    if (hadDraft) saveDraftsSoon(true)
    saveCacheSoon()
  })
  link.on('conversations.chatItems', ({ conversationId, items, replaceStage }) => {
    if (connection !== link) return
    useSession.setState((state) => {
      const chat = state.chats[conversationId]
      if (!chat) return {}
      const next = replaceStage ? replaceChatStage(chat.items, replaceStage, items) ?? chat.items : mergeChatItems(chat.items, items)
      return { chats: { ...state.chats, [conversationId]: { ...chat, items: next } }, deliveries: { ...state.deliveries, [conversationId]: reconcileDeliveries(state.deliveries[conversationId] ?? [], next) } }
    })
    saveCacheSoon()
  })
  link.on('conversations.chatDelta', ({ conversationId, stageId, itemId, append }) => {
    if (connection !== link) return
    useSession.setState((state) => {
      const chat = state.chats[conversationId]
      return chat ? { chats: { ...state.chats, [conversationId]: { ...chat, items: appendChatText(chat.items, stageId, itemId, append) } } } : {}
    })
  })
  if (welcome.features.includes('quota-alerts')) link.on('quota.alert', (alert) => {
    if (connection === link && quotaNotices.enabled() && samePairing({ computer: computer.key, pairedAt: computer.pairedAt }, computerOf() ?? undefined)) quotaNotices.show(computer, alert)
  })
  link.on('usage.changed', ({ usage }) => {
    if (connection !== link) return
    useSession.setState((state) => ({
      usage: [...(state.usage ?? []).filter((each) => each.agent !== usage.agent || each.account !== usage.account), usage]
    }))
  })
  link.on('modelProviders.changed', ({ providers }) => {
    if (connection === link) useSession.setState({ providers })
  })
  if (welcome.features.includes('agent-mobile')) link.on('agentProfiles.changed', ({ profile }) => {
    if (connection !== link) return
    agentsRevision++
    useSession.setState((state) => ({ agents: state.agents ? [...state.agents.filter((each) => each.id !== profile.id), profile] : state.agents }))
  })
  if (welcome.features.includes('agent-profile-deletion')) link.on('agentProfiles.deleted', ({ id }) => {
    if (connection !== link) return
    agentsRevision++
    useSession.setState((state) => ({ agents: state.agents?.filter((each) => each.id !== id) ?? null }))
  })
  const hasDefaultMode = welcome.features.includes('default-permission-mode')
  const hasProjectColors = welcome.features.includes('project-colors')
  const hasDisabledAgents = welcome.features.includes('mobile-disabled-agents')
  if (hasDefaultMode || hasProjectColors || hasDisabledAgents) {
    link.on('mobile.chatDefaultsChanged', ({ defaultPermissionMode, projectColors, disabledAgents }) => {
      if (connection !== link) return
      chatDefaultsRevision++
      useSession.setState({
        ...(hasDefaultMode ? { defaultPermissionMode } : {}),
        ...(hasProjectColors && projectColors !== undefined ? { projectColors: normalizeProjectColors(projectColors) } : {}),
        ...(hasDisabledAgents && disabledAgents !== undefined ? { disabledAgents } : {})
      })
    })
  }
  link.on('mobile.routinesChanged', ({ routines }) => {
    if (connection === link) useSession.setState({ routines })
  })
  link.on('tasks.reviewReady', (notice) => {
    if (connection !== link || !useSession.getState().settings.conversationAlerts) return
    const target = { computer: computer.key, pairedAt: computer.pairedAt, task: notice.taskId, pushed: false }
    if (samePairing(target, computerOf() ?? undefined)) androidNotices.showTaskReview(target, notice.id)
  })
  link.on('tasks.changed', ({ task }) => {
    if (connection !== link) return
    tasks.changed(task)
    useSession.setState((state) => ({ tasks: { ...state.tasks, [task.id]: task } }))
    // A pending task can be reassigned. Its new owner cannot prove who owned an earlier turn.
    showTaskNotices(task, task.status !== 'pending')
  })
  link.on('tasks.deleted', ({ id }) => {
    if (connection !== link) return
    tasks.deleted(id)
    taskNotices.delete(id)
    useSession.setState((state) => {
      const { [id]: _gone, ...tasks } = state.tasks
      return { tasks }
    })
  })
  void link.closed.then((reason) => {
    if (connection !== link) return
    connection = null
    taskNotices.clear()
    probing = null
    clearProbe()
    if (reason === 'revoked') {
      revoked(computer.key)
      return
    }
    useSession.setState({ status: 'offline' })
    // The notice reads the last answer it saw before this; the computer list shows the drop itself.
    markUnreachable()
    void updateComputers((computers) => computers.map((each) => each.key === computer.key ? { ...each, lastOnlineAt: Date.now() } : each)).catch(() => {})
    retryLater(computer.key)
  })
  useSession.setState({
    status: 'online', welcome, listsReady: false, defaultPermissionMode: hasDefaultMode ? undefined : null,
    disabledAgents: hasDisabledAgents ? undefined : [],
    ...(!hasProjectColors ? { projectColors: {} } : {}),
    ...(!welcome.features.includes('mobile-routines') ? { routines: null } : {})
  })
  link.startReceiving()
  scheduleProbe(link)
  void syncPush(link, computer, true, () => connection === link).catch(() => {})
  void syncOfflinePush(link, computer).catch(() => {})
  await refresh()
}

function mayShowNotice(id: string): boolean {
  return useSession.getState().settings.conversationAlerts && conversationOnScreen() !== id
}

function showTaskNotices(task: Task, canConfirmEarlierTurn = true): void {
  const notices = taskNotices.get(task.id)
  taskNotices.delete(task.id)
  if (!canConfirmEarlierTurn || task.squadId || !notices) return
  for (const { target, alert, title } of notices) {
    if (mayShowNotice(target.conversation) && samePairing(target, computerOf() ?? undefined)) androidNotices.show(target, alert, title)
  }
}

function alertLocally(
  link: MobileConnection, computer: Computer, tasks: LiveListUpdates<Task>, before: Conversation | undefined,
  conversation: Conversation, hasSnapshot: boolean, ordinaryTask: boolean | undefined
): void {
  if (!mayShowNotice(conversation.id)) return
  const alert = conversationAlert(before, conversation, (taskId) => ordinaryTask === false || (ordinaryTask === undefined && Boolean(tasks.get(taskId)?.squadId)))
  if (!alert) return
  const completion = alert === 'finished' || alert === 'finishedAsking'
  if (!hasSnapshot && (!completion || conversation.lastTurn?.state !== 'completed')) return
  if (pushOwnsAlert(link, computer.key)) return
  const target = { computer: computer.key, pairedAt: computer.pairedAt, conversation: conversation.id }
  const taskId = conversation.taskId
  if (ordinaryTask === undefined && taskId && !tasks.get(taskId) && !conversationWaiting(conversation) && !conversationAsking(conversation)) {
    if (completion && !tasks.isDeleted(taskId)) {
      const notice = { target, alert, title: conversation.title }
      const pending = taskNotices.get(taskId)
      if (pending) pending.push(notice)
      else taskNotices.set(taskId, [notice])
    }
    return
  }
  androidNotices.show(target, alert, conversation.title)
}

// The distributor answered for a computer: tell it, if it is the one connected.
onPushChanged((computerKey) => {
  const link = connection
  const computer = computerOf()
  if (link && computer?.key === computerKey) void syncPush(link, computer, false, () => connection === link).catch(() => {})
})

// Pushes turned on in settings: register with the computer connected now; others on connecting.
export async function pushTurnedOn(): Promise<void> {
  const computer = computerOf()
  const link = connection
  if (link && computer) await syncPush(link, computer, true, () => connection === link)
}

export async function pushTurnedOff(): Promise<void> {
  pushRevocation++
  if (routeTarget && 'pushed' in routeTarget && routeTarget.pushed) routeTarget = null
  await stopPush(connection)
}

// Everything again, from scratch: the list, the tasks, and each chat being looked at.
// What an open chat's conversation is now, where the list no longer carries it. One that cannot be
// read keeps the copy the page already shows.
async function rereadOpen(link: MobileConnection, id: string): Promise<void> {
  try {
    const conversation = await link.call('conversations.get', { id })
    if (connection === link && watched.has(id)) useSession.setState((state) => ({ conversations: { ...state.conversations, [id]: conversation } }))
  } catch {}
}

export async function refresh(): Promise<void> {
  const link = connection
  if (!link) return
  const id = ++refreshId
  useSession.setState({ listsReady: false })
  const merge = conversationUpdates.snapshot()
  try {
    const hasDefaultMode = link.welcome.features.includes('default-permission-mode')
    const hasProjectColors = link.welcome.features.includes('project-colors')
    const hasDisabledAgents = link.welcome.features.includes('mobile-disabled-agents')
    if (hasDefaultMode || hasProjectColors || hasDisabledAgents) {
      const revision = chatDefaultsRevision
      const defaults = await call('mobile.chatDefaults', {})
      if (defaults && connection === link && id === refreshId && revision === chatDefaultsRevision) {
        useSession.setState({
          ...(hasDefaultMode ? { defaultPermissionMode: defaults.defaultPermissionMode } : {}),
          ...(hasProjectColors ? { projectColors: normalizeProjectColors(defaults.projectColors ?? {}) } : {}),
          ...(hasDisabledAgents ? { disabledAgents: defaults.disabledAgents ?? [] } : {})
        })
      }
    }
    if (useSession.getState().welcome?.features.includes('provider-selection-v2')) {
      const providers = await link.call('modelProviders.list', {})
      if (connection === link) useSession.setState({ providers })
    }
    // Delegated members and waiting squad/group chat members too, so pending requests stay reachable after reconnect.
    const list = await link.call('conversations.list', {
      includeTasks: true,
      includeDelegates: true,
      ...(link.welcome.features.includes('waiting-members') ? { includeWaitingMembers: true } : {})
    })
    if (connection !== link || id !== refreshId) return
    const listed = merge(list)
    // An open chat stays while its page shows it: a member's leaves the snapshot once it no longer
    // waits, and the page would go blank. It is read again for what it is now.
    const current = useSession.getState().conversations
    const open = [...watched.keys()].flatMap((each) => { const kept = current[each]; return kept && !listed[each] ? [kept] : [] })
    useSession.setState({ conversations: open.length ? { ...Object.fromEntries(open.map((each) => [each.id, each])), ...listed } : listed })
    for (const each of open) void rereadOpen(link, each.id)
    const mergeTasks = taskUpdates.snapshot()
    const tasks = await link.call('tasks.list', {})
    if (connection !== link || id !== refreshId) return
    const byId = mergeTasks(tasks)
    useSession.setState({ tasks: byId, listsReady: true })
    for (const task of Object.values(byId)) showTaskNotices(task)
    await Promise.all([...watched.keys()].map((id) => loadChat(id)))
    saveCacheSoon()
  } catch (error) {
    if (connection === link) say(failure(error))
  }
  await Promise.all([loadUsage(link), loadRoutines(link, id)])
  await loadAgents(link)
}

// Apart from the rest too: the list of conversations does not wait on the agents.
async function loadAgents(link: MobileConnection): Promise<void> {
  if (!link.welcome.features.includes('agent-mobile')) return
  try {
    while (connection === link) {
      const revision = agentsRevision
      const agents = await link.call('agentProfiles.list', {})
      if (connection !== link) return
      if (revision !== agentsRevision) continue
      useSession.setState({ agents })
      return
    }
  } catch {}
}

async function loadRoutines(link: MobileConnection, refresh: number): Promise<void> {
  if (!link.welcome.features.includes('mobile-routines') || connection !== link) return
  const before = useSession.getState().routines
  try {
    const routines = await link.call('mobile.routines', {})
    if (connection === link && refresh === refreshId && useSession.getState().routines === before) useSession.setState({ routines })
  } catch (error) {
    if (connection === link && refresh === refreshId) say(failure(error))
  }
}

export function routineRuns(routineId: string, before: number | null, limit: number) {
  const link = connection
  if (!link?.welcome.features.includes('mobile-routines')) return Promise.resolve(null)
  return link.call('routines.runs', { routineId, before, limit }).then(
    (runs) => connection === link ? runs : null,
    () => null
  )
}

// One run started by hand, as the computer's "run once": a paused routine starts too, and core
// refuses it while the previous run is still at work. The phone keeps one request per routine in
// flight, so a second tap while the first is unanswered changes nothing.
const startingRoutines = new Set<string>()

export async function runRoutineNow(routineId: string): Promise<boolean> {
  const link = connection
  if (!link || !canOperate() || !link.welcome.features.includes('mobile-routine-run')) return false
  if (startingRoutines.has(routineId)) return false
  startingRoutines.add(routineId)
  try {
    return (await call('routines.runNow', { id: routineId })) !== null
  } finally {
    startingRoutines.delete(routineId)
  }
}

export async function openRoutineConversation(id: string): Promise<void> {
  const route = useNavigation.getState().stack.at(-1)
  if (!useSession.getState().conversations[id]) {
    const conversation = await call('conversations.get', { id })
    if (!conversation || useNavigation.getState().stack.at(-1) !== route) return
    useSession.setState((state) => ({ conversations: { ...state.conversations, [conversation.id]: conversation } }))
  }
  push({ name: 'chat', id })
}

// Apart from the rest: a computer that does not let phones read it still works without.
async function loadUsage(link: MobileConnection): Promise<void> {
  try {
    const usage = await link.call('usage.list', { windowKinds: [...USAGE_WINDOW_KINDS] })
    if (connection === link) useSession.setState({ usage })
  } catch {}
}

async function loadChat(id: string): Promise<void> {
  const link = connection
  if (!link) return
  const page = await link.call('conversations.watchChat', { id, limit: PAGE_LIMIT })
  if (connection !== link) return
  useSession.setState((state) => ({ chats: { ...state.chats, [id]: { items: page.items, before: page.before, truncated: page.truncated ?? false } }, deliveries: { ...state.deliveries, [id]: reconcileDeliveries(state.deliveries[id] ?? [], page.items) } }))
}

// Subscribe before the snapshot so a running member cannot revert to queued when the list arrives.
export function watchAgentCalls(id: string, receive: (calls: AgentCall[]) => void, failed: (message: string) => void): () => void {
  const link = connection
  if (!link) return () => {}
  if (!link.welcome.features.includes('mobile-agent-calls')) {
    failed(t('delegationsUnavailable'))
    return () => {}
  }
  let active = true
  const updates = new LiveListUpdates<AgentCall>()
  const merge = updates.snapshot()
  let latest: AgentCall[] = []
  const off = link.on('agentCalls.changed', ({ call }) => {
    if (!active || connection !== link || call.parentId !== id) return
    updates.changed(call)
    // Before the snapshot the list would hold only the members that changed.
    if (!updates.hasSnapshot) return
    latest = [...latest.filter((entry) => entry.id !== call.id), call]
    receive(latest)
  })
  void link.call('agentCalls.list', { id }).then((calls) => {
    if (active && connection === link) {
      latest = Object.values(merge(calls))
      receive(latest)
    }
  }).catch((error: unknown) => {
    if (active && connection === link) failed(failure(error))
  })
  return () => { active = false; off() }
}

// The tasks a conversation handed out, followed as watchAgentCalls follows its members.
export function watchTaskCalls(id: string, receive: (calls: TaskCall[]) => void): () => void {
  const link = connection
  if (!link || !link.welcome.features.includes('agent-mobile')) return () => {}
  let active = true
  const updates = new LiveListUpdates<TaskCall>()
  const merge = updates.snapshot()
  let latest: TaskCall[] = []
  const off = link.on('taskCalls.changed', ({ call }) => {
    if (!active || connection !== link || call.parentId !== id) return
    updates.changed(call)
    if (!updates.hasSnapshot) return
    latest = [...latest.filter((entry) => entry.id !== call.id), call]
    receive(latest)
  })
  void link.call('taskCalls.list', { id }).then((calls) => {
    if (active && connection === link) {
      latest = Object.values(merge(calls))
      receive(latest)
    }
  }).catch(() => {})
  return () => { active = false; off() }
}

export function agentsSupported(state: State = useSession.getState()): boolean {
  return state.welcome?.features.includes('agent-mobile') ?? false
}

// What a saved agent has on its hands; null where the computer cannot say.
export function agentWork(id: string): Promise<AgentWork | null> {
  return call('agentProfiles.work', { id })
}

// A conversation's to-dos while its chat is open: the list as read, then each change the computer
// sends. Subscribed before the read, so a change that overtakes it wins. A list that cannot be read
// is no list: the chat is what the page is for, so nothing is said.
export function watchTodos(id: string, receive: (groups: TodoGroup[]) => void): () => void {
  const link = connection
  if (!link || !todosShown(link.welcome.features)) return () => {}
  let active = true
  let changed = false
  const off = link.on('todos.changed', ({ conversationId, groups }) => {
    if (!active || connection !== link || conversationId !== id) return
    changed = true
    receive(groups)
  })
  void link.call('todos.list', { id }).then((groups) => {
    if (active && !changed && connection === link) receive(groups)
  }).catch(() => {})
  return () => { active = false; off() }
}

// Ticks one item, or a whole group with no item named; the answer is the list as it now stands,
// null where the computer refused, which the notice says.
export function checkTodo(id: string, groupId: string, itemId: string | null, done: boolean): Promise<TodoGroup[] | null> {
  return call('todos.check', { id, groupId, done, ...(itemId !== null ? { itemId } : {}) })
}

// Stops one piece of the conversation's background work, apart from the turn; true once the
// computer has passed it on. The work itself reports stopped in the chat.
export async function stopBackgroundWork(id: string, itemId: string): Promise<boolean> {
  return (await call('conversations.stopBackground', { id, itemId })) !== null
}

// Its home conversation: the one it has, or one the computer opens now. An older computer makes
// none for a phone and says so in the notice.
export async function openAgentHome(id: string): Promise<void> {
  const route = useNavigation.getState().stack.at(-1)
  const home = await call('agentProfiles.openHome', { id })
  if (!home || useNavigation.getState().stack.at(-1) !== route) return
  useSession.setState((state) => ({ conversations: { ...state.conversations, [home.id]: home } }))
  push({ name: 'chat', id: home.id })
}

// The user's answer to what a member or task asked its caller, given in the caller's place.
export async function replyToCaller(parentId: string, callId: string, questionId: string, answer: string): Promise<boolean> {
  return Boolean(await call('agentCalls.reply', { id: parentId, callId, questionId, answer, by: 'user' }))
}

// A handed-out task sent back from its acceptance card, with the user's word to its conversation.
export async function sendTaskBack(parentId: string, callId: string, text: string): Promise<boolean> {
  return Boolean(await call('taskCalls.message', { id: parentId, callId, text, by: 'user' }))
}

export async function openAgentCall(delegation: Pick<AgentCall, 'conversationId'>): Promise<void> {
  const route = useNavigation.getState().stack.at(-1)
  const child = await call('conversations.get', { id: delegation.conversationId })
  if (!child || useNavigation.getState().stack.at(-1) !== route) return
  useSession.setState((state) => ({ conversations: { ...state.conversations, [child.id]: child } }))
  push({ name: 'chat', id: child.id })
}

export async function watch(id: string): Promise<void> {
  watched.set(id, (watched.get(id) ?? 0) + 1)
  const at = opened.indexOf(id)
  if (at >= 0) opened.splice(at, 1)
  opened.push(id)
  try {
    await loadChat(id)
    saveCacheSoon()
  } catch (error) {
    say(failure(error))
  }
}

export function unwatch(id: string): void {
  const count = watched.get(id) ?? 0
  if (count > 1) {
    watched.set(id, count - 1)
    return
  }
  watched.delete(id)
  void connection?.call('conversations.unwatchChat', { id }).catch(() => {})
}

export async function loadOlder(id: string): Promise<void> {
  const link = connection
  const chat = useSession.getState().chats[id]
  if (!link || !chat?.before) return
  try {
    const page = await link.call('conversations.chatItems', { id, before: chat.before, limit: PAGE_LIMIT })
    if (connection !== link) return
    useSession.setState((state) => {
      const current = state.chats[id]
      if (!current) return {}
      return {
        chats: { ...state.chats, [id]: { items: prependChatItems(current.items, page.items), before: page.before, truncated: page.truncated ?? false } },
        deliveries: { ...state.deliveries, [id]: reconcileDeliveries(state.deliveries[id] ?? [], page.items) }
      }
    })
  } catch (error) {
    say(failure(error))
  }
}

function saveCacheSoon(): void {
  if (cacheTimer) clearTimeout(cacheTimer)
  cacheTimer = setTimeout(() => {
    const state = useSession.getState()
    if (!state.current || state.status === 'revoked') return
    const chats = Object.fromEntries(Object.entries(state.chats).map(([id, chat]) => [id, chat.items]))
    void writeCache(state.current, Object.values(state.conversations), chats, opened).catch(() => {})
  }, 1_000)
}

const DRAFT_SAVE_DELAY_MS = 350

function snapshotStoredDrafts(drafts: Readonly<Record<string, Draft>>): StoredDrafts {
  const now = Date.now()
  return Object.fromEntries(Object.entries(drafts).map(([id, draft]) => [id, { ...draft, updatedAt: draftTimes.get(id) ?? now }]))
}

function cancelPendingDrafts(computerKey?: string): void {
  if (computerKey && pendingDraftComputer !== computerKey) return
  if (draftTimer) {
    clearTimeout(draftTimer)
    draftTimer = null
  }
  pendingDraftComputer = null
}

function draftEpochOf(computerKey: string): number {
  return draftEpochs.get(computerKey) ?? 0
}

function enqueueDraftOp(computerKey: string, op: () => void | Promise<void>): Promise<void> {
  const next = (draftWrites.get(computerKey) ?? Promise.resolve()).then(op).catch(() => {})
  draftWrites.set(computerKey, next)
  void next.then(() => {
    if (draftWrites.get(computerKey) === next) draftWrites.delete(computerKey)
  })
  return next
}

function enqueueDropDrafts(computerKey: string): Promise<void> {
  cancelPendingDrafts(computerKey)
  draftEpochs.set(computerKey, draftEpochOf(computerKey) + 1)
  return enqueueDraftOp(computerKey, () => dropDrafts(computerKey))
}

function startDraftRestore(computerKey: string): void {
  const reading = (draftWrites.get(computerKey) ?? Promise.resolve())
    .then(() => readDrafts(computerKey)).catch((): StoredDrafts => ({}))
  draftRestore = { computerKey, reading, dirty: false }
}

function resetDraftTracking(): void {
  cancelPendingDrafts()
  draftTimes.clear()
  draftTouched.clear()
  draftRestore = null
}

function flushDraftsBeforeSwitch(): void {
  const state = useSession.getState()
  const restore = draftRestore
  if (restore?.computerKey === state.current && restore.dirty) {
    const edits = snapshotStoredDrafts(state.drafts)
    const touched = new Set(draftTouched)
    const epoch = draftEpochOf(restore.computerKey)
    // Queue before switching so returning to this computer reads the merged drafts.
    void enqueueDraftOp(restore.computerKey, async () => {
      const stored = await restore.reading
      if (draftEpochOf(restore.computerKey) !== epoch || forgetting.has(restore.computerKey)) return
      const untouched = Object.fromEntries(Object.entries(stored).filter(([id]) => !touched.has(id)))
      await writeDrafts(restore.computerKey, { ...untouched, ...edits })
    })
  } else if (pendingDraftComputer && pendingDraftComputer === state.current) {
    flushDraftsNow(pendingDraftComputer)
  }
}

function flushDraftsNow(computerKey?: string | null): void {
  const target = computerKey ?? pendingDraftComputer ?? useSession.getState().current
  if (draftTimer) {
    clearTimeout(draftTimer)
    draftTimer = null
  }
  pendingDraftComputer = null
  const state = useSession.getState()
  if (!target || forgetting.has(target) || state.status === 'revoked' || state.current !== target) return
  if (draftRestore?.computerKey === target) return
  const stored = snapshotStoredDrafts(state.drafts)
  const epoch = draftEpochOf(target)
  void enqueueDraftOp(target, () => {
    if (draftEpochOf(target) !== epoch || forgetting.has(target)) return
    return writeDrafts(target, stored)
  })
}

function saveDraftsSoon(immediate = false): void {
  const state = useSession.getState()
  const current = state.current
  if (!current || forgetting.has(current) || state.status === 'revoked') return
  if (draftRestore?.computerKey === current) {
    draftRestore.dirty = true
    return
  }
  if (immediate) {
    flushDraftsNow(current)
    return
  }
  pendingDraftComputer = current
  if (draftTimer) clearTimeout(draftTimer)
  draftTimer = setTimeout(() => {
    draftTimer = null
    flushDraftsNow(current)
  }, DRAFT_SAVE_DELAY_MS)
}

type ComposerMethod = 'mobile.draftCompletions' | 'conversations.searchFiles' | 'agentCalls.targets' | 'squadCalls.targets' | 'chatCommands.list'

// Lookups are optional while typing; a disconnected phone can keep editing its draft.
export async function composerLookup<M extends ComposerMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M> | null> {
  const link = connection
  if (!link || link.welcome.access !== 'operate') return null
  const feature = method === 'mobile.draftCompletions' ? 'mobile-draft-completions' : 'mobile-mentions'
  if (!link.welcome.features.includes(feature)) return null
  try {
    const result = await link.call(method, params)
    return connection === link ? result : null
  } catch (error) {
    console.info('[antumi] composer lookup failed', method, failure(error))
    return null
  }
}

export async function searchConversations(query: string): Promise<RpcResult<'conversations.search'> | null> {
  const link = connection
  if (!link) return null
  try {
    const hits = await link.call('conversations.search', { query, includeTasks: true, includeDelegates: true })
    return connection === link ? hits : null
  } catch {
    // The screen reports failures only for the query it still displays.
    return null
  }
}

async function call<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M> | null> {
  const link = connection
  if (!link) {
    say(t('offline'))
    return null
  }
  try {
    const result = await link.call(method, params)
    if (connection === link) touchOnline(link)
    return connection === link ? result : null
  } catch (error) {
    if (connection === link) say(failure(error))
    return null
  }
}

// A function of the current draft, so an upload finishing after the chat was left still lands.
export function setDraft(id: string, change: (draft: Draft) => Draft): void {
  let immediate = false
  useSession.setState((state) => {
    const previous = state.drafts[id] ?? EMPTY_DRAFT
    const next = change(previous)
    const drafts = { ...state.drafts }
    if (draftHasContent(next)) {
      drafts[id] = next
      draftTimes.set(id, Date.now())
      immediate = next.images !== previous.images || next.files !== previous.files
    } else {
      delete drafts[id]
      draftTimes.delete(id)
      immediate = true
    }
    draftTouched.add(id)
    return { drafts }
  })
  saveDraftsSoon(immediate)
}

export function setDraftText(id: string, text: string): void {
  setDraft(id, (draft) => ({
    ...draft, text, ...(draft.references ? { references: shiftChatReferences(draft.text, text, draft.references) } : {})
  }))
}

// While a turn runs, the message waits its turn (queue); otherwise the agent must be idle.
export async function send(id: string, text: string, images: readonly string[] = [], queue = false, references: readonly ChatReference[] = []): Promise<boolean> {
  if (images.length > MAX_CHAT_IMAGES) { say(t('draftImagesFull', { count: MAX_CHAT_IMAGES })); return false }
  return (await call('conversations.send', {
    id, text, ref: randomUUID(), ...(images.length ? { images: [...images] } : {}), ...(queue ? { queue: true } : {}), ...(references.length ? { references: [...references] } : {})
  })) !== null
}

// Keep requests ordered, including starting a stopped conversation, without holding the input.
const outgoing = new Map<string, Promise<void>>()
export function submitDraft(id: string, expandedText?: string, steer = false): void {
  const draft = useSession.getState().drafts[id] ?? EMPTY_DRAFT
  const files = draft.files ?? []
  if (!draft.text.trim() && !draft.images.length && files.length === 0) return
  if (draft.images.length > MAX_CHAT_IMAGES) { say(t('draftImagesFull', { count: MAX_CHAT_IMAGES })); return }
  if (files.length > MAX_CHAT_FILES) { say(t('draftFilesFull', { count: MAX_CHAT_FILES })); return }
  if (viewsOnly()) { say(t('viewOnly')); return }
  const { current: origin, status, conversations } = useSession.getState()
  const conversation = conversations[id]
  if (files.length > 0 && !conversation) return
  const computer = computerOf()
  const written = expandedText ?? draft.text.trim()
  const writtenReferences = expandedText === undefined ? chatReferencesIn(draft.text, written, draft.references) : shiftChatReferences(draft.text, written, draft.references ?? [])
  const composed = files.length > 0 && conversation ? appendUploadedFiles(written, files, conversation.agent) : { text: written, references: [] }
  const references = [...writtenReferences, ...composed.references]
  const message: ChatDelivery = { ref: randomUUID(), text: composed.text, images: [...draft.images], ...(references.length ? { references } : {}), at: Date.now(), phase: 'sending', error: null }
  const submittedOn = connection
  useSession.setState((state) => ({ deliveries: { ...state.deliveries, [id]: [...(state.deliveries[id] ?? []), message] } }))
  setDraft(id, () => EMPTY_DRAFT)
  const update = (phase: ChatDelivery['phase'], error: string | null, uncertain = false) => {
    useSession.setState((state) => ({ deliveries: { ...state.deliveries, [id]: reconcileDeliveries((state.deliveries[id] ?? []).map((each) => each.ref === message.ref ? { ...each, phase, error, uncertain } : each), state.chats[id]?.items ?? []) } }))
  }
  const delivery = (outgoing.get(id) ?? Promise.resolve()).then(async () => {
    const link = submittedOn ?? (!steer && status === 'connecting' ? await waitForLink(computer) : null)
    if (useSession.getState().current !== origin || !useSession.getState().deliveries[id]?.some((each) => each.ref === message.ref)) return
    let submitting = false
    try {
      if (!link || connection !== link) throw new Error(t('offline'))
      if (link.welcome.access !== 'operate') throw new Error(t('viewOnly'))
      const { conversations, tasks } = useSession.getState()
      const conversation = conversations[id]
      const task = conversation?.taskId ? tasks[conversation.taskId] : undefined
      const stopped = conversation && (!conversation.sessionId || conversation.chat === null)
      if (!steer && conversation?.taskId && (stopped || conversation.planOnly || (task && task.status !== 'running'))) {
        if (!link.welcome.features.includes('mobile-task-chat-resume')) throw new Error(t('taskChatUpgrade'))
        const resumed = await link.call('tasks.resumeChat', { id: conversation.taskId })
        if (connection !== link) throw new Error(t('offline'))
        if (resumed.conversationId !== id) throw new Error(t('taskChatOpenFromTask'))
        useSession.setState((state) => ({ tasks: { ...state.tasks, [resumed.id]: resumed } }))
      } else if (!steer && stopped) {
        const resumed = await link.call('conversations.continue', { id })
        if (connection !== link) throw new Error(t('offline'))
        useSession.setState((state) => ({ conversations: { ...state.conversations, [id]: resumed } }))
      }
      if (connection !== link) throw new Error(t('offline'))
      submitting = true
      await link.call('conversations.send', {
        id, ref: message.ref, text: message.text, images: message.images.map((image) => image.id),
        ...(steer ? { steer: true } : { queue: true }),
        ...(message.references?.length && link.welcome.features.includes('chat-references') ? { references: message.references } : {})
      })
      if (useSession.getState().current === origin) update('sent', null)
    } catch (error) {
      if (useSession.getState().current !== origin) return
      const uncertain = submitting && (!(error instanceof RpcError) || error.code === RPC_ERROR.internal || error.reason === 'delivery-uncertain')
      update('failed', failure(error), uncertain)
      if (link && !uncertain) {
        say(failure(error))
        restoreDelivery(id, message.ref)
      }
    }
  }).finally(() => { if (outgoing.get(id) === delivery) outgoing.delete(id) })
  outgoing.set(id, delivery)
}

export function restoreDelivery(id: string, ref: string): void {
  const { drafts, deliveries } = useSession.getState()
  const pending = deliveries[id] ?? []
  const message = pending.find((each) => each.ref === ref && each.phase === 'failed' && !each.uncertain)
  if (!message) return
  const draft = drafts[id] ?? EMPTY_DRAFT
  const images = [...new Map([...draft.images, ...message.images].map((image) => [image.id, image])).values()]
  if (images.length > MAX_CHAT_IMAGES) { say(t('restoreImagesFull')); return }
  const files = [...new Map([...(draft.files ?? []), ...uploadedFiles(message.references)].map((file) => [file.path, file])).values()]
  if (files.length > MAX_CHAT_FILES) { say(t('restoreFilesFull', { count: MAX_CHAT_FILES })); return }
  const restoredText = textWithoutUploadedFiles(message.text, message.references)
  const prefix = draft.text && restoredText ? draft.text + '\n' : draft.text
  const references = [...(draft.references ?? []), ...(message.references ?? []).filter((reference) => reference.target.kind !== 'file' || !reference.target.uploaded).map((reference) => ({
    ...reference, start: reference.start + prefix.length, end: reference.end + prefix.length
  }))]
  useSession.setState({
    drafts: { ...drafts, [id]: { text: prefix + restoredText, images, ...(files.length ? { files } : {}), ...(references.length ? { references } : {}) } },
    deliveries: { ...deliveries, [id]: pending.filter((each) => each.ref !== ref) }
  })
  draftTimes.set(id, Date.now())
  draftTouched.add(id)
  saveDraftsSoon(true)
}

export async function synchronizeDelivery(id: string, ref: string): Promise<void> {
  const link = connection
  if (!link) { say(t('offline')); return }
  try {
    await loadChat(id)
    while (connection === link) {
      const { chats, deliveries } = useSession.getState()
      const delivery = deliveries[id]?.find((entry) => entry.ref === ref)
      if (!delivery) return
      const item = chats[id]?.items.find((entry) => entry.kind === 'user' && entry.id === `u:${ref}`)
      if (item?.kind === 'user' && item.delivery === 'undelivered') {
        useSession.setState((state) => ({ deliveries: { ...state.deliveries, [id]: (state.deliveries[id] ?? []).map((entry) => entry.ref === ref ? { ...entry, uncertain: false, error: null } : entry) } }))
        return
      }
      const before = chats[id]?.before
      if (item || !before) return
      await loadOlder(id)
      if (useSession.getState().chats[id]?.before === before) return
    }
  } catch (error) {
    if (connection === link) say(failure(error))
  }
}

export async function cancelQueued(id: string, ref: string): Promise<void> {
  await call('conversations.cancelQueued', { id, ref })
}

export async function releaseQueued(id: string, ref: string, now = false): Promise<void> {
  await call('conversations.sendQueued', { id, ref, ...(now ? { now: true } : {}) })
}

export async function respond(id: string, requestId: string, decision: ChatDecision, extra: { choice?: string; mode?: ChatPermissionMode; answers?: Record<string, string[]> } = {}): Promise<boolean> {
  const done = await call('conversations.respond', { id, requestId, decision, ...extra })
  // Answered elsewhere meanwhile: the chat as it stands now.
  if (done === null && watched.has(id)) void loadChat(id).catch(() => {})
  return done !== null
}

// A turn the connection to its agent dropped, sent again; core stops it first where it still runs.
export async function retryTurn(id: string, stageId: string, itemId: string, syncOnly = false): Promise<void> {
  if (connection) {
    if (useSession.getState().conversations[id]?.taskId && !connection.welcome.features.includes('task-turn-retry')) {
      say(t('taskChatRetryUpgrade'))
      return
    }
    if (syncOnly && !connection.welcome.features.includes('chat-turn-retry-receipt')) {
      say(t('incompatibleResponse'))
      return
    }
  }
  await call('conversations.retryTurn', { id, stageId, itemId, ...(syncOnly ? { syncOnly } : {}) })
}

export async function interrupt(id: string): Promise<void> {
  await call('conversations.interrupt', { id })
}

export async function archiveConversation(id: string): Promise<boolean> {
  return (await call('conversations.setArchived', { id, archived: true })) !== null
}

// Taking an archive back, as the list's undo does.
export async function unarchiveConversation(id: string): Promise<boolean> {
  return (await call('conversations.setArchived', { id, archived: false })) !== null
}

export async function deleteConversation(id: string): Promise<boolean> {
  const removed = (await call('conversations.delete', { id })) !== null
  if (removed) {
    let hadDraft = false
    useSession.setState((state) => {
      if (!(id in state.drafts)) return {}
      hadDraft = true
      const { [id]: _gone, ...drafts } = state.drafts
      return { drafts }
    })
    draftTimes.delete(id)
    draftTouched.add(id)
    if (hadDraft) saveDraftsSoon(true)
  }
  return removed
}

// A free conversation, as the computer's list pins it: the row moves to the pinned section.
export async function setConversationPinned(id: string, pinned: boolean): Promise<boolean> {
  const changed = await call('conversations.setPinned', { id, pinned })
  if (changed) useSession.setState((state) => ({ conversations: { ...state.conversations, [id]: changed } }))
  return changed !== null
}

export async function continueChat(id: string): Promise<void> {
  await call('conversations.continue', { id })
}

export async function switchProvider(id: string, modelProvider: string | null): Promise<void> {
  const changed = await call('conversations.setModelProvider', { id, modelProvider })
  if (changed) useSession.setState((state) => ({ conversations: { ...state.conversations, [id]: changed } }))
}

export async function rememberProvider(agent: AgentKind, modelProvider: string | null): Promise<void> {
  const state = useSession.getState()
  const computer = state.current ?? ''
  const defaults = state.settings.defaultProviders ?? {}
  const settings = { ...state.settings, defaultProviders: { ...defaults, [computer]: { ...defaults[computer], [agent]: modelProvider } } }
  useSession.setState({ settings })
  await saveSettings(settings)
}

export async function setOption(id: string, option: ChatOption, value: string): Promise<boolean> {
  return (await call('conversations.setOption', { id, option, value })) !== null
}

export async function projectFolders(path?: string) {
  if (!connection) throw new Error(t('offline'))
  return connection.call('mobile.projectFolders', { path })
}

export async function recentProjects(): Promise<string[]> {
  return (await call('projects.recent', {})) ?? []
}

function keepTask(task: Task): void {
  useSession.setState((state) => ({ tasks: { ...state.tasks, [task.id]: task } }))
}

// A task in recent projects, the first its primary, for the computer's agent to plan or carry out once started.
// permissionMode: the mode it runs in when started; left out, it plans first (task-start.ts).
export async function createTask(options: { title: string; details: string; repos: readonly string[]; agent: AgentKind; modelProvider?: string | null; model?: string; effort?: string; permissionMode?: ChatPermissionMode; images?: readonly { id: string; name: string }[] }): Promise<Task | null> {
  const launch = { modelProvider: options.modelProvider ?? null, model: options.model ?? null, effort: options.effort ?? null, ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}) }
  const images = options.images ?? []
  const task = await call('tasks.create', { title: options.title, ...(options.details ? { details: options.details } : {}), repos: [...options.repos], agent: options.agent, launch, ...(images.length ? { images: [...images] } : {}) })
  if (task) keepTask(task)
  return task
}

// allowBypass as from the computer: a task kept in that mode was set so there.
export async function startTask(task: Task, mode: ChatPermissionMode): Promise<Task | null> {
  const started = await call('tasks.start', { id: task.id, allowBypass: true, permissionMode: mode })
  if (started) keepTask(started)
  return started
}

export async function finishTask(id: string): Promise<boolean> {
  const task = await call('tasks.move', { id, status: 'done' })
  if (task) keepTask(task)
  return task !== null
}

export async function cancelTask(id: string): Promise<boolean> {
  const task = await call('tasks.cancel', { id })
  if (task) keepTask(task)
  return task !== null
}

// Whether a project is a git repo, which a worktree needs. Null when the computer cannot say, as one
// from before phones could ask; the choice then stays offered.
export async function isGitProject(path: string): Promise<boolean | null> {
  try {
    return (await connection?.call('projects.branches', { path }))?.git ?? null
  } catch {
    return null
  }
}

export async function readyAgents() {
  const link = connection
  if (!link) return null
  const hasDisabledAgents = link.welcome.features.includes('mobile-disabled-agents')
  const needDefaults = hasDisabledAgents && useSession.getState().disabledAgents === undefined
  const revision = chatDefaultsRevision
  const [environment, defaults] = await Promise.all([
    call('system.environment', {}),
    needDefaults ? call('mobile.chatDefaults', {}) : Promise.resolve(undefined)
  ])
  if (!environment || connection !== link) return null
  if (needDefaults && !defaults && useSession.getState().disabledAgents === undefined) return null
  if (defaults && revision === chatDefaultsRevision && useSession.getState().disabledAgents === undefined) {
    useSession.setState({ disabledAgents: defaults.disabledAgents ?? [] })
  }
  const disabled = useSession.getState().disabledAgents ?? defaults?.disabledAgents ?? []
  const providers = useSession.getState().providers
  return AGENT_KINDS.flatMap((agent) => {
    const readiness = agentReadiness(agent, environment, disabled, providers)
    if (!['ready', 'unknown-auth', 'authorize-on-use'].includes(readiness.state)) return []
    const backend = environment.checks.find((check) => check.tool === agent)?.runtime?.active ?? null
    return [{ agent, backend }]
  })
}

// The way the desktop opens one: made without starting, started, then the first message.
// The models an agent offers a new chat; null when the computer cannot say, and the start then
// takes the agent's own.
// With a provider, the models it serves the agent; one that does not serve it leaves the agent on
// its own account, as core routes a handoff.
export async function agentCatalog(agent: AgentKind, modelProvider?: string | null): Promise<ChatCatalog | null> {
  return requestModelCatalog((params) => connection?.call('conversations.chatCatalog', params) ?? Promise.resolve(null), agent, modelProvider)
}

// Whether the computer takes a handoff from a phone.
export function canHandOff(): boolean {
  return canOperate() && (useSession.getState().welcome?.features.includes('mobile-handoff') ?? false)
}

// The chat goes on with another agent, which is handed what was said and the note. A running turn
// is stopped for it only with stopRunning; allowBypass as from the computer. A model or effort left
// out goes back to the agent's default, as shown, not to what it last ran here.
export async function handOff(id: string, options: {
  agent: AgentKind; note: string; stopRunning: boolean; permissionMode: ChatPermissionMode; model?: string; effort?: string; modelProvider?: string | null
}): Promise<boolean> {
  const done = await call('conversations.handoff', {
    id, agent: options.agent, note: options.note, stopRunning: options.stopRunning, allowBypass: true,
    permissionMode: options.permissionMode, model: options.model ?? null, effort: options.effort ?? null, ...(options.modelProvider !== undefined ? { modelProvider: options.modelProvider } : {})
  })
  if (done) useSession.setState((state) => ({ conversations: { ...state.conversations, [done.id]: done } }))
  return done !== null
}

// A model or effort left out is the agent's own default. allowBypass as from the computer, which
// still refuses bypass where its settings have it off.
// files: picked on the phone, put in the conversation's folder once it is made and before it
// starts. One that cannot be takes the conversation away again, so backing out of the error leaves
// nothing half made.
export async function startConversation(options: {
  agent: Conversation['agent']; projectPaths: readonly string[]; worktree: boolean; text: string; images: readonly string[]
  files?: readonly { name: string; read: () => Promise<Uint8Array> }[]
  permissionMode: ChatPermissionMode; model?: string; effort?: string; modelProvider?: string | null; serviceTier?: string
}): Promise<string | null> {
  if (connection && useSession.getState().defaultPermissionMode === undefined) return null
  const computer = computerOf()
  const created = await call('conversations.create', {
    agent: options.agent, projectPaths: [...options.projectPaths], deferStart: true, allowBypass: true, permissionMode: options.permissionMode,
    ...(options.modelProvider ? { modelProvider: options.modelProvider } : {}),
    ...(options.model ? { model: options.model } : {}), ...(options.effort ? { effort: options.effort } : {}), ...(options.worktree ? { worktree: true } : {}),
    ...(options.serviceTier ? { serviceTier: options.serviceTier } : {})
  })
  if (!created) return null
  const uploaded: UploadedFile[] = []
  for (const file of options.files ?? []) {
    let done: UploadedFile | null = null
    try {
      done = computer ? await uploadFile(await file.read(), file.name, created.id, computer) : null
    } catch {
      say(t('filePickFailed'))
    }
    if (!done) {
      await call('conversations.delete', { id: created.id })
      return null
    }
    uploaded.push(done)
  }
  useSession.setState((state) => ({ conversations: { ...state.conversations, [created.id]: created } }))
  if (!(await call('conversations.continue', { id: created.id }))) return created.id
  const composed = appendUploadedFiles(options.text, uploaded, options.agent)
  await send(created.id, composed.text, options.images, false, composed.references)
  return created.id
}

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text)
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

type ImageLoad = { link: MobileConnection; loading: Promise<string | null> }
const imageLoads = new Map<string, ImageLoad>()
const imageUris = new Map<string, string>()
const MAX_CACHED_IMAGE_CHARS = 24 * 1024 * 1024
const MAX_CACHED_IMAGES = 64

function rememberImage(id: string, uri: string): void {
  imageUris.delete(id)
  imageUris.set(id, uri)
  let size = 0
  for (const value of imageUris.values()) size += value.length
  for (const [oldest, value] of imageUris) {
    if (imageUris.size <= MAX_CACHED_IMAGES && size <= MAX_CACHED_IMAGE_CHARS) break
    imageUris.delete(oldest)
    size -= value.length
  }
}

function clearImages(): void {
  imageLoads.clear()
  imageUris.clear()
}

export async function uploadImage(base64: string, computer = computerOf()): Promise<AttachmentInfo | null> {
  if (!computer || !isCurrentPairing(computer)) return null
  const link = await waitForLink(computer)
  if (!isCurrentPairing(computer)) return null
  if (!link || connection !== link) { say(t('offline')); return null }
  if (link.welcome.access !== 'operate') { say(t('viewOnly')); return null }
  try {
    const bytes = fromBase64(base64)
    const uploadId = await uploadChunks(link, bytes)
    const info = await link.call('attachments.commit', { uploadId })
    if (!isCurrentPairing(computer)) return null
    // Core may strip metadata. If it did, the preview and photo export need the stored bytes.
    if (info.size === bytes.length) rememberImage(info.id, 'data:' + info.mime + ';base64,' + base64)
    touchOnline(link)
    return info
  } catch (error) {
    if (isCurrentPairing(computer)) say(failure(error))
    return null
  }
}

// A picked file into the conversation's folder on its computer, where its agent can read it.
export async function uploadFile(bytes: Uint8Array, name: string, conversationId: string, computer = computerOf()): Promise<UploadedFile | null> {
  if (!computer || !isCurrentPairing(computer)) return null
  if (bytes.byteLength > MAX_ATTACHMENT_BYTES) { say(t('fileTooLarge', { size: `${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB` })); return null }
  const link = await waitForLink(computer)
  if (!isCurrentPairing(computer)) return null
  if (!link || connection !== link) { say(t('offline')); return null }
  if (link.welcome.access !== 'operate') { say(t('viewOnly')); return null }
  const keptName = name.trim().slice(0, 255) || t('file')
  try {
    const uploadId = await uploadChunks(link, bytes)
    const info = await link.call('attachments.commitFile', { uploadId, conversationId, name: keptName })
    if (!isCurrentPairing(computer)) return null
    touchOnline(link)
    return { path: info.path, name: keptName, size: info.size }
  } catch (error) {
    if (isCurrentPairing(computer)) say(failure(error))
    return null
  }
}

async function uploadChunks(link: MobileConnection, bytes: Uint8Array): Promise<string> {
  const { uploadId } = await link.call('attachments.begin', { size: bytes.length })
  // All chunks must belong to the connection that began the upload.
  for (let offset = 0; offset < bytes.length; offset += ATTACHMENT_CHUNK_BYTES) {
    const data = toBase64(bytes.subarray(offset, offset + ATTACHMENT_CHUNK_BYTES))
    await link.call('attachments.append', { uploadId, offset, data })
  }
  return uploadId
}

// Keep completed images for this computer. An offline miss or an older link's download
// must not take the place of the next connection's read.
export function imageUri(id: string): Promise<string | null> {
  const uri = imageUris.get(id)
  if (uri) {
    imageUris.delete(id)
    imageUris.set(id, uri)
    return Promise.resolve(uri)
  }
  const link = connection
  if (!link) return Promise.resolve(null)
  const known = imageLoads.get(id)
  if (known?.link === link) return known.loading
  const loading = (async () => {
    const info = await link.call('attachments.stat', { id })
    if (connection !== link || info.size === 0 || info.size > MAX_ATTACHMENT_BYTES) return null
    const bytes = new Uint8Array(info.size)
    for (let offset = 0; offset < info.size; offset += ATTACHMENT_CHUNK_BYTES) {
      const length = Math.min(ATTACHMENT_CHUNK_BYTES, info.size - offset)
      const { data } = await link.call('attachments.read', { id, offset, length })
      const part = fromBase64(data)
      if (part.length !== length) return null
      bytes.set(part, offset)
    }
    return connection === link ? 'data:' + info.mime + ';base64,' + toBase64(bytes) : null
  })().catch(() => null).then((uri) => {
    if (imageLoads.get(id) === load) {
      imageLoads.delete(id)
      if (uri) rememberImage(id, uri)
    }
    return uri
  })
  const load: ImageLoad = { link, loading }
  imageLoads.set(id, load)
  return loading
}

export function discardImageUri(id: string, uri: string): void {
  if (imageUris.get(id) === uri) imageUris.delete(id)
}

// Pairing: the handshake, then the user's answer on the computer; the code to show meanwhile.
export async function pair(text: string, onCode: (code: string) => void, route: Extract<Route, { name: 'pair' }>, screen?: AbortSignal): Promise<string | null> {
  const code = decodePairingCode(text)
  if (!code) return t('notAPairingCode')
  if (!key) return t('notAPairingCode')
  if (forgetting.has(code.key) || screen?.aborted || useNavigation.getState().stack.at(-1) !== route) return t('pairingCancelled')
  pairing?.cancel()
  const abort = new AbortController()
  const cancel = () => {
    if (pairing === pending) pairing = null
    abort.abort()
  }
  const pending = { computer: code.key, cancel }
  pairing = pending
  const unwatch = useNavigation.subscribe(({ stack }) => { if (stack.at(-1) !== route) cancel() })
  screen?.addEventListener('abort', cancel, { once: true })
  try {
    const link = await connectMobile({
      urls: computerUrls({ hosts: code.hosts, port: code.port, bridges: code.bridges ?? [] }), mode: 'pair', staticKey: key, computerKey: base64Url.decode(code.key),
      pairing: { id: code.pairing, psk: base64Url.decode(code.psk) }, hello: hello(),
      onPairingCode: (value) => { if (pairing === pending) onCode(value) }, unsupportedItemText: t('unsupported'),
      signal: abort.signal, schedule: scheduleLink
    })
    if (pairing !== pending) {
      link.close()
      return t('pairingCancelled')
    }
    pairing = null
    clearConversationNotices()
    const previous = computerOf()
    if (previous && previous.key !== code.key) {
      const pairing = offlinePairing(previous)
      computerNotices.clear(pairing)
      offline.suspend(pairing)
    }
    const replaced = useSession.getState().computers.find((each) => each.key === code.key)
    if (replaced) discardOfflineNotice(replaced)
    clearOfflineTimer()
    closeLink()
    stopBackground()
    clearImages()
    const computer: Computer = {
      key: code.key, name: link.welcome.computer, port: code.port, hosts: code.hosts, bridges: code.bridges ?? [], deviceId: link.welcome.deviceId,
      access: link.welcome.access, pairedAt: Math.max(Date.now(), (replaced?.pairedAt ?? 0) + 1), lastOnlineAt: Date.now(),
      // A new pairing starts with its own choices; no other computer's notice follows it.
      offlineAlerts: false, offlineRecovery: false,
      // How to reach this computer, and the name this phone gave it, do not change with a new
      // pairing of the same computer.
      ssh: replaced?.ssh, customName: replaced?.customName
    }
    void updateComputers((computers) => [computer, ...computers.filter((each) => each.key !== code.key)]).catch(() => say(t('settingsSaveFailed')))
    watched.clear()
    opened.length = 0
    flushDraftsBeforeSwitch()
    resetDraftTracking()
    if (replaced?.paused === 'revoked') void enqueueDropDrafts(code.key)
    useSession.setState({ current: code.key, status: 'connecting', welcome: null, conversations: {}, routines: null, tasks: {}, chats: {}, providers: [], defaultPermissionMode: null, projectColors: {}, disabledAgents: [], usage: null, agents: null, drafts: {}, deliveries: {} })
    startBackgroundConnection()
    if (mayConnect()) void connected(link, computer)
    else {
      link.close()
      useSession.setState({ status: 'offline' })
    }
    reset({ name: 'conversations' })
    return null
  } catch (error) {
    if (abort.signal.aborted) return t('pairingCancelled')
    const reason = error instanceof MobileConnectError ? error.message : error instanceof Error ? error.message : String(error)
    return t('pairingFailed', { reason })
  } finally {
    unwatch()
    screen?.removeEventListener('abort', cancel)
    if (pairing === pending) pairing = null
  }
}

// Add a computer by SSH: the server helper starts an installed backend, opens a pairing, and
// confirms it from a detached process while the phone finishes the Noise handshake on the tunnel.
export type SshPairStep = 'opening' | 'helper' | 'pairing'

export async function pairOverSsh(config: SshConfig, access: 'operate' | 'view', passwords: { endpoint?: string; jump?: string } = {}, onStep?: (step: SshPairStep) => void): Promise<void> {
  const staticKey = key
  if (!staticKey) throw new SshPairingError('ERR_NO_KEY', 'This phone has no key yet')
  sshPairing = true
  const owner = generation
  const abort = new AbortController()
  handshake = abort
  let sshTunnel: SshTunnelInfo | null = null
  let kept = false
  try {
    onStep?.('opening')
    sshTunnel = await openSshTunnel(config, passwords)
    if (generation !== owner) throw new SshPairingError('ERR_CANCELLED', 'connection cancelled')
    onStep?.('helper')
    const result = await runSshHelper(sshTunnel.id, 'pair', access, 90_000)
    const events = helperEvents(result.stdout)
    const uri = pairingUri(events)
    if (!uri) {
      const problem = helperFailure(events)
      if (problem) throw new SshPairingError(problem.code, problem.message)
      throw new SshPairingError('ERR_HELPER', result.stderr.trim() || 'The phone helper did not return a pairing link')
    }
    const code = decodePairingCode(uri)
    if (!code) throw new SshPairingError('ERR_PAIRING_LINK', 'The pairing link from the server is not valid')
    onStep?.('pairing')
    const link = await connectMobile({
      urls: [tunnelUrl(sshTunnel.localPort)],
      mode: 'pair',
      staticKey,
      computerKey: base64Url.decode(code.key),
      pairing: { id: code.pairing, psk: base64Url.decode(code.psk) },
      hello: hello(),
      unsupportedItemText: t('unsupported'),
      signal: abort.signal,
      schedule: scheduleLink
    })
    if (generation !== owner) {
      link.close()
      throw new SshPairingError('ERR_CANCELLED', 'connection cancelled')
    }
    // Paired: from here the link is this session's, and a slow refresh must not hold the flag.
    sshPairing = false
    handshake = null
    clearConversationNotices()
    const previous = computerOf()
    if (previous && previous.key !== code.key) {
      const pairing = offlinePairing(previous)
      computerNotices.clear(pairing)
      offline.suspend(pairing)
    }
    const replaced = useSession.getState().computers.find((each) => each.key === code.key)
    if (replaced) discardOfflineNotice(replaced)
    clearOfflineTimer()
    closeLink()
    stopBackground()
    clearImages()
    // closeLink above closes the old tunnel; only now does the new one become the current one.
    tunnel = sshTunnel
    kept = true
    const computer: Computer = {
      key: code.key, name: link.welcome.computer, port: code.port, hosts: code.hosts, bridges: code.bridges ?? [], deviceId: link.welcome.deviceId,
      access: link.welcome.access, pairedAt: Math.max(Date.now(), (replaced?.pairedAt ?? 0) + 1), lastOnlineAt: Date.now(),
      offlineAlerts: false, offlineRecovery: false,
      // Core's pairing link names the port its gateway actually listens on; the name this phone
      // gave the computer survives a new pairing of the same one.
      ssh: { ...config, gatewayPort: code.port }, customName: replaced?.customName
    }
    // The typed password serves this process's reconnects; when the form asked to save it, the
    // native store keeps it too. A blank field leaves an already saved password alone.
    if (config.endpoint.auth.kind === 'password') {
      if (config.endpoint.auth.save) {
        if (passwords.endpoint) await saveSshPassword(config.endpoint, passwords.endpoint).catch(() => {})
      } else {
        await forgetSshPassword(config.endpoint).catch(() => {})
      }
    }
    if (config.jump?.auth.kind === 'password') {
      if (config.jump.auth.save) {
        if (passwords.jump) await saveSshPassword(config.jump, passwords.jump).catch(() => {})
      } else {
        await forgetSshPassword(config.jump).catch(() => {})
      }
    }
    setSshPasswords(code.key, { endpoint: passwords.endpoint || undefined, jump: passwords.jump || undefined })
    void updateComputers((computers) => [computer, ...computers.filter((each) => each.key !== code.key)]).catch(() => say(t('settingsSaveFailed')))
    watched.clear()
    opened.length = 0
    flushDraftsBeforeSwitch()
    resetDraftTracking()
    if (replaced?.paused === 'revoked') void enqueueDropDrafts(code.key)
    useSession.setState({ current: code.key, status: 'connecting', welcome: null, conversations: {}, routines: null, tasks: {}, chats: {}, providers: [], defaultPermissionMode: null, projectColors: {}, usage: null, drafts: {}, deliveries: {} })
    startBackgroundConnection()
    if (mayConnect()) void connected(link, computer)
    else {
      link.close()
      useSession.setState({ status: 'offline' })
    }
  } catch (error) {
    if (sshTunnel && !kept) void closeSshTunnel(sshTunnel.id).catch(() => {})
    handshake = null
    throw error
  } finally {
    sshPairing = false
  }
}

async function unregisterPush(link: MobileConnection): Promise<void> {
  if (!link.welcome.features.includes('mobile-push')) return
  let cancelDeadline = () => {}
  const deadline = new Promise<void>((resolve) => { cancelDeadline = scheduleLink(resolve, 10_000) })
  try {
    await Promise.race([link.call('mobile.setPush', { subscription: null }).catch(() => {}), deadline])
  } finally {
    cancelDeadline()
  }
}

// A label only this phone uses: the computer keeps calling itself whatever it does.
export async function renameComputer(computerKey: string, name: string): Promise<void> {
  const label = name.trim()
  if (!label) return
  await updateComputers((computers) => computers.map((each) => each.key === computerKey ? { ...each, customName: label } : each))
  const computer = useSession.getState().computers.find((each) => each.key === computerKey)
  if (computer) void configureComputerPush(computer).catch(() => {})
}

export async function forget(computerKey: string, options: { revoke?: boolean } = {}): Promise<boolean> {
  if (forgetting.has(computerKey)) return false
  forgetting.add(computerKey)
  const current = useSession.getState().current === computerKey
  if (pairing?.computer === computerKey) pairing.cancel()
  const computer = useSession.getState().computers.find((each) => each.key === computerKey)
  // A phone may remove its own device from the computer before the link goes; the computer closes
  // this link right after answering, so a missing answer counts as failure.
  let revoked = true
  if (options.revoke) {
    revoked = false
    const revoking = current ? connection : null
    if (revoking && computer?.deviceId && revoking.welcome.features.includes('mobile-self-revoke')) {
      let cancelDeadline = () => {}
      const deadline = new Promise<boolean>((resolve) => { cancelDeadline = scheduleLink(() => resolve(false), 5_000) })
      try {
        revoked = await Promise.race([
          revoking.call('mobile.revoke', { deviceId: computer.deviceId }).then(() => true, () => false),
          deadline
        ])
      } finally {
        cancelDeadline()
      }
    }
  }
  // Keep the old transport only long enough to unregister on the computer.
  const link = current ? detachLink() : null
  const closed = link ? unregisterPush(link).finally(() => link.close()) : undefined
  // Closing can finish before the queued write. Observe failures until the final await.
  void closed?.catch(() => {})
  try {
    clearConversationNotices(computerKey)
    if (computer) discardOfflineNotice(computer)
    if (current) {
      clearOfflineTimer()
      stopBackground()
      clearImages()
      resetDraftTracking()
      useSession.setState({ current: null, status: 'idle', welcome: null, conversations: {}, routines: null, tasks: {}, chats: {}, providers: [], defaultPermissionMode: null, projectColors: {}, disabledAgents: [], usage: null, agents: null, drafts: {}, deliveries: {} })
    }
    sshPasswords.delete(computerKey)
    const saved = updateComputers((computers) => computers.filter((each) => each.key !== computerKey))
    let dropped: Promise<void> | undefined
    try {
      forgetPush(computerKey)
      dropCache(computerKey)
      dropped = enqueueDropDrafts(computerKey)
    } finally {
      try {
        await dropped
      } finally {
        await saved
      }
    }
  } finally {
    try {
      await closed
    } finally {
      forgetting.delete(computerKey)
    }
  }
  return revoked
}

export function dismissNotice(): void {
  useSession.setState({ notice: null })
}
