import { execFile, fork, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { chmod, mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { homedir, hostname, networkInterfaces } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MOBILE_PROTOCOL_VERSION,
  base64Url,
  encodeChatLink,
  conversationAlert,
  conversationWaiting,
  waitingCount,
  encodePairingCode,
  type Conversation,
  type ConversationAlert,
  type MobileAccess,
  type MobileGatewayState,
  type MobilePairing,
  type MobilePlatform,
  type MobilePushPayload,
  type MobilePushSubscription,
  type MobileRelaySetup,
  type MobileWebPushSubscription,
  type MobileComputerPush,
  type MobileOfflinePreferences,
  type MobileFailurePush,
  type WorkFailureNotice,
  type TaskReviewNotice,
  quotaAlertText, quotaTarget, type QuotaAlert, type MobileQuotaPush,
  type MobileTaskReviewPush,
  type MobileStatus
} from '@antumi/protocol'
import { generateKeyPair, keyPairFromPrivate, mobileDeviceId, type NoiseKeyPair } from '@antumi/protocol/mobile'
import { GatewayToCore, type CoreToGateway } from './gateway-ipc'
import { isPrivateAddress } from './gateway'
import { bridgeInstallScript, readBridgeBundle } from './bridge-install'
import type { BridgeCredentials } from './bridge-link'
import { OFFLINE_BATCH_MAX, type OfflineReceipt } from './bridge-protocol'
import { offlinePushUrl, OFFLINE_PUSH_TTL, type OfflineLetter } from './bridge-offline'
import { MobileBridgeSettings } from './mobile-bridge'
import { MobileRelay, type RelayDeps } from './mobile-relay'
import type { MobileSettings, MobileStore } from './mobile-store'
import { projectLocation } from './conversation-files'
import { Rejection } from './rejection'
import { encryptWebPush, generateVapidKey, vapidAuthorization, vapidKeyFromJwk, type VapidKey } from './web-push'
import { harmonyNotifyId, type HarmonyNotice, type HarmonyPushSender } from './harmony-push'
import { redact, withoutMachinePaths } from './channel-output'
import { noticeExcerpt } from './notice-excerpt'
import type { Connection } from './rpc-server'

// The phone link's control side (docs/MOBILE.md): settings, the computer's key, pairing, paired
// devices, and the gateway child that owns the port. Core decides who may do what; the gateway
// only carries phones' requests to it.

const PAIRING_MS = 5 * 60_000
const CONFIRM_MS = 2 * 60_000
const RESTART_DELAYS_MS = [1_000, 5_000, 30_000, 60_000]
const PUSH_GAP_MS = 30_000
const OFFLINE_REFRESH_MS = 6 * 60 * 60_000

// ntfy's priority names: a high one pops up rather than waiting in the notification centre.
export type PushPriority = 'high' | 'default'

export type GatewayLink = { send(message: CoreToGateway): void; stop(): void }
export type GatewayLauncher = (onMessage: (message: GatewayToCore) => void, onExit: () => void) => GatewayLink

// From source, through the workspace's tsx, as mcp-command does; packaged, the gateway.mjs bundled
// beside core.mjs, on the same binary as plain Node.
export const forkGateway: GatewayLauncher = (onMessage, onExit) => {
  const fromSource = import.meta.url.endsWith('.ts')
  const script = fileURLToPath(new URL(fromSource ? './gateway-main.ts' : './gateway.mjs', import.meta.url))
  const execArgv = fromSource ? ['--import', new URL('../node_modules/tsx/dist/loader.mjs', import.meta.url).href] : []
  const child: ChildProcess = fork(script, [], {
    execArgv,
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    env: { ...process.env, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }
  })
  child.on('message', (raw) => {
    const message = GatewayToCore.safeParse(raw)
    if (message.success) onMessage(message.data)
  })
  child.once('exit', onExit)
  return {
    send: (message) => {
      if (child.connected) child.send(message)
    },
    stop: () => child.kill('SIGTERM')
  }
}

type OpenPairing = {
  id: string
  psk: string
  expiresAt: number
  uri: string
  request: { name: string; platform: MobilePlatform; code: string; publicKey: string } | null
  timer: NodeJS.Timeout
}

export type MobileServiceOptions = {
  // Where the computer's key lives (<home>/mobile).
  dir: string
  connections: () => Iterable<Connection>
  changed: (status: MobileStatus) => void
  launch?: GatewayLauncher
  now?: () => number
  computerName?: string
  // Interfaces' private addresses, and Tailscale's name for this computer if it has one.
  addresses?: () => Promise<string[]>
  // click: what tapping the push opens on the phone, when phone access has a key. priority: how
  // urgently the phone should show it.
  post?: (url: string, body: string, click: string | null, priority: PushPriority) => Promise<void>
  // An encrypted push to a phone's own endpoint; the push service's HTTP status.
  webPush?: (endpoint: string, headers: Record<string, string>, body: Uint8Array) => Promise<number>
  // Pushes to HarmonyOS phones through Huawei, when the user gave core a service account for it.
  harmonyPush?: HarmonyPushSender | null
  // What the agent said last in a turn that ended, for the HarmonyOS notice; empty when nothing.
  turnReply?: (conversationId: string, turn: { stageId: string; id: string }) => string
  relay?: Partial<RelayDeps>
}

async function projectDirectory(folder: string): Promise<string> {
  if (path.isAbsolute(folder)) {
    const dir = await realpath(folder).catch(() => null)
    if (dir && (await stat(dir).catch(() => null))?.isDirectory()) return dir
  }
  throw new Rejection('mobile-folder-unavailable', '目录不存在或无法读取')
}

export class MobileService {
  private settings: MobileSettings
  private state: MobileGatewayState = 'off'
  private error: string | null = null
  private link: GatewayLink | null = null
  private stopping = false
  private attempts = 0
  private restartTimer: NodeJS.Timeout | null = null
  private key: NoiseKeyPair | null = null
  private vapid: VapidKey | null = null
  private offlineRefresh: NodeJS.Timeout | null = null
  private offlineSession: string | null = null
  private armRevision = 0
  private pairing: OpenPairing | null = null
  private coreUrl: string | null = null
  private known: string[] = []
  private readonly now: () => number
  private readonly seen = new Map<string, Conversation>()
  private readonly pushed = new Map<string, number>()
  private readonly pushedNotices = new Set<string>()
  private readonly relay: MobileRelay
  private readonly bridge: MobileBridgeSettings

  constructor(private readonly store: MobileStore, private readonly options: MobileServiceOptions) {
    this.settings = store.settings()
    this.now = options.now ?? Date.now
    this.bridge = new MobileBridgeSettings(options.dir, this.now)
    this.relay = new MobileRelay({ dir: options.dir, changed: () => this.notify(), now: this.now, ...(options.relay ? { deps: options.relay } : {}) })
  }

  // Once core's own server is up: the gateway connects to it for each phone.
  async start(coreUrl: string): Promise<void> {
    this.coreUrl = coreUrl
    void this.refreshAddresses()
    if (this.settings.enabled) await this.launch()
  }

  stop(): void {
    this.stopOfflineRefresh()
    this.stopping = true
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.closePairing('shutdown')
    this.link?.stop()
    this.link = null
    this.relay.stop()
  }

  status(): MobileStatus {
    const online = new Set([...this.options.connections()].flatMap((connection) => (connection.mobile ? [connection.mobile.deviceId] : [])))
    const pairing: MobilePairing | null = this.pairing
      ? { id: this.pairing.id, uri: this.pairing.uri, expiresAt: this.pairing.expiresAt, request: this.pairing.request ? { name: this.pairing.request.name, platform: this.pairing.request.platform, code: this.pairing.request.code } : null }
      : null
    return {
      enabled: this.settings.enabled,
      port: this.settings.port,
      state: this.state,
      error: this.error,
      addresses: this.hosts(),
      pairing,
      devices: this.store.devices().map(({ publicKey: _key, ...device }) => ({ ...device, online: online.has(device.id), push: device.id in this.settings.subscriptions })),
      pushUrl: this.settings.pushUrl,
      projectRoot: this.settings.projectRoot,
      extraHosts: this.settings.extraHosts,
      relay: this.relay.status(),
      bridge: this.bridge.status()
    }
  }

  async setEnabled(enabled: boolean): Promise<MobileStatus> {
    this.save({ ...this.settings, enabled })
    if (enabled) await this.launch()
    else this.shutdown()
    return this.notify()
  }

  async setPort(port: number): Promise<MobileStatus> {
    this.save({ ...this.settings, port })
    if (this.settings.enabled) {
      this.shutdown()
      await this.launch()
    }
    return this.notify()
  }

  setPushUrl(url: string | null): MobileStatus {
    this.save({ ...this.settings, pushUrl: url })
    return this.notify()
  }

  async setProjectRoot(folder: string | null): Promise<MobileStatus> {
    const projectRoot = folder === null ? null : await projectDirectory(folder)
    this.save({ ...this.settings, projectRoot })
    return this.notify()
  }

  async sharedProject(folder?: string): Promise<string> {
    const root = this.settings.projectRoot
    const requested = folder ?? root
    if (!root || !requested || !path.isAbsolute(requested) || !projectLocation(requested, [root]).root) {
      throw new Rejection('mobile-folder-not-shared', '请在电脑的「设置 → 手机」选择允许访问的项目目录')
    }
    const resolved = await projectDirectory(requested)
    if (!projectLocation(resolved, [root]).root) throw new Rejection('mobile-folder-not-shared', '目录不在电脑允许访问的范围内')
    return resolved
  }

  async projectFolders(folder?: string) {
    const dir = await this.sharedProject(folder)
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => {
      throw new Rejection('mobile-folder-unavailable', '目录不存在或无法读取')
    })
    const folders = entries.filter((entry) => entry.isDirectory() && entry.name !== '.git')
      .map((entry) => path.join(dir, entry.name)).sort((a, b) => a.localeCompare(b))
    return { path: dir, folders }
  }

  setExtraHosts(hosts: readonly string[]): MobileStatus {
    this.save({ ...this.settings, extraHosts: [...new Set(hosts)] })
    this.link?.send({ type: 'hosts', hosts: this.hosts() })
    return this.notify()
  }

  async setRelay(server: string, port: number, bandwidth: number | null = null): Promise<MobileStatus> {
    await this.relay.configure(server, port, bandwidth)
    if (this.link) {
      this.relay.stop()
      this.relay.start(this.settings.port)
    }
    this.link?.send({ type: 'hosts', hosts: this.hosts() })
    return this.notify()
  }

  async removeRelay(): Promise<MobileStatus> {
    await this.relay.remove()
    this.link?.send({ type: 'hosts', hosts: this.hosts() })
    return this.notify()
  }

  async setBridge(address: string, credentials: BridgeCredentials = {}): Promise<MobileStatus> {
    const previous = this.bridge.gatewayConfig()?.address
    await this.bridge.configure(address, credentials)
    if (previous !== this.bridge.gatewayConfig()?.address) this.retractOfflineArm()
    if (this.link) this.bridge.setState('connecting', null)
    this.link?.send({ type: 'bridge', bridge: this.bridge.gatewayConfig() })
    // Another bridge's grant is dropped with it.
    if (previous !== this.bridge.gatewayConfig()?.address) this.link?.send({ type: 'bridgeGrant', grant: null })
    return this.notify()
  }

  async setBridgeNodes(enabled: boolean): Promise<MobileStatus> {
    if (!this.bridge.gatewayConfig()) throw new Rejection('mobile-bridge-unset', 'set up the bridge first')
    await this.bridge.setNodesEnabled(enabled)
    this.link?.send({ type: 'bridgeNodes', enabled })
    return this.notify()
  }

  async removeBridge(): Promise<MobileStatus> {
    await this.bridge.remove()
    this.retractOfflineArm()
    this.link?.send({ type: 'bridge', bridge: null })
    return this.notify()
  }

  async bridgeInstallScript(): Promise<{ script: string }> {
    let bundle: Uint8Array
    try {
      bundle = await readBridgeBundle()
    } catch {
      throw new Rejection('mobile-bridge-unbuilt', 'the bridge is not bundled: run pnpm build')
    }
    return { script: bridgeInstallScript(bundle) }
  }

  relaySetup(): MobileRelaySetup {
    const setup = this.relay.setup()
    if (!setup) throw new Rejection('mobile-relay-unset', 'set up the relay first')
    return setup
  }

  async beginPairing(): Promise<MobilePairing> {
    if (this.state !== 'running' || !this.key) throw new Rejection('mobile-not-running', 'turn on phone access first')
    this.closePairing('replaced')
    await this.refreshAddresses()
    const id = randomUUID()
    const psk = base64Url.encode(randomBytes(32))
    const expiresAt = this.now() + PAIRING_MS
    const uri = encodePairingCode({
      v: MOBILE_PROTOCOL_VERSION, name: this.computerName(), key: base64Url.encode(this.key.publicKey),
      pairing: id, psk, port: this.settings.port, hosts: this.hosts(), bridges: this.bridge.phoneUrls()
    })
    const timer = setTimeout(() => this.closePairing('expired'), PAIRING_MS)
    timer.unref()
    this.pairing = { id, psk, expiresAt, uri, request: null, timer }
    this.link?.send({ type: 'pairing', pairing: { id, psk, expiresAt } })
    this.notify()
    return { id, uri, expiresAt, request: null }
  }

  cancelPairing(): MobileStatus {
    this.closePairing('cancelled')
    return this.notify()
  }

  confirmPairing(pairingId: string, access: MobileAccess | null): MobileStatus {
    const pairing = this.pairing
    if (!pairing || pairing.id !== pairingId || !pairing.request) throw new Rejection('mobile-pairing-gone', 'this pairing is no longer open')
    const { request } = pairing
    if (access) {
      const deviceId = mobileDeviceId(base64Url.decode(request.publicKey))
      this.dropOfflinePreferences(deviceId)
      this.store.add({ id: deviceId, name: request.name, platform: request.platform, publicKey: request.publicKey, access, pairedAt: this.now() })
      this.sendDevices()
      this.link?.send({ type: 'answer', pairingId, answer: { deviceId, access } })
      clearTimeout(pairing.timer)
      this.pairing = null
      this.link?.send({ type: 'pairing', pairing: null })
    } else {
      this.closePairing('refused')
    }
    return this.notify()
  }

  setAccess(deviceId: string, access: MobileAccess): MobileStatus {
    if (!this.store.setAccess(deviceId, access)) throw new Rejection('mobile-device-unknown', `no device ${deviceId}`)
    for (const connection of this.options.connections()) {
      if (connection.mobile?.deviceId === deviceId) connection.mobile.access = access
    }
    this.sendDevices()
    return this.notify()
  }

  // `by` is the connection asking; a phone may remove only its own device.
  revoke(deviceId: string, by?: Connection): MobileStatus {
    if (by?.mobile && by.mobile.deviceId !== deviceId) throw new Rejection('mobile-self-only', 'A phone can only remove its own pairing')
    if (!this.store.remove(deviceId)) throw new Rejection('mobile-device-unknown', `no device ${deviceId}`)
    this.dropSubscription(deviceId)
    this.dropOfflinePreferences(deviceId)
    for (const connection of this.options.connections()) {
      if (connection.mobile?.deviceId === deviceId) connection.mobile.revoked = true
    }
    const status = this.notify()
    // Let the answer to this call reach the gateway first; it closes the phone's link once the
    // phone has its answer, so the phone can tell whether the computer removed the pairing.
    setImmediate(() => {
      this.link?.send({ type: 'revoke', deviceId })
      this.sendDevices()
    })
    return status
  }

  // Whether a HarmonyOS phone may hand in its Push Kit token (the mobile-push-harmony feature).
  pushesToHarmony(): boolean {
    return Boolean(this.options.harmonyPush)
  }

  // A phone's own pushes: the key its endpoint is registered with, then the endpoint itself.
  async pushKey(connection: Connection): Promise<{ key: string }> {
    if (!connection.mobile) throw new Rejection('mobile-only', 'only a phone registers for pushes')
    return { key: (await this.loadVapid()).publicKey }
  }

  setPush(connection: Connection, subscription: MobilePushSubscription | null): void {
    const deviceId = connection.mobile?.deviceId
    if (!deviceId) throw new Rejection('mobile-only', 'only a phone registers for pushes')
    if (subscription && 'harmony' in subscription && !this.options.harmonyPush) throw new Rejection('mobile-push-unsupported', 'this computer has no Huawei push account')
    if (subscription) this.save({ ...this.settings, subscriptions: { ...this.settings.subscriptions, [deviceId]: subscription } })
    else this.dropSubscription(deviceId)
    if (subscription) this.refreshOfflineArm()
    this.notify()
  }

  setOfflineAlerts(connection: Connection, preferences: MobileOfflinePreferences): { closedThrough: number } {
    const deviceId = connection.mobile?.deviceId
    if (!deviceId || this.store.device(deviceId)?.platform !== 'android') {
      throw new Rejection('mobile-only', 'only a paired Android phone configures these alerts')
    }
    const previous = this.settings.offlineAlerts[deviceId]
    if (!previous || preferences.pairedAt > previous.pairedAt ||
        (previous.pairedAt === preferences.pairedAt && preferences.revision >= previous.revision)) {
      if (JSON.stringify(previous) !== JSON.stringify(preferences)) {
        this.save({ ...this.settings, offlineAlerts: { ...this.settings.offlineAlerts, [deviceId]: preferences } })
        this.refreshOfflineArm()
      }
    }
    const open = this.offlineRefresh !== null
    return { closedThrough: Math.max(0, this.settings.offlineRound - Number(open)) }
  }

  private dropOfflinePreferences(deviceId: string): void {
    if (!(deviceId in this.settings.offlineAlerts)) return
    const { [deviceId]: _gone, ...remaining } = this.settings.offlineAlerts
    this.save({ ...this.settings, offlineAlerts: remaining })
    this.refreshOfflineArm()
  }

  private dropSubscription(deviceId: string): void {
    if (!(deviceId in this.settings.subscriptions)) return
    const { [deviceId]: _gone, ...rest } = this.settings.subscriptions
    this.save({ ...this.settings, subscriptions: rest })
    this.refreshOfflineArm()
  }

  // system.hello from the gateway, for one phone: from here on core holds the connection to what
  // that device may do. A device revoked meanwhile is refused, and the gateway closes the link.
  authorize(connection: Connection, deviceId: string): void {
    const device = this.store.device(deviceId)
    if (!device) throw new Rejection('mobile-device-unknown', `no device ${deviceId}`)
    connection.mobile = { deviceId, access: device.access }
    this.store.seen(deviceId, this.now())
    connection.onClose(() => {
      this.store.seen(deviceId, this.now())
      this.notify()
    })
    this.notify()
  }

  // Every conversation change: a push for what the desktop would tell of, when a push address is
  // set. First call per conversation only records it; at start, those already waiting are told of.
  conversationChanged(conversation: Conversation, inSquad: (taskId: string) => boolean): void {
    const before = this.seen.get(conversation.id)
    this.seen.set(conversation.id, conversation)
    const alert = conversationAlert(before, conversation, inSquad)
    if (alert) this.push(conversation, alert)
  }

  seed(conversations: readonly Conversation[]): void {
    // All of them first: a HarmonyOS push counts every conversation waiting for the app's icon.
    for (const conversation of conversations) this.seen.set(conversation.id, conversation)
    for (const conversation of conversations) {
      if (conversationWaiting(conversation)) this.push(conversation, 'waiting')
    }
  }

  conversationDeleted(id: string): void {
    this.seen.delete(id)
  }

  pushWorkFailure(notice: WorkFailureNotice): void {
    if (!this.key || !this.rememberNotice(notice.id)) return
    const payload: MobileFailurePush = {
      v: 2, c: base64Url.encode(this.key.publicKey), id: notice.conversationId, eventId: notice.id,
      kind: notice.kind, reason: notice.reason
    }
    for (const [deviceId, subscription] of Object.entries(this.settings.subscriptions)) {
      if (!('endpoint' in subscription) || subscription.failurePayloadVersion !== payload.v || !this.store.device(deviceId)) continue
      void this.webPush(deviceId, subscription, payload)
    }
  }

  pushQuota(alert: QuotaAlert): void {
    if (!this.key || !this.rememberNotice(alert.id)) return
    const c = base64Url.encode(this.key.publicKey)
    for (const [deviceId, subscription] of Object.entries(this.settings.subscriptions)) {
      if (!('endpoint' in subscription) || subscription.quotaPairedAt === undefined || !this.store.device(deviceId)) continue
      void this.webPush(deviceId, subscription, { v: 4, c, id: quotaTarget(alert), eventId: alert.id, pairedAt: subscription.quotaPairedAt,
        title: alert.subject, zh: quotaAlertText(alert, true).body, en: quotaAlertText(alert, false).body })
    }
  }

  pushTaskReview(notice: TaskReviewNotice): void {
    if (!this.key || !this.rememberNotice(notice.id)) return
    const c = base64Url.encode(this.key.publicKey)
    for (const [deviceId, subscription] of Object.entries(this.settings.subscriptions)) {
      if (!('endpoint' in subscription) || subscription.taskReviewPairedAt === undefined || !this.store.device(deviceId)) continue
      void this.webPush(deviceId, subscription, { v: 3, c, id: notice.taskId, eventId: notice.id, pairedAt: subscription.taskReviewPairedAt })
    }
  }

  private rememberNotice(id: string): boolean {
    if (!this.settings.enabled || this.pushedNotices.has(id)) return false
    this.pushedNotices.add(id)
    if (this.pushedNotices.size > 500) this.pushedNotices.delete(this.pushedNotices.values().next().value!)
    return true
  }

  private push(conversation: Conversation, alert: ConversationAlert): void {
    const url = this.settings.pushUrl
    const phones = Object.entries(this.settings.subscriptions)
    if (!url && !phones.length) return
    // Each crash transition is a separate process exit, even after a failed turn or recent exit.
    if (alert !== 'crashed') {
      const turn = alert === 'finished' || alert === 'finishedAsking' ? conversation.lastTurn : null
      const key = turn
        ? `${conversation.id}:turn:${turn.stageId}:${turn.id}`
        : `${conversation.id}:${alert}:${conversation.chat?.request?.requestId ?? ''}`
      const last = this.pushed.get(key)
      if (last !== undefined && (turn || this.now() - last < PUSH_GAP_MS)) return
      this.pushed.set(key, this.now())
      if (this.pushed.size > 500) this.pushed.delete(this.pushed.keys().next().value!)
    }
    // Only that something happened: an ntfy topic may be read by its server, so no titles or text.
    // The tap target names the conversation by its random ID alone.
    const click = this.key ? encodeChatLink({ computer: base64Url.encode(this.key.publicKey), conversation: conversation.id }) : null
    const body = alert === 'waiting' ? '有会话在等你确认或回答' : alert === 'crashed' ? '有会话的 Agent 意外退出了' : alert === 'finishedAsking' ? '有会话本轮结束，并留了一个问题' : '有会话本轮结束了'
    // What waits for the user, or a crash, is worth popping up; a finished turn can wait quietly.
    const priority: PushPriority = alert === 'finished' ? 'default' : 'high'
    if (url) {
      const post = this.options.post ?? defaultPost
      void post(url, body, click, priority).catch((error: unknown) => console.error('[antumi-core] phone push failed:', error instanceof Error ? error.message : error))
    }
    // A phone's own endpoint gets the title as well: only that phone can read it.
    if (this.key && phones.length) {
      const payload: MobilePushPayload = { v: 1, c: base64Url.encode(this.key.publicKey), id: conversation.id, alert, title: conversation.title.slice(0, 200) }
      const harmony: HarmonyNotice | null = this.options.harmonyPush && phones.some(([, subscription]) => 'harmony' in subscription)
        ? { title: payload.title || 'Antumi', body: this.harmonyBody(conversation, alert), open: click, replaces: harmonyNotifyId(conversation.id), badge: waitingCount(this.seen.values()) }
        : null
      for (const [deviceId, subscription] of phones) {
        if (!('harmony' in subscription)) void this.webPush(deviceId, subscription, payload)
        else if (harmony) void this.harmonyPush(deviceId, subscription.harmony, harmony)
      }
    }
  }

  // Huawei shows the notice itself, so it carries the words, in Chinese: what the agent said last,
  // or the question it asks, as a chat app's notice would. An approval's command stays on the
  // computer. Huawei's servers see the title and this text, as with any app's push through it.
  private harmonyBody(conversation: Conversation, alert: ConversationAlert): string {
    const request = conversation.chat?.request
    const question = () => (request?.kind === 'question' ? this.quoted(conversation, request.title) : '')
    switch (alert) {
      case 'crashed':
        return 'Agent 意外退出了'
      case 'waiting': {
        const asked = question()
        return asked ? `等你回答：${asked}` : '在等你确认或回答'
      }
      case 'finishedAsking': {
        const asked = question()
        return asked ? `留了一个问题：${asked}` : '本轮结束，留了一个问题'
      }
      case 'finished': {
        const turn = conversation.lastTurn
        const reply = turn ? this.options.turnReply?.(conversation.id, turn) : ''
        return (reply && this.quoted(conversation, reply)) || '本轮结束了'
      }
    }
  }

  // Without anything that looks like a secret, or where things are on this computer.
  private quoted(conversation: Conversation, text: string): string {
    const roots = conversation.projectPaths.map((root) => ({ root, name: path.basename(root) }))
    return noticeExcerpt(redact(withoutMachinePaths(text, homedir(), roots)).text)
  }

  private async harmonyPush(deviceId: string, token: string, notice: HarmonyNotice): Promise<void> {
    const send = this.options.harmonyPush
    if (!send) return
    try {
      const result = await send(token, notice)
      if (result === 'gone') {
        const current = this.settings.subscriptions[deviceId]
        if (current && 'harmony' in current && current.harmony === token) {
          this.dropSubscription(deviceId)
          this.notify()
        }
      }
    } catch (error) {
      console.error('[antumi-core] phone push failed:', error instanceof Error ? error.message : error)
    }
  }

  private async webPush(deviceId: string, subscription: MobileWebPushSubscription, payload: MobilePushPayload | MobileFailurePush | MobileTaskReviewPush | MobileQuotaPush | MobileComputerPush): Promise<void> {
    try {
      const vapid = await this.loadVapid()
      const stillValid = () => {
        if (payload.v !== 5) return true
        const active = this.settings.subscriptions[deviceId]
        if (!active || !('endpoint' in active) || active.endpoint !== subscription.endpoint ||
            active.p256dh !== subscription.p256dh || active.auth !== subscription.auth) return false
        const preferences = this.offlineTarget(deviceId, active)?.preferences
        return preferences?.revision === payload.revision && preferences.pairedAt === payload.pairedAt
      }
      if (!stillValid()) return
      const body = encryptWebPush(new TextEncoder().encode(JSON.stringify(payload)), subscription.p256dh, subscription.auth)
      const headers = { 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: payload.v === 5 ? OFFLINE_PUSH_TTL : '86400', Urgency: 'high', Authorization: vapidAuthorization(subscription.endpoint, vapid, this.now()) }
      const status = await (this.options.webPush ?? defaultWebPush)(subscription.endpoint, headers, body)
      // Gone for good: the phone unregistered, or its distributor dropped the endpoint.
      if (status === 404 || status === 410) {
        const current = this.settings.subscriptions[deviceId]
        if (current && 'endpoint' in current && current.endpoint === subscription.endpoint) {
          this.dropSubscription(deviceId)
          this.notify()
        }
      } else if (status >= 400) {
        console.error(`[antumi-core] phone push failed: HTTP ${status}`)
      }
    } catch (error) {
      console.error('[antumi-core] phone push failed:', error instanceof Error ? error.message : error)
    }
  }

  private offlineTarget(deviceId: string, subscription: MobilePushSubscription) {
    const preferences = this.settings.offlineAlerts[deviceId]
    if (!preferences?.enabled || this.settings.subscriptions[deviceId] !== subscription ||
        !('endpoint' in subscription) || !offlinePushUrl(subscription.endpoint) ||
        this.store.device(deviceId)?.platform !== 'android') return null
    const ticket = createHash('sha256').update(JSON.stringify([
      deviceId, subscription.endpoint, subscription.p256dh, subscription.auth, preferences.pairedAt, preferences.revision
    ])).digest('hex')
    return { subscription, preferences, ticket }
  }

  private stopOfflineRefresh(): void {
    if (this.offlineRefresh) clearInterval(this.offlineRefresh)
    this.offlineRefresh = null
    this.offlineSession = null
    this.armRevision++
  }

  private retractOfflineArm(): void {
    if (!this.offlineSession) return
    this.link?.send({ type: 'bridgeArm', session: this.offlineSession, round: this.settings.offlineRound, letters: [] })
    this.stopOfflineRefresh()
  }

  private refreshOfflineArm(): void {
    const session = this.offlineSession
    if (!session || !this.key || !this.link) return
    const revision = ++this.armRevision
    const link = this.link
    const c = base64Url.encode(this.key.publicKey)
    const round = this.settings.offlineRound
    const targets = Object.entries(this.settings.subscriptions).flatMap(([id, subscription]) => {
      const target = this.offlineTarget(id, subscription)
      return target ? [target] : []
    }).slice(0, OFFLINE_BATCH_MAX)
    if (!targets.length) {
      link.send({ type: 'bridgeArm', session, round, letters: [] })
      return
    }
    void this.loadVapid().then((vapid) => {
      if (this.armRevision !== revision || this.link !== link) return
      const now = this.now()
      const expiresAt = Math.floor(now / 1000) * 1000 + 12 * 60 * 60_000
      const letters: OfflineLetter[] = []
      for (const { subscription: { endpoint, p256dh, auth }, preferences: { pairedAt, revision }, ticket } of targets) {
        try {
          const payload: MobileComputerPush = { v: 5, c, kind: 'computer-offline', round, pairedAt, revision }
          const body = encryptWebPush(Buffer.from(JSON.stringify(payload)), p256dh, auth).toString('base64url')
          letters.push({ endpoint, ticket, authorization: vapidAuthorization(endpoint, vapid, now), body, expiresAt })
        } catch {
          // A registration with invalid keys cannot be armed.
        }
      }
      link.send({ type: 'bridgeArm', session, round, letters })
    }).catch(() => {})
  }

  private bridgeReady(session: string, outage: OfflineReceipt[]): void {
    if (!this.key) return
    const previous = this.settings.offlineRound
    const round = previous + 1
    this.save({ ...this.settings, offlineRound: round })
    this.offlineSession = session
    this.offlineRefresh = setInterval(() => this.refreshOfflineArm(), OFFLINE_REFRESH_MS)
    this.offlineRefresh.unref()
    this.refreshOfflineArm()
    const c = base64Url.encode(this.key.publicKey)
    for (const [id, subscription] of Object.entries(this.settings.subscriptions)) {
      const target = this.offlineTarget(id, subscription)
      if (!target) continue
      const receipt = outage.find((entry) => entry.ticket === target.ticket && entry.round === previous)
      if (!receipt) continue
      const { pairedAt, revision } = target.preferences
      void this.webPush(id, target.subscription, { v: 5, c, kind: 'computer-recovered', round: receipt.round, pairedAt, revision })
    }
  }

  private async loadVapid(): Promise<VapidKey> {
    if (this.vapid) return this.vapid
    await mkdir(this.options.dir, { recursive: true, mode: 0o700 })
    const file = path.join(this.options.dir, 'vapid.json')
    try {
      const key = vapidKeyFromJwk(JSON.parse(await readFile(file, 'utf8')))
      if (key) return (this.vapid = key)
    } catch {
      // None yet: made below. Phones registered with a lost key register again when they connect.
    }
    const jwk = generateVapidKey()
    await writeFile(file, JSON.stringify(jwk), { mode: 0o600 })
    await chmod(file, 0o600)
    this.vapid = vapidKeyFromJwk(jwk)
    if (!this.vapid) throw new Error('could not make a VAPID key')
    return this.vapid
  }

  private save(settings: MobileSettings): void {
    this.settings = settings
    this.store.saveSettings(settings)
  }

  private notify(): MobileStatus {
    const status = this.status()
    this.options.changed(status)
    return status
  }

  private computerName(): string {
    return this.options.computerName ?? hostname().replace(/\.local$/, '')
  }

  // What phones are told to try, at most 16: the interfaces' addresses, then the relay's and the
  // user's own, which keep their place however many the interfaces have.
  private hosts(): string[] {
    const relay = this.relay.address()
    const added = [...new Set([...(relay ? [relay] : []), ...this.settings.extraHosts])]
    const own = this.known.filter((host) => !added.includes(host)).slice(0, Math.max(0, 16 - added.length))
    return [...own, ...added].slice(0, 16)
  }

  private async refreshAddresses(): Promise<void> {
    try {
      this.known = await (this.options.addresses ?? localAddresses)()
      this.link?.send({ type: 'hosts', hosts: this.hosts() })
    } catch {
      // Keep what was known.
    }
  }

  private async loadKey(): Promise<NoiseKeyPair> {
    if (this.key) return this.key
    await mkdir(this.options.dir, { recursive: true, mode: 0o700 })
    const file = path.join(this.options.dir, 'key.json')
    try {
      const saved: unknown = JSON.parse(await readFile(file, 'utf8'))
      if (typeof saved === 'object' && saved !== null && 'privateKey' in saved && typeof saved.privateKey === 'string') {
        this.key = keyPairFromPrivate(base64Url.decode(saved.privateKey))
        return this.key
      }
    } catch {
      // None yet: made below. A key that cannot be read is replaced, and phones pair again.
    }
    const key = generateKeyPair()
    await writeFile(file, JSON.stringify({ privateKey: base64Url.encode(key.privateKey) }), { mode: 0o600 })
    await chmod(file, 0o600)
    this.key = key
    return key
  }

  private async launch(): Promise<void> {
    if (this.link || !this.coreUrl) return
    const key = await this.loadKey()
    this.stopping = false
    this.state = 'starting'
    this.error = null
    const launcher = this.options.launch ?? forkGateway
    let link: GatewayLink | null = null
    link = launcher((message) => {
      if (this.link === link) this.onGateway(message)
    }, () => {
      if (this.link !== link) return
      this.stopOfflineRefresh()
      this.link = null
      this.closePairing('shutdown')
      if (this.stopping || !this.settings.enabled) {
        this.state = 'off'
      } else if (this.state !== 'failed' || this.error !== 'port-in-use') {
        // It went away by itself: try again, more slowly each time.
        this.state = 'starting'
        const delay = RESTART_DELAYS_MS[Math.min(this.attempts, RESTART_DELAYS_MS.length - 1)]!
        this.attempts += 1
        this.restartTimer = setTimeout(() => void this.launch(), delay)
        this.restartTimer.unref()
      }
      this.notify()
    })
    this.link = link
    link.send({ type: 'start', config: { port: this.settings.port, privateKey: base64Url.encode(key.privateKey), coreUrl: this.coreUrl, computerName: this.computerName() } })
    this.sendDevices()
    link.send({ type: 'hosts', hosts: this.hosts() })
    link.send({ type: 'bridge', bridge: this.bridge.gatewayConfig() })
    if (this.bridge.gatewayConfig()) {
      this.bridge.setState('connecting', null)
      // Before the grant, so nodes the user turned off are never dialled.
      link.send({ type: 'bridgeNodes', enabled: this.bridge.usesNodes() })
      link.send({ type: 'bridgeGrant', grant: this.bridge.storedGrant() })
    }
    this.relay.start(this.settings.port)
    this.notify()
  }

  // The bridge's config changed under the link: a new id restarts it, a used token or code does not.
  private sendBridge(): void {
    if (!this.link) return
    this.link.send({ type: 'bridge', bridge: this.bridge.gatewayConfig() })
    this.notify()
  }

  private shutdown(): void {
    this.retractOfflineArm()
    this.stopping = true
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.closePairing('shutdown')
    this.link?.stop()
    this.link = null
    this.relay.stop()
    this.bridge.setState('off', null)
    this.bridge.setNodeStates([])
    this.state = 'off'
    this.error = null
  }

  private onGateway(message: GatewayToCore): void {
    if (message.type === 'listening') {
      this.state = 'running'
      this.error = null
      this.attempts = 0
    } else if (message.type === 'failed') {
      this.state = 'failed'
      this.error = message.reason === 'port-in-use' ? 'port-in-use' : message.message
    } else if (message.type === 'bridge') {
      // A connected link says so again when the bridge starts draining, without a new offline session.
      if (message.state !== 'connected' || message.offline) this.stopOfflineRefresh()
      if (message.state === 'connected' && message.offline) this.bridgeReady(message.offline.session, message.offline.outage)
      this.bridge.setState(message.state, message.error, {
        ...(message.draining ? { draining: true } : {}), ...(message.label ? { label: message.label } : {})
      })
      if (message.used) void this.bridge.used(message.used).then((changed) => changed && this.sendBridge(), () => {})
      if (message.error === 'key-mismatch') void this.bridge.takeKeyId().then((changed) => changed && this.sendBridge(), () => {})
      // Removed from its home bridge, the computer stops using what that bridge granted it at once,
      // rather than until the pass runs out.
      if (message.error === 'removed' && this.bridge.storedGrant()) {
        this.link?.send({ type: 'bridgeGrant', grant: null })
        void this.bridge.setGrant(null).then(() => this.notify()).catch(() => {})
      }
    } else if (message.type === 'bridgeGrant') {
      void this.bridge.setGrant(message.grant).then(() => this.notify()).catch(() => {})
      return
    } else if (message.type === 'bridgeNodes') {
      this.bridge.setNodeStates(message.nodes)
    } else {
      this.paired(message)
      return
    }
    this.notify()
  }

  // A phone completed the handshake with the open pairing's code: the user confirms on this
  // computer, comparing the code both screens show. The code is spent whatever they answer.
  private paired(message: Extract<GatewayToCore, { type: 'paired' }>): void {
    const pairing = this.pairing
    if (!pairing || pairing.id !== message.pairingId || pairing.request || pairing.expiresAt <= this.now()) {
      this.link?.send({ type: 'answer', pairingId: message.pairingId, answer: { rejected: 'expired' } })
      return
    }
    pairing.request = { name: message.hello.name, platform: message.hello.platform, code: message.code, publicKey: message.publicKey }
    clearTimeout(pairing.timer)
    pairing.timer = setTimeout(() => this.closePairing('timeout'), CONFIRM_MS)
    pairing.timer.unref()
    this.link?.send({ type: 'pairing', pairing: null })
    this.notify()
  }

  private closePairing(reason: string): void {
    const pairing = this.pairing
    if (!pairing) return
    clearTimeout(pairing.timer)
    this.pairing = null
    if (pairing.request) this.link?.send({ type: 'answer', pairingId: pairing.id, answer: { rejected: reason } })
    this.link?.send({ type: 'pairing', pairing: null })
    if (reason === 'expired' || reason === 'timeout') this.notify()
  }

  private sendDevices(): void {
    this.link?.send({ type: 'devices', devices: this.store.devices().map(({ id, publicKey, access }) => ({ id, publicKey, access })) })
  }
}

async function defaultPost(url: string, body: string, click: string | null, priority: PushPriority): Promise<void> {
  // ntfy opens Click on a tap and pops up a high priority; services without them ignore both.
  const headers: Record<string, string> = { Title: 'Antumi', Tags: 'antumi', 'X-Priority': priority, ...(click ? { Click: click } : {}) }
  const response = await fetch(url, { method: 'POST', body, headers, signal: AbortSignal.timeout(10_000) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
}

async function defaultWebPush(endpoint: string, headers: Record<string, string>, body: Uint8Array): Promise<number> {
  const response = await fetch(endpoint, { method: 'POST', headers, body, signal: AbortSignal.timeout(10_000) })
  return response.status
}

// This machine's private IPv4 addresses, Wi-Fi and Ethernet before the rest, then Tailscale's DNS
// name for it, which keeps working when the addresses change.
export async function localAddresses(): Promise<string[]> {
  const found: { address: string; rank: number }[] = []
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.internal || entry.family !== 'IPv4' || !isPrivateAddress(entry.address) || entry.address.startsWith('169.254.')) continue
      const tailscale = entry.address.startsWith('100.')
      found.push({ address: entry.address, rank: tailscale ? 2 : /^(en|eth|wl|wi)/i.test(name) ? 0 : 1 })
    }
  }
  const addresses = found.sort((a, b) => a.rank - b.rank).map((each) => each.address)
  const name = await tailscaleName()
  return [...new Set(name ? [...addresses, name] : addresses)]
}

function tailscaleName(): Promise<string | null> {
  const candidates = process.platform === 'darwin' ? ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'] : ['tailscale']
  const attempt = (index: number): Promise<string | null> => {
    const command = candidates[index]
    if (!command) return Promise.resolve(null)
    return new Promise((resolve) => {
      execFile(command, ['status', '--json'], { timeout: 2_000, windowsHide: true }, (error, stdout) => {
        if (error) {
          resolve(attempt(index + 1))
          return
        }
        try {
          const status: unknown = JSON.parse(stdout)
          const self = typeof status === 'object' && status !== null && 'Self' in status ? status.Self : null
          const dns = typeof self === 'object' && self !== null && 'DNSName' in self && typeof self.DNSName === 'string' ? self.DNSName.replace(/\.$/, '') : ''
          resolve(dns || null)
        } catch {
          resolve(null)
        }
      })
    })
  }
  return attempt(0)
}
