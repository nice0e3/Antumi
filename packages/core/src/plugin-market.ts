import path from 'node:path'
import { rcompare } from 'semver'
import { z } from 'zod'
import { accessAdded, isPinnedPluginEntry, pluginHasCode, type PinnedPluginEntry, PinnedPluginEntry as PinnedSchema, type PluginAccess, PluginFlag, PluginIndexEntry, type PluginInstallSource, type PluginManifest, type PluginMarket, type PluginMarketEntry, type PluginUpdate, UnpinnedPluginEntry } from '@antumi/protocol'
import { readJsonIfExists, writePrivateJson } from '@antumi/protocol/node'
import { fetchMarketIndex } from './plugin-package'

export type MarketIndex = { entries: PinnedPluginEntry[]; flagged: PluginFlag[] }

// One entry or flag this version cannot read is dropped on its own, so a newer index never blanks
// the market for an older app. A version it does not know is a format it cannot read at all.
export function parseMarketIndex(raw: unknown): MarketIndex {
  const index = z.object({ version: z.literal(1), plugins: z.array(z.unknown()), flagged: z.array(z.unknown()).default([]) }).parse(raw)
  return { entries: distinct(index.plugins.flatMap((entry) => PluginIndexEntry.safeParse(entry).data ?? [])), flagged: distinct(index.flagged.flatMap((flag) => PluginFlag.safeParse(flag).data ?? [])) }
}

// The app's own copy: the same shape, except that an entry may be unpinned (no scanned release yet).
export function parseMarketSnapshot(raw: unknown): { entries: PluginMarketEntry[]; flagged: PluginFlag[] } {
  const snapshot = z.object({ version: z.literal(1), plugins: z.array(z.unknown()), flagged: z.array(z.unknown()).default([]) }).parse(raw)
  // Decided by the hash's presence, so a broken pinned entry is dropped rather than read as unpinned.
  const entry = (value: unknown) => (typeof value === 'object' && value !== null && 'sha256' in value ? PinnedSchema : UnpinnedPluginEntry).safeParse(value).data ?? []
  return { entries: distinct(snapshot.plugins.flatMap(entry)), flagged: distinct(snapshot.flagged.flatMap((flag) => PluginFlag.safeParse(flag).data ?? [])) }
}

const distinct = <T extends { id: string }>(items: T[]): T[] => items.filter((item, index) => items.findIndex((other) => other.id === item.id) === index)

// What the market lists: the index's entries, each keeping the snapshot's former addresses for it,
// then the snapshot's entries for plugins the index does not list. The index never adds an unpinned one.
export function mergeMarket(remote: MarketIndex | null, snapshot: { entries: PluginMarketEntry[]; flagged: PluginFlag[] }): { entries: PluginMarketEntry[]; flagged: PluginFlag[] } {
  if (!remote) return snapshot
  const listed = new Set(remote.entries.map((entry) => entry.id))
  const entries: PluginMarketEntry[] = remote.entries.map((entry) => {
    const previous = snapshot.entries.find((known) => known.id === entry.id)?.previousRepositories
    return previous ? { ...entry, previousRepositories: previous } : entry
  })
  return { entries: [...entries, ...snapshot.entries.filter((entry) => !listed.has(entry.id))], flagged: remote.flagged }
}

// The pinned entry an installed plugin updates from: same ID, and installed from the entry's
// repository or one it lived in before (or bundled with an old Antumi). A fork stays on its own feed.
export function marketEntryFor(id: string, origin: PluginInstallSource | { kind: 'bundled' }, entries: readonly PluginMarketEntry[]): PinnedPluginEntry | null {
  const entry = entries.find((candidate) => candidate.id === id)
  if (!entry || !isPinnedPluginEntry(entry) || origin.kind === 'local') return null
  if (origin.kind === 'bundled' || origin.repository === entry.repository || entry.previousRepositories?.includes(origin.repository)) return entry
  return null
}

export function flagFor(id: string, version: string, flagged: readonly PluginFlag[]): PluginFlag | null {
  return flagged.find((flag) => flag.id === id && flag.versions.includes(version)) ?? null
}

// From the index alone: only the version it lists is ever offered, never a flagged one, nor one kept
// on disk (the user switched back from it, and the version menu has it). The entry names no MCP
// servers, so what it adds is its access list and code; installing finds any servers it adds.
export function marketUpdate(installed: Pick<PluginManifest, 'id' | 'version' | 'access' | 'entry' | 'contributes'>, kept: readonly string[], entry: PinnedPluginEntry, flagged: readonly PluginFlag[], now: number): PluginUpdate {
  const available = rcompare(entry.version, installed.version) < 0 && !kept.includes(entry.version) && !flagFor(entry.id, entry.version, flagged)
  const access = available ? accessAdded(installed.access, entry.access) : null
  const code = available && entry.code && !pluginHasCode(installed)
  const added = access || code ? { ...(access ?? { antumi: [], network: [], files: [], processes: [] }), ...(code ? { code: true as const } : {}) } : null
  return { availability: available ? 'available' : 'current', latestVersion: available ? entry.version : installed.version, checkedAt: now, error: null, ...(added ? { accessAdded: added } : {}) }
}

// Compared as the index's scan writes it (market/manifest-contract.mjs indexAccess): order and
// translations aside, every grant with its reason, origin, file, program and the settings flag.
export function sameMarketAccess(manifest: PluginAccess | undefined, entry: PluginAccess): boolean {
  if (!manifest) return false
  const canonical = (access: PluginAccess) => JSON.stringify({
    antumi: access.antumi.map((grant) => ({ scope: grant.scope, ...(grant.why ? { why: grant.why } : {}) })).sort((a, b) => a.scope.localeCompare(b.scope)),
    network: [...access.network].sort(),
    files: access.files.map((file) => ({ path: file.path, mode: file.mode })).sort((a, b) => a.path.localeCompare(b.path) || a.mode.localeCompare(b.mode)),
    processes: [...access.processes].sort(),
    networkFromSettings: access.networkFromSettings === true
  })
  return canonical(manifest) === canonical(entry)
}

// Two lists compared the same way, either absent (no list) only when both are.
export function sameAccess(a: PluginAccess | undefined, b: PluginAccess | undefined): boolean {
  return a === undefined || b === undefined ? a === b : sameMarketAccess(a, b)
}

const FRESH = 60 * 60_000
const RETRY_AFTER_FAILURE = 5 * 60_000
const Cache = z.object({ etag: z.string().max(1000).nullable(), fetchedAt: z.number(), index: z.unknown() })

// The index as last fetched, kept on disk with its ETag. Read only when something asks for the
// market, fetched only when a client does: nothing at startup and no timer.
export class PluginMarketIndex {
  private remote: MarketIndex | null = null
  // The index as served, so a cache rewritten after a 304 keeps entries this version drops.
  private raw: unknown = null
  private etag: string | null = null
  private fetchedAt: number | null = null
  private from: PluginMarket['from'] = 'snapshot'
  private error: string | null = null
  private failedAt = 0
  private cacheRead: Promise<void> | null = null
  private fetching: Promise<void> | null = null
  private readonly snapshot: { entries: PluginMarketEntry[]; flagged: PluginFlag[] }

  constructor(private readonly root: string, snapshot: unknown, private readonly onChange: () => void = () => {}) {
    this.snapshot = parseMarketSnapshot(snapshot)
  }

  private get file(): string { return path.join(this.root, '.market.json') }

  // What is known now, without touching disk or network.
  current(): { entries: PluginMarketEntry[]; flagged: PluginFlag[] } {
    return mergeMarket(this.remote, this.snapshot)
  }

  // The cached index, read from disk once.
  ready(): Promise<void> {
    this.cacheRead ??= readJsonIfExists(this.file).then((raw) => {
      if (raw === undefined || this.remote) return
      const cache = Cache.parse(raw)
      this.remote = parseMarketIndex(cache.index)
      this.raw = cache.index
      this.etag = cache.etag
      this.fetchedAt = cache.fetchedAt
      this.from = 'cache'
      this.onChange()
    }).catch((error: unknown) => console.error(`[plugins] the cached market index could not be read: ${error instanceof Error ? error.message : String(error)}`))
    return this.cacheRead
  }

  // refresh: fetch now. Otherwise an index fetched within the hour, or a fetch that failed within
  // minutes, answers without the network.
  async market(refresh = false): Promise<PluginMarket> {
    await this.ready()
    const now = Date.now()
    const fresh = this.fetchedAt !== null && now - this.fetchedAt < FRESH
    const failedRecently = this.error !== null && now - this.failedAt < RETRY_AFTER_FAILURE
    if (refresh || (!fresh && !failedRecently)) await this.fetch()
    return { ...this.current(), from: this.from, fetchedAt: this.fetchedAt, error: this.error }
  }

  private fetch(): Promise<void> {
    this.fetching ??= (async () => {
      try {
        const result = await fetchMarketIndex(this.remote ? this.etag : null)
        const fetchedAt = Date.now()
        if (!result.unchanged) {
          this.remote = parseMarketIndex(result.body)
          this.raw = result.body
          this.etag = result.etag
        }
        this.fetchedAt = fetchedAt
        this.from = 'network'
        this.error = null
        // A copy that cannot be saved costs only a fetch at the next start.
        await writePrivateJson(this.file, { etag: this.etag, fetchedAt, index: this.raw }).catch((error: unknown) => console.error(`[plugins] the market index could not be cached: ${error instanceof Error ? error.message : String(error)}`))
        if (!result.unchanged) this.onChange()
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error)
        this.failedAt = Date.now()
      }
    })().finally(() => { this.fetching = null })
    return this.fetching
  }
}
