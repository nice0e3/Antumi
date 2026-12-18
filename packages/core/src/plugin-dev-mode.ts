import { watch, type FSWatcher } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import type { PluginInfo, PluginInspection } from '@antumi/protocol'
import { readManifest, readPluginPackage } from './plugin-package'
import { inspection, type Installed } from './plugin-record'
import type { PluginRegistry } from './plugin-registry'
import { Rejection } from './rejection'

const MAX_DEV_PLUGINS = 8
// Several files change in a burst when a bundler writes.
const DEV_DEBOUNCE_MS = 250
export type DevWatcher = { close(): void }
// onChange fires for any change under the directory; onError when the watcher itself fails.
export type DevWatch = (directory: string, onChange: () => void, onError: (error: Error) => void) => DevWatcher

const watchDirectory: DevWatch = (directory, onChange, onError) => {
  // Recursive on macOS, Windows and Linux (Node 20+); a miss here is what plugins.reloadDev is for.
  const watcher: FSWatcher = watch(directory, { recursive: true, persistent: false }, (_event, name) => {
    if (!name || !/(?:^|[\\/])(?:node_modules|\.git)(?:[\\/]|$)/.test(name.toString())) onChange()
  })
  watcher.on('error', onError)
  return watcher
}

export type DevRegistry = Pick<PluginRegistry, 'plugins' | 'find' | 'record' | 'closing' | 'directoryOf' | 'prepare' | 'activate' | 'fail' | 'serialize'>
// info: the plugin as clients list it, once a change is done.
export type PluginDevModeOptions = { antumiVersion: string; info: (id: string) => PluginInfo; watch?: DevWatch; debounceMs?: number }

// Plugins loaded in place from a directory an author is working in, behind core's developer switch:
// registering one, and reloading it when its files change or when asked.
export class PluginDevMode {
  private on = false
  private readonly watchers = new Map<string, DevWatcher>()
  private readonly timers = new Map<string, NodeJS.Timeout>()
  private readonly antumiVersion: string
  private readonly info: (id: string) => PluginInfo
  private readonly watchDev: DevWatch
  private readonly debounceMs: number

  constructor(private readonly registry: DevRegistry, options: PluginDevModeOptions) {
    this.antumiVersion = options.antumiVersion
    this.info = options.info
    this.watchDev = options.watch ?? watchDirectory
    this.debounceMs = options.debounceMs ?? DEV_DEBOUNCE_MS
  }

  // The developer switch is core's setting, not a client's: the directory is on core's machine, and a
  // remote core must refuse whatever client asks.
  setOn(on: boolean): void {
    if (this.on === on) return
    this.on = on
    this.syncWatchers()
  }

  requireOn(): void {
    if (!this.on) throw new Rejection('plugin-dev-disabled', '开发者模式未开启')
  }

  // Reads a directory's manifest in place, as install would, without registering or running it.
  async inspect(directory: string): Promise<PluginInspection> {
    this.requireOn()
    if (this.registry.closing) throw new Rejection('plugin-failed', '插件服务正在关闭')
    try {
      const read = await readPluginPackage(await this.directory(directory), this.antumiVersion)
      return inspection(read, this.registry.find(read.manifest.id))
    }
    catch (error) { throw new Rejection('plugin-failed', message(error)) }
  }

  // Registers a directory to run from where it is. A bundler's output changes in place, so the
  // version need not: the plugin reloads on change (watchDirectory) or on reload.
  async install(directory: string): Promise<PluginInfo> {
    this.requireOn()
    return this.registry.serialize(async () => {
      const where = await this.directory(directory)
      const manifest = await readManifest(where, this.antumiVersion)
      const current = this.registry.find(manifest.id)
      if (current && !current.dev) throw new Error(`已安装了插件 ${manifest.id}，请先卸载它再加载开发中的版本`)
      if (current && current.origin.kind === 'local' && current.origin.path !== where) throw new Error(`插件 ${manifest.id} 已从 ${current.origin.path} 加载，请先移除它`)
      if (!current && this.registry.plugins.filter((entry) => entry.dev).length >= MAX_DEV_PLUGINS) throw new Error(`最多同时加载 ${MAX_DEV_PLUGINS} 个开发中的插件`)
      const candidate = await this.registry.prepare(where)
      const record: Installed = { manifest: candidate.manifest, enabled: true, versions: [], origin: { kind: 'local', path: where }, dev: true }
      await this.registry.activate(record, candidate)
      return this.info(manifest.id)
    })
  }

  // For what the watcher can miss: a file system that sends no events (a network share, a container
  // mount), or a core that was told of none while the switch was off.
  async reload(id: string): Promise<PluginInfo> {
    this.requireOn()
    return this.registry.serialize(() => this.reloadInner(id))
  }

  // A failed reload keeps the record and says why: the plugin stops serving until a change fixes it.
  private async reloadInner(id: string): Promise<PluginInfo> {
    const record = this.registry.record(id)
    if (!record.dev) throw new Error('只有开发中的插件可以重新加载')
    if (!record.enabled) return this.info(id)
    try {
      const directory = this.registry.directoryOf(record)
      const manifest = await readManifest(directory, this.antumiVersion)
      if (manifest.id !== id) throw new Error(`目录里的插件 ID 变成了 ${manifest.id}，与已注册的 ${id} 不一致；请移除后重新加载`)
      const candidate = await this.registry.prepare(directory)
      await this.registry.activate({ ...record, manifest: candidate.manifest }, candidate)
    } catch (error) { await this.registry.fail(record, error) }
    return this.info(id)
  }

  private async directory(directory: string): Promise<string> {
    if (!path.isAbsolute(directory)) throw new Error('请给出插件目录的完整路径')
    const real = await realpath(directory)
    if (!(await lstat(real)).isDirectory()) throw new Error('插件目录无效')
    return real
  }

  // A watcher exists for an enabled dev plugin while the switch is on, and for nothing else.
  syncWatchers(): void {
    const wanted = new Map(this.registry.plugins.filter((record) => record.dev && record.enabled && this.on && !this.registry.closing).map((record) => [record.manifest.id, this.registry.directoryOf(record)]))
    for (const [id, watcher] of this.watchers) {
      if (wanted.has(id)) continue
      watcher.close()
      this.watchers.delete(id)
      clearTimeout(this.timers.get(id))
      this.timers.delete(id)
    }
    for (const [id, directory] of wanted) {
      if (this.watchers.has(id)) continue
      try {
        this.watchers.set(id, this.watchDev(directory, () => this.changed(id), (error) => {
          console.error(`[plugins] watching ${directory} failed: ${error.message}`)
          this.watchers.get(id)?.close()
          this.watchers.delete(id)
        }))
      } catch (error) { console.error(`[plugins] cannot watch ${directory}, reload it by hand: ${message(error)}`) }
    }
  }

  private changed(id: string): void {
    clearTimeout(this.timers.get(id))
    this.timers.set(id, setTimeout(() => {
      this.timers.delete(id)
      void this.registry.serialize(() => this.reloadInner(id)).catch(() => {})
    }, this.debounceMs))
  }
}

function message(error: unknown): string { return error instanceof Error ? error.message : String(error) }
