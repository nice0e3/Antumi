import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { PluginIconImage, PluginManifest, UiLocale } from '@antumi/protocol'
import { readJsonIfExists, writePrivateJson } from '@antumi/protocol/node'
import { packagePath, readPluginPackage } from './plugin-package'
import { PluginProcess } from './plugin-process'
import { DevStored, Installed, Registry, type Loaded } from './plugin-record'
import type { PluginSettingsStore } from './plugin-settings'
import { Rejection } from './rejection'
import type { SourceConfigStore } from './source-config'
import type { SourceProvider } from './source-provider'
import type { SourceService } from './source-service'

// events: where a plugin's lifecycle and its paused deliveries go (PluginEvents, set up after the
// service). installed and updated tell it a version went live; uninstalling is waited for, bounded
// by its own limit; reset: the plugin was switched on, off or changed, so its failures are forgiven.
export type PluginLifecycle = {
  installed(id: string): void
  updated(id: string, previousVersion: string): void
  uninstalling(id: string): Promise<void>
  reset(id: string): void
  paused(id: string): { error: string; at: number } | null
  // A plugin started for the first time since core did, so what it answers is now known.
  learned?(id: string): void
}

export const ACCESS_WIDENED = 'plugin-access-widened'
export const PACKAGE_CHANGED = 'plugin-package-changed'
// Refusals a client acts on by their reason, passed through serialize as they are.
const OWN_REASONS = new Set([ACCESS_WIDENED, PACKAGE_CHANGED, 'plugin-dev-disabled'])

// What activating or removing a plugin sets off outside the registry: its data contributions taken
// in or withdrawn (forget: uninstalled, not just off), and published, once its records and
// providers changed, to whatever follows them (dev watchers, clients).
export type PluginRegistryHooks = {
  apply(record: Installed): Promise<void>
  withdraw(id: string, forget: boolean): Promise<void>
  published(): void
}

export type PluginRegistryOptions = {
  sources: Pick<SourceService, 'pause' | 'replaceProviders'>
  config: Pick<SourceConfigStore, 'list'>
  builtins: readonly SourceProvider[]
  settings?: Pick<PluginSettingsStore, 'retain'>
  lifecycle?: PluginLifecycle
  promptContext?: { reset(id: string): void }
  hooks: PluginRegistryHooks
}

// The installed plugins as active.json keeps them, the processes of those that loaded and why the
// others did not. Every change to them goes through serialize, one at a time.
export class PluginRegistry {
  private registry: Registry = { version: 1, plugins: [], owners: { jira: 'builtin', github: 'antumi.github' } }
  private readonly loaded = new Map<string, Loaded>()
  private readonly problems = new Map<string, string>()
  // The logo of each record's manifest that names an icon file, read with the manifest it came with.
  private readonly icons = new Map<string, PluginIconImage>()
  // Saved records this version cannot read (a newer Antumi's, say), written back as they were.
  private unreadRecords: unknown[] = []
  private lastLocale?: UiLocale
  private pending: Promise<unknown> = Promise.resolve()
  private isClosing = false

  constructor(readonly root: string, private readonly antumiVersion: string, private readonly options: PluginRegistryOptions) {}

  get plugins(): readonly Installed[] { return this.registry.plugins }
  get unread(): readonly unknown[] { return this.unreadRecords }
  get locale(): UiLocale | undefined { return this.lastLocale }
  get closing(): boolean { return this.isClosing }

  find(id: string): Installed | undefined {
    return this.registry.plugins.find((entry) => entry.manifest.id === id)
  }

  record(id: string): Installed {
    const record = this.find(id)
    if (!record) throw new Error('插件未安装')
    return record
  }

  process(id: string): PluginProcess | undefined { return this.loaded.get(id)?.process }
  isLoaded(id: string): boolean { return this.loaded.has(id) }
  problem(id: string): string | undefined { return this.problems.get(id) }
  icon(id: string): PluginIconImage | undefined { return this.icons.get(id) }

  private keepIcon(id: string, icon: PluginIconImage | undefined): void {
    if (icon) this.icons.set(id, icon)
    else this.icons.delete(id)
  }

  directoryOf(record: Installed): string {
    return record.dev && record.origin.kind === 'local' ? record.origin.path : path.join(this.root, record.manifest.id, record.manifest.version)
  }

  private get pointer(): string { return path.join(this.root, 'active.json') }

  private save(registry: Registry): Promise<void> {
    const stored = registry.plugins.map((record) => record.dev ? { dev: true, manifest: record.manifest, enabled: record.enabled, origin: record.origin } : record)
    return writePrivateJson(this.pointer, { ...registry, ...(this.lastLocale ? { locale: this.lastLocale } : {}), plugins: [...stored, ...this.unreadRecords] })
  }

  async load(): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    const raw = await readJsonIfExists(this.pointer)
    if (raw !== undefined) {
      const saved = Registry.extend({ plugins: z.array(z.unknown()) }).parse(raw)
      const plugins: Installed[] = []
      for (const record of saved.plugins) {
        const parsed = Installed.safeParse(record)
        const dev = parsed.success ? undefined : DevStored.safeParse(record)
        if (parsed.success) plugins.push(parsed.data)
        else if (dev?.success) plugins.push(dev.data)
        else this.unreadRecords.push(record)
      }
      if (this.unreadRecords.length > 0) console.error(`[plugins] ${this.unreadRecords.length} saved plugin record(s) could not be read and are left as they are`)
      this.lastLocale = saved.locale
      this.registry = { ...saved, plugins }
    }
    const marked = new Set<string>()
    for (const record of [...this.registry.plugins]) {
      try {
        const directory = this.directoryOf(record)
        if (!record.enabled) {
          this.keepIcon(record.manifest.id, (await readPluginPackage(directory, this.antumiVersion)).icon)
          continue
        }
        if (record.dev) {
          // The files are the author's and may have changed since: what they say now is what runs.
          const candidate = await this.prepare(directory)
          if (candidate.manifest.id !== record.manifest.id) throw new Error(`目录里的插件 ID 变成了 ${candidate.manifest.id}，与已注册的 ${record.manifest.id} 不一致`)
          const adopted = { ...record, manifest: candidate.manifest }
          this.registry = { ...this.registry, plugins: this.registry.plugins.map((entry) => entry === record ? adopted : entry), owners: withOwners(this.registry.owners, adopted) }
          this.loaded.set(record.manifest.id, candidate)
          this.keepIcon(record.manifest.id, candidate.icon)
          continue
        }
        // A plugin reading no environment has nothing to learn at startup once it has handshaken.
        const deferred = record.manifest.env.length === 0 && record.handshakeVersion === record.manifest.version
        const candidate = await this.prepare(directory, deferred)
        if (!isDeepStrictEqual(candidate.manifest, record.manifest)) throw new Error('已安装插件的 manifest 发生改变')
        this.loaded.set(record.manifest.id, candidate)
        this.keepIcon(record.manifest.id, candidate.icon)
        if (candidate.handshaken && record.handshakeVersion !== record.manifest.version) marked.add(record.manifest.id)
      } catch (error) { this.problems.set(record.manifest.id, message(error)) }
    }
    if (marked.size > 0) {
      const next = { ...this.registry, plugins: this.registry.plugins.map((record) => marked.has(record.manifest.id) ? { ...record, handshakeVersion: record.manifest.version } : record) }
      // A failed write costs only a handshake at the next start.
      await this.save(next).then(() => { this.registry = next }, (error: unknown) => console.error(`[plugins] could not record handshakes: ${message(error)}`))
    }
    this.publish([])
  }

  serialize<T>(run: () => Promise<T>): Promise<T> {
    const next = this.pending.then(() => {
      if (this.isClosing) throw new Error('插件服务正在关闭')
      return run()
    }).catch((error: unknown) => { throw error instanceof Rejection && OWN_REASONS.has(error.reason) ? error : new Rejection('plugin-failed', message(error)) })
    this.pending = next.catch(() => {})
    return next
  }

  // From here on serialize refuses new work; drain waits for what is already queued.
  markClosing(): void { this.isClosing = true }
  drain(): Promise<void> { return this.pending.then(() => {}, () => {}) }
  stopProcesses(): void { for (const plugin of this.loaded.values()) plugin.process?.stop() }

  // Records changed outside activation (a release found, an origin moved), held once saved.
  async commit(plugins: Installed[]): Promise<void> {
    const next = { ...this.registry, plugins }
    await this.save(next)
    this.registry = next
  }

  // Core has no interface language of its own: events and schedules involve no client, so the
  // language is the one a client last sent, kept in the registry file to survive a restart.
  rememberLocale(locale: UiLocale | undefined): void {
    if (!locale || locale === this.lastLocale) return
    this.lastLocale = locale
    void this.save(this.registry).catch((error: unknown) => console.error(`[plugins] could not record the interface language: ${message(error)}`))
  }

  // deferred: build the providers without starting the plugin (see deferredProviders).
  async prepare(directory: string, deferred = false): Promise<Loaded> {
    const { manifest, icon } = await readPluginPackage(directory, this.antumiVersion)
    this.checkOwners(manifest)
    const read = { manifest, ...(icon ? { icon } : {}) }
    if (!manifest.entry) return { ...read, providers: [], handshaken: false }
    const process = new PluginProcess(manifest, packagePath(directory, manifest.entry.main))
    process.onAnnounced = () => this.options.lifecycle?.learned?.(manifest.id)
    return deferred ? { ...read, process, providers: process.deferredProviders(), handshaken: false } : { ...read, process, providers: await process.providers(), handshaken: true }
  }

  checkOwners(manifest: PluginManifest): void {
    for (const source of manifest.contributes.sources) {
      const owner = this.registry.owners[source.id]
      const migratingJira = source.id === 'jira' && owner === 'builtin' && manifest.id === 'antumi.jira'
      if ((owner && owner !== manifest.id && !migratingJira) || this.options.builtins.some((provider) => provider.id === source.id)) throw new Error(`来源 ${source.id} 已被占用`)
    }
    const old = this.find(manifest.id)
    // A dev plugin's sources change as its author writes them.
    if (old && !old.dev && !isDeepStrictEqual(old.manifest.contributes.sources.map((source) => source.id).sort(), manifest.contributes.sources.map((source) => source.id).sort())) throw new Error('首版不支持更新时增删来源 ID')
  }

  async validateSettings(candidate: Loaded): Promise<void> {
    for (const provider of candidate.providers) {
      const defaults = Object.fromEntries(provider.settings.flatMap((field) => field.default === undefined ? [] : [[field.key, field.default]]))
      for (const saved of this.options.config.list().filter((entry) => entry.provider === provider.id)) {
        const values = { ...defaults, ...saved.settings }
        for (const field of provider.settings) if (field.required && !values[field.key]) throw new Error(`新版本需要设置 ${field.label}，请先配置`)
        const normalized = await provider.normalizeSettings(values)
        if (!isDeepStrictEqual(normalized, values)) throw new Error('新版本会改变已有设置，首版只支持兼容更新')
      }
    }
  }

  // candidate: what runs now, none while it is off; checked: the version whose settings are held to
  // the saved ones, which is the candidate unless one prepared while off is given.
  async activate(record: Installed, candidate?: Loaded, checked: Loaded | undefined = candidate): Promise<void> {
    const { settings, lifecycle, promptContext, hooks } = this.options
    const id = record.manifest.id
    const before = this.find(id)
    if (before?.manifest.version !== record.manifest.version) record = { ...record, update: undefined }
    if (checked?.handshaken) record = { ...record, handshakeVersion: record.manifest.version }
    const ids = record.manifest.contributes.sources.map((source) => source.id)
    await this.options.sources.pause(ids)
    try {
      // A dev plugin's settings change as it is written: saved ones are not held to the old shape.
      if (checked && !record.dev) await this.validateSettings(checked)
      const next: Registry = {
        version: 1,
        // An update or a switch keeps the plugin where it was; only a new one goes last.
        plugins: this.registry.plugins.some((entry) => entry.manifest.id === id)
          ? this.registry.plugins.map((entry) => entry.manifest.id === id ? record : entry)
          : [...this.registry.plugins, record],
        owners: withOwners(this.registry.owners, record)
      }
      await this.save(next)
      this.registry = next
      // A new version's settings: what it no longer declares goes.
      await settings?.retain(id, record.manifest.contributes.settings ?? []).catch((error: unknown) => console.error(`[plugins] settings of ${id} could not be updated: ${message(error)}`))
      this.loaded.get(id)?.process?.stop()
      if (candidate) this.loaded.set(id, candidate)
      else this.loaded.delete(id)
      // checked was read from record's manifest; without it (turned off) the manifest is unchanged.
      if (checked) this.keepIcon(id, checked.icon)
      this.problems.delete(id)
      // Turned on or off, or a new version: what failed before no longer counts against delivery.
      lifecycle?.reset(id)
      promptContext?.reset(id)
      if (record.enabled) await hooks.apply(record)
      else await hooks.withdraw(id, false)
    } finally { this.publish(ids) }
    // A dev plugin's reloads are not versions: it is told once, when first registered.
    if (candidate && record.enabled) {
      try {
        if (!before) lifecycle?.installed(id)
        else if (!record.dev && before.manifest.version !== record.manifest.version) lifecycle?.updated(id, before.manifest.version)
      } catch (error) { console.error(`[plugins] telling ${id} it was installed or updated failed: ${message(error)}`) }
    }
  }

  // A dev plugin that no longer loads keeps its record and says why: it stops serving, and its
  // skills, servers or commands from the last good load go, until a load succeeds.
  async fail(record: Installed, error: unknown): Promise<void> {
    const id = record.manifest.id
    const ids = record.manifest.contributes.sources.map((source) => source.id)
    await this.options.sources.pause(ids)
    try {
      this.loaded.get(id)?.process?.stop()
      this.loaded.delete(id)
      this.problems.set(id, message(error))
      await this.options.hooks.withdraw(id, false)
    } finally { this.publish(ids) }
  }

  // Uninstalled: off the records, its process stopped, what it contributed forgotten. Its files,
  // settings and data are the caller's to remove.
  async remove(record: Installed): Promise<void> {
    const id = record.manifest.id
    const ids = record.manifest.contributes.sources.map((source) => source.id)
    await this.options.sources.pause(ids)
    try {
      await this.commit(this.registry.plugins.filter((plugin) => plugin.manifest.id !== id))
      this.loaded.get(id)?.process?.stop()
      this.loaded.delete(id)
      this.problems.delete(id)
      this.icons.delete(id)
      await this.options.hooks.withdraw(id, true)
    } finally { this.publish(ids) }
  }

  // ids: the sources whose providers changed, resumed by replaceProviders.
  publish(ids: readonly string[]): void {
    this.options.sources.replaceProviders([...this.options.builtins, ...this.registry.plugins.flatMap((record) => this.loaded.get(record.manifest.id)?.providers ?? [])], ids)
    this.options.hooks.published()
  }
}

function withOwners(owners: Registry['owners'], record: Installed): Registry['owners'] {
  const id = record.manifest.id
  // A dev plugin may drop a source it declared before.
  const kept = record.dev ? Object.fromEntries(Object.entries(owners).filter(([, owner]) => owner !== id)) : owners
  return { ...kept, ...Object.fromEntries(record.manifest.contributes.sources.map((source) => [source.id, id])) }
}

function message(error: unknown): string { return error instanceof Error ? error.message : String(error) }
