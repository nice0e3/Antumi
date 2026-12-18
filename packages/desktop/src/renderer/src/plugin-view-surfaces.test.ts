import { describe, expect, it } from 'vitest'
import type { PluginInfo, PluginViewDeclaration } from '@antumi/protocol'
import { findPanelEntry, panelTarget, pluginViewEntries, sameTarget, viewKey, viewMark, viewTitle, withoutGonePluginPanels } from './plugin-view-surfaces'
import { pluginPanelKind } from './utility-panel-order'

const panel: PluginViewDeclaration = { id: 'status', slot: 'panel', title: '状态', translations: { en: { title: 'Status' } }, render: 'declarative' }
const card: PluginViewDeclaration = { id: 'summary', slot: 'overview', title: '概览', render: 'declarative' }
const plugin = (id: string, patch: Partial<PluginInfo> = {}) => ({ id, version: '1.0.0', enabled: true, problem: null, views: [panel, card], ...patch }) as PluginInfo

describe('the views plugins offer', () => {
  it('lists a slot\'s views of enabled plugins, titled in the language', () => {
    const plugins = [plugin('a.one'), plugin('b.two', { enabled: false }), plugin('c.three', { problem: 'broken' }), plugin('d.four', { views: undefined })]
    expect(pluginViewEntries(plugins, 'panel', 'en')).toMatchObject([{ plugin: 'a.one', title: 'Status', version: '1.0.0' }])
    expect(pluginViewEntries(plugins, 'panel', 'zh-CN')).toMatchObject([{ title: '状态' }])
    expect(pluginViewEntries(plugins, 'overview', 'en')).toMatchObject([{ plugin: 'a.one', title: '概览' }])
    expect(pluginViewEntries(null, 'panel', 'en')).toEqual([])
    expect(viewTitle(card, 'en')).toBe('概览')
  })

  it('finds a panel by its kind', () => {
    const plugins = [plugin('a.one')]
    expect(findPanelEntry(plugins, pluginPanelKind('a.one', 'status'), 'en')?.title).toBe('Status')
    expect(findPanelEntry(plugins, pluginPanelKind('a.one', 'summary'), 'en')).toBeNull()
    expect(findPanelEntry(plugins, 'terminal', 'en')).toBeNull()
  })

  it('takes a plugin\'s open panel out of the dock when its view goes, and no other', () => {
    const kind = pluginPanelKind('a.one', 'status')
    expect(withoutGonePluginPanels(['browser', kind], [plugin('a.one')])).toEqual(['browser', kind])
    expect(withoutGonePluginPanels(['browser', kind], [plugin('a.one', { enabled: false })])).toEqual(['browser'])
    expect(withoutGonePluginPanels([kind, 'terminal'], [])).toEqual(['terminal'])
    expect(withoutGonePluginPanels([kind], [plugin('a.one', { views: [card] })])).toEqual([])
  })
})

describe('what a panel follows', () => {
  const state = { section: 'tasks', selectedId: 't1', selectedConversationId: 'c1', tasks: { t1: {} }, conversations: { c1: {} } }
  it('is the task or the conversation on screen, if core has it', () => {
    expect(panelTarget(state)).toEqual({ kind: 'task', id: 't1' })
    expect(panelTarget({ ...state, section: 'conversations' })).toEqual({ kind: 'conversation', id: 'c1' })
    expect(panelTarget({ ...state, selectedId: 'gone' })).toBeNull()
    expect(panelTarget({ ...state, section: 'conversations', selectedConversationId: null })).toBeNull()
    expect(panelTarget({ ...state, section: 'settings' })).toBeNull()
  })

  it('compares targets, and keys a view by plugin, view and target', () => {
    expect(sameTarget({ kind: 'task', id: 'a' }, { kind: 'task', id: 'a' })).toBe(true)
    expect(sameTarget({ kind: 'task', id: 'a' }, { kind: 'conversation', id: 'a' })).toBe(false)
    expect(sameTarget(null, undefined)).toBe(true)
    expect(viewKey('a.one', 'v', { kind: 'task', id: '1' })).not.toBe(viewKey('a.one', 'v', { kind: 'task', id: '2' }))
    expect(viewKey('a.one', 'v', null)).toBe(viewKey('a.one', 'v', undefined))
  })
})

describe('a panel switch\'s mark', () => {
  it('is the first character of the title, capitalised', () => {
    expect(viewMark('changes')).toBe('C')
    expect(viewMark('  依赖')).toBe('依')
    expect(viewMark('😀 board')).toBe('😀')
  })
  it('is never empty', () => {
    expect(viewMark('')).toBe('?')
  })
})
