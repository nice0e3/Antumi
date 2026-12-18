import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { createRpcClient, type ChatSettings, type RpcConnection } from '@antumi/protocol'
import { useCore } from '../core-store'
import { WorktreeRootSettings } from './WorktreeRootSettings'

// Read the live store instead of Zustand's fixed SSR hydration snapshot.
vi.mock('zustand', async (importOriginal) => {
  const zustand = await importOriginal<typeof import('zustand')>()
  return { ...zustand, create: <T>() => (initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})
vi.mock('../desktop-bridge', () => ({ canPickFolder: () => true, pickFolder: vi.fn() }))

function connect(features: string[], settings: Partial<ChatSettings>): void {
  const client = createRpcClient(() => {})
  const rpc: RpcConnection = { ...client, features, worktreesDefault: '/home/me/.antumi/worktrees', close: () => {}, closed: new Promise(() => {}) }
  useCore.setState({ connection: 'connected', rpc, chatSettings: { promptSuggestions: true, ...settings } })
}

const render = () => renderToStaticMarkup(createElement(WorktreeRootSettings))
beforeEach(() => useCore.setState(useCore.getInitialState(), true))

describe('worktree location settings', () => {
  it('shows the default folder as the default, with nothing to restore', () => {
    connect(['worktree-root'], { worktreeRoot: null })
    const html = render()
    expect(html).toContain('/home/me/.antumi/worktrees（默认）')
    expect(html).toContain('选择文件夹')
    expect(html).not.toContain('恢复默认')
  })

  it('shows the picked folder and offers the default back', () => {
    connect(['worktree-root'], { worktreeRoot: '/Volumes/data/worktrees' })
    const html = render()
    expect(html).toContain('/Volumes/data/worktrees')
    expect(html).not.toContain('（默认）')
    expect(html).toContain('恢复默认')
  })

  it('stays hidden against a core that would drop the pick', () => {
    connect([], { worktreeRoot: null })
    expect(render()).toBe('')
  })
})
