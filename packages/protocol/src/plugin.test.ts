import { expect, it } from 'vitest'
import { rpcNotifications, rpcSchemas } from './rpc'
import { githubRepository, MAX_PLUGIN_ICON_BYTES, PluginCall, pluginContributions, PluginInfo, PluginInspection, PluginInstallSource, PluginManifest, pluginSchemas, PluginUpdate, RecommendedPlugin } from './plugin'

const detail = { key: 'DEMO-1', title: 'Example', url: 'https://example.com/1', status: 'Open', statusCategory: 'todo', type: 'Issue', priority: null, updatedAt: null, markdown: '# Example' }

it('keeps existing install sources compatible and accepts per-plugin release selectors', () => {
  expect(PluginInstallSource.parse({ kind: 'github', repository: 'demo/plugin' })).toEqual({ kind: 'github', repository: 'demo/plugin' })
  expect(PluginInstallSource.parse({ kind: 'github', repository: 'demo/plugins', tagPrefix: 'github-v', asset: 'github.zip' })).toMatchObject({ tagPrefix: 'github-v', asset: 'github.zip' })
  expect(PluginInstallSource.safeParse({ kind: 'github', repository: 'demo/plugins', tagPrefix: '' }).success).toBe(false)
  expect(RecommendedPlugin.parse({ id: 'antumi.github', name: 'GitHub', repository: 'demo/plugins', tagPrefix: 'github-v', description: '', descriptionEn: '', previousRepositories: ['demo/old-plugin'] })).toMatchObject({ previousRepositories: ['demo/old-plugin'] })
})

it('reads a GitHub project from an owner/repository or a project address', () => {
  expect(githubRepository('demo/plugin')).toBe('demo/plugin')
  expect(githubRepository(' https://github.com/Demo/plugin.git/ ')).toBe('Demo/plugin')
  expect(githubRepository('https://www.github.com/demo/plugin/tree/main')).toBe('demo/plugin')
  expect(githubRepository('github.com/demo/plugin/releases')).toBe('demo/plugin')
  for (const input of ['', 'demo', 'https://gitlab.com/demo/plugin', 'https://github.com/demo', 'not a project']) {
    expect(githubRepository(input)).toBeNull()
  }
})

it('accepts existing text plugins and validates optional image encoding and limits', () => {
  const schema = pluginSchemas.fetch.result
  expect(schema.safeParse(detail).success).toBe(true)
  expect(schema.safeParse({ ...detail, images: [{ name: 'shot.png', base64: 'AQI=' }] }).success).toBe(true)
  for (const base64 of ['AQI', 'AQI?', '=AAA', 'AA=A', 'A===']) {
    expect(schema.safeParse({ ...detail, images: [{ name: 'bad.png', base64 }] }).success).toBe(false)
  }
  expect(schema.safeParse({ ...detail, images: Array.from({ length: 21 }, () => ({ name: '', base64: '' })) }).success).toBe(false)
  const base64 = Buffer.alloc(10 * 1024 * 1024).toString('base64')
  expect(schema.safeParse({ ...detail, images: [{ name: 'limit.png', base64 }] }).success).toBe(true)
  expect(schema.safeParse({ ...detail, images: [{ name: 'too-big.png', base64: Buffer.alloc(10 * 1024 * 1024 + 1).toString('base64') }] }).success).toBe(false)
  expect(schema.safeParse({ ...detail, images: Array.from({ length: 6 }, () => ({ name: '', base64 })) }).success).toBe(false)
})

const manifest = { id: 'demo.plugin', version: '1.0.0', engines: { antumi: '>=0.1.0' }, entry: { runtime: 'node', main: 'main.mjs' } }
const source = { id: 'demo', name: 'Demo', settings: [] }
const page = { id: 'reader', label: '阅读', translations: { en: { label: 'Reader' } }, entry: 'page/index.html' }

it('keeps source-only manifests as they were and accepts pages beside or instead of sources', () => {
  expect(PluginManifest.parse({ ...manifest, contributes: { sources: [source] } }).contributes).toEqual({ sources: [source], pages: [] })
  expect(PluginManifest.parse({ ...manifest, contributes: { pages: [page] } }).contributes).toEqual({ sources: [], pages: [page] })
  expect(PluginManifest.safeParse({ ...manifest, contributes: { sources: [source], pages: [page] } }).success).toBe(true)
  expect(PluginManifest.safeParse({ ...manifest, contributes: {} }).success).toBe(false)
  expect(PluginManifest.safeParse({ ...manifest, contributes: { sources: [] } }).success).toBe(false)
  expect(PluginManifest.safeParse({ ...manifest, contributes: { pages: [{ ...page, id: 'Reader' }] } }).success).toBe(false)
  expect(PluginManifest.safeParse({ ...manifest, contributes: { pages: Array.from({ length: 5 }, (_, index) => ({ ...page, id: `p${index}` })) } }).success).toBe(false)
})

it('takes one page as the settings page, carried to the info and inspection, and refuses a second', () => {
  const settings = { ...page, id: 'setup', placement: 'settings' }
  const parsed = PluginManifest.parse({ ...manifest, contributes: { pages: [page, settings] } })
  expect(parsed.contributes.pages.map((each) => each.placement)).toEqual([undefined, 'settings'])
  expect(PluginManifest.safeParse({ ...manifest, contributes: { pages: [{ ...page, placement: 'sidebar' }, settings] } }).success).toBe(true)
  expect(PluginManifest.safeParse({ ...manifest, contributes: { pages: [settings, { ...settings, id: 'more' }] } }).success).toBe(false)
  expect(PluginManifest.safeParse({ ...manifest, contributes: { pages: [{ ...page, placement: 'panel' }] } }).success).toBe(false)
  expect(PluginInfo.parse({ ...manifest, enabled: true, sources: [], pages: [settings], versions: ['1.0.0'], origin: { kind: 'bundled' }, problem: null }).pages[0]?.placement).toBe('settings')
  expect(PluginInspection.parse({ id: 'demo.plugin', version: '1.0.0', code: true, sources: [], pages: [settings], contributions: [] }).pages[0]?.placement).toBe('settings')
})

it('reads a handshake and a plugin record from before pages', () => {
  expect(pluginSchemas.handshake.result.parse({ protocolVersion: 1, id: 'demo.plugin', version: '1.0.0', sources: ['demo'] }).pages).toEqual([])
  expect(PluginInfo.parse({ id: 'demo.plugin', version: '1.0.0', enabled: true, sources: [source], versions: ['1.0.0'], origin: { kind: 'bundled' }, problem: null }).pages).toEqual([])
  expect(pluginSchemas.page.params.safeParse({ page: 'reader', method: 'list', params: { channel: 'hot' } }).success).toBe(true)
  expect(PluginCall.safeParse({ type: 'call', id: 'call', method: 'page', params: {} }).success).toBe(true)
})

it('preserves optional sidebar icon paths and rejects markup or external resources', () => {
  const icon = { path: 'M6 4v12h9' }
  expect(PluginManifest.parse({ ...manifest, contributes: { pages: [{ ...page, icon }] } }).contributes.pages[0]?.icon).toEqual(icon)
  const record = PluginInfo.parse({ ...manifest, enabled: true, sources: [], pages: [{ ...page, icon }], versions: ['1.0.0'], origin: { kind: 'bundled' }, problem: null })
  expect(record.pages[0]?.icon).toEqual(icon)
  for (const path of ['', 'M'.repeat(2049), '<svg onload="alert(1)">', 'https://example.com/logo.svg']) {
    expect(PluginManifest.safeParse({ ...manifest, contributes: { pages: [{ ...page, icon: { path } }] } }).success).toBe(false)
  }
})

it('carries a plugin\'s own icon to its info and inspection, and refuses markup in it', () => {
  const icon = { path: 'M4 10h12M10 4v12' }
  expect(PluginManifest.parse({ ...manifest, icon, contributes: { pages: [page] } }).icon).toEqual(icon)
  expect(PluginInfo.parse({ ...manifest, icon, enabled: true, sources: [], versions: ['1.0.0'], origin: { kind: 'bundled' }, problem: null }).icon).toEqual(icon)
  // One a newer core sends that this client cannot read costs the icon, not the row.
  const info = PluginInfo.parse({ ...manifest, icon: { path: '<svg/>' }, enabled: true, sources: [], versions: ['1.0.0'], origin: { kind: 'bundled' }, problem: null })
  expect(info.icon).toBeUndefined()
  expect(PluginInspection.parse({ id: 'demo.pack', version: '1.0.0', icon, code: false, sources: [], pages: [], contributions: [] }).icon).toEqual(icon)
  for (const path of ['', '<svg onload="alert(1)">', 'url(https://example.com/a.png)', 'M'.repeat(2049)]) {
    expect(PluginManifest.safeParse({ ...manifest, icon: { path }, contributes: { pages: [page] } }).success).toBe(false)
  }
  // A brand's solid mark, as Simple Icons draws it on a 24px grid.
  const mark = { path: 'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385', fill: true }
  expect(PluginManifest.parse({ ...manifest, icon: mark, contributes: { pages: [page] } }).icon).toEqual(mark)
  expect(PluginManifest.safeParse({ ...manifest, icon: { ...mark, fill: 'yes' }, contributes: { pages: [page] } }).success).toBe(false)
})

it('takes a logo file on the plugin\'s icon only, and carries it to clients as a data URL', () => {
  expect(PluginManifest.parse({ ...manifest, icon: { file: 'icon.svg' }, contributes: { pages: [page] } }).icon).toEqual({ file: 'icon.svg' })
  expect(PluginManifest.parse({ ...manifest, icon: { file: 'assets/logo.png' }, contributes: { pages: [page] } }).icon).toEqual({ file: 'assets/logo.png' })
  // Lower-case extensions only, as the market's scan takes them.
  for (const file of ['', 'icon.gif', 'icon.svg.js', 'logo.SVG', 'logo.Png', 'a'.repeat(237) + '.svg']) {
    expect(PluginManifest.safeParse({ ...manifest, icon: { file }, contributes: { pages: [page] } }).success).toBe(false)
  }
  // A file stands alone: beside a path or fill it is neither form, not a path with the file dropped.
  for (const icon of [{ file: 'icon.svg', path: 'M4 10h12' }, { file: 'icon.svg', fill: true }]) {
    expect(PluginManifest.safeParse({ ...manifest, icon, contributes: { pages: [page] } }).success).toBe(false)
  }
  expect(PluginManifest.safeParse({ ...manifest, contributes: { pages: [{ ...page, icon: { file: 'icon.svg' } }] } }).success).toBe(false)

  const record = { ...manifest, enabled: true, sources: [], versions: ['1.0.0'], origin: { kind: 'bundled' }, problem: null }
  for (const data of ['data:image/svg+xml;base64,PHN2Zy8+', 'data:image/png;base64,iVBORw0KGgo=']) {
    expect(PluginInfo.parse({ ...record, icon: { data } }).icon).toEqual({ data })
    expect(PluginInspection.parse({ id: 'demo.pack', version: '1.0.0', icon: { data }, code: false, sources: [], pages: [], contributions: [] }).icon).toEqual({ data })
  }
  const largest = `data:image/svg+xml;base64,${Buffer.alloc(MAX_PLUGIN_ICON_BYTES).toString('base64')}`
  expect(PluginInfo.parse({ ...record, icon: { data: largest } }).icon).toEqual({ data: largest })
  // Anything else costs the icon, never the row.
  for (const data of ['data:image/gif;base64,R0lGODlh', 'data:text/html;base64,PHNjcmlwdD4=', 'https://example.com/logo.png', 'data:image/png;base64,', 'data:image/png;base64,abc', 'data:image/svg+xml,<svg/>',
    `data:image/png;base64,${Buffer.alloc(MAX_PLUGIN_ICON_BYTES + 3).toString('base64')}`]) {
    const parsed = PluginInfo.parse({ ...record, icon: { data } })
    expect(parsed.icon).toBeUndefined()
    expect(parsed.id).toBe('demo.plugin')
  }
  // A file form is the manifest's, never a client's: core sends the data.
  expect(PluginInfo.parse({ ...record, icon: { file: 'icon.svg' } }).icon).toBeUndefined()
})

const pack = { id: 'demo.pack', version: '1.0.0', engines: { antumi: '>=0.1.0' } }
const command = { name: 'review', description: 'Review the change', prompt: 'Review $ARGUMENTS' }

it('reads an older manifest exactly as before, with no new keys filled in', () => {
  const parsed = PluginManifest.parse({ ...manifest, contributes: { sources: [source] } })
  expect(Object.keys(parsed.contributes).sort()).toEqual(['pages', 'sources'])
  expect(parsed).not.toHaveProperty('access')
  expect(parsed).not.toHaveProperty('name')
  expect(pluginContributions(parsed)).toEqual([])
})

it('accepts a package of data alone, without an entry, and lists what it brings', () => {
  const parsed = PluginManifest.parse({
    ...pack, name: '评审包', description: '评审用的技能和命令', translations: { en: { name: 'Review pack', description: 'Skills and commands for review' } },
    contributes: { skills: [{ path: 'skills/review' }], chatCommands: [command], mcpServers: [{ name: 'docs', main: 'mcp/docs.mjs' }, { name: 'remote', url: 'https://mcp.example.com/sse' }], pets: [{ path: 'pets/cat' }] },
    access: { network: ['https://mcp.example.com'] }
  })
  expect(parsed.entry).toBeUndefined()
  expect(parsed.access).toEqual({ antumi: [], network: ['https://mcp.example.com'], files: [], processes: [] })
  expect(pluginContributions(parsed)).toEqual([
    { kind: 'skill', name: 'skills/review' }, { kind: 'chatCommand', name: 'review' },
    { kind: 'mcpServer', name: 'docs' }, { kind: 'mcpServer', name: 'remote' }, { kind: 'pet', name: 'pets/cat' }
  ])
})

it('refuses sources or pages without an entry, and a manifest contributing nothing', () => {
  expect(PluginManifest.safeParse({ ...pack, contributes: { sources: [source] } }).success).toBe(false)
  expect(PluginManifest.safeParse({ ...pack, contributes: { pages: [page] } }).success).toBe(false)
  expect(PluginManifest.safeParse({ ...pack, contributes: {} }).success).toBe(false)
  expect(PluginManifest.safeParse({ ...pack, contributes: { skills: [], chatCommands: [] } }).success).toBe(false)
  expect(PluginManifest.safeParse({ ...manifest, contributes: { chatCommands: [command] } }).success).toBe(true)
})

it('bounds names and contributions', () => {
  const valid = (value: object) => PluginManifest.safeParse({ ...pack, contributes: { chatCommands: [command] }, ...value }).success
  const contributes = (value: object) => PluginManifest.safeParse({ ...pack, contributes: value }).success
  expect(valid({ name: '' })).toBe(false)
  expect(valid({ name: 'x'.repeat(65) })).toBe(false)
  expect(valid({ description: 'x'.repeat(501) })).toBe(false)
  expect(valid({ translations: { en: { name: 'x'.repeat(65) } } })).toBe(false)
  expect(contributes({ chatCommands: [command, command] })).toBe(false)
  expect(contributes({ chatCommands: [{ ...command, name: 'two words' }] })).toBe(false)
  expect(contributes({ chatCommands: [{ ...command, projectPath: '/somewhere' }] })).toBe(true)
  expect(contributes({ skills: [{ path: 'a' }, { path: 'a' }] })).toBe(false)
  expect(contributes({ skills: Array.from({ length: 17 }, (_, index) => ({ path: `skills/${index}` })) })).toBe(false)
  expect(contributes({ pets: [{ path: 'p' }, { path: 'p' }] })).toBe(false)
  // Themes and palettes: JSON files, up to 8 each, distinct, and no entry needed.
  expect(contributes({ markdownThemes: [{ path: 'themes/a.json' }], palettes: [{ path: 'palettes/a.json' }] })).toBe(true)
  expect(contributes({ palettes: [{ path: 'palettes/a.css' }] })).toBe(false)
  expect(contributes({ markdownThemes: [{ path: 'a.json' }, { path: 'a.json' }] })).toBe(false)
  expect(contributes({ palettes: Array.from({ length: 9 }, (_, index) => ({ path: `p/${index}.json` })) })).toBe(false)
  expect(contributes({ palettes: Array.from({ length: 8 }, (_, index) => ({ path: `p/${index}.json` })) })).toBe(true)
  expect(contributes({ mcpServers: [{ name: 'docs', main: 'a.mjs' }, { name: 'docs', url: 'https://example.com' }] })).toBe(false)
  expect(contributes({ mcpServers: [{ name: 'docs', main: 'a.mjs', url: 'https://example.com' }] })).toBe(false)
  expect(contributes({ mcpServers: [{ name: 'docs', url: 'http://example.com' }] })).toBe(false)
  expect(contributes({ mcpServers: [{ name: 'antumi', main: 'a.mjs' }] })).toBe(false)
  expect(contributes({ mcpServers: [{ name: 'Docs', main: 'a.mjs' }] })).toBe(false)
})

it('reads plugin records and update checks from before access lists', () => {
  const record = PluginInfo.parse({ id: 'demo.plugin', version: '1.0.0', enabled: true, sources: [source], versions: ['1.0.0'], origin: { kind: 'bundled' }, problem: null })
  expect(record.code).toBeUndefined()
  expect(record.access).toBeUndefined()
  expect(PluginUpdate.parse({ availability: 'available', latestVersion: '1.1.0', checkedAt: 1, error: null }).accessAdded).toBeUndefined()
  const added = { antumi: [{ scope: 'notify' }], network: [], files: [], processes: [] }
  expect(PluginInfo.parse({ ...record, code: false, contributions: [{ kind: 'skill', name: 'skills/review' }], skipped: [{ kind: 'chatCommand', name: 'review', reason: 'taken' }], update: { availability: 'available', latestVersion: '1.1.0', checkedAt: 1, error: null, accessAdded: added } }))
    .toMatchObject({ code: false, skipped: [{ kind: 'chatCommand', name: 'review' }], update: { accessAdded: added } })
  const typed = { antumi: [], network: [], files: [], processes: [], networkFromSettings: true }
  expect(PluginInfo.parse({ ...record, access: typed, update: { availability: 'available', latestVersion: '1.1.0', checkedAt: 1, error: null, accessAdded: typed } })).toMatchObject({ access: typed, update: { accessAdded: typed } })
  expect(PluginInspection.parse({ id: 'demo.plugin', version: '1.0.0', code: true, sources: [], pages: [], contributions: [], access: typed }).access).toEqual(typed)
})

it('takes `@` sources and prompt context on a plugin with an entry, prompt context only with both conversation scopes', () => {
  const scopes = { antumi: [{ scope: 'conversations:content' }, { scope: 'conversations:send' }] }
  const promptContext = { label: '事项', match: { keywords: ['ABC-'], pattern: '\\bABC-\\d+' } }
  const mentions = [{ id: 'issues', label: '事项', translations: { en: { label: 'Issues' } } }]
  const parsed = PluginManifest.parse({ ...manifest, contributes: { mentions, promptContext }, access: scopes })
  expect(parsed.contributes).toMatchObject({ mentions, promptContext })
  const problems = (fields: Record<string, unknown>) => {
    const result = PluginManifest.safeParse({ ...manifest, access: scopes, ...fields })
    return result.success ? [] : result.error.issues.map((issue) => issue.message)
  }
  expect(problems({ contributes: { promptContext }, access: { antumi: [{ scope: 'conversations:content' }] } })).toEqual(['promptContext needs conversations:send in access.antumi'])
  expect(problems({ contributes: { promptContext }, access: undefined })).toHaveLength(2)
  expect(problems({ contributes: { mentions }, entry: undefined })).toEqual([expect.stringContaining('need an entry')])
  expect(problems({ contributes: { mentions: Array.from({ length: 5 }, (_, n) => ({ id: `s${n}`, label: 'S' })) } })).not.toEqual([])
  expect(problems({ contributes: { mentions: [mentions[0], mentions[0]] } })).not.toEqual([])
  expect(problems({ contributes: { promptContext: { label: 'x', match: {} } } })).toEqual(['A match needs keywords or a pattern'])
  expect(problems({ contributes: { promptContext: { label: 'x', match: { pattern: '(a+)+$' } } } })).toEqual([expect.stringContaining('The pattern is refused')])
  expect(problems({ contributes: { promptContext: { label: 'x', match: { keywords: ['a'] } } } })).not.toEqual([])
  expect(problems({ contributes: { promptContext: { label: 'x', match: { keywords: Array.from({ length: 17 }, (_, n) => `k${n}`) } } } })).not.toEqual([])
  // A manifest from before them reads back as it was.
  const old = { ...manifest, contributes: { sources: [source], pages: [] }, env: [] }
  expect(PluginManifest.parse(old)).toEqual(old)
})

it('lists a plugin\'s `@` sources and prompt context, leaving out what a client cannot read rather than the plugin', () => {
  const base = { id: 'demo.plugin', version: '1.0.0', enabled: true, sources: [], versions: ['1.0.0'], origin: { kind: 'bundled' }, problem: null }
  const info = PluginInfo.parse({ ...base, mentions: [{ id: 'issues', label: 'Issues' }, { id: 'Bad Id', label: 'x' }], promptContext: { label: 'Keys', match: { pattern: '(?<=newer)syntax' } }, promptContextPaused: { error: 'broke', at: 1 } })
  expect(info.mentions).toEqual([{ id: 'issues', label: 'Issues' }])
  expect(info.promptContext).toEqual({ label: 'Keys', match: { pattern: '(?<=newer)syntax' } })
  expect(PluginInfo.parse({ ...base, promptContext: { what: 1 } }).promptContext).toBeUndefined()
})

it('checks `@` and context answers by their limits, and a handshake\'s events', () => {
  expect(pluginSchemas.mention.result.safeParse({ items: Array.from({ length: 21 }, (_, n) => ({ id: `${n}`, title: 't' })) }).success).toBe(false)
  expect(pluginSchemas.mention.result.safeParse({ title: 'x', text: 'y', url: 'javascript:alert(1)' }).success).toBe(false)
  expect(pluginSchemas.mention.result.safeParse({ title: 'x', text: 'y'.repeat(8001) }).success).toBe(false)
  expect(pluginSchemas.mention.params.parse({ source: 'issues', action: 'search', query: 'q', extra: 1, context: { settings: {}, secrets: {}, locale: 'en', dataDir: '/d' } })).toEqual({ source: 'issues', action: 'search', query: 'q', context: { settings: {}, secrets: {}, locale: 'en', dataDir: '/d' } })
  expect(pluginSchemas.context.result.safeParse(null).success).toBe(true)
  expect(pluginSchemas.context.result.safeParse({ text: 'x'.repeat(4001) }).success).toBe(false)
  expect(pluginSchemas.handshake.result.parse({ protocolVersion: 1, id: 'demo.plugin', version: '1.0.0', sources: [], events: ['task.created'] }).events).toEqual(['task.created'])
})

it('lists a plugin\'s themes and palettes as contributions, and leaves out a kind it does not know', () => {
  const manifest = PluginManifest.parse({ ...pack, contributes: { markdownThemes: [{ path: 'themes/a.json' }], palettes: [{ path: 'palettes/a.json' }] } })
  expect(pluginContributions(manifest)).toEqual([{ kind: 'markdownTheme', name: 'themes/a.json' }, { kind: 'palette', name: 'palettes/a.json' }])
  expect(PluginInspection.parse({ id: 'demo.pack', version: '1.0.0', code: false, sources: [], pages: [], contributions: [{ kind: 'palette', name: 'a' }, { kind: 'someday', name: 'b' }] }).contributions).toEqual([{ kind: 'palette', name: 'a' }])
})

it('lists a plugin whose contributions include a kind this version does not know, without it', () => {
  // A newer core adds kinds (phase 3 added two); the listing, the change notice and the skipped list all read them loosely.
  const record = { id: 'demo.plugin', version: '1.0.0', enabled: true, sources: [source], versions: ['1.0.0'], origin: { kind: 'bundled' }, problem: null }
  const contributions = [{ kind: 'skill', name: 'skills/a' }, { kind: 'dashboard', name: 'future' }, { kind: 'palette', name: 'p.json' }]
  const skipped = [{ kind: 'dashboard', name: 'future', reason: 'later' }, { kind: 'chatCommand', name: 'review', reason: 'taken' }]
  const listed = rpcSchemas['plugins.list'].result.parse([{ ...record, contributions, skipped }])
  expect(listed[0]?.contributions).toEqual([{ kind: 'skill', name: 'skills/a' }, { kind: 'palette', name: 'p.json' }])
  expect(listed[0]?.skipped).toEqual([{ kind: 'chatCommand', name: 'review', reason: 'taken' }])
  expect(rpcNotifications['plugins.changed'].parse({ plugins: [{ ...record, contributions }] }).plugins[0]?.contributions).toHaveLength(2)
})
