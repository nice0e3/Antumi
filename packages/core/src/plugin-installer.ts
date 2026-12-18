import { mkdir, mkdtemp, rm, lstat, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { rcompare } from 'semver'
import { z } from 'zod'
import { accessCovered, isPinnedPluginEntry, PluginId, PluginVersion, pluginAccessAdded, pluginHasCode, type PinnedPluginEntry, type PluginAccessAdded, type PluginApproval, type PluginInfo, type PluginInspection, type PluginInstallSource, type PluginManifest, type PluginMarket, type PluginMarketEntry, type PluginWidenedRefusal, type RecommendedPlugin } from '@antumi/protocol'
import { renameWhenFree } from './patient-rename'
import type { PluginData } from './plugin-data'
import { flagFor, marketEntryFor, marketUpdate, PluginMarketIndex, sameAccess, sameMarketAccess } from './plugin-market'
import { githubPluginPackages, readManifest, readPluginPackage, stagePinnedPlugin, stagePlugin } from './plugin-package'
import { inspection, type Installed } from './plugin-record'
import { ACCESS_WIDENED, PACKAGE_CHANGED, type PluginLifecycle, type PluginRegistry } from './plugin-registry'
import type { PluginSettingsStore } from './plugin-settings'
import snapshot from './plugins-market-snapshot.json' with { type: 'json' }
import { Rejection } from './rejection'

// Well after startup, which has enough to do.
const SWEEP_AFTER_MS = 30_000
// What the user agreed to, as a call says it: an approval naming the package, or acceptAccess from a
// client before approvals, which accepts what core last reported (or, kept: what a version on disk adds).
type Consent = { acceptAccess?: boolean; approval?: PluginApproval; kept?: boolean }
// A record this version cannot read still names its plugin, whose folders the sweep leaves alone.
const UnreadRecord = z.object({ manifest: z.object({ id: z.string() }) })
const STAGING = /^\.(?:install|inspect|check)-/

export type InstallerRegistry = Pick<PluginRegistry, 'plugins' | 'unread' | 'find' | 'record' | 'closing' | 'serialize' | 'directoryOf' | 'prepare' | 'validateSettings' | 'checkOwners' | 'activate' | 'commit' | 'publish' | 'remove'>
// listing: the plugins as clients list them, and telling clients they changed. requireDevMode:
// refuses unless the developer switch is on, which running a dev plugin's files again needs.
// lifecycle, settings and data: told of an uninstall, and what of the plugin goes with it.
// sweepAfterMs: how long after load the leftovers of a crash or a busy file are swept.
export type PluginInstallerOptions = {
  root: string
  antumiVersion: string
  listing: { list(): PluginInfo[]; info(id: string): PluginInfo; changed(plugins: PluginInfo[]): void }
  requireDevMode: () => void
  lifecycle?: Pick<PluginLifecycle, 'uninstalling'>
  settings?: Pick<PluginSettingsStore, 'remove'>
  data?: Pick<PluginData, 'remove'>
  sweepAfterMs?: number
}

// What the user does to an installed plugin's package: installing it (from a source or the market),
// inspecting one first, switching it on or off, updating, rolling back and uninstalling it; and the
// market index and update checks behind them. It changes the registry only through activate,
// commit and remove, in the registry's queue, and owns the staging directories under root.
export class PluginInstaller {
  private readonly root: string
  private readonly antumiVersion: string
  private readonly index: PluginMarketIndex
  private readonly listing: PluginInstallerOptions['listing']
  private readonly requireDevMode: () => void
  private readonly lifecycle?: PluginInstallerOptions['lifecycle']
  private readonly settings?: PluginInstallerOptions['settings']
  private readonly data?: PluginInstallerOptions['data']
  private checking: Promise<PluginInfo[]> | null = null
  // Staging directories in use, which the sweep of crash leftovers must not touch.
  private readonly staging = new Set<string>()
  private readonly sweepAfterMs: number
  private sweepTimer?: NodeJS.Timeout

  constructor(private readonly registry: InstallerRegistry, options: PluginInstallerOptions) {
    this.root = options.root
    this.antumiVersion = options.antumiVersion
    this.listing = options.listing
    this.requireDevMode = options.requireDevMode
    this.lifecycle = options.lifecycle
    this.settings = options.settings
    this.data = options.data
    this.sweepAfterMs = options.sweepAfterMs ?? SWEEP_AFTER_MS
    // A new index can flag or clear an installed version.
    this.index = new PluginMarketIndex(this.root, snapshot, () => { if (this.registry.plugins.length > 0) this.listing.changed(this.listing.list()) })
  }

  // The versions the market flags, as the listing shows them.
  flagged() { return this.index.current().flagged }

  // Once loaded: the sweep runs later, in turn with installs.
  scheduleSweep(): void {
    this.sweepTimer = setTimeout(() => {
      void this.registry.serialize(() => this.sweep()).catch((error: unknown) => console.error(`[plugins] leftovers could not be swept: ${message(error)}`))
    }, this.sweepAfterMs)
    this.sweepTimer.unref()
  }

  // On close: the sweep no longer runs.
  stopSweep(): void { clearTimeout(this.sweepTimer) }

  // On close: the update check in flight has ended, however it did.
  async checksEnded(): Promise<void> { await this.checking?.catch(() => {}) }

  // What a crash or a busy file left under root: staging directories, and folders of versions no
  // record keeps (an uninstall whose folder was in use). In turn with installs, so none goes mid-way.
  private async sweep(): Promise<void> {
    const kept = new Map(this.registry.plugins.map((record) => [record.manifest.id, new Set(record.dev ? [] : record.versions)]))
    const unread = this.registry.unread.map((record) => UnreadRecord.safeParse(record).data?.manifest.id)
    // One that names no plugin could own any folder: then only staging goes.
    const others = unread.includes(undefined) ? null : new Set(unread)
    const remove = (target: string) => rm(target, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 }).catch((error: unknown) => console.error(`[plugins] ${target} could not be removed: ${message(error)}`))
    for (const entry of await readdir(this.root, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory()) continue
      const folder = path.join(this.root, entry.name)
      if (STAGING.test(entry.name)) {
        if (!this.staging.has(folder)) await remove(folder)
        continue
      }
      if (!others || others.has(entry.name) || !PluginId.safeParse(entry.name).success) continue
      const versions = kept.get(entry.name)
      if (!versions || versions.size === 0) {
        await remove(folder)
        continue
      }
      for (const version of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
        if (version.isDirectory() && PluginVersion.safeParse(version.name).success && !versions.has(version.name)) await remove(path.join(folder, version.name))
      }
    }
  }

  private async stagingDirectory(prefix: string): Promise<string> {
    const directory = await mkdtemp(path.join(this.root, prefix))
    this.staging.add(directory)
    return directory
  }

  private async dropStaging(directory: string): Promise<void> {
    try { await rm(directory, { recursive: true, force: true }) }
    finally { this.staging.delete(directory) }
  }

  market(refresh = false): Promise<PluginMarket> {
    return this.index.market(refresh)
  }

  // For clients from before the market: its entries, as the recommended list showed them.
  async recommended(): Promise<RecommendedPlugin[]> {
    await this.index.ready()
    return this.index.current().entries.map((entry) => ({
      id: entry.id, name: entry.name, repository: entry.repository, description: entry.description, descriptionEn: entry.descriptionEn,
      ...(entry.tagPrefix ? { tagPrefix: entry.tagPrefix } : {}),
      ...(!isPinnedPluginEntry(entry) && entry.asset ? { asset: entry.asset } : {}),
      ...(entry.previousRepositories ? { previousRepositories: entry.previousRepositories } : {})
    }))
  }

  installRecommended(id: string): Promise<PluginInfo> {
    return this.registry.serialize(async () => {
      await this.index.ready()
      const entry = this.marketEntry(id, '这个插件不在推荐列表中')
      this.refuseDevClash(id)
      if (this.registry.plugins.some((record) => record.manifest.id === id)) return this.listing.info(id)
      return isPinnedPluginEntry(entry) ? this.installPinned(entry) : this.installInner(this.recommendedSource(entry), id)
    })
  }

  // An installed plugin moves to the listed release as any update would, unless it came from
  // elsewhere (a fork), which the market's entry is not.
  installMarket(id: string, acceptAccess = false, approval?: PluginApproval): Promise<PluginInfo> {
    return this.registry.serialize(async () => {
      await this.index.ready()
      const entry = this.marketEntry(id, '这个插件不在插件市场中')
      this.refuseDevClash(id)
      const record = this.registry.find(id)
      if (!isPinnedPluginEntry(entry)) return record ? this.listing.info(id) : this.installInner(this.recommendedSource(entry), id)
      if (record && !marketEntryFor(id, record.origin, [entry])) return this.listing.info(id)
      return this.installPinned(entry, { acceptAccess, approval })
    })
  }

  private refuseDevClash(id: string): void {
    if (this.registry.plugins.some((record) => record.dev && record.manifest.id === id)) throw new Error(`${id} 正作为开发中的插件加载，请先移除它再安装`)
  }

  private marketEntry(id: string, missing: string): PluginMarketEntry {
    const entry = this.index.current().entries.find((entry) => entry.id === id)
    if (!entry) throw new Error(missing)
    return entry
  }

  private recommendedSource(entry: PluginMarketEntry): PluginInstallSource {
    if (isPinnedPluginEntry(entry)) return { kind: 'github', repository: entry.repository, ...(entry.tagPrefix ? { tagPrefix: entry.tagPrefix } : { asset: entry.asset }) }
    return { kind: 'github', repository: entry.repository, ...(entry.tagPrefix ? { tagPrefix: entry.tagPrefix } : {}), ...(entry.asset ? { asset: entry.asset } : {}) }
  }

  // The origin stays a GitHub source like any other, so it reads the same to an older client or
  // core; that the files are the scanned ones is kept in verified.
  private installPinned(entry: PinnedPluginEntry, consent: Consent = {}): Promise<PluginInfo> {
    if (flagFor(entry.id, entry.version, this.index.current().flagged)) throw new Error(`${entry.name} ${entry.version} 被插件市场标记为有问题，不能安装`)
    return this.installInner(this.recommendedSource(entry), entry.id, consent, entry)
  }

  install(source: PluginInstallSource, acceptAccess = false, approval?: PluginApproval): Promise<PluginInfo> {
    return this.registry.serialize(() => this.installInner(source, undefined, { acceptAccess, approval }))
  }

  // Reads a package's manifest the way install would, without keeping it or running any of it.
  async inspect(source: PluginInstallSource): Promise<PluginInspection> {
    if (this.registry.closing) throw new Rejection('plugin-failed', '插件服务正在关闭')
    const staging = await this.stagingDirectory('.inspect-')
    try {
      const { sha256 } = await stagePlugin(source, staging)
      const read = await readPluginPackage(staging, this.antumiVersion)
      return { ...inspection(read, this.registry.find(read.manifest.id)), ...(sha256 ? { sha256 } : {}) }
    } catch (error) { throw new Rejection('plugin-failed', message(error)) }
    finally { await this.dropStaging(staging) }
  }

  // A version kept on disk, read the way inspect reads a package: the client cannot see its manifest.
  async inspectVersion(id: string, version: string): Promise<PluginInspection> {
    try {
      const record = this.registry.record(id)
      if (record.dev || !record.versions.includes(version)) throw new Error('没有保留这个版本')
      const read = await readPluginPackage(path.join(this.root, id, version), this.antumiVersion)
      return inspection(read, this.registry.find(read.manifest.id))
    } catch (error) { throw new Rejection('plugin-failed', message(error)) }
  }

  githubPackages(repository: string): Promise<{ tag: string, packages: string[] }> {
    return this.registry.serialize(() => githubPluginPackages(repository))
  }

  update(id: string, acceptAccess = false, approval?: PluginApproval): Promise<PluginInfo> {
    return this.registry.serialize(async () => {
      await this.index.ready()
      const record = this.registry.record(id)
      if (record.dev) throw new Error('开发中的插件没有更新，改动会自动重新加载')
      const pinned = marketEntryFor(id, record.origin, this.index.current().entries)
      return pinned ? this.installPinned(pinned, { acceptAccess, approval }) : this.installInner(this.updateSource(record), id, { acceptAccess, approval })
    })
  }

  // Inspect the package without starting its backend or changing the active version.
  checkUpdates(refresh = false): Promise<PluginInfo[]> {
    if (this.registry.closing) return Promise.reject(new Error('插件服务正在关闭'))
    this.checking ??= this.inspectUpdates(refresh).finally(() => { this.checking = null })
    return this.checking
  }

  // The index is fetched only on refresh; without it the copy already known answers.
  private async inspectUpdates(refresh: boolean): Promise<PluginInfo[]> {
    if (refresh) await this.index.market(true)
    else await this.index.ready()
    const { entries, flagged } = this.index.current()
    const installed = [...this.registry.plugins]
    const records: Installed[] = []
    for (const record of installed) {
      if (this.registry.closing) break
      if (record.dev) { records.push(record); continue }
      // A plugin the market lists updates from the index alone: never a release it has not scanned.
      const pinned = marketEntryFor(record.manifest.id, record.origin, entries)
      if (pinned) {
        const update = marketUpdate(record.manifest, record.versions, pinned, flagged, Date.now())
        const same = record.update && isDeepStrictEqual({ ...record.update, checkedAt: 0 }, { ...update, checkedAt: 0 })
        records.push(same ? record : { ...record, update })
        continue
      }
      const ttl = record.update?.error ? 5 * 60_000 : 60 * 60_000
      if (!refresh && record.update && Date.now() - record.update.checkedAt < ttl) {
        records.push(record)
        continue
      }
      let update: NonNullable<Installed['update']>
      if (record.origin.kind === 'local' || (record.origin.kind === 'bundled' && !entries.some((entry) => entry.id === record.manifest.id))) {
        update = { availability: 'manual', latestVersion: null, checkedAt: Date.now(), error: null }
      } else {
        const staging = await this.stagingDirectory('.check-')
        try {
          await stagePlugin(this.updateSource(record), staging)
          const manifest = await readManifest(staging, this.antumiVersion)
          if (manifest.id !== record.manifest.id) throw new Error('更新包的插件 ID 不匹配')
          // A version kept on disk is one the user switched back from: the version menu has it.
          const available = rcompare(manifest.version, record.manifest.version) < 0 && !record.versions.includes(manifest.version)
          const added = available ? pluginAccessAdded(record.manifest, manifest) : null
          update = { availability: available ? 'available' : 'current', latestVersion: manifest.version, checkedAt: Date.now(), error: null, ...(added ? { accessAdded: added } : {}) }
        } catch (error) {
          update = { availability: 'error', latestVersion: null, checkedAt: Date.now(), error: message(error) }
        } finally { await this.dropStaging(staging) }
      }
      records.push({ ...record, update })
    }
    if (records.length === installed.length && records.every((record, index) => record === installed[index])) return this.listing.list()
    return this.registry.serialize(async () => {
      // An install or removal may finish while the network check is in flight.
      const plugins = this.registry.plugins.map((current) => {
        const checked = records.find((record) => record.manifest.id === current.manifest.id && record.manifest.version === current.manifest.version && isDeepStrictEqual(record.origin, current.origin))
        return checked ? { ...current, update: checked.update } : current
      })
      await this.registry.commit(plugins)
      const result = this.listing.list()
      this.listing.changed(result)
      return result
    })
  }

  private updateSource(record: Installed): PluginInstallSource {
    const origin = record.origin
    if (origin.kind === 'bundled') return this.recommendedSource(this.marketEntry(record.manifest.id, '这个插件不在推荐列表中'))
    if (origin.kind === 'local') return origin
    const entry = this.index.current().entries.find((entry) => entry.id === record.manifest.id)
    // Only known addresses migrate; forks and local installs stay theirs.
    if (entry && (entry.previousRepositories?.includes(origin.repository) || (entry.repository === origin.repository && !origin.tagPrefix))) return this.recommendedSource(entry)
    return { ...origin, tag: undefined }
  }

  setEnabled(id: string, enabled: boolean): Promise<PluginInfo> {
    return this.registry.serialize(async () => {
      const record = this.registry.record(id)
      // Turning one off is always allowed; running the author's files again needs the switch.
      if (record.dev && enabled) this.requireDevMode()
      const candidate = enabled ? await this.registry.prepare(this.registry.directoryOf(record)) : undefined
      if (record.dev) {
        if (candidate && candidate.manifest.id !== id) throw new Error(`目录里的插件 ID 变成了 ${candidate.manifest.id}，与已注册的 ${id} 不一致`)
        await this.registry.activate({ ...record, enabled, manifest: candidate?.manifest ?? record.manifest }, candidate)
        return this.listing.info(id)
      }
      if (candidate && !isDeepStrictEqual(candidate.manifest, record.manifest)) throw new Error('已安装插件的 manifest 发生改变，请安装新的版本')
      await this.registry.activate({ ...record, enabled }, candidate)
      return this.listing.info(id)
    })
  }

  rollback(id: string, version: string, acceptAccess = false, approval?: PluginApproval): Promise<PluginInfo> {
    return this.registry.serialize(async () => {
      const record = this.registry.record(id)
      if (record.dev) throw new Error('开发中的插件没有可切换的版本')
      if (!record.versions.includes(version)) throw new Error('没有保留这个版本')
      // Before preparing, which would start the version being switched to.
      const kept = await readManifest(path.join(this.root, id, version), this.antumiVersion)
      this.checkApproved(kept, null, approval)
      this.checkWidening(record, kept, { acceptAccess, approval, kept: true })
      const candidate = await this.registry.prepare(path.join(this.root, id, version))
      if (candidate.manifest.id !== id || candidate.manifest.version !== version) throw new Error('版本目录与 manifest 不匹配')
      await this.registry.activate({ ...record, manifest: candidate.manifest }, record.enabled ? candidate : undefined, candidate)
      return this.listing.info(id)
    })
  }

  // deleteData: its data directory goes too; settings and secrets go either way.
  uninstall(id: string, deleteData = false): Promise<void> {
    return this.registry.serialize(async () => {
      const record = this.registry.record(id)
      // While it can still answer: its own goodbye, waited for within its limit.
      await this.lifecycle?.uninstalling(id).catch(() => {})
      await this.registry.remove(record)
      // Source settings, credentials and imported tasks intentionally survive uninstall. Its own
      // settings and secrets go, and its data when asked, whether or not its files can: a file still
      // open (an agent's MCP server on Windows) must not keep them for the next package with its id.
      let failure: unknown
      await this.settings?.remove(id).catch((error: unknown) => { failure ??= error })
      if (deleteData) await this.data?.remove(id).catch((error: unknown) => { failure ??= error })
      // A dev plugin's directory is the author's: it is only let go of. A folder still in use is
      // swept at a later start.
      if (!record.dev) {
        await rm(path.join(this.root, id), { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
          .catch((error: unknown) => console.error(`[plugins] the files of ${id} could not be removed yet: ${message(error)}`))
      }
      if (failure !== undefined) throw failure
    })
  }

  // pinned: the market's entry the package must be, byte for byte and in what its manifest says.
  // expectedId: an update of that plugin, from where it updates. consent: what the user agreed to.
  private async installInner(source: PluginInstallSource, expectedId?: string, consent: Consent = {}, pinned?: PinnedPluginEntry): Promise<PluginInfo> {
    const origin: Installed['origin'] = source
    const staging = await this.stagingDirectory('.install-')
    let installedPath: string | undefined
    let installedVersion: { id: string; version: string } | undefined
    try {
      let sha256: string | null = null
      if (pinned) {
        await stagePinnedPlugin(pinned, staging)
        sha256 = pinned.sha256
      } else sha256 = (await stagePlugin(source, staging)).sha256
      const manifest = await readManifest(staging, this.antumiVersion)
      this.refuseDevClash(manifest.id)
      if (pinned) this.checkPinned(manifest, pinned)
      if (expectedId && manifest.id !== expectedId) throw new Error('更新包的插件 ID 不匹配')
      this.registry.checkOwners(manifest)
      const current = this.registry.plugins.find((entry) => entry.manifest.id === manifest.id)
      // The market's own entry and updates come from where the plugin does; a package naming its id
      // from anywhere else is another one, and would be handed its settings, secrets and data.
      if (current && !expectedId && !pinned && !this.sameOrigin(manifest.id, current.origin, origin)) {
        throw new Error(`已安装的插件 ${manifest.id} 来自${originText(current.origin)}，这个包来自别处，不能接替它；要换用这个包，请先卸载已安装的插件`)
      }
      if (expectedId && current && rcompare(manifest.version, current.manifest.version) > 0) throw new Error('发布版本早于当前版本，请使用版本切换回退')
      // A refused update says what the release now is, for the next look at it.
      const refused = async (error: unknown): Promise<unknown> => {
        if (expectedId && current) await this.noteUpdate(current, manifest)
        return error
      }
      try { this.checkApproved(manifest, sha256, consent.approval) } catch (error) { throw await refused(error) }
      if (current?.versions.includes(manifest.version)) {
        if (expectedId && current.manifest.version === manifest.version) {
          // Files installed some other way count as scanned only when they are the very same.
          const verified = pinned && await sameFiles(staging, path.join(this.root, manifest.id, manifest.version)) ? withVerified(current, pinned) : current.verified
          if (!isDeepStrictEqual(current.origin, origin) || !isDeepStrictEqual(current.verified, verified)) {
            await this.registry.commit(this.registry.plugins.map((record) => record.manifest.id === manifest.id ? { ...record, origin, ...(verified ? { verified } : {}) } : record))
            this.registry.publish([])
          }
          return this.listing.info(manifest.id)
        }
        throw new Error('这个版本已经安装，请选择切换版本')
      }
      try { this.checkWidening(current, manifest, consent) } catch (error) { throw await refused(error) }
      const preview = await this.registry.prepare(staging)
      await this.registry.validateSettings(preview)
      const directory = path.join(this.root, manifest.id)
      await mkdir(directory, { recursive: true, mode: 0o700 })
      const destination = path.join(directory, manifest.version)
      // An unreferenced directory can remain after a crash between staging and pointer commit.
      try {
        const existing = await lstat(destination)
        if (!existing.isDirectory()) throw new Error('版本目录无效')
        await rm(destination, { recursive: true })
      }
      catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error }
      await renameWhenFree(staging, destination)
      installedPath = destination
      installedVersion = { id: manifest.id, version: manifest.version }
      const candidate = await this.registry.prepare(destination)
      const verified = pinned ? withVerified(current, pinned) : current?.verified
      const record: Installed = { manifest, enabled: current?.enabled ?? true, versions: [...(current?.versions ?? []), manifest.version], origin, ...(verified ? { verified } : {}) }
      await this.registry.activate(record, record.enabled ? candidate : undefined, candidate)
      return this.listing.info(manifest.id)
    } finally {
      await this.dropStaging(staging)
      const installed = installedVersion
      const retained = installed && this.registry.plugins.some((record) => record.manifest.id === installed.id && record.versions.includes(installed.version))
      if (installedPath && !retained) await rm(installedPath, { recursive: true, force: true })
    }
  }

  // What the market showed is what gets installed; the hash already held the bytes to the scanned ZIP.
  private checkPinned(manifest: PluginManifest, entry: PinnedPluginEntry): void {
    if (manifest.id !== entry.id || manifest.version !== entry.version) throw new Error(`插件包是 ${manifest.id} ${manifest.version}，与插件市场的 ${entry.id} ${entry.version} 不一致，已拒绝安装`)
    if (!sameMarketAccess(manifest.access, entry.access)) throw new Error('插件包声明的访问范围与插件市场显示的不一致，已拒绝安装')
    if (pluginHasCode(manifest) !== entry.code) throw new Error('插件包是否含代码与插件市场显示的不一致，已拒绝安装')
  }

  // The package is the one the user was shown, else nothing is installed. Without an approval (a
  // client from before them) there is nothing to hold it to.
  private checkApproved(manifest: PluginManifest, sha256: string | null, approval: PluginApproval | undefined): void {
    if (!approval) return
    const changed = approval.id !== manifest.id || approval.version !== manifest.version
      || (approval.sha256 !== undefined && approval.sha256 !== sha256)
      || (approval.access !== undefined && !sameAccess(approval.access ?? undefined, manifest.access))
      || (approval.code !== undefined && approval.code !== pluginHasCode(manifest))
    if (changed) throw new Rejection(PACKAGE_CHANGED, `插件包已不是你确认时的 ${approval.id} ${approval.version}（现在是 ${manifest.id} ${manifest.version}），没有安装。请重新查看后再试`)
  }

  // A version that adds to what the running one reaches (its access list, code, MCP servers) waits
  // for the user to accept exactly that difference. A first install has nothing to compare with: the
  // client shows the whole list (plugins.inspect), which checkApproved holds the package to.
  private checkWidening(current: Installed | undefined, next: PluginManifest, consent: Consent): void {
    const added = current ? pluginAccessAdded(current.manifest, next) : null
    if (!current || !added) return
    const seen = consent.approval ? consent.approval.added
      : !consent.acceptAccess ? undefined
      : consent.kept ? added
      : current.update?.latestVersion === next.version ? current.update.accessAdded : undefined
    if (seen && accessCovered(added, seen)) return
    const payload: PluginWidenedRefusal = { version: next.version, added }
    throw new Rejection(ACCESS_WIDENED, `${next.name ?? next.id} ${next.version} 需要更多访问权限，请确认后再切换`, undefined, payload)
  }

  // Records a newer release found by an update that was refused, so clients list what it now is.
  private async noteUpdate(current: Installed, manifest: PluginManifest): Promise<void> {
    if (rcompare(manifest.version, current.manifest.version) >= 0) return
    const added: PluginAccessAdded | null = pluginAccessAdded(current.manifest, manifest)
    const update = { availability: 'available' as const, latestVersion: manifest.version, checkedAt: Date.now(), error: null, ...(added ? { accessAdded: added } : {}) }
    const plugins = this.registry.plugins.map((record) => record === current ? { ...record, update } : record)
    try {
      await this.registry.commit(plugins)
      this.listing.changed(this.listing.list())
    } catch (error) { console.error(`[plugins] could not record the release of ${current.manifest.id}: ${message(error)}`) }
  }

  // Whether a package from `to` may take over a plugin installed from `from`: the same repository,
  // or two the market's entry names as its own (it moved); or the user's own files both times, which
  // carry no origin to tell apart.
  private sameOrigin(id: string, from: Installed['origin'], to: PluginInstallSource): boolean {
    if (to.kind === 'local' || from.kind === 'local') return to.kind === from.kind
    const entry = this.index.current().entries.find((candidate) => candidate.id === id)
    const listed = (repository: string) => Boolean(entry && [entry.repository, ...(entry.previousRepositories ?? [])].some((known) => known.toLowerCase() === repository.toLowerCase()))
    if (from.kind === 'bundled') return listed(to.repository)
    return from.repository.toLowerCase() === to.repository.toLowerCase() || (listed(from.repository) && listed(to.repository))
  }

}

function originText(origin: Installed['origin']): string {
  return origin.kind === 'local' ? '本地文件' : origin.kind === 'bundled' ? '旧版 Antumi 内置' : ` ${origin.repository} `
}

function withVerified(current: Installed | undefined, entry: PinnedPluginEntry): NonNullable<Installed['verified']> {
  return [...(current?.verified ?? []).filter((item) => item.version !== entry.version), { version: entry.version, sha256: entry.sha256, scanned: entry.scanned }]
}

async function sameFiles(a: string, b: string): Promise<boolean> {
  const files = async (root: string) => {
    const names = (await readdir(root, { recursive: true })).sort()
    const kinds = await Promise.all(names.map(async (name) => {
      const info = await lstat(path.join(root, name))
      return info.isFile() ? 'file' : info.isDirectory() ? 'dir' : 'other'
    }))
    return names.map((name, index) => `${kinds[index]}:${name.split(path.sep).join('/')}`)
  }
  try {
    const [left, right] = await Promise.all([files(a), files(b)])
    if (!isDeepStrictEqual(left, right) || left.some((entry) => entry.startsWith('other:'))) return false
    for (const entry of left) {
      if (!entry.startsWith('file:')) continue
      const name = entry.slice('file:'.length)
      if (!(await readFile(path.join(a, name))).equals(await readFile(path.join(b, name)))) return false
    }
    return true
  } catch { return false }
}

function message(error: unknown): string { return error instanceof Error ? error.message : String(error) }
