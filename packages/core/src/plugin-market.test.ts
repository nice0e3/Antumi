import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PLUGIN_MARKET_INDEX_URL, type PinnedPluginEntry, PluginAccess, type PluginFlag, type PluginMarketEntry } from '@antumi/protocol'
import { flagFor, marketEntryFor, marketUpdate, mergeMarket, parseMarketIndex, parseMarketSnapshot, PluginMarketIndex, sameMarketAccess } from './plugin-market'
import snapshot from './plugins-market-snapshot.json' with { type: 'json' }

const access = (value: Partial<PluginAccess> = {}): PluginAccess => PluginAccess.parse(value)
function indexEntry(fields: Partial<PinnedPluginEntry> = {}): PinnedPluginEntry {
  const version = fields.version ?? '1.0.0'
  return {
    id: 'antumi.github', name: 'GitHub', description: '同步 GitHub Issues', descriptionEn: 'Sync GitHub Issues', author: 'flyhero',
    repository: 'flyhero/antumi-plugins', tagPrefix: 'github-v', tag: `github-v${version}`, version, asset: `antumi-plugin-github-${version}.zip`,
    sha256: 'a'.repeat(64), code: true, contributes: ['sources'], access: access({ network: ['https://api.github.com'] }), scanned: { at: '2026-12-12', rules: 1 },
    ...fields
  }
}
const unpinned = (id: string, previous?: string[]): PluginMarketEntry => ({ id, name: id, description: 'd', descriptionEn: 'd', repository: 'flyhero/antumi-plugins', tagPrefix: `${id.split('.')[1]}-v`, ...(previous ? { previousRepositories: previous } : {}) })
const flag = (id: string, versions: string[]): PluginFlag => ({ id, versions, reason: '有问题', reasonEn: 'Bad' })

describe('plugin market index', () => {
  it('drops an entry or a flag it cannot read and keeps the rest', () => {
    const good = indexEntry()
    const index = parseMarketIndex({
      version: 1,
      plugins: [
        good,
        { ...indexEntry({ id: 'acme.newer', author: 'acme', repository: 'acme/plugins', tagPrefix: undefined, tag: '1.0.0' }), futureField: true },
        { ...indexEntry({ id: 'acme.broken', author: 'acme', repository: 'acme/plugins' }), sha256: 'nope' },
        indexEntry({ id: 'acme.tagless', author: 'acme', repository: 'acme/plugins', tag: 'other-1.0.0' }),
        indexEntry({ id: 'antumi.fake', author: 'someone', repository: 'someone/plugins' }),
        indexEntry({ id: 'acme.owner', author: 'acme', repository: 'other/plugins' }),
        { ...indexEntry({ id: 'acme.access', author: 'acme', repository: 'acme/plugins' }), access: { antumi: [{ scope: 'everything' }] } },
        unpinned('antumi.jira'),
        { ...good, name: 'Duplicate' },
        'not an entry'
      ],
      flagged: [flag('antumi.github', ['1.0.0']), { id: 'antumi.jira', versions: [] }]
    })
    expect(index.entries.map((entry) => entry.id)).toEqual(['antumi.github', 'acme.newer'])
    expect(index.entries[0]).toEqual(good)
    expect(index.entries[1]).not.toHaveProperty('futureField')
    expect(index.flagged).toEqual([flag('antumi.github', ['1.0.0'])])
  })

  it('keeps an entry\'s icon, and an entry whose icon it cannot read without it', () => {
    const icon = { path: 'M4 10h12' }
    // A shipped logo file, as the index lists it.
    const logo = { data: 'data:image/png;base64,iVBORw0KGgo=' }
    const index = parseMarketIndex({ version: 1, plugins: [
      { ...indexEntry(), icon },
      { ...indexEntry({ id: 'acme.markup', author: 'acme', repository: 'acme/plugins' }), icon: { path: '<svg onload="x">' } },
      { ...indexEntry({ id: 'acme.logo', author: 'acme', repository: 'acme/plugins' }), icon: logo },
      { ...indexEntry({ id: 'acme.remote', author: 'acme', repository: 'acme/plugins' }), icon: { data: 'https://example.com/logo.png' } }
    ] })
    expect(index.entries.map((entry) => entry.id)).toEqual(['antumi.github', 'acme.markup', 'acme.logo', 'acme.remote'])
    expect(index.entries[0]).toMatchObject({ icon })
    expect(index.entries[1]?.icon).toBeUndefined()
    expect(index.entries[2]).toMatchObject({ icon: logo })
    expect(index.entries[3]?.icon).toBeUndefined()
  })

  it.each([[{ version: 2, plugins: [] }], [{ version: 1 }], [[]], [null]])('refuses an index whose format it does not know: %j', (raw) => {
    expect(() => parseMarketIndex(raw)).toThrow()
  })

  it('reads the bundled snapshot whole, and never takes a broken pinned entry for an unpinned one', () => {
    expect(parseMarketSnapshot(snapshot).entries).toHaveLength(snapshot.plugins.length)
    const parsed = parseMarketSnapshot({ version: 1, plugins: [unpinned('antumi.jira'), { ...indexEntry(), sha256: 'short' }, indexEntry({ id: 'antumi.linear', tagPrefix: 'linear-v', tag: 'linear-v1.0.0' })] })
    expect(parsed.entries.map((entry) => [entry.id, 'sha256' in entry])).toEqual([['antumi.jira', false], ['antumi.linear', true]])
  })

  it.each([
    ['no index: the snapshot', null, ['antumi.github:unpinned', 'antumi.jira:unpinned'], ['antumi.jira']],
    ['the index wins for what it lists, keeping old addresses', [indexEntry()], ['antumi.github:pinned:flyhero/antumi-plugin-github', 'antumi.jira:unpinned'], []],
    ['an empty index leaves the snapshot', [], ['antumi.github:unpinned', 'antumi.jira:unpinned'], []]
  ])('merges the index with the snapshot: %s', (_, remote, expected, flagged) => {
    const merged = mergeMarket(remote ? { entries: remote, flagged: [] } : null, { entries: [unpinned('antumi.github', ['flyhero/antumi-plugin-github']), unpinned('antumi.jira')], flagged: [flag('antumi.jira', ['1.0.0'])] })
    expect(merged.entries.map((entry) => [entry.id, 'sha256' in entry ? 'pinned' : 'unpinned', ...('sha256' in entry && entry.previousRepositories ? entry.previousRepositories : [])].join(':'))).toEqual(expected)
    expect(merged.flagged.map((item) => item.id)).toEqual(flagged)
  })

  it.each([
    ['the entry\'s repository', { kind: 'github', repository: 'flyhero/antumi-plugins', tagPrefix: 'github-v' }, true],
    ['the entry\'s repository at a pinned tag', { kind: 'github', repository: 'flyhero/antumi-plugins', tag: 'github-v1.0.0' }, true],
    ['a repository it lived in before', { kind: 'github', repository: 'flyhero/antumi-plugin-github' }, true],
    ['bundled with an old Antumi', { kind: 'bundled' }, true],
    ['a fork', { kind: 'github', repository: 'someone/antumi-plugin-github' }, false],
    ['a local folder', { kind: 'local', path: '/tmp/plugin' }, false]
  ] as const)('puts a plugin installed from %s on the market path: %s', (_, origin, expected) => {
    const entries = [{ ...indexEntry(), previousRepositories: ['flyhero/antumi-plugin-github'] }]
    expect(marketEntryFor('antumi.github', origin, entries) !== null).toBe(expected)
    expect(marketEntryFor('antumi.jira', origin, entries)).toBeNull()
    expect(marketEntryFor('antumi.github', origin, [unpinned('antumi.github', ['flyhero/antumi-plugin-github'])])).toBeNull()
  })

  const coded = { entry: { runtime: 'node' as const, main: 'main.mjs' }, contributes: { sources: [], pages: [] } }
  it.each([
    ['a newer version', '1.0.0', '1.1.0', [], [], { availability: 'available', latestVersion: '1.1.0' }],
    ['the same version', '1.1.0', '1.1.0', [], [], { availability: 'current', latestVersion: '1.1.0' }],
    ['an older version', '1.2.0', '1.1.0', [], [], { availability: 'current', latestVersion: '1.2.0' }],
    ['a flagged newer version', '1.0.0', '1.1.0', [flag('antumi.github', ['1.1.0'])], [], { availability: 'current', latestVersion: '1.0.0' }],
    ['a newer version kept on disk after switching back', '1.0.0', '1.1.0', [], ['1.0.0', '1.1.0'], { availability: 'current', latestVersion: '1.0.0' }]
  ])('decides an update from the index alone: %s', (_, installed, listed, flagged, kept, expected) => {
    const update = marketUpdate({ id: 'antumi.github', version: installed, access: access({ network: ['https://api.github.com'] }), ...coded }, kept, indexEntry({ version: listed }), flagged, 5)
    expect(update).toEqual({ ...expected, checkedAt: 5, error: null })
  })

  it('says what a listed update adds to the access list', () => {
    const update = marketUpdate({ id: 'antumi.github', version: '1.0.0', access: access({ network: ['https://api.github.com'] }), ...coded }, [], indexEntry({ version: '1.1.0', access: access({ antumi: [{ scope: 'tasks:read' }], network: ['https://api.github.com'] }) }), [], 5)
    expect(update.accessAdded).toEqual({ antumi: [{ scope: 'tasks:read' }], network: [], files: [], processes: [] })
  })

  it('counts code where the installed pack had none, whatever its access list says', () => {
    const pack = { id: 'antumi.github', version: '1.0.0', contributes: { sources: [], pages: [] } }
    const update = marketUpdate(pack, [], indexEntry({ version: '1.1.0', code: true, access: access() }), [], 5)
    expect(update.accessAdded).toEqual({ antumi: [], network: [], files: [], processes: [], code: true })
    expect(marketUpdate(pack, [], indexEntry({ version: '1.1.0', code: false, access: access() }), [], 5).accessAdded).toBeUndefined()
  })

  it('matches a flag by ID and version only', () => {
    const flagged = [flag('antumi.github', ['1.0.0', '1.0.1'])]
    expect(flagFor('antumi.github', '1.0.1', flagged)?.reason).toBe('有问题')
    expect(flagFor('antumi.github', '1.0.2', flagged)).toBeNull()
    expect(flagFor('antumi.jira', '1.0.0', flagged)).toBeNull()
  })

  it.each([
    ['in another order, with translations', access({ antumi: [{ scope: 'tasks:read', why: '读', translations: { en: { why: 'Read' } } }, { scope: 'notify' }], network: ['https://b.dev', 'https://a.dev'] }), true],
    ['with a different reason', access({ antumi: [{ scope: 'tasks:read', why: '别的' }, { scope: 'notify' }], network: ['https://a.dev', 'https://b.dev'] }), false],
    ['with one more origin', access({ antumi: [{ scope: 'notify' }, { scope: 'tasks:read', why: '读' }], network: ['https://a.dev', 'https://b.dev', 'https://c.dev'] }), false],
    ['reaching what settings name', access({ antumi: [{ scope: 'notify' }, { scope: 'tasks:read', why: '读' }], network: ['https://a.dev', 'https://b.dev'], networkFromSettings: true }), false],
    ['with none at all', undefined, false]
  ])('compares a manifest\'s access with the index\'s %s', (_, manifest, expected) => {
    expect(sameMarketAccess(manifest, access({ antumi: [{ scope: 'notify' }, { scope: 'tasks:read', why: '读' }], network: ['https://a.dev', 'https://b.dev'] }))).toBe(expected)
  })
})

describe('fetching the plugin market', () => {
  let root: string
  beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'antumi-plugin-market-')) })
  afterEach(async () => { vi.useRealTimers(); vi.unstubAllGlobals(); await rm(root, { recursive: true, force: true }) })

  const index = { version: 1, plugins: [indexEntry()], flagged: [] }
  const serve = (respond: (init: RequestInit) => Response | Promise<Response>) => {
    const fetch = vi.fn(async (input: string, init: RequestInit) => {
      if (input !== PLUGIN_MARKET_INDEX_URL) throw new Error(`Unexpected request: ${input}`)
      return respond(init)
    })
    vi.stubGlobal('fetch', fetch)
    return fetch
  }
  const header = (init: RequestInit | undefined, name: string) => new Headers(init?.headers).get(name)

  it('fetches only when asked, caches with the ETag, revalidates on refresh and answers offline from the cache, then the snapshot', async () => {
    const fetch = serve(() => new Response(JSON.stringify(index), { headers: { etag: '"one"' } }))
    const changed = vi.fn()
    let market = new PluginMarketIndex(root, snapshot, changed)
    expect(fetch).not.toHaveBeenCalled()
    const first = await market.market()
    expect(first).toMatchObject({ from: 'network', error: null })
    expect(first.entries[0]).toMatchObject({ id: 'antumi.github', sha256: 'a'.repeat(64), previousRepositories: ['flyhero/antumi-plugin-github'] })
    expect(first.entries).toHaveLength(snapshot.plugins.length)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ redirect: 'manual' })
    expect(header(fetch.mock.calls[0]?.[1], 'If-None-Match')).toBeNull()

    await market.market()
    expect(fetch).toHaveBeenCalledTimes(1)
    serve(() => new Response(null, { status: 304 }))
    const again = vi.mocked(globalThis.fetch)
    expect((await market.market(true)).entries[0]).toMatchObject({ id: 'antumi.github', sha256: 'a'.repeat(64) })
    expect(header(again.mock.calls[0]?.[1], 'If-None-Match')).toBe('"one"')
    expect(changed).toHaveBeenCalledTimes(1)

    // A restart reads the copy on disk; within the hour it needs no network.
    const offline = serve(() => { throw new TypeError('fetch failed') })
    market = new PluginMarketIndex(root, snapshot)
    expect(await market.market()).toMatchObject({ from: 'cache', error: null })
    expect(offline).not.toHaveBeenCalled()
    const stale = await market.market(true)
    expect(stale).toMatchObject({ from: 'cache', entries: expect.arrayContaining([expect.objectContaining({ sha256: 'a'.repeat(64) })]) })
    expect(stale.error).toBeTruthy()
    // A failure is not retried at once by a call that does not ask.
    await market.market()
    expect(offline).toHaveBeenCalledTimes(1)

    await rm(path.join(root, '.market.json'))
    market = new PluginMarketIndex(root, snapshot)
    const bare = await market.market()
    expect(bare).toMatchObject({ from: 'snapshot', fetchedAt: null })
    expect(bare.error).toBeTruthy()
    // Offline with no copy on disk: the snapshot the app ships, not the index it fetched earlier.
    expect(bare.entries).toEqual(parseMarketSnapshot(snapshot).entries)
  })

  it('refetches a stale copy on its own, and keeps entries it cannot read in the cache for a later version', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const future = { ...indexEntry({ id: 'acme.future', author: 'acme', repository: 'acme/plugins' }), contributes: ['sources'], access: { antumi: [{ scope: 'future:scope' }] } }
    const fetch = serve(() => new Response(JSON.stringify({ ...index, plugins: [indexEntry(), future] }), { headers: { etag: '"one"' } }))
    const market = new PluginMarketIndex(root, snapshot)
    expect((await market.market()).entries.map((entry) => entry.id)).not.toContain('acme.future')
    vi.setSystemTime(Date.now() + 2 * 60 * 60_000)
    serve(() => new Response(null, { status: 304 }))
    await market.market()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledTimes(1)
    const cached = JSON.parse(await readFile(path.join(root, '.market.json'), 'utf8'))
    expect(cached).toMatchObject({ etag: '"one"', fetchedAt: Date.now() })
    expect(cached.index.plugins.map((entry: { id: string }) => entry.id)).toEqual(['antumi.github', 'acme.future'])
  })

  it.each([
    ['a redirect', () => new Response(null, { status: 302, headers: { location: 'https://example.com/plugins.json' } }), '跳转'],
    ['an error status', () => new Response('', { status: 500 }), 'HTTP 500'],
    ['a body over 1 MiB', () => new Response(JSON.stringify({ ...index, padding: 'x'.repeat(1024 * 1024) })), '过大'],
    ['a format it does not know', () => new Response(JSON.stringify({ version: 2, plugins: [] })), '']
  ])('keeps the last good copy when the index is %s', async (_, respond, message) => {
    await writeFile(path.join(root, '.market.json'), JSON.stringify({ etag: null, fetchedAt: 0, index }))
    serve(respond)
    const result = await new PluginMarketIndex(root, snapshot).market()
    expect(result.from).toBe('cache')
    expect(result.error).toContain(message)
    expect(result.entries[0]).toMatchObject({ sha256: 'a'.repeat(64) })
  })
})
