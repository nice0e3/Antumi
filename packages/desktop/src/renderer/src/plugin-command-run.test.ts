import { afterEach, describe, expect, it } from 'vitest'
import type { PluginInfo } from '@antumi/protocol'
import { setLocale } from './i18n'
import { allCommands, commandArgs, commandOutcome, commandTitle, menuGroups } from './plugin-command-run'

afterEach(() => setLocale('zh-CN'))

const plugin = (id: string, patch: Partial<PluginInfo> = {}): PluginInfo => ({
  id, name: id.toUpperCase(), version: '1.0.0', enabled: true, sources: [], pages: [], versions: ['1.0.0'], origin: { kind: 'local', path: '/x' }, problem: null,
  commands: [{ id: 'sync', title: '同步', translations: { en: { title: 'Sync' } } }, { id: 'open', title: '打开' }],
  menus: { task: ['sync'], conversation: ['open', 'sync'] }, ...patch
})

describe('plugin command results', () => {
  it('shows the notice, or that it ran when it says nothing', () => {
    expect(commandOutcome({ notice: ' 已同步 3 项 ', open: 'https://example.com' }, '同步')).toEqual({ notice: '已同步 3 项', open: 'https://example.com' })
    expect(commandOutcome({}, '同步')).toEqual({ notice: '已运行「同步」', open: null })
  })

  it('builds args from what was acted on and what was typed, or none', () => {
    expect(commandArgs()).toBeUndefined()
    expect(commandArgs(undefined, '  ')).toBeUndefined()
    expect(commandArgs({ kind: 'task', id: 't1' }, ' hi ')).toEqual({ target: { kind: 'task', id: 't1' }, text: 'hi' })
  })

  it('titles a command in the interface language', () => {
    const command = { id: 'sync', title: '同步', translations: { en: { title: 'Sync' } } }
    expect(commandTitle(command, 'en')).toBe('Sync')
    expect(commandTitle(command, 'zh-CN')).toBe('同步')
    expect(commandTitle({ id: 'open', title: '打开' }, 'en')).toBe('打开')
  })
})

describe('plugin command lists', () => {
  const plugins = [plugin('a'), plugin('b', { menus: { task: ['open'] } }), plugin('off', { enabled: false }), plugin('broken', { problem: '启动失败' }), plugin('none', { commands: undefined, menus: undefined })]

  it('groups a place by enabled plugin, in the order the plugin lists them', () => {
    expect(menuGroups(plugins, 'task', true).map((group) => [group.pluginId, group.items.map((item) => item.id)])).toEqual([['a', ['sync']], ['b', ['open']]])
    expect(menuGroups(plugins, 'conversation', true).map((group) => group.items.map((item) => item.id))).toEqual([['open', 'sync']])
    expect(menuGroups(plugins, 'message', true)).toEqual([])
  })

  it('lists nothing against a core without commands', () => {
    expect(menuGroups(plugins, 'task', false)).toEqual([])
    expect(allCommands(plugins, false)).toEqual([])
  })

  it('lists every command of an enabled plugin for the palette, with the plugin name', () => {
    expect(allCommands(plugins, true).map((entry) => `${entry.plugin}:${entry.id}`)).toEqual(['A:sync', 'A:open', 'B:sync', 'B:open'])
  })
})
