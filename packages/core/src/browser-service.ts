import { z } from 'zod'
import {
  ALLOW_SITE_ALWAYS,
  BROWSER_HOST_DECISION_WAIT_MS,
  browserHostOf,
  isLocalHost,
  type AttachmentInfo,
  type BrowserAction,
  type BrowserConsole,
  type BrowserDownload,
  type BrowserDownloadAction,
  type BrowserCaptureMode,
  type BrowserPageContext,
  type BrowserNavigateTo,
  type BrowserNavigation,
  type BrowserScreenshot,
  type BrowserStatus,
  type BrowserTab,
  type BrowserViewport,
  type ChatDecision,
  type browserActions
} from '@antumi/protocol'
import { BROWSER_HOST_PROTOCOL_VERSION, type BrowserHostEvent, type BrowserHostMethod, type BrowserHostParams, type BrowserHostResult, type HostTab, type AntumiPaths } from '@antumi/protocol/node'
import type { AttachmentStore } from './attachment-store'
import { connectBrowserHost, type HostConnect, type HostLink } from './browser-host-client'
import { readBrowserHostEndpoint } from './browser-host-file'
import type { BrowserSiteStore } from './browser-sites'
import { clip } from './chat-items'
import { Rejection } from './rejection'
import type { Connection } from './rpc-server'
import { browserUploadFiles } from './browser-upload'

// tabs with conversationId null are the user's own, for whoever watches all of them.
export type BrowserEvent =
  | { type: 'downloads'; downloads: BrowserDownload[] }
  | { type: 'status'; status: BrowserStatus }
  | { type: 'tabs'; conversationId: string | null; tabs: BrowserTab[] }
  | { type: 'showTab'; tabId: string; conversationId: string | null }

// What a connection watching every tab puts in its browsing set.
export const WATCH_ALL = '*'

function mayBrowse(connection: Connection, tab: Pick<BrowserTab, 'conversationId'>): boolean {
  return connection.browsing.has(WATCH_ALL) || (tab.conversationId !== null && connection.browsing.has(tab.conversationId))
}

// Asks the user, in the conversation's chat, about a site the browser is to open. Resolves with
// their decision, or with allowing the site in every conversation; rejects when there is no chat
// to ask in or the question was dropped.
export type HostAsk = (conversationId: string, host: string, url: string) => Promise<ChatDecision | typeof ALLOW_SITE_ALWAYS>
// The sites allowed in every conversation, kept beyond core's run.
export type SiteAllowance = Pick<BrowserSiteStore, 'allows' | 'allow'>

type ActionParams<K extends keyof typeof browserActions> = z.output<(typeof browserActions)[K]>
type BrowserPaths = Pick<AntumiPaths, 'browserHostFile'>

// A host that does not answer a status request this fast is hung.
const STATUS_TIMEOUT_MS = 5_000
// The host gives up on an action after a minute; this is for a host that never answers at all,
// which would otherwise hold the tab busy until the agent's MCP call times out an hour later.
const ACTION_DEADLINE_MS = 90_000
// After the user's last input on a tab, the agent's calls on it are refused for this long.
const DRIVING_MS = 5_000
const MAX_SNAPSHOT_CHARS = 60_000

const APP_CLOSED: BrowserStatus = { state: 'app-closed', running: false }
const APP_CLOSED_TEXT = '浏览器在 Antumi 应用里运行，请打开 Antumi 应用后再试'

function withTimeout<T>(promise: Promise<T>, ms: number, error: () => Error): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(error()), ms)
    timer.unref()
    promise.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

// Antumi's browser, as core sees it: the host the desktop app runs for it, the tabs it has, which
// conversation each belongs to, and what the user has allowed each conversation to open. Every
// agent call names its conversation and reaches only that conversation's tabs. The app says
// where its host listens through the host file; with no app up there is no browser.
export class BrowserService {
  private link: HostLink | null = null
  private starting: Promise<HostLink> | null = null
  private statusValue: BrowserStatus = APP_CLOSED
  private tabs = new Map<string, HostTab>()
  private readonly allowed = new Map<string, Set<string>>()
  // Allowed once, for a navigation the host had already given up on when the answer came.
  private readonly allowOnce = new Map<string, Set<string>>()
  private readonly drivingUntil = new Map<string, number>()
  private readonly drivingTimers = new Map<string, NodeJS.Timeout>()
  private readonly acting = new Set<string>()
  private readonly userBusy = new Set<string>()
  // Tabs the host added in the latest tabs event. User input arriving in one of them means the
  // user's click opened it (a link's new tab); the app should show it.
  private freshTabs = new Set<string>()
  private sites: SiteAllowance | null = null
  private served: ((conversationId: string) => void) | null = null

  constructor(
    private readonly paths: BrowserPaths,
    private readonly attachments: Pick<AttachmentStore, 'put'>,
    private readonly askHost: HostAsk,
    private readonly emit: (event: BrowserEvent) => void,
    private readonly connect: HostConnect = connectBrowserHost,
    private readonly now: () => number = Date.now,
    private readonly decisionWaitMs = BROWSER_HOST_DECISION_WAIT_MS,
    private readonly actionDeadlineMs = ACTION_DEADLINE_MS
  ) {}

  allowSitesFrom(sites: SiteAllowance): void {
    this.sites = sites
  }

  // Told each time a conversation's agent is about to be given something of a page: what it
  // shows, where it went, what it is called. Whoever keeps what the agent writes hears of it here,
  // at the moment it happens, since no tab and no history is there to ask afterwards.
  onPageServed(served: (conversationId: string) => void): void {
    this.served = served
  }

  async pluginSession(params: BrowserHostParams<'plugin.session'>) {
    try { return await (await this.ensureLink()).request('plugin.session', params) }
    catch (error) {
      if (error instanceof Rejection && error.reason === 'unknown-method') throw new Rejection('browser-app-outdated', '当前 Antumi 应用不支持插件登录，请升级应用')
      throw error
    }
  }

  // ---- the app's host

  // The host file may have changed: an app came up, or went. Connects when none is; a link that
  // is up learns of the app going from its socket.
  hostFileChanged(): void {
    if (this.link || this.starting) return
    void this.ensureLink().catch(() => {})
  }

  private ensureLink(): Promise<HostLink> {
    if (this.link) return Promise.resolve(this.link)
    if (this.starting) return this.starting
    this.starting = this.connectHost().finally(() => {
      this.starting = null
    })
    return this.starting
  }

  private async connectHost(): Promise<HostLink> {
    const endpoint = await readBrowserHostEndpoint(this.paths.browserHostFile)
    if (!endpoint) {
      this.noteClosed()
      throw new Rejection('browser-app-closed', APP_CLOSED_TEXT)
    }
    if (endpoint.protocolVersion !== BROWSER_HOST_PROTOCOL_VERSION) {
      throw new Rejection('browser-app-outdated', `Antumi 应用的浏览器是版本 ${endpoint.protocolVersion}，core 需要 ${BROWSER_HOST_PROTOCOL_VERSION}：请把应用和 core 一起升级`)
    }
    this.setStatus({ state: 'starting', running: false })
    let link: HostLink
    try {
      link = await this.connect(endpoint)
    } catch (error) {
      // A file left by an app that crashed names a port nothing answers on.
      this.noteClosed()
      throw error instanceof Rejection ? new Rejection('browser-app-closed', APP_CLOSED_TEXT) : error
    }
    link.onEvent((event) => this.handleHostEvent(link, event))
    link.onClose(() => this.hostGone(link))
    this.link = link
    try {
      const status = await withTimeout(link.request('status', {}), STATUS_TIMEOUT_MS, () => new Rejection('browser-unavailable', '浏览器宿主没有响应'))
      this.setStatus({ ...status, running: true })
      this.setTabs((await link.request('tabs.list', {})).tabs)
      // What was open when core connected is not a tab the user just opened.
      this.freshTabs.clear()
    } catch (error) {
      link.close()
      this.hostGone(link)
      throw error
    }
    return link
  }

  private noteClosed(): void {
    if (this.statusValue.state !== 'app-closed') this.setStatus(APP_CLOSED)
  }

  private hostGone(link: HostLink): void {
    if (this.link !== link) return
    this.link = null
    link.close()
    for (const timer of this.drivingTimers.values()) clearTimeout(timer)
    this.drivingTimers.clear()
    this.drivingUntil.clear()
    this.acting.clear()
    this.userBusy.clear()
    const owners = new Set([...this.tabs.values()].map((tab) => tab.conversationId))
    this.tabs = new Map()
    this.freshTabs.clear()
    for (const conversationId of owners) this.emitTabs(conversationId)
    this.setStatus(APP_CLOSED)
  }

  private handleHostEvent(link: HostLink, event: BrowserHostEvent): void {
    if (this.link !== link) return
    switch (event.event) {
      case 'status':
        this.setStatus({ ...event.status, running: true })
        return
      case 'tabs':
        this.setTabs(event.tabs)
        return
      case 'downloads':
        this.emit({ type: 'downloads', downloads: event.downloads })
        return
      case 'hostCheck':
        void this.hostCheck(link, event)
        return
      case 'userInput': {
        const tab = this.tabs.get(event.tabId)
        if (tab && !this.acting.has(event.tabId)) {
          this.markDriving(event.tabId)
          // A tab the user's own click opened is theirs to look at, so the app shows it.
          if (this.freshTabs.delete(event.tabId)) this.emit({ type: 'showTab', tabId: event.tabId, conversationId: tab.conversationId })
        }
        return
      }
    }
  }

  private setStatus(status: BrowserStatus): void {
    this.statusValue = status
    this.emit({ type: 'status', status })
  }

  private setTabs(tabs: readonly HostTab[]): void {
    const touched = new Set([...this.tabs.values()].map((tab) => tab.conversationId))
    const added = tabs.filter((tab) => !this.tabs.has(tab.id)).map((tab) => tab.id)
    const gone = [...this.tabs.keys()].filter((id) => !tabs.some((tab) => tab.id === id))
    this.tabs = new Map(tabs.map((tab) => [tab.id, tab]))
    // Rebuilt on every tabs event: a tab that has been on screen a while is no longer the one just opened.
    this.freshTabs = new Set(added)
    for (const id of gone) this.stopDriving(id)
    for (const tab of tabs) touched.add(tab.conversationId)
    for (const conversationId of touched) this.emitTabs(conversationId)
  }

  private emitTabs(conversationId: string | null): void {
    this.emit({ type: 'tabs', conversationId, tabs: this.tabsOf(conversationId) })
  }

  // ---- the site gate

  // The host met a top-level navigation it has no say over (a link the agent or user clicked, a
  // redirect): it is cleared the same way an agent's own navigation is, within the host's wait.
  private async hostCheck(link: HostLink, check: Extract<BrowserHostEvent, { event: 'hostCheck' }>): Promise<void> {
    // The user taking the tab somewhere needs no allowance, so one left for the agent stays its.
    const { conversationId } = check
    const spends = conversationId !== null && !this.needsNoAllowance(conversationId, check.tabId, check.host)
    const outcome = await this.permit(conversationId, check.tabId, check.host, check.url)
    if (outcome === 'done' && spends) this.allowOnce.get(conversationId)?.delete(check.host)
    await link.request('host.resolve', { checkId: check.checkId, allow: outcome === 'done' }).catch(() => {})
  }

  // Whether the conversation may open the site now: by the user being at the wheel themselves,
  // by what the user allowed before, or by asking them. An answer that comes after the wait still
  // counts: for the conversation, or for the agent's next try at the site.
  private async permit(conversationId: string | null, tabId: string | null, hostName: string, url: string): Promise<BrowserNavigation['outcome']> {
    // The user's own tab goes where the user takes it.
    if (conversationId === null || this.needsNoAllowance(conversationId, tabId, hostName)) return 'done'
    if (this.allowed.get(conversationId)?.has(hostName) || this.allowOnce.get(conversationId)?.has(hostName) || this.sites?.allows(hostName)) return 'done'
    // Asking can fail at once (no chat is running to ask in): that is a refusal, not a crash.
    const asked = Promise.resolve().then(() => this.askHost(conversationId, hostName, url)).then(
      (decision): ChatDecision => {
        if (decision === ALLOW_SITE_ALWAYS) {
          // Not also for the conversation: taking the site back off the list is to ask again.
          if (this.sites) this.sites.allow(hostName)
          else this.remember(this.allowed, conversationId, hostName)
          return 'allowForSession'
        }
        if (decision === 'allowForSession') this.remember(this.allowed, conversationId, hostName)
        else if (decision === 'allow') this.remember(this.allowOnce, conversationId, hostName)
        return decision
      },
      (): ChatDecision => 'deny'
    )
    const decision = await Promise.race([asked, new Promise<null>((resolve) => setTimeout(() => resolve(null), this.decisionWaitMs).unref())])
    if (decision === null) return 'awaiting-host'
    return decision === 'deny' ? 'denied' : 'done'
  }

  // A local address, or the user at the wheel of the tab or sharing it from that site.
  private needsNoAllowance(conversationId: string, tabId: string | null, hostName: string): boolean {
    if (isLocalHost(hostName)) return true
    if (tabId && this.isDriving(tabId)) return true
    const shared = tabId ? this.tabs.get(tabId) : null
    return Boolean(shared?.userOwned && shared.conversationId === conversationId && browserHostOf(shared.url) === hostName)
  }

  private remember(map: Map<string, Set<string>>, conversationId: string, host: string): void {
    const hosts = map.get(conversationId) ?? new Set<string>()
    hosts.add(host)
    map.set(conversationId, hosts)
  }

  // ---- what the app asks

  async status(): Promise<BrowserStatus> {
    try {
      await this.ensureLink()
    } catch (error) {
      if (!(error instanceof Rejection)) throw error
      return { ...this.statusValue, running: false, message: error.message }
    }
    return this.statusValue
  }

  watch(connection: Connection, conversationId: string): BrowserTab[] {
    connection.browsing.add(conversationId)
    return this.tabsOf(conversationId)
  }

  unwatch(connection: Connection, conversationId: string): void {
    connection.browsing.delete(conversationId)
  }

  watchAll(connection: Connection): BrowserTab[] {
    connection.browsing.add(WATCH_ALL)
    return this.allTabs()
  }

  unwatchAll(connection: Connection): void {
    connection.browsing.delete(WATCH_ALL)
  }

  allTabs(): BrowserTab[] {
    return [...this.tabs.values()].map((tab) => this.describe(tab))
  }

  async userNavigate(connection: Connection, tabId: string, to: BrowserNavigateTo): Promise<BrowserTab> {
    const link = await this.userTab(connection, tabId)
    this.markDriving(tabId)
    return this.describe((await link.request('navigate', { tabId, to })).tab)
  }

  async newTab(connection: Connection, conversationId: string | null, url: string | undefined): Promise<BrowserTab> {
    if (!mayBrowse(connection, { conversationId })) throw new Rejection('browser-not-watching', 'watch the conversation first')
    const link = await this.ensureLink()
    const opened = await link.request('tabs.open', { ...(conversationId ? { conversationId } : {}), ...(url ? { url } : {}) })
    this.markDriving(opened.tab.id)
    return this.describe(opened.tab)
  }

  async closeTab(connection: Connection, tabId: string): Promise<void> {
    const link = await this.userTab(connection, tabId)
    await link.request('tabs.close', { tabId })
  }

  handBack(connection: Connection, tabId: string): void {
    this.checkWatching(connection, tabId)
    this.stopDriving(tabId)
  }

  // The panel's size presets: the tab held at one, or following the panel again.
  async userViewport(connection: Connection, tabId: string, viewport: BrowserViewport | null): Promise<BrowserTab> {
    const link = await this.userTab(connection, tabId)
    await link.request('viewport', { tabId, viewport })
    return this.describe({ ...this.checkWatching(connection, tabId), viewport })
  }

  async userScreenshot(connection: Connection, tabId: string): Promise<AttachmentInfo> {
    const link = await this.userTab(connection, tabId)
    const shot = await link.request('screenshot', { tabId })
    return this.attachments.put(Buffer.from(shot.jpeg, 'base64'))
  }

  private panelTab(connection: Connection, tabId: string): Promise<HostLink> {
    if (!connection.browsing.has(WATCH_ALL)) throw new Rejection('browser-not-watching', '请先打开浏览器面板')
    return this.userTab(connection, tabId)
  }

  private async controlTab<T>(connection: Connection, tabId: string, run: (link: HostLink) => Promise<T>): Promise<T> {
    const link = await this.panelTab(connection, tabId)
    if (this.acting.has(tabId) || this.userBusy.has(tabId)) throw new Rejection('browser-tab-busy', '请等待当前操作完成后再操作此标签页')
    this.userBusy.add(tabId)
    this.tabChanged(tabId)
    try { return await run(link) }
    finally { this.userBusy.delete(tabId); this.tabChanged(tabId) }
  }

  async shareTab(connection: Connection, tabId: string, conversationId: string | null): Promise<BrowserTab> {
    const shared = await this.controlTab(connection, tabId, async (link) => {
      if (!this.checkWatching(connection, tabId).userOwned) throw new Rejection('browser-tab-owned', '只能共享你自己打开的标签页')
      const shared = await link.request('tabs.share', { tabId, conversationId })
      this.stopDriving(tabId)
      return shared
    })
    return this.describe(shared)
  }

  async capture(connection: Connection, tabId: string, mode: BrowserCaptureMode, accent?: string): Promise<BrowserPageContext | null> {
    return this.controlTab(connection, tabId, async (link) => {
      const captured = await link.request('capture', { tabId, mode, accent })
      if (!captured) return null
      const { jpeg, ...context } = captured
      if (!jpeg) return context
      const info = await this.attachments.put(Buffer.from(jpeg, 'base64'))
      return { ...context, image: { id: info.id, width: info.width, height: info.height } }
    })
  }

  async cancelCapture(connection: Connection, tabId: string): Promise<void> {
    await (await this.panelTab(connection, tabId)).request('capture.cancel', { tabId })
  }

  async devtools(connection: Connection, tabId: string): Promise<void> {
    await this.controlTab(connection, tabId, async (link) => { await link.request('devtools', { tabId }) })
  }

  async userConsole(connection: Connection, tabId: string, requestId?: string): Promise<BrowserConsole> {
    return (await this.panelTab(connection, tabId)).request('console', { tabId, requestId })
  }

  async downloads(connection: Connection, conversationId?: string, tabId?: string): Promise<BrowserDownload[]> {
    if (conversationId === undefined && !connection.browsing.has(WATCH_ALL)) throw new Rejection('browser-not-watching', '请先打开浏览器面板')
    const records = await (await this.ensureLink()).request('downloads.list', {})
    const own = records.filter((record) => (conversationId === undefined || record.conversationId === conversationId) && (!tabId || record.tabId === tabId))
    // An agent asking for its conversation's: a download is named by the site it came from.
    if (conversationId !== undefined && own.length) this.served?.(conversationId)
    return own
  }

  async downloadAction(connection: Connection, id: string, action: z.infer<typeof BrowserDownloadAction>): Promise<void> {
    if (!connection.browsing.has(WATCH_ALL)) throw new Rejection('browser-not-watching', '请先打开浏览器面板')
    await (await this.ensureLink()).request('downloads.action', { id, action })
  }

  private checkWatching(connection: Connection, tabId: string): HostTab {
    const tab = this.tabs.get(tabId)
    if (!tab) throw new Rejection('browser-tab-not-found', '标签页已经关闭')
    if (!mayBrowse(connection, tab)) throw new Rejection('browser-not-watching', 'watch the conversation first')
    return tab
  }

  private userTab(connection: Connection, tabId: string): Promise<HostLink> {
    this.checkWatching(connection, tabId)
    return this.ensureLink()
  }

  private markDriving(tabId: string): void {
    const was = this.isDriving(tabId)
    this.drivingUntil.set(tabId, this.now() + DRIVING_MS)
    const earlier = this.drivingTimers.get(tabId)
    if (earlier) clearTimeout(earlier)
    const timer = setTimeout(() => this.stopDriving(tabId), DRIVING_MS)
    timer.unref()
    this.drivingTimers.set(tabId, timer)
    if (!was) this.tabChanged(tabId)
  }

  private stopDriving(tabId: string): void {
    const timer = this.drivingTimers.get(tabId)
    if (timer) clearTimeout(timer)
    this.drivingTimers.delete(tabId)
    const was = this.isDriving(tabId)
    this.drivingUntil.delete(tabId)
    if (was) this.tabChanged(tabId)
  }

  private isDriving(tabId: string): boolean {
    return (this.drivingUntil.get(tabId) ?? 0) > this.now()
  }

  private tabChanged(tabId: string): void {
    const tab = this.tabs.get(tabId)
    if (tab) this.emitTabs(tab.conversationId)
  }

  // ---- what an agent asks, for its conversation

  tabsOf(conversationId: string | null): BrowserTab[] {
    return [...this.tabs.values()].filter((tab) => tab.conversationId === conversationId).map((tab) => this.describe(tab))
  }

  // The same as its agent lists them: a tab's title and address are its page's to choose.
  agentTabs(conversationId: string): BrowserTab[] {
    const tabs = this.tabsOf(conversationId)
    if (tabs.length) this.served?.(conversationId)
    return tabs
  }

  tabOf(tabId: string): BrowserTab | null {
    const tab = this.tabs.get(tabId)
    return tab ? this.describe(tab) : null
  }

  async open(conversationId: string, url?: string, viewport?: BrowserViewport | null): Promise<BrowserNavigation> {
    const link = await this.ensureLink()
    const opened = await this.hostAction(link, 'tabs.open', { conversationId, ...(viewport !== undefined ? { viewport } : {}) })
    this.tabs.set(opened.tab.id, opened.tab)
    return url ? this.navigate(conversationId, opened.tab.id, { url }) : this.navigation(opened)
  }

  // The site is cleared with the user before the page moves, so a refusal leaves the page as it
  // was rather than on an error page. A viewport given holds the tab at it from here on.
  async navigate(conversationId: string, tabId: string, to: BrowserNavigateTo, viewport?: BrowserViewport | null): Promise<BrowserNavigation> {
    const link = await this.agentTab(conversationId, tabId)
    return this.whileActing(conversationId, tabId, async () => {
      const target = 'url' in to ? to.url : null
      const hostName = target === null ? null : browserHostOf(target)
      if (hostName && target !== null) {
        const outcome = await this.permit(conversationId, tabId, hostName, target)
        if (outcome !== 'done') {
          const tab = this.tabs.get(tabId)
          if (!tab) throw new Rejection('browser-tab-not-found', '标签页不存在，先用 browser_tabs 看一下')
          return { tab, outcome, snapshot: null }
        }
      }
      return this.hostAction(link, 'navigate', { tabId, to, ...(viewport !== undefined ? { viewport } : {}) })
    }, (result) => {
      // A site the user did not let it open shows it nothing.
      if (result.outcome === 'done' || result.snapshot !== null) this.served?.(conversationId)
      return this.navigation(result)
    })
  }

  // Holds the tab at a size for the agent's layout, or lets it follow the panel again.
  async setViewport(conversationId: string, tabId: string, viewport: BrowserViewport | null): Promise<BrowserTab> {
    const link = await this.agentTab(conversationId, tabId)
    return this.whileActing(conversationId, tabId, async () => {
      await this.hostAction(link, 'viewport', { tabId, viewport })
      return this.tabs.get(tabId)
    }, (tab) => {
      if (!tab) throw new Rejection('browser-tab-not-found', '标签页不存在，先用 browser_tabs 看一下')
      return this.describe({ ...tab, viewport })
    })
  }

  snapshot(conversationId: string, tabId: string): Promise<BrowserAction> {
    return this.action(conversationId, 'snapshot', { tabId })
  }

  click(conversationId: string, tabId: string, params: ActionParams<'click'>): Promise<BrowserAction> {
    return this.action(conversationId, 'click', { tabId, ...params })
  }

  type(conversationId: string, tabId: string, params: ActionParams<'type'>): Promise<BrowserAction> {
    return this.action(conversationId, 'type', { tabId, ...params })
  }

  press(conversationId: string, tabId: string, params: ActionParams<'press'>): Promise<BrowserAction> {
    return this.action(conversationId, 'press', { tabId, ...params })
  }

  hover(conversationId: string, tabId: string, params: ActionParams<'hover'>): Promise<BrowserAction> {
    return this.action(conversationId, 'hover', { tabId, ...params })
  }

  scroll(conversationId: string, tabId: string, params: ActionParams<'scroll'>): Promise<BrowserAction> {
    return this.action(conversationId, 'scroll', { tabId, ...params })
  }

  select(conversationId: string, tabId: string, params: ActionParams<'select'>): Promise<BrowserAction> {
    return this.action(conversationId, 'select', { tabId, ...params })
  }

  wait(conversationId: string, tabId: string, params: ActionParams<'wait'>): Promise<BrowserAction> {
    return this.action(conversationId, 'wait', { tabId, ...params })
  }

  async upload(conversationId: string, tabId: string, ref: string, files: string[]): Promise<BrowserAction> {
    const link = await this.agentTab(conversationId, tabId)
    return this.whileActing(conversationId, tabId, async () => {
      const payload = await browserUploadFiles(files)
      this.checkAgentTab(conversationId, tabId)
      return this.hostAction(link, 'upload', { tabId, ref, files: payload })
    }, (result) => this.page(conversationId, result))
  }

  async screenshot(conversationId: string, tabId: string, options: { fullPage?: boolean; ref?: string }): Promise<BrowserScreenshot> {
    const link = await this.agentTab(conversationId, tabId)
    return this.whileActing(conversationId, tabId, async () => {
      const shot = await this.hostAction(link, 'screenshot', { tabId, ...options })
      const info = await this.attachments.put(Buffer.from(shot.jpeg, 'base64'))
      return { tab: shot.tab, image: { id: info.id, width: info.width, height: info.height } }
    }, (shot) => {
      this.served?.(conversationId)
      return { tab: this.describe(shot.tab), image: shot.image }
    })
  }

  async console(conversationId: string, tabId: string, sinceNavigation: boolean, requestId?: string): Promise<BrowserConsole> {
    const link = await this.agentTab(conversationId, tabId)
    return this.whileActing(conversationId, tabId, () => this.hostAction(link, 'console', { tabId, sinceNavigation, requestId }), (result) => {
      this.served?.(conversationId)
      return result
    })
  }

  async close(conversationId: string, tabId: string): Promise<void> {
    const link = await this.agentTab(conversationId, tabId)
    await this.whileActing(conversationId, tabId, () => this.hostAction(link, 'tabs.close', { tabId }), () => undefined)
  }

  // A conversation deleted takes its tabs and what it was allowed with it.
  async closeForConversation(conversationId: string): Promise<void> {
    this.allowed.delete(conversationId)
    this.allowOnce.delete(conversationId)
    const link = this.link
    if (link && this.tabsOf(conversationId).length) await link.request('tabs.closeAll', { conversationId }).catch(() => {})
  }

  private async action<M extends 'snapshot' | keyof typeof browserActions>(conversationId: string, method: M, params: BrowserHostParams<M>): Promise<BrowserAction> {
    const link = await this.agentTab(conversationId, params.tabId)
    return this.whileActing(conversationId, params.tabId, () => this.hostAction(link, method, params), (result) => this.page(conversationId, result))
  }

  // An agent's call to the host, given up on once it is overdue. What the page did is unknown then:
  // the input may still land, so the agent looks before it acts again.
  private hostAction<M extends BrowserHostMethod>(link: HostLink, method: M, params: BrowserHostParams<M>): Promise<BrowserHostResult<M>> {
    const seconds = Math.round(this.actionDeadlineMs / 1000)
    return withTimeout(link.request(method, params), this.actionDeadlineMs, () => new Rejection('browser-action-timeout', `浏览器 ${seconds} 秒内没有完成这次操作，它可能仍会生效：先用 browser_snapshot 看页面现状，不要直接重做`))
  }

  // The page as its agent is given it after acting on it.
  private page(conversationId: string, result: { tab: HostTab; snapshot: string }): BrowserAction {
    this.served?.(conversationId)
    return { tab: this.describe(result.tab), snapshot: clip(result.snapshot, MAX_SNAPSHOT_CHARS) }
  }

  private checkAgentTab(conversationId: string, tabId: string): void {
    const tab = this.tabs.get(tabId)
    if (!tab || tab.conversationId !== conversationId) throw new Rejection('browser-tab-not-found', '标签页不存在，先用 browser_tabs 看一下')
    if (tab.debugging) throw new Rejection('browser-debugging', '用户正在使用开发者工具，关闭后再继续操作此标签页')
    if (this.isDriving(tabId) || this.userBusy.has(tabId)) throw new Rejection('browser-user-driving', '用户正在操作这个标签页，请等待，或向用户确认再继续')
  }

  private agentTab(conversationId: string, tabId: string): Promise<HostLink> {
    this.checkAgentTab(conversationId, tabId)
    return this.ensureLink()
  }

  // The tab reads as the agent's while the call runs; the result describes it once it is done.
  private async whileActing<T, R>(conversationId: string, tabId: string, run: () => Promise<T>, finish: (result: T) => R): Promise<R> {
    this.checkAgentTab(conversationId, tabId)
    if (this.acting.has(tabId)) throw new Rejection('browser-tab-busy', '此标签页正在执行另一个操作，请稍后重试')
    this.acting.add(tabId)
    this.tabChanged(tabId)
    let result: T
    try {
      result = await run()
    } finally {
      this.acting.delete(tabId)
      this.tabChanged(tabId)
    }
    return finish(result)
  }

  private navigation(result: { tab: HostTab; outcome: BrowserNavigation['outcome']; snapshot: string | null }): BrowserNavigation {
    return { tab: this.describe(result.tab), outcome: result.outcome, snapshot: result.snapshot === null ? null : clip(result.snapshot, MAX_SNAPSHOT_CHARS) }
  }

  private describe(tab: HostTab): BrowserTab {
    return { ...tab, userDriving: this.isDriving(tab.id) || this.userBusy.has(tab.id), agentActing: this.acting.has(tab.id) }
  }
}
