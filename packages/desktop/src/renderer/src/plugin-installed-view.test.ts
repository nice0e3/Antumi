import { afterEach, describe, expect, it } from 'vitest'
import type { PluginInfo } from '@antumi/protocol'
import { setLocale } from './i18n'
import { installedRows, middleTruncate, pluginOrigin, showInstalledSearch, updatesAvailable } from './plugin-installed-view'

afterEach(() => setLocale('zh-CN'))

const plugin = (id: string, name: string, patch: Partial<PluginInfo> = {}): PluginInfo => ({
  id, name, description: `${name}的说明`, version: '1.0.0', enabled: true, sources: [], pages: [], versions: ['1.0.0'],
  origin: { kind: 'github', repository: `acme/${id}` }, problem: null, ...patch
})

describe('installed rows', () => {
  const all = [plugin('zed', 'Zed'), plugin('alpha', 'Alpha'), plugin('mid', 'Mid', { origin: { kind: 'local', path: '/home/me/mid.zip' } })]

  it('sorts by name only', () => {
    expect(installedRows(all).map((each) => each.id)).toEqual(['alpha', 'mid', 'zed'])
  })

  it('sorts Chinese names by the locale and leaves the list it was given alone', () => {
    const given = [plugin('b', '禅道'), plugin('a', '飞书项目')]
    expect(installedRows(given).map((each) => each.id)).toEqual(['b', 'a'])
    expect(given.map((each) => each.id)).toEqual(['b', 'a'])
  })

  it('filters by name, description, id and author', () => {
    expect(installedRows(all, 'ALP').map((each) => each.id)).toEqual(['alpha'])
    expect(installedRows(all, '的说明').length).toBe(3)
    expect(installedRows(all, 'acme').map((each) => each.id)).toEqual(['alpha', 'zed'])
    expect(installedRows(all, 'nothing')).toEqual([])
  })

  it('offers search only for a longer list', () => {
    expect(showInstalledSearch(6)).toBe(false)
    expect(showInstalledSearch(7)).toBe(true)
  })

  it('counts the updates available', () => {
    const update = { availability: 'available' as const, latestVersion: '2.0.0', checkedAt: 1, error: null }
    expect(updatesAvailable([plugin('a', 'A', { update }), plugin('b', 'B', { update: { ...update, availability: 'current' } }), plugin('c', 'C')])).toBe(1)
  })
})

describe('plugin origin', () => {
  it('is the repository owner for a GitHub plugin', () => {
    expect(pluginOrigin(plugin('a', 'A'))).toEqual({ text: 'acme' })
  })

  it('is local for a folder or ZIP, in the interface language', () => {
    const local = plugin('a', 'A', { origin: { kind: 'local', path: '/x/y' } })
    expect(pluginOrigin(local)).toEqual({ text: '本地' })
    setLocale('en')
    expect(pluginOrigin(local)).toEqual({ text: 'Local' })
  })

  it('shows a dev plugin directory cut in the middle, with the whole path for a tooltip', () => {
    const path = '/Users/someone/projects/a-rather-long-directory-name/my-plugin'
    const origin = pluginOrigin(plugin('a', 'A', { dev: true, origin: { kind: 'local', path } }))
    expect(origin.full).toBe(path)
    expect(origin.text.length).toBeLessThanOrEqual(36)
    expect(origin.text).toContain('…')
    expect(pluginOrigin(plugin('a', 'A', { dev: true, origin: { kind: 'local', path: '/tmp/p' } }))).toEqual({ text: '/tmp/p' })
  })
})

describe('middleTruncate', () => {
  it('keeps both ends and the length', () => {
    expect(middleTruncate('abcdefghij', 10)).toBe('abcdefghij')
    expect(middleTruncate('abcdefghijkl', 7)).toBe('abc…jkl')
    expect(middleTruncate('abcdefghijkl', 7).length).toBe(7)
  })
})
