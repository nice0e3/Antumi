import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { leftoverName, useStaleDaemon } from '../stale-daemon-state'
import { setLocale } from '../i18n'
import { StaleDaemonNotice } from './StaleDaemonNotice'

vi.mock('zustand', async (original) => {
  const actual = await original<typeof import('zustand')>()
  return { ...actual, create: <T>() => (initializer: StateCreator<T>) => {
    const store = actual.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})
vi.mock('../confirm-dialog', () => ({ askConfirm: vi.fn(async () => false) }))

const leftover = {
  stale: true,
  version: '0.23.2',
  pid: 29976,
  executable: '/Applications/Antumi.codex-backup-20261214-185559.app/Contents/MacOS/Antumi',
  bundle: '/Applications/Antumi.codex-backup-20261214-185559.app',
  busy: true,
  blockers: [{ sessionId: 'cursor-1', agent: 'cursor' as const }]
}

beforeEach(() => useStaleDaemon.setState({ state: null }))
afterEach(() => setLocale('zh-CN'))

describe('stale daemon notice', () => {
  it('shows nothing while the running daemon is this build', () => {
    expect(renderToStaticMarkup(createElement(StaleDaemonNotice))).toBe('')
    useStaleDaemon.setState({ state: { ...leftover, stale: false } })
    expect(renderToStaticMarkup(createElement(StaleDaemonNotice))).toBe('')
  })

  it('names the leftover bundle and offers to stop the sessions that keep it', () => {
    useStaleDaemon.setState({ state: leftover })
    const html = renderToStaticMarkup(createElement(StaleDaemonNotice))
    expect(html).toContain('Antumi.codex-backup-20261214-185559.app')
    expect(html).toContain('立即替换')
    expect(html).toContain('正在进行的工作会被中断')
    expect(leftoverName(leftover)).toBe('Antumi.codex-backup-20261214-185559.app')
  })

  it('says an idle leftover is replaced once nothing is running', () => {
    useStaleDaemon.setState({ state: { ...leftover, busy: false, blockers: [] } })
    expect(renderToStaticMarkup(createElement(StaleDaemonNotice))).toContain('它会换成当前这份')
  })
})
