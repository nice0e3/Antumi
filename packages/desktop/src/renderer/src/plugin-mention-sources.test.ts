import { describe, expect, it } from 'vitest'
import type { PluginInfo } from '@antumi/protocol'
import { isPluginMentionGroup, pluginMentionOrigin, pluginMentionResolve, pluginMentionSearch, pluginMentionTabs } from './plugin-mention-sources'

const plugin = (id: string, patch: Partial<PluginInfo> = {}) => ({
  id, name: `Plugin ${id}`, version: '1.0.0', enabled: true, problem: null, sources: [], pages: [],
  mentions: [{ id: 'issues', label: '工单', translations: { en: { label: 'Issues' } } }, { id: 'docs', label: '文档' }],
  ...patch
}) as PluginInfo

describe('a plugin\'s @ sources', () => {
  it('are a category each, labelled by the source and carrying the plugin\'s name', () => {
    const tabs = pluginMentionTabs([plugin('acme.track')], 'zh-CN')
    expect(tabs.map((tab) => [tab.group, tab.label, tab.pluginName])).toEqual([
      ['plugin:acme.track:issues', '工单', 'Plugin acme.track'], ['plugin:acme.track:docs', '文档', 'Plugin acme.track']
    ])
    expect(pluginMentionTabs([plugin('acme.track')], 'en')[0]?.label).toBe('Issues')
    expect(tabs.every((tab) => isPluginMentionGroup(tab.group))).toBe(true)
  })

  it('are offered by enabled, working plugins only, and none while the list is unknown', () => {
    expect(pluginMentionTabs([plugin('a.off', { enabled: false }), plugin('a.bad', { problem: 'x' }), plugin('a.none', { mentions: undefined })], 'zh-CN')).toEqual([])
    expect(pluginMentionTabs(null, 'zh-CN')).toEqual([])
  })

  it('send the conversation only to a plugin that may read conversations', () => {
    const reader = pluginMentionTabs([plugin('a.reader', { access: { antumi: [{ scope: 'conversations:read' }], network: [], files: [], processes: [] } })], 'zh-CN')[0]
    const other = pluginMentionTabs([plugin('a.other')], 'zh-CN')[0]
    if (!reader || !other) throw new Error('no tab')
    expect(pluginMentionSearch(reader, 'PRO', 'c1', 'en')).toEqual({ id: 'a.reader', source: 'issues', action: 'search', query: 'PRO', locale: 'en', conversationId: 'c1' })
    expect(pluginMentionSearch(other, 'PRO', 'c1', 'en')).not.toHaveProperty('conversationId')
    expect(pluginMentionSearch(reader, 'PRO', undefined, 'en')).not.toHaveProperty('conversationId')
    expect(pluginMentionResolve(reader, { id: 'PROJ-1', title: 'T' }, 'c1', 'zh-CN')).toEqual({ id: 'a.reader', source: 'issues', action: 'resolve', item: 'PROJ-1', locale: 'zh-CN', conversationId: 'c1' })
    expect(pluginMentionResolve(other, { id: 'PROJ-1', title: 'T' }, 'c1', 'zh-CN')).not.toHaveProperty('conversationId')
  })

  it('give the pasted text an origin with the item and its link when there is one', () => {
    const tab = pluginMentionTabs([plugin('a.one')], 'zh-CN')[0]
    if (!tab) throw new Error('no tab')
    expect(pluginMentionOrigin(tab, { id: 'PROJ-1', title: 'Search' }, { title: 'PROJ-1 Fix search', text: 'body', url: 'https://example.com/1' })).toEqual({ plugin: 'a.one', title: 'PROJ-1 Fix search', source: 'issues', item: 'PROJ-1', url: 'https://example.com/1' })
    expect(pluginMentionOrigin(tab, { id: 'PROJ-1', title: 'Search' }, { title: 'PROJ-1', text: 'body' })).not.toHaveProperty('url')
  })
})
