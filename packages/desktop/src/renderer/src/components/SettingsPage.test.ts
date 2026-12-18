import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { createRpcClient, type RpcConnection, type SourceDescriptor } from '@antumi/protocol'
import { useCore } from '../core-store'
import { setLocale } from '../i18n'
import { SettingsPage } from './SettingsPage'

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

const source = (provider: string, name: string): SourceDescriptor => ({
  provider, name, settings: [{ key: 'site', type: 'url', label: `${name} site`, required: false }],
  instances: [{ instance: 'default', enabled: true, settings: {}, credential: { configured: false, source: null, account: null } }]
})
const rpc: RpcConnection = { ...createRpcClient(() => {}), features: ['plugins'], close() {}, closed: Promise.resolve() }
const render = () => renderToStaticMarkup(createElement(SettingsPage))

beforeEach(() => {
  useCore.setState({ ...useCore.getInitialState(), connection: 'connected', rpc, sources: [source('github', 'GitHub'), source('jira', 'Jira')] }, true)
  setLocale('zh-CN')
})

describe('SettingsPage task sources', () => {
  it('gives every source one sidebar entry, 任务来源, after 插件', () => {
    useCore.setState({ settingsSection: 'plugins' })
    const nav = render().split('<main')[0] ?? ''
    expect(nav.match(/任务来源/g)).toHaveLength(1)
    expect(nav).not.toContain('>GitHub<')
    expect(nav.indexOf('插件')).toBeLessThan(nav.indexOf('任务来源'))
  })

  it('opens a source link on the sources page with that row expanded', () => {
    useCore.setState({ settingsSection: 'source-jira' })
    const main = render().split('<main')[1] ?? ''
    expect(main).toMatch(/<h2[^>]*>任务来源<\/h2>/)
    expect(main.match(/data-open="true"/g)).toHaveLength(1)
    expect(main).toContain('Jira site')
    expect(main).not.toContain('GitHub site')
  })

  it('leaves the sources out while there are none', () => {
    useCore.setState({ sources: [], settingsSection: 'plugins' })
    expect(render().split('<main')[0]).not.toContain('任务来源')
  })
})
