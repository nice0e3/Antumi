import { describe, expect, it } from 'vitest'
import { CHAT_CATALOG_FRESH_MS, ChatCatalog, ChatSettings, isAuthoritativeCatalog, previewLayout, previewRequest } from './chat'

describe('previewRequest', () => {
  it('reads one file, a set, or falls back to the title the call carried', () => {
    expect(previewRequest(JSON.stringify({ path: '/a.png', title: ' 截图 ' }), '/x')).toEqual({ title: '截图', files: [{ path: '/a.png', title: null }], layout: null })
    expect(previewRequest(JSON.stringify({ title: '方案', files: [{ path: '/a.png', title: 'A' }, { path: '/b.png' }], layout: 'tabs' }), '/x'))
      .toEqual({ title: '方案', files: [{ path: '/a.png', title: 'A' }, { path: '/b.png', title: null }], layout: 'tabs' })
    expect(previewRequest(null, '/x.html')).toEqual({ title: null, files: [{ path: '/x.html', title: null }], layout: null })
    expect(previewRequest('not json', '/x.html').files).toEqual([{ path: '/x.html', title: null }])
  })
})

describe('previewLayout', () => {
  it('lays out by count unless asked', () => {
    expect(previewLayout(['/a.png', '/b.png'], null)).toBe('compare')
    expect(previewLayout(['/a.png', '/b.png', '/c.png'], null)).toBe('tabs')
    expect(previewLayout(['/1.png', '/2.png', '/3.png', '/4.png', '/5.png'], null)).toBe('grid')
    expect(previewLayout(['/a.png', '/b.png', '/c.png'], 'grid')).toBe('grid')
  })

  it('keeps pages to tabs, and side by side to what still compares', () => {
    expect(previewLayout(['/a.html', '/b.png'], 'grid')).toBe('tabs')
    expect(previewLayout(['/a.svg', '/b.svg'], 'compare')).toBe('compare')
    expect(previewLayout(['/1.png', '/2.png', '/3.png', '/4.png', '/5.png'], 'compare')).toBe('grid')
  })
})

describe('per-agent limits in the settings', () => {
  it('drops agents this build does not know rather than fail the settings, and still checks the known ones', () => {
    expect(ChatSettings.parse({ promptSuggestions: true, agentConcurrency: { claude: 2, 'agent-from-later': 4 } }).agentConcurrency).toEqual({ claude: 2 })
    expect(ChatSettings.parse({ promptSuggestions: true, agentConcurrency: { 'agent-from-later': 99 } }).agentConcurrency).toEqual({})
    expect(ChatSettings.safeParse({ promptSuggestions: true, agentConcurrency: { claude: 0 } }).success).toBe(false)
    expect(ChatSettings.parse({ promptSuggestions: true }).agentConcurrency).toBeUndefined()
  })

  it('drops unknown agent keys in agentDefaultModels while validating known ones', () => {
    expect(ChatSettings.parse({
      promptSuggestions: true,
      agentDefaultModels: { claude: { model: 'opus', effort: 'high' }, 'agent-from-later': { model: 'future-1' } }
    }).agentDefaultModels).toEqual({ claude: { model: 'opus', effort: 'high' } })
    expect(ChatSettings.partial().parse({
      agentDefaultModels: { claude: null, 'agent-from-later': { model: 'future-1' } }
    }).agentDefaultModels).toEqual({ claude: null })
    expect(ChatSettings.safeParse({
      promptSuggestions: true,
      agentDefaultModels: { claude: { model: '' } }
    }).success).toBe(false)
  })
})

describe('ChatCatalog authority and freshness', () => {
  const model = { id: 'haiku', label: 'Haiku', description: null, efforts: ['low'], isDefault: true }

  it('requires a fresh, provably complete live probe or provider catalog before retiring models', () => {
    const now = 1_700_000_000_000
    expect(isAuthoritativeCatalog({ models: [model], source: 'probe', complete: true, observedAt: now }, now)).toBe(true)
    expect(isAuthoritativeCatalog({ models: [model], source: 'probe', complete: true, observedAt: now - CHAT_CATALOG_FRESH_MS }, now)).toBe(true)
    expect(isAuthoritativeCatalog({ models: [model], source: 'provider', complete: true }, now)).toBe(true)

    // Live-but-incomplete, stale, stage-reused, cached, unproven (metadata-free), empty, or null catalogs are not authoritative.
    expect(isAuthoritativeCatalog({ models: [model], source: 'probe', complete: false, observedAt: now }, now)).toBe(false)
    expect(isAuthoritativeCatalog({ models: [model], source: 'probe', observedAt: now }, now)).toBe(false)
    expect(isAuthoritativeCatalog({ models: [model], source: 'probe', complete: true, observedAt: now - CHAT_CATALOG_FRESH_MS - 1 }, now)).toBe(false)
    expect(isAuthoritativeCatalog({ models: [model], source: 'probe', complete: true }, now)).toBe(false)
    expect(isAuthoritativeCatalog({ models: [model], source: 'stage', complete: true, observedAt: now }, now)).toBe(false)
    expect(isAuthoritativeCatalog({ models: [model], source: 'stage', complete: false, observedAt: now }, now)).toBe(false)
    expect(isAuthoritativeCatalog({ models: [model], source: 'cache', complete: true, observedAt: now }, now)).toBe(false)
    expect(isAuthoritativeCatalog({ models: [model], source: 'cache', complete: false, observedAt: now }, now)).toBe(false)
    expect(isAuthoritativeCatalog({ models: [model] }, now)).toBe(false)
    expect(isAuthoritativeCatalog({ models: [], source: 'probe', complete: true, observedAt: now }, now)).toBe(false)
    expect(isAuthoritativeCatalog(null, now)).toBe(false)
    expect(isAuthoritativeCatalog(undefined, now)).toBe(false)

    // Schema keeps optional metadata backwards compatible with older cores.
    expect(ChatCatalog.parse({ models: [model] })).toEqual({ models: [model] })
    expect(ChatCatalog.parse({ models: [model], source: 'probe', complete: true, observedAt: now })).toEqual({
      models: [model], source: 'probe', complete: true, observedAt: now
    })
  })
})
