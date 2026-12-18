import { describe, expect, it } from 'vitest'
import { PluginInfo, PluginManifest, pluginSchemas } from './plugin'
import { PluginCommandArgs, PluginCommandResult } from './plugin-commands'
import { pluginHostSchemas } from './plugin-host'
import { ChatItem, ChatItemList } from './chat'
import { PluginCardView, PluginView, pluginViewProblem, PluginViewShown, type PluginViewNode } from './plugin-views'

const stat = (value = '1'): PluginViewNode => ({ type: 'stat', label: 'Runs', value })
const nest = (depth: number): PluginViewNode => depth <= 1 ? stat() : { type: 'section', children: [nest(depth - 1)] }
const valid = (view: unknown) => PluginView.safeParse(view).success
const action = { label: 'Fix', command: 'fix-ci', args: { job: 'test' } }

describe('a view tree', () => {
  it('takes every node type within its limits', () => {
    const view = {
      title: 'CI',
      children: [
        { type: 'stat', label: '最近一次', value: '通过', tone: 'success' },
        { type: 'list', items: [{ title: 'lint', subtitle: '42 秒', badge: { text: '通过', tone: 'success' }, icon: 'check' }, { title: 'test', badge: { text: '失败', tone: 'danger' }, actions: [action] }], empty: 'Nothing yet' },
        { type: 'section', title: 'More', children: [{ type: 'detail', markdown: '# Notes' }, { type: 'progress', value: null }, { type: 'progress', label: 'Half', value: 0.5 }] },
        { type: 'form', fields: [{ key: 'branch', type: 'text', label: 'Branch', required: true }, { key: 'force', type: 'boolean', label: 'Force', required: false }], submit: { label: 'Run', command: 'run' }, values: { branch: 'main', force: false } },
        { type: 'actions', actions: [{ ...action, tone: 'warning', confirm: 'Sure?' }] },
        { type: 'chart', kind: 'line', series: [{ label: 'Time', points: [{ x: 'Mon', y: 3 }, { x: 'Tue', y: 4.5 }] }] }
      ]
    }
    expect(PluginView.parse(view)).toEqual(view)
  })

  it.each([
    ['200 nodes', { children: Array.from({ length: 200 }, () => stat()) }, true],
    ['201 nodes', { children: Array.from({ length: 201 }, () => stat()) }, false],
    ['201 nodes across sections', { children: Array.from({ length: 67 }, () => ({ type: 'section', children: [stat(), stat()] })) }, false],
    ['nesting 4 deep', { children: [nest(4)] }, true],
    ['nesting 5 deep', { children: [nest(5)] }, false],
    ['64 KiB of JSON', { children: Array.from({ length: 4 }, () => ({ type: 'detail', markdown: 'x'.repeat(16_000) })) }, true],
    ['over 64 KiB of JSON', { children: Array.from({ length: 5 }, () => ({ type: 'detail', markdown: 'x'.repeat(16_000) })) }, false],
    ['a list of 100', { children: [{ type: 'list', items: Array.from({ length: 100 }, (_, index) => ({ title: `#${index}` })) }] }, true],
    ['a list of 101', { children: [{ type: 'list', items: Array.from({ length: 101 }, (_, index) => ({ title: `#${index}` })) }] }, false],
    ['a title of 120', { title: 'x'.repeat(120), children: [] }, true],
    ['a title of 121', { title: 'x'.repeat(121), children: [] }, false],
    ['an item title of 121', { children: [{ type: 'list', items: [{ title: 'x'.repeat(121) }] }] }, false],
    ['markdown of 16000', { children: [{ type: 'detail', markdown: 'x'.repeat(16_000) }] }, true],
    ['markdown of 16001', { children: [{ type: 'detail', markdown: 'x'.repeat(16_001) }] }, false],
    ['8 series of 200 points', { children: [{ type: 'chart', kind: 'bar', series: Array.from({ length: 8 }, () => ({ label: 's', points: Array.from({ length: 200 }, () => ({ x: 'a', y: 1 })) })) }] }, true],
    ['9 series', { children: [{ type: 'chart', kind: 'bar', series: Array.from({ length: 9 }, () => ({ label: 's', points: [] })) }] }, false],
    ['201 points', { children: [{ type: 'chart', kind: 'bar', series: [{ label: 's', points: Array.from({ length: 201 }, () => ({ x: 'a', y: 1 })) }] }] }, false],
    ['a badge of 25', { children: [{ type: 'list', items: [{ title: 't', badge: { text: 'x'.repeat(25), tone: 'neutral' } }] }] }, false],
    ['progress past 1', { children: [{ type: 'progress', value: 1.5 }] }, false],
    ['a node type this build does not know', { children: [{ type: 'table', rows: [] }] }, false],
    ['an unknown node deep inside', { children: [{ type: 'section', children: [stat(), { type: 'video', url: 'x' }] }] }, false],
    ['an unknown tone', { children: [{ type: 'stat', label: 'a', value: 'b', tone: 'pink' }] }, false],
    ['an icon not in the set', { children: [{ type: 'list', items: [{ title: 't', icon: 'rocket' }] }] }, false],
    ['a secret in a form', { children: [{ type: 'form', fields: [{ key: 'token', type: 'secret', label: 'Token', required: true }], submit: action }] }, false],
    ['a form with the same key twice', { children: [{ type: 'form', fields: [{ key: 'a', type: 'text', label: 'A', required: false }, { key: 'a', type: 'text', label: 'A', required: false }], submit: action }] }, false],
    ['an action with a bad command id', { children: [{ type: 'actions', actions: [{ label: 'x', command: 'Bad Id' }] }] }, false]
  ])('%s: %s', (_name, view, accepted) => {
    expect(valid(view)).toBe(accepted)
  })

  it('holds a chat card to 40 nodes and 16 KiB', () => {
    expect(PluginCardView.safeParse({ children: Array.from({ length: 40 }, () => stat()) }).success).toBe(true)
    expect(PluginCardView.safeParse({ children: Array.from({ length: 41 }, () => stat()) }).success).toBe(false)
    expect(PluginCardView.safeParse({ children: [{ type: 'detail', markdown: 'x'.repeat(16_000) }, { type: 'detail', markdown: 'x'.repeat(1000) }] }).success).toBe(false)
  })

  it('names an action whose command the plugin does not declare', () => {
    const view = { children: [{ type: 'list' as const, items: [{ title: 't', actions: [action] }] }] }
    expect(pluginViewProblem(view, undefined, new Set(['fix-ci']))).toBeNull()
    expect(pluginViewProblem(view, undefined, new Set())).toContain('fix-ci')
    expect(pluginViewProblem({ children: [{ type: 'form', fields: [{ key: 'a', type: 'text', label: 'A', required: false }], submit: { label: 'Go', command: 'go' } }] }, undefined, new Set(['fix-ci']))).toContain('go')
  })

  it('lets a client draw a newer core\'s node as unsupported and keep the rest', () => {
    const shown = PluginViewShown.parse({ title: 'CI', children: [stat(), { type: 'table', rows: [] }, { type: 'section', children: [{ type: 'video' }, stat('2')] }, { type: 'stat', label: 'a', value: 'b', tone: 'pink' }] })
    expect(shown.children).toEqual([stat(), { type: 'unsupported' }, { type: 'section', children: [{ type: 'unsupported' }, stat('2')] }, { type: 'stat', label: 'a', value: 'b', tone: 'neutral' }])
    expect(PluginViewShown.parse({ children: [{ type: 'list', items: [{ title: 't', icon: 'rocket' }] }] }).children).toEqual([{ type: 'list', items: [{ title: 't' }] }])
  })
})

describe('views in a manifest', () => {
  const base = { id: 'demo.views', version: '1.0.0', engines: { antumi: '>=0.1.0' }, entry: { runtime: 'node', main: 'main.mjs' } }
  const panel = { id: 'ci', slot: 'panel', title: 'CI', render: 'declarative' }
  const frame = { id: 'board', slot: 'overview', title: 'Board', translations: { en: { title: 'Board' } }, render: 'frame', entry: 'board/index.html' }
  const parse = (contributes: Record<string, unknown>, extra: Record<string, unknown> = {}) => PluginManifest.safeParse({ ...base, contributes, ...extra })

  it('takes declarative and frame views and shows them on PluginInfo', () => {
    const manifest = PluginManifest.parse({ ...base, contributes: { views: [panel, frame] } })
    expect(manifest.contributes.views).toEqual([panel, frame])
    expect(PluginInfo.parse({ id: 'demo.views', version: '1.0.0', enabled: true, sources: [], versions: ['1.0.0'], origin: { kind: 'bundled' }, problem: null, views: [panel, frame] }).views).toEqual([panel, frame])
  })

  it('lets a client leave out a view of a slot it does not know, and keep the listing', () => {
    const info = { id: 'demo.views', version: '1.0.0', enabled: true, sources: [], versions: ['1.0.0'], origin: { kind: 'bundled' }, problem: null, views: [panel, { ...panel, id: 'bar', slot: 'titlebar' }] }
    expect(PluginInfo.parse(info).views).toEqual([panel])
  })

  it.each([
    ['a declarative view with an entry', { views: [{ ...panel, entry: 'ci/index.html' }] }, {}],
    ['a frame view without one', { views: [{ ...frame, entry: undefined }] }, {}],
    ['two views with one id', { views: [panel, { ...panel, title: 'Again' }] }, {}],
    ['a view with a page\'s id', { views: [panel], pages: [{ id: 'ci', label: 'CI', entry: 'ci/index.html' }] }, {}],
    ['nine views', { views: Array.from({ length: 9 }, (_, index) => ({ ...panel, id: `v${index}` })) }, {}],
    ['a slot this build does not know', { views: [{ ...panel, slot: 'titlebar' }] }, {}],
    ['a view without a backend', { views: [panel] }, { entry: undefined }]
  ])('refuses %s', (_name, contributes, extra) => {
    expect(parse(contributes, extra).success).toBe(false)
  })

  it('leaves a manifest and a PluginInfo from before views as they were', () => {
    const old = { ...base, contributes: { sources: [], pages: [], commands: [{ id: 'go', title: 'Go' }] }, env: [] }
    expect(PluginManifest.parse(old)).toEqual(old)
    const info = { id: 'demo.views', version: '1.0.0', enabled: true, sources: [], pages: [], versions: ['1.0.0'], origin: { kind: 'bundled' }, problem: null }
    expect(PluginInfo.parse(info)).toEqual(info)
  })

  it('asks the backend for a view with its target and context, and holds its answer to the tree', () => {
    const context = { settings: {}, secrets: {}, locale: 'en', dataDir: '/data' }
    expect(pluginSchemas.view.params.parse({ id: 'ci', target: { kind: 'task', id: 't1' }, context })).toEqual({ id: 'ci', target: { kind: 'task', id: 't1' }, context })
    expect(pluginSchemas.view.result.safeParse({ children: [{ type: 'table' }] }).success).toBe(false)
  })
})

describe('what a view adds elsewhere', () => {
  it('gives a command the view and form values it ran from, and lets it ask for a refresh', () => {
    expect(PluginCommandArgs.parse({ view: { id: 'ci', values: { branch: 'main', force: true } } })).toEqual({ view: { id: 'ci', values: { branch: 'main', force: true } } })
    expect(PluginCommandArgs.safeParse({ view: { id: 'ci', values: Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`k${index}`, 'v'])) } }).success).toBe(false)
    expect(PluginCommandArgs.parse({ params: { job: 'test', n: 1, nested: { a: [true, null] } } })).toEqual({ params: { job: 'test', n: 1, nested: { a: [true, null] } } })
    expect(PluginCommandArgs.safeParse({ params: Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`k${index}`, 1])) }).success).toBe(false)
    expect(PluginCommandArgs.safeParse({ params: { big: 'x'.repeat(16 * 1024) } }).success).toBe(false)
    expect(PluginCommandResult.parse({ notice: 'ok', refresh: true })).toEqual({ notice: 'ok', refresh: true })
    expect(PluginCommandResult.parse({})).toEqual({})
  })

  it('declares the host methods with their scopes', () => {
    expect(pluginHostSchemas['ui.refresh'].scope).toBeNull()
    expect(pluginHostSchemas['ui.setBadge'].scope).toBeNull()
    expect(pluginHostSchemas['chat.card'].scope).toBe('conversations:send')
    expect(pluginHostSchemas['ui.setBadge'].params.safeParse({ target: { kind: 'task', id: 't' }, text: 'x'.repeat(25), tone: 'success' }).success).toBe(false)
    expect(pluginHostSchemas['chat.card'].params.safeParse({ conversationId: 'c', view: { children: [] }, fallback: 'x'.repeat(501) }).success).toBe(false)
  })

  it('reads a chat card as an item, which a client from before drops rather than failing the page', () => {
    const card = { id: 'plugin-card:1', stageId: 's', revision: 1, at: 1, kind: 'pluginCard', plugin: 'demo.views', view: { children: [stat(), { type: 'table' }] }, fallback: 'CI passed' }
    expect(ChatItem.parse(card)).toMatchObject({ kind: 'pluginCard', view: { children: [stat(), { type: 'unsupported' }] } })
    expect(ChatItemList.parse([card, { ...card, kind: 'pluginWidget' }])).toHaveLength(1)
  })
})
