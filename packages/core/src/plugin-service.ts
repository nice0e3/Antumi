import { rcompare } from 'semver'
import { type PluginApproval, type PluginView, type PluginViewTarget, type PluginMentionAnswer, type PluginMentionRequest, type PluginPromptContextAnswer, type PluginCommandArgs, type PluginCommandResult, type PluginSettingsChange, type PluginSettingsState, type UiLocale, type PluginEvent, type PluginInfo, type PluginInspection, type PluginManifest, type PluginMarket, type PluginPageFiles, type PluginInstallSource, pluginContributions, type PluginStyleFiles, type RecommendedPlugin } from '@antumi/protocol'
import type { BrowserService } from './browser-service'
import { PluginCalls, type PluginPromptContextTarget } from './plugin-calls'
import type { PluginContributor } from './plugin-contributor'
import { PluginContributions } from './plugin-contributions'
import type { PluginData } from './plugin-data'
import { PluginDevMode, type DevWatch } from './plugin-dev-mode'
import type { PluginEventTarget } from './plugin-events'
import type { PluginHost } from './plugin-host'
import { PluginInstaller } from './plugin-installer'
import { flagFor } from './plugin-market'
import { described } from './plugin-record'
import { PluginRegistry, type PluginLifecycle } from './plugin-registry'
import type { PluginSettingsStore } from './plugin-settings'
import { Rejection } from './rejection'
import type { SourceConfigStore } from './source-config'
import type { SourceProvider } from './source-provider'
import type { SourceService } from './source-service'

export type { PluginLifecycle } from './plugin-registry'
export type { DevWatch, DevWatcher } from './plugin-dev-mode'
export type { PluginPromptContextTarget } from './plugin-calls'

// host, data and settings: the host channel, each plugin's data and its settings (features
// plugin-host and plugin-settings). Without them calls carry no context and offer no host.
// targets: why a plugin could not read a view's task or conversation (plugin-targets.ts), null
// when it could; without it no view call takes a target.
// promptContext: whose prompt context is paused after failures (PluginPromptContext), and forgiving it.
// sweepAfterMs: how long after load the leftovers of a crash or a busy file are swept.
export type PluginServiceOptions = { watch?: DevWatch; debounceMs?: number; sweepAfterMs?: number; host?: PluginHost; data?: PluginData; settings?: PluginSettingsStore; events?: PluginLifecycle; targets?: (manifest: PluginManifest, target: PluginViewTarget) => string | null; promptContext?: { paused(id: string): { error: string; at: number } | null; reset(id: string): void } }

// The plugins as callers see them: one entry point over the registry (installed records, processes,
// the serialize queue), installation, dev mode, contributions and runtime calls. It wires them
// together, composes the listing clients get and keeps the order close follows.
export class PluginService {
  private readonly registry: PluginRegistry
  private readonly contributions: PluginContributions
  private readonly installer: PluginInstaller
  private readonly dev: PluginDevMode
  private readonly calls: PluginCalls
  private loadedOnce = false
  private readonly data?: PluginData
  private readonly settingsStore?: PluginSettingsStore
  private readonly lifecycle?: PluginLifecycle
  private readonly promptContext?: PluginServiceOptions['promptContext']

  constructor(
    root: string,
    antumiVersion: string,
    sources: SourceService,
    config: SourceConfigStore,
    builtins: readonly SourceProvider[],
    private readonly changed: (plugins: PluginInfo[]) => void = () => {},
    browser?: Pick<BrowserService, 'pluginSession'>,
    options: PluginServiceOptions = {}
  ) {
    this.data = options.data
    this.settingsStore = options.settings
    this.lifecycle = options.events
    this.promptContext = options.promptContext
    this.registry = new PluginRegistry(root, antumiVersion, {
      sources, config, builtins, settings: options.settings, lifecycle: options.events, promptContext: options.promptContext,
      hooks: {
        apply: (record) => this.contributions.apply(record),
        withdraw: (id, forget) => this.contributions.withdraw(id, forget),
        published: () => {
          this.dev.syncWatchers()
          this.changed(this.list())
        }
      }
    })
    this.dev = new PluginDevMode(this.registry, { antumiVersion, info: (id) => this.info(id), watch: options.watch, debounceMs: options.debounceMs })
    this.contributions = new PluginContributions(this.registry, () => this.changed(this.list()))
    this.installer = new PluginInstaller(this.registry, {
      root, antumiVersion, requireDevMode: () => this.dev.requireOn(),
      listing: { list: () => this.list(), info: (id) => this.info(id), changed: (plugins) => this.changed(plugins) },
      lifecycle: options.events, settings: options.settings, data: options.data, sweepAfterMs: options.sweepAfterMs
    })
    this.calls = new PluginCalls(this.registry, { host: options.host, data: options.data, settings: options.settings, targets: options.targets, browser })
    this.data?.watch(() => { if (!this.registry.closing) this.changed(this.list()) })
  }

  async load(): Promise<void> {
    await this.registry.load()
    this.loadedOnce = true
    void this.data?.refresh(this.registry.plugins.map((record) => record.manifest.id)).catch(() => {})
    // Off the startup path: contributors catch up with plugins removed, or added before they existed.
    void this.registry.serialize(() => this.contributions.reconcile()).catch(() => {})
    this.installer.scheduleSweep()
  }

  // One per kind of contribution. One added after load() catches up on its own.
  addContributor(contributor: PluginContributor): void {
    this.contributions.add(contributor)
    if (this.loadedOnce) void this.registry.serialize(() => this.contributions.reconcile([contributor])).catch(() => {})
  }

  async close(): Promise<void> {
    this.registry.markClosing()
    this.installer.stopSweep()
    this.dev.syncWatchers()
    this.registry.stopProcesses()
    await this.installer.checksEnded()
    await this.registry.drain()
    this.registry.stopProcesses()
  }

  list(): PluginInfo[] {
    const flagged = this.installer.flagged()
    return this.registry.plugins.map((record) => {
      const skipped = record.enabled ? this.contributions.skippedOf(record.manifest.id) : undefined
      const verified = record.verified?.find((entry) => entry.version === record.manifest.version)
      const flag = flagFor(record.manifest.id, record.manifest.version, flagged)
      const eventsPaused = this.lifecycle?.paused(record.manifest.id)
      const promptContextPaused = this.promptContext?.paused(record.manifest.id)
      return {
        id: record.manifest.id, version: record.manifest.version, sources: record.manifest.contributes.sources, pages: record.manifest.contributes.pages,
        enabled: record.enabled, versions: [...record.versions].sort(rcompare), origin: record.origin,
        problem: this.registry.problem(record.manifest.id) ?? null,
        ...(record.update ? { update: record.update } : {}),
        ...described(record.manifest, this.registry.icon(record.manifest.id)),
        contributions: pluginContributions(record.manifest),
        ...(skipped ? { skipped } : {}),
        ...(record.dev ? { dev: true as const } : {}),
        ...(verified ? { scanned: { version: verified.version, at: verified.scanned.at } } : {}),
        ...(flag ? { flagged: { reason: flag.reason, reasonEn: flag.reasonEn } } : {}),
        ...this.declared(record.manifest),
        ...(this.data ? { hasData: this.data.hasData(record.manifest.id) } : {}),
        ...(eventsPaused ? { eventsPaused } : {}),
        ...(promptContextPaused ? { promptContextPaused } : {})
      }
    })
  }

  // What the manifest declares to run in its backend, each left out when there is none.
  private declared(manifest: PluginManifest) {
    const { settings = [], events = [], schedules = [], commands = [], menus, views = [], mentions = [], promptContext } = manifest.contributes
    return {
      ...(views.length > 0 ? { views } : {}),
      ...(mentions.length > 0 ? { mentions } : {}),
      ...(promptContext ? { promptContext } : {}),
      ...(settings.length > 0 ? { settings } : {}),
      ...(events.length > 0 ? { events } : {}),
      ...(schedules.length > 0 ? { schedules } : {}),
      ...(commands.length > 0 ? { commands } : {}),
      ...(menus && Object.values(menus).some((ids) => ids.length > 0) ? { menus } : {}),
      ...(this.settingsStore?.missing(manifest.id, settings) ? { settingsMissing: true as const } : {})
    }
  }

  // The listing changed without the service changing it (a plugin's events were paused).
  refresh(): void {
    if (!this.registry.closing) this.changed(this.list())
  }

  resumeEvents(id: string): PluginInfo {
    this.registry.record(id)
    this.lifecycle?.reset(id)
    this.changed(this.list())
    return this.info(id)
  }

  resumePromptContext(id: string): PluginInfo {
    this.registry.record(id)
    this.promptContext?.reset(id)
    this.changed(this.list())
    return this.info(id)
  }

  settings(id: string): PluginSettingsState {
    try {
      const store = this.requireSettings()
      return store.state(id, this.registry.record(id).manifest.contributes.settings ?? [])
    } catch (error) { throw error instanceof Rejection ? error : new Rejection('plugin-failed', this.message(error)) }
  }

  saveSettings(id: string, values: PluginSettingsChange): Promise<PluginSettingsState> {
    return this.registry.serialize(async () => {
      const state = await this.requireSettings().save(id, this.registry.record(id).manifest.contributes.settings ?? [], values)
      this.changed(this.list())
      return state
    })
  }

  private requireSettings(): PluginSettingsStore {
    if (!this.settingsStore) throw new Error('插件设置不可用')
    return this.settingsStore
  }

  market(refresh = false): Promise<PluginMarket> {
    return this.installer.market(refresh)
  }

  recommended(): Promise<RecommendedPlugin[]> {
    return this.installer.recommended()
  }

  installRecommended(id: string): Promise<PluginInfo> {
    return this.installer.installRecommended(id)
  }

  installMarket(id: string, acceptAccess = false, approval?: PluginApproval): Promise<PluginInfo> {
    return this.installer.installMarket(id, acceptAccess, approval)
  }

  install(source: PluginInstallSource, acceptAccess = false, approval?: PluginApproval): Promise<PluginInfo> {
    return this.installer.install(source, acceptAccess, approval)
  }

  inspect(source: PluginInstallSource): Promise<PluginInspection> {
    return this.installer.inspect(source)
  }

  inspectVersion(id: string, version: string): Promise<PluginInspection> {
    return this.installer.inspectVersion(id, version)
  }

  githubPackages(repository: string): Promise<{ tag: string, packages: string[] }> {
    return this.installer.githubPackages(repository)
  }

  update(id: string, acceptAccess = false, approval?: PluginApproval): Promise<PluginInfo> {
    return this.installer.update(id, acceptAccess, approval)
  }

  checkUpdates(refresh = false): Promise<PluginInfo[]> {
    return this.installer.checkUpdates(refresh)
  }

  setEnabled(id: string, enabled: boolean): Promise<PluginInfo> {
    return this.installer.setEnabled(id, enabled)
  }

  rollback(id: string, version: string, acceptAccess = false, approval?: PluginApproval): Promise<PluginInfo> {
    return this.installer.rollback(id, version, acceptAccess, approval)
  }

  uninstall(id: string, deleteData = false): Promise<void> {
    return this.installer.uninstall(id, deleteData)
  }

  // The developer switch is core's setting, not a client's: the directory is on core's machine, and a
  // remote core must refuse whatever client asks.
  setDeveloperMode(on: boolean): void {
    this.dev.setOn(on)
  }

  inspectDev(directory: string): Promise<PluginInspection> {
    return this.dev.inspect(directory)
  }

  installDev(directory: string): Promise<PluginInfo> {
    return this.dev.install(directory)
  }

  reloadDev(id: string): Promise<PluginInfo> {
    return this.dev.reload(id)
  }

  styleFiles(id: string): Promise<PluginStyleFiles> {
    return this.calls.styleFiles(id)
  }

  pageFiles(id: string, page: string): Promise<PluginPageFiles> {
    return this.calls.pageFiles(id, page)
  }

  pageCall(id: string, page: string, method: string, params: unknown, showTab?: (tabId: string) => void, locale?: UiLocale): Promise<{ result: unknown }> {
    return this.calls.pageCall(id, page, method, params, showTab, locale)
  }

  eventTargets(): PluginEventTarget[] {
    return this.calls.eventTargets()
  }

  enabledManifest(id: string): PluginManifest | null {
    return this.calls.enabledManifest(id)
  }

  promptContextTargets(): PluginPromptContextTarget[] {
    return this.calls.promptContextTargets()
  }

  askPromptContext(id: string, conversationId: string, text: string, signal: AbortSignal): Promise<PluginPromptContextAnswer> {
    return this.calls.askPromptContext(id, conversationId, text, signal)
  }

  mention(id: string, request: PluginMentionRequest, locale?: UiLocale): Promise<PluginMentionAnswer> {
    return this.calls.mention(id, request, locale)
  }

  deliverEvents(id: string, events: PluginEvent[], signal?: AbortSignal): Promise<void> {
    return this.calls.deliverEvents(id, events, signal)
  }

  deliverSchedule(id: string, schedule: string): Promise<void> {
    return this.calls.deliverSchedule(id, schedule)
  }

  command(id: string, command: string, args: PluginCommandArgs | undefined, locale?: UiLocale): Promise<PluginCommandResult> {
    return this.calls.command(id, command, args, locale)
  }

  view(id: string, viewId: string, target: PluginViewTarget | undefined, locale?: UiLocale): Promise<{ view: PluginView }> {
    return this.calls.view(id, viewId, target, locale)
  }

  hostReady(): boolean {
    return this.calls.hostReady()
  }

  private info(id: string): PluginInfo {
    const info = this.list().find((entry) => entry.id === id)
    if (!info) throw new Error('插件未安装')
    return info
  }

  private message(error: unknown): string { return error instanceof Error ? error.message : String(error) }
}
