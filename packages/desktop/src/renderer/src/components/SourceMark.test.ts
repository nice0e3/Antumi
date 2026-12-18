import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import type { PluginInfo } from '@antumi/protocol'
import { useCore } from '../core-store'
import { SourceMark } from './SourceMark'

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

const plugin = (fields: Partial<PluginInfo>): PluginInfo => ({
  id: 'acme.tracker', version: '1.0.0', enabled: true, sources: [{ id: 'tracker', name: 'Tracker', settings: [] }], pages: [], versions: ['1.0.0'],
  origin: { kind: 'bundled' }, problem: null, ...fields
})

afterEach(() => useCore.setState({ plugins: null }))

it('draws a source by the icon its plugin declares, a solid one filled', () => {
  useCore.setState({ plugins: [plugin({ icon: { path: 'M2 2h20v20H2z', fill: true } })] })
  const markup = renderToStaticMarkup(createElement(SourceMark, { provider: 'tracker' }))
  expect(markup).toContain('d="M2 2h20v20H2z"')
  expect(markup).toContain('fill="currentColor"')
})

it('falls back to Antumi\'s own mark, or the inbox, when no enabled plugin names an icon', () => {
  useCore.setState({ plugins: [plugin({ enabled: false, icon: { path: 'M2 2h20v20H2z', fill: true } })] })
  expect(renderToStaticMarkup(createElement(SourceMark, { provider: 'tracker' }))).not.toContain('M2 2h20v20H2z')
  useCore.setState({ plugins: [plugin({ id: 'antumi.github', sources: [{ id: 'github', name: 'GitHub', settings: [] }] })] })
  expect(renderToStaticMarkup(createElement(SourceMark, { provider: 'github' }))).toContain('viewBox="0 0 24 24"')
})
