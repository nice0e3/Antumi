import { z } from 'zod'
import { McpServerName } from './mcp'

// What a plugin may ask of Antumi's own data. Core enforces these; nothing outside the list is
// served (docs/PLUGIN-SYSTEM-PLAN.md, 访问清单).
export const PLUGIN_ACCESS_SCOPES = ['tasks:read', 'tasks:write', 'conversations:read', 'conversations:content', 'conversations:send', 'workspace:read', 'sources:read', 'agents:read', 'usage:read', 'routines:run', 'model:quick', 'notify'] as const
export const PluginAccessScope = z.enum(PLUGIN_ACCESS_SCOPES)
export type PluginAccessScope = z.infer<typeof PluginAccessScope>

const Why = z.string().max(200)
// An origin as the URL standard writes it, so two spellings of one site compare equal.
const HttpsOrigin = z.string().max(300).refine((value) => {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.origin === value
  } catch { return false }
})

export const PluginAccessGrant = z.object({ scope: PluginAccessScope, why: Why.optional(), translations: z.object({ en: z.object({ why: Why.optional() }) }).optional() })
export type PluginAccessGrant = z.infer<typeof PluginAccessGrant>
export const PluginFileAccess = z.object({ path: z.string().min(1).max(500), mode: z.enum(['read', 'write']) })
export type PluginFileAccess = z.infer<typeof PluginFileAccess>

// antumi is enforced; network, files and processes are the plugin's own word, which nothing can hold
// a Node process to. networkFromSettings: it also reaches the addresses the user enters in its
// settings (a self-hosted tracker), which no fixed list can name.
export const PluginAccess = z.object({
  antumi: z.array(PluginAccessGrant).max(16).refine((grants) => new Set(grants.map((grant) => grant.scope)).size === grants.length).default([]),
  network: z.array(HttpsOrigin).max(32).default([]),
  files: z.array(PluginFileAccess).max(16).default([]),
  processes: z.array(z.string().min(1).max(200)).max(16).default([]),
  networkFromSettings: z.literal(true).optional()
})
export type PluginAccess = z.infer<typeof PluginAccess>

// What `after` asks for that `before` did not, or null when nothing: a reason changing is not more
// access, and writing a path covers reading it. No list is none: a plugin that never declared one
// and starts to is asked about all of it.
export function accessAdded(before: PluginAccess | undefined, after: PluginAccess | undefined): PluginAccess | null {
  const old = before ?? { antumi: [], network: [], files: [], processes: [] }
  const added: PluginAccess = {
    antumi: (after?.antumi ?? []).filter((grant) => !old.antumi.some((each) => each.scope === grant.scope)),
    network: (after?.network ?? []).filter((origin) => !old.network.includes(origin)),
    files: (after?.files ?? []).filter((file) => !old.files.some((each) => each.path === file.path && (each.mode === file.mode || each.mode === 'write'))),
    processes: (after?.processes ?? []).filter((name) => !old.processes.includes(name)),
    ...(after?.networkFromSettings && !old.networkFromSettings ? { networkFromSettings: true } : {})
  }
  return added.antumi.length + added.network.length + added.files.length + added.processes.length > 0 || added.networkFromSettings ? added : null
}

// Whether a package has code in it: a backend (entry) or a script an agent runs (an MCP server's
// main). A package of data and remote addresses alone has none, which is what 不含代码 promises.
export function pluginHasCode(manifest: { entry?: unknown; contributes: { mcpServers?: ReadonlyArray<{ main?: string } | { url: string }> } }): boolean {
  return manifest.entry !== undefined || (manifest.contributes.mcpServers ?? []).some((server) => 'main' in server)
}

// What a version adds over the installed one, as a client lists it: its access list's additions, and
// what reaches as far without being on the list: code where there was none, and MCP servers, which
// agents run (main) or send their tool calls to (url) whether or not access.network names the site.
export const PluginAccessAdded = PluginAccess.extend({
  code: z.literal(true).optional(),
  mcpServers: z.array(z.object({ name: McpServerName, url: z.string().max(2048).optional() })).max(16).optional()
})
export type PluginAccessAdded = z.infer<typeof PluginAccessAdded>
type Reaching = { access?: PluginAccess; entry?: unknown; contributes: { mcpServers?: ReadonlyArray<{ name: string; main: string } | { name: string; url: string }> } }

// A server counts as added unless the old version had one of that name reaching the same way.
export function pluginAccessAdded(before: Reaching, after: Reaching): PluginAccessAdded | null {
  const target = (server: { main: string } | { url: string }) => 'url' in server ? server.url : 'main'
  const servers = (after.contributes.mcpServers ?? []).filter((server) => !(before.contributes.mcpServers ?? []).some((old) => old.name === server.name && target(old) === target(server)))
  const code = !pluginHasCode(before) && pluginHasCode(after)
  const access = accessAdded(before.access, after.access)
  if (!access && !code && servers.length === 0) return null
  return {
    ...(access ?? { antumi: [], network: [], files: [], processes: [] }),
    ...(code ? { code: true } : {}),
    ...(servers.length > 0 ? { mcpServers: servers.map((server) => ({ name: server.name, ...('url' in server ? { url: server.url } : {}) })) } : {})
  }
}

// Whether everything in added is among what the user was shown (seen), so nothing beyond it is taken.
export function accessCovered(added: PluginAccessAdded, seen: PluginAccessAdded | undefined): boolean {
  if (accessAdded(seen, added)) return false
  if (added.code && !seen?.code) return false
  return (added.mcpServers ?? []).every((server) => seen?.mcpServers?.some((each) => each.name === server.name && each.url === server.url))
}
