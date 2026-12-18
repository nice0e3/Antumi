import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import type { SourceDescriptor, SourceInstanceInfo } from '@antumi/protocol'
import { useCore } from '../core-store'
import { setLocale } from '../i18n'
import { SourceSettingsList, sourceRowStatus } from './SourceSettingsList'

vi.hoisted(() => {
  const matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('window', { antumi: undefined, matchMedia, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('matchMedia', matchMedia)
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})

vi.mock('zustand', async (importOriginal) => {
  const zustand = await importOriginal<typeof import('zustand')>()
  return { ...zustand, create: <T>() => (initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

const instance = (fields: Partial<SourceInstanceInfo> = {}): SourceInstanceInfo => ({
  instance: 'default', enabled: true, settings: {}, credential: { configured: true, source: 'store', account: 'me' }, ...fields
})
const source = (provider: string, name: string, fields: Partial<SourceDescriptor> = {}): SourceDescriptor => ({
  provider, name, settings: [], instances: [instance()], ...fields
})
const jira = source('jira', 'Jira', {
  settings: [{ key: 'site', type: 'url', label: 'Site URL', required: true }],
  instances: [instance({ settings: { site: 'https://acme.atlassian.net' } })]
})
const github = source('github', 'GitHub', { instances: [instance({ credential: { configured: false, source: null, account: null } })] })
const render = (selectedId: string) => renderToStaticMarkup(createElement(SourceSettingsList, { selectedId }))

beforeEach(() => {
  useCore.setState({ ...useCore.getInitialState(), sources: [github, jira] }, true)
  setLocale('zh-CN')
})

describe('SourceSettingsList', () => {
  it('lists every source as a closed row on the page itself', () => {
    const html = render('sources')
    expect(html.match(/class="agent-item source-item"/g)).toHaveLength(2)
    expect(html).toContain('GitHub')
    expect(html).toContain('Jira')
    expect(html).not.toContain('data-open')
    expect(html).not.toContain('Site URL')
  })

  it('opens the row a source link names, with its settings, and leaves the others closed', () => {
    const html = render('source-jira')
    expect(html.match(/data-open="true"/g)).toHaveLength(1)
    expect(html).toContain('aria-expanded="true" aria-controls')
    expect(html).toContain('Site URL')
    expect(html).toContain('https://acme.atlassian.net')
    // GitHub, listed first, stays closed and its settings are not mounted.
    expect(html.indexOf('aria-expanded="false"')).toBeLessThan(html.indexOf('aria-expanded="true"'))
    expect(html.match(/class="source-settings"/g)).toHaveLength(1)
  })
})

describe('sourceRowStatus', () => {
  it('says whether a source is set up, signed in and syncing', () => {
    expect(sourceRowStatus(jira, false)).toEqual({ text: '已登录：me', level: 'ok' })
    expect(sourceRowStatus(github, false)).toEqual({ text: '未登录', level: 'muted' })
    expect(sourceRowStatus(source('jira', 'Jira', { settings: jira.settings }), false)).toEqual({ text: '未设置', level: 'muted' })
    expect(sourceRowStatus(source('x', 'X', { instances: [] }), false)).toEqual({ text: '未设置', level: 'muted' })
    expect(sourceRowStatus(source('x', 'X', { instances: [instance({ enabled: false })] }), false)).toEqual({ text: '已登录，未同步到收件箱', level: 'muted' })
    expect(sourceRowStatus(source('x', 'X', { instances: [instance({ credential: { configured: true, source: 'store', account: null } })] }), false)).toEqual({ text: '已登录', level: 'ok' })
    expect(sourceRowStatus(source('x', 'X', { instances: [instance({ credential: { configured: true, source: 'env', account: null } })] }), false).level).toBe('ok')
  })

  it('warns of a failed sync only once signed in', () => {
    expect(sourceRowStatus(jira, true)).toEqual({ text: '同步失败', level: 'warning' })
    expect(sourceRowStatus(github, true).level).toBe('muted')
  })

  it('counts instances in English', () => {
    setLocale('en')
    const html = render('sources')
    expect(html).not.toContain('instance')
    useCore.setState({ sources: [source('jira', 'Jira', { instances: [instance(), instance({ instance: 'work' })] })] })
    expect(render('sources')).toContain('2 instances')
  })
})
