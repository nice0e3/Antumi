import { z } from 'zod'
import { PluginAccess } from './plugin-access'
import { PluginDisplayIcon, PluginId, PluginVersion, RecommendedPlugin } from './plugin'

// The plugin market: an index in flyhero/antumi-plugins (market/plugins.json, checked by its
// market/index.mjs) naming each listed plugin's scanned release, plus a snapshot shipped in the app.
export const PLUGIN_MARKET_INDEX_URL = 'https://raw.githubusercontent.com/flyhero/antumi-plugins/main/market/plugins.json'
export const PLUGIN_MARKET_OFFICIAL_REPOSITORY = 'flyhero/antumi-plugins'

const Repository = RecommendedPlugin.shape.repository
const ReleaseTag = z.string().min(1).max(100).regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/).refine((tag) => !tag.includes('..'))
const Text = (max: number) => z.string().max(max).refine((value) => value.trim().length > 0)
export const PluginMarketScan = z.object({ at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), rules: z.number().int().positive() })
export type PluginMarketScan = z.infer<typeof PluginMarketScan>

// A release the index pins: the exact ZIP (tag, asset, sha256) that was scanned, and what its
// manifest says it reaches. contributes names kinds (sources, skills, …), kept as text so a kind
// this version does not know yet still lists.
const pinnedFields = {
  id: PluginId, name: Text(64), description: Text(400), descriptionEn: Text(400),
  author: z.string().min(1).max(39), repository: Repository, tagPrefix: RecommendedPlugin.shape.tagPrefix,
  tag: ReleaseTag, version: PluginVersion, asset: z.string().max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*\.zip$/),
  sha256: z.string().regex(/^[0-9a-f]{64}$/), code: z.boolean(), contributes: z.array(z.string().min(1).max(64)).max(32),
  access: PluginAccess, scanned: PluginMarketScan,
  // The manifest's icon, copied by the index (a file's as its data URL); a bad one costs the icon,
  // never the entry.
  icon: PluginDisplayIcon.optional().catch(undefined)
}

// The index's own rules (market/index.mjs) that the download address and the author column rest on.
function checkPinned(entry: { id: string; author: string; repository: string; tagPrefix?: string | undefined; tag: string; version: string; asset: string }, context: z.RefinementCtx): void {
  const tagged = entry.tagPrefix !== undefined ? entry.tag === entry.tagPrefix + entry.version : entry.tag === entry.version || entry.tag === `v${entry.version}`
  if (!tagged) context.addIssue({ code: 'custom', path: ['tag'], message: 'tag must be tagPrefix + version' })
  if (!entry.asset.endsWith(`-${entry.version}.zip`)) context.addIssue({ code: 'custom', path: ['asset'], message: 'asset must be <name>-<version>.zip' })
  if (entry.repository.split('/')[0] !== entry.author) context.addIssue({ code: 'custom', path: ['author'], message: 'author must own the repository' })
  if (entry.id.startsWith('antumi.') && entry.repository !== PLUGIN_MARKET_OFFICIAL_REPOSITORY) context.addIssue({ code: 'custom', path: ['id'], message: 'antumi. ids are Antumi\'s own' })
}

// An entry as the remote index holds it.
export const PluginIndexEntry = z.object(pinnedFields).superRefine(checkPinned)
export type PluginIndexEntry = z.infer<typeof PluginIndexEntry>
// previousRepositories: where the plugin lived before, from the app's snapshot, so an install from
// an old address still counts as this entry's.
export const PinnedPluginEntry = z.object({ ...pinnedFields, previousRepositories: RecommendedPlugin.shape.previousRepositories }).superRefine(checkPinned)
export type PinnedPluginEntry = z.infer<typeof PinnedPluginEntry>
// Only the app's snapshot holds these: a plugin with no scanned release yet, installed as the old
// recommended list did (latest release by tag prefix), and never reported as scanned.
export const UnpinnedPluginEntry = RecommendedPlugin
export type UnpinnedPluginEntry = z.infer<typeof UnpinnedPluginEntry>
export const PluginMarketEntry = z.union([PinnedPluginEntry, UnpinnedPluginEntry])
export type PluginMarketEntry = z.infer<typeof PluginMarketEntry>
export const isPinnedPluginEntry = (entry: PluginMarketEntry): entry is PinnedPluginEntry => 'sha256' in entry

// Versions found to be bad after they were listed. Antumi only warns; it never disables them.
export const PluginFlag = z.object({ id: PluginId, versions: z.array(PluginVersion).min(1).max(100), reason: Text(400), reasonEn: Text(400) })
export type PluginFlag = z.infer<typeof PluginFlag>

// from: where the index in use came from. fetchedAt: when the network last gave or confirmed it
// (null when only the snapshot is known). error: the last fetch's failure, when it failed.
export const PluginMarket = z.object({
  entries: z.array(PluginMarketEntry),
  flagged: z.array(PluginFlag),
  from: z.enum(['network', 'cache', 'snapshot']),
  fetchedAt: z.number().nullable(),
  error: z.string().nullable()
})
export type PluginMarket = z.infer<typeof PluginMarket>
