import { afterEach, describe, expect, it } from 'vitest'
import type { PluginMarketEntry } from '@antumi/protocol'
import { setLocale } from './i18n'
import { contributesLabels, flagReason, installedStatus, marketRows, marketStatus, statusText } from './plugin-market-view'

afterEach(() => setLocale('zh-CN'))

const unpinned = (id: string, name: string, patch: Partial<PluginMarketEntry> = {}): PluginMarketEntry => ({ id, name, description: `${name}的说明`, descriptionEn: `About ${name}`, repository: `acme/${id}`, ...patch })
const pinned = (id: string, name: string): PluginMarketEntry => ({
  ...unpinned(id, name), author: 'acme', tag: 'v1.4.0', version: '1.4.0', asset: `${id}-1.4.0.zip`, sha256: 'a'.repeat(64), code: true,
  contributes: ['sources', 'skills', 'future-kind'], access: { antumi: [], network: [], files: [], processes: [] }, scanned: { at: '2026-12-12', rules: 3 }
} as PluginMarketEntry)

describe('market status', () => {
  it('marks a pinned entry scanned with its version and an unpinned one not scanned', () => {
    expect(marketStatus(pinned('a', 'A'))).toEqual({ kind: 'scanned', version: '1.4.0', at: '2026-12-12' })
    expect(marketStatus(unpinned('b', 'B'))).toEqual({ kind: 'unscanned' })
    expect(statusText(marketStatus(pinned('a', 'A')))).toBe('已扫描 v1.4.0')
    expect(statusText({ kind: 'unscanned' })).toBe('未经扫描')
    setLocale('en')
    expect(statusText({ kind: 'unscanned' })).toBe('Not scanned')
  })
})

describe('market rows', () => {
  const entries = [unpinned('zed', 'Zed'), pinned('alpha', 'Alpha'), unpinned('mid', 'Mid')]

  it('takes a pinned entry\'s icon and leaves the rest to the generic one', () => {
    const icon = { path: 'M4 10h12' }
    const rows = marketRows([{ ...pinned('alpha', 'Alpha'), icon }, pinned('beta', 'Beta'), unpinned('zed', 'Zed')], new Set())
    expect(rows.map((row) => row.icon)).toEqual([icon, null, null])
  })

  it('passes a shipped logo on as the index gives it', () => {
    const logo = { data: 'data:image/svg+xml;base64,PHN2Zy8+' }
    expect(marketRows([{ ...pinned('alpha', 'Alpha'), icon: logo }], new Set())[0]?.icon).toEqual(logo)
  })

  it('sorts by name only and tells installed ones', () => {
    const rows = marketRows(entries, new Set(['mid']))
    expect(rows.map((row) => row.name)).toEqual(['Alpha', 'Mid', 'Zed'])
    expect(rows.map((row) => row.installed)).toEqual([false, true, false])
  })

  it('shows the repository owner for an unpinned entry and the author for a pinned one', () => {
    const rows = marketRows(entries, new Set())
    expect(rows.find((row) => row.id === 'zed')?.author).toBe('acme')
    expect(rows.find((row) => row.id === 'alpha')?.author).toBe('acme')
  })

  it('filters by name, description in the interface language, and author', () => {
    expect(marketRows(entries, new Set(), 'mid').map((row) => row.id)).toEqual(['mid'])
    expect(marketRows(entries, new Set(), '的说明').length).toBe(3)
    expect(marketRows(entries, new Set(), 'About zed').length).toBe(0)
    setLocale('en')
    expect(marketRows(entries, new Set(), 'about zed').map((row) => row.id)).toEqual(['zed'])
    expect(marketRows([pinned('p', 'P'), { ...unpinned('q', 'Q'), repository: 'other/q' }], new Set(), 'OTHER').map((row) => row.id)).toEqual(['q'])
  })

  it('gives the description in the interface language', () => {
    expect(marketRows(entries, new Set())[0]?.description).toBe('Alpha的说明')
    setLocale('en')
    expect(marketRows(entries, new Set())[0]?.description).toBe('About Alpha')
  })

  it('lists contributed kinds for pinned entries only, skipping kinds it does not know', () => {
    const rows = marketRows(entries, new Set())
    expect(rows.find((row) => row.id === 'alpha')?.kinds).toEqual(['来源', '技能'])
    expect(rows.find((row) => row.id === 'zed')?.kinds).toEqual([])
  })

  it('keeps only installed entries on request, and says whether a scanned one holds code', () => {
    expect(marketRows(entries, new Set(['mid', 'alpha']), '', true).map((row) => row.id)).toEqual(['alpha', 'mid'])
    expect(marketRows(entries, new Set(['mid']), 'zed', true)).toEqual([])
    const rows = marketRows(entries, new Set())
    expect(rows.find((row) => row.id === 'alpha')?.code).toBe(true)
    expect(rows.find((row) => row.id === 'zed')?.code).toBeNull()
  })
})

describe('contributes labels', () => {
  it('names every kind in both languages', () => {
    const kinds = ['sources', 'pages', 'skills', 'chatCommands', 'mcpServers', 'pets']
    expect(contributesLabels(kinds)).toEqual(['来源', '页面', '技能', '斜杠命令', 'MCP 服务', '宠物'])
    setLocale('en')
    expect(contributesLabels(kinds)).toEqual(['Sources', 'Pages', 'Skills', 'Slash commands', 'MCP servers', 'Pets'])
  })
})

describe('installed plugins', () => {
  it('is scanned when the running version was, else unscanned (a dev plugin has no mark)', () => {
    expect(installedStatus({ scanned: { version: '1.0.0', at: '2026-12-01' } })).toEqual({ kind: 'scanned', version: '1.0.0', at: '2026-12-01' })
    expect(installedStatus({})).toEqual({ kind: 'unscanned' })
    expect(installedStatus({ dev: true })).toBeNull()
  })

  it('gives a flag reason in the interface language', () => {
    const flagged = { flagged: { reason: '读取了不该读的文件', reasonEn: 'Reads files it should not' } }
    expect(flagReason(flagged)).toBe('读取了不该读的文件')
    setLocale('en')
    expect(flagReason(flagged)).toBe('Reads files it should not')
    expect(flagReason({})).toBeNull()
  })
})
