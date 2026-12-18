import { mkdir, readdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { MAX_PLUGIN_STORAGE_BYTES, pluginJsonBytes } from '@antumi/protocol'
import { readJsonIfExists, writePrivateJson } from '@antumi/protocol/node'
import { PluginHostError } from './plugin-host'

const StoreFile = z.object({ version: z.literal(1), entries: z.record(z.string(), z.json()) })
type Json = z.infer<typeof StoreFile>['entries'][string]
type Store = { entries: Map<string, Json>; bytes: number }
const STORE = 'storage.json'
const FILES = 'files'

const entryBytes = (key: string, value: Json) => Buffer.byteLength(key) + pluginJsonBytes(value)

// What core keeps for each plugin under ANTUMI_HOME/plugin-data/<id>/: the key-value store the
// storage.* host methods read and write, and files/ that the plugin writes itself (context.dataDir).
// Updates never touch it; it goes only when the user uninstalls with deleteData.
export class PluginData {
  private readonly stores = new Map<string, Store>()
  // Every read and write of one plugin goes in turn: a write lands before the next call sees it.
  private readonly queues = new Map<string, Promise<unknown>>()
  private readonly withData = new Set<string>()
  private readonly listeners = new Set<() => void>()

  constructor(private readonly root: string) {}

  // Told when whether some plugin has data changes.
  watch(listener: () => void): void { this.listeners.add(listener) }

  hasData(id: string): boolean { return this.withData.has(id) }

  // The files directory, made on first use.
  async filesDirectory(id: string): Promise<string> {
    const directory = path.join(this.directory(id), FILES)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    return directory
  }

  get(id: string, key: string): Promise<Json | undefined> {
    return this.queued(id, async () => (await this.store(id)).entries.get(key))
  }

  keys(id: string, prefix = ''): Promise<string[]> {
    return this.queued(id, async () => [...(await this.store(id)).entries.keys()].filter((key) => key.startsWith(prefix)).sort())
  }

  set(id: string, key: string, value: Json): Promise<void> {
    return this.queued(id, async () => {
      const store = await this.store(id)
      const previous = store.entries.get(key)
      const bytes = store.bytes - (previous === undefined ? 0 : entryBytes(key, previous)) + entryBytes(key, value)
      if (bytes > MAX_PLUGIN_STORAGE_BYTES) throw new PluginHostError('storage-full', `插件数据最多 ${MAX_PLUGIN_STORAGE_BYTES / 1024 / 1024} MiB`)
      await this.write(id, store, new Map(store.entries).set(key, value), bytes)
    })
  }

  delete(id: string, key: string): Promise<boolean> {
    return this.queued(id, async () => {
      const store = await this.store(id)
      const previous = store.entries.get(key)
      if (previous === undefined) return false
      const entries = new Map(store.entries)
      entries.delete(key)
      await this.write(id, store, entries, store.bytes - entryBytes(key, previous))
      return true
    })
  }

  // After a call that may have written files of its own, or at startup for the installed plugins.
  async refresh(ids: readonly string[]): Promise<void> {
    let changed = false
    for (const id of ids) {
      const has = await this.queued(id, () => this.holds(id))
      if (has === this.withData.has(id)) continue
      if (has) this.withData.add(id)
      else this.withData.delete(id)
      changed = true
    }
    if (changed) for (const listener of this.listeners) listener()
  }

  remove(id: string): Promise<void> {
    return this.queued(id, async () => {
      await rm(this.directory(id), { recursive: true, force: true })
      this.stores.delete(id)
      if (this.withData.delete(id)) for (const listener of this.listeners) listener()
    })
  }

  private directory(id: string): string { return path.join(this.root, id) }

  private async holds(id: string): Promise<boolean> {
    const loaded = this.stores.get(id)
    if (loaded ? loaded.entries.size > 0 : await exists(path.join(this.directory(id), STORE))) return true
    try { return (await readdir(path.join(this.directory(id), FILES))).length > 0 } catch { return false }
  }

  private async store(id: string): Promise<Store> {
    const loaded = this.stores.get(id)
    if (loaded) return loaded
    const raw = await readJsonIfExists(path.join(this.directory(id), STORE))
    const parsed = raw === undefined ? undefined : StoreFile.safeParse(raw)
    if (parsed && !parsed.success) console.error(`[plugins] ${id}'s stored data could not be read and is set aside until it writes again`)
    const entries = new Map(Object.entries(parsed?.success ? parsed.data.entries : {}))
    const store = { entries, bytes: [...entries].reduce((sum, [key, value]) => sum + entryBytes(key, value), 0) }
    this.stores.set(id, store)
    return store
  }

  // Memory changes only once the file has: a failed write leaves what was there.
  private async write(id: string, store: Store, entries: Map<string, Json>, bytes: number): Promise<void> {
    const file = path.join(this.directory(id), STORE)
    if (entries.size === 0) await rm(file, { force: true })
    else {
      await mkdir(this.directory(id), { recursive: true, mode: 0o700 })
      await writePrivateJson(file, { version: 1, entries: Object.fromEntries(entries) })
    }
    store.entries = entries
    store.bytes = bytes
    const has = entries.size > 0 || await this.holds(id)
    if (has !== this.withData.has(id)) {
      if (has) this.withData.add(id)
      else this.withData.delete(id)
      for (const listener of this.listeners) listener()
    }
  }

  private queued<T>(id: string, run: () => Promise<T>): Promise<T> {
    const next = (this.queues.get(id) ?? Promise.resolve()).then(run)
    const settled = next.catch(() => {})
    this.queues.set(id, settled)
    void settled.then(() => { if (this.queues.get(id) === settled) this.queues.delete(id) })
    return next
  }
}

async function exists(file: string): Promise<boolean> {
  try { await stat(file); return true } catch { return false }
}
