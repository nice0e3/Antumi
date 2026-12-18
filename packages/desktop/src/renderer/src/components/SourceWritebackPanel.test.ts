import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { StateCreator } from 'zustand'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createRpcClient, Task, type RpcConnection, type SourceWriteback } from '@antumi/protocol'
import { useCore } from '../core-store'
import { SourceWritebackPanel } from './SourceWritebackPanel'

vi.hoisted(() => {
  vi.stubGlobal('window', { antumi: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})

vi.mock('zustand', async (importOriginal) => {
  const zustand = await importOriginal<typeof import('zustand')>()
  return { ...zustand, create: <T>() => (initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

const source = { provider: 'github', instance: 'default', key: 'acme/app#7', name: 'GitHub', url: 'https://github.com/acme/app/issues/7' }
const task = Task.parse({ id: 'task', title: 'Task', details: '', repos: [], dependsOn: [], status: 'running', agent: 'claude', createdAt: 0, updatedAt: 0, source })
const target = { kind: 'task', id: 'task' } as const

beforeEach(() => {
  const rpc: RpcConnection = { ...createRpcClient(() => {}), features: ['source-writeback'], close: () => {}, closed: new Promise(() => {}) }
  useCore.setState(useCore.getInitialState(), true)
  useCore.setState({ rpc, tasks: { task } })
})

describe('the summary line of the write-back block', () => {
  it('sets the outcome apart from the time with the same separator as the rest', () => {
    const view: SourceWriteback = { target, supported: true, comments: true, writes: [], report: { text: 'Need the staging URL.', updatedAt: Date.UTC(2026, 11, 2, 13, 24), outcome: 'needs_input' } }
    useCore.setState({ sourceWriteback: { 'task:task': view } })
    const html = renderToStaticMarkup(createElement(SourceWritebackPanel, { target }))
    expect(html).toMatch(/Agent 写的总结 · [^<]+<\/button><span class="muted"> · 需要信息<\/span>/)
  })
})
