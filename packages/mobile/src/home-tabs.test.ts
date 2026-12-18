import { beforeEach, describe, expect, it, vi } from 'vitest'

let tabs: typeof import('./home-tabs')

beforeEach(async () => {
  vi.resetModules()
  tabs = await import('./home-tabs')
})

describe('the home tabs', () => {
  it('opens on conversations, mounting each tab once on its first visit', () => {
    expect(tabs.useHomeTabs.getState()).toEqual({ tab: 'conversations', visited: ['conversations'] })
    tabs.selectTab('me')
    tabs.selectTab('conversations')
    tabs.selectTab('me')
    expect(tabs.useHomeTabs.getState()).toEqual({ tab: 'me', visited: ['conversations', 'me'] })
  })

  it('maps the routes that stand for a tab, and no other', () => {
    expect(tabs.tabOf({ name: 'conversations' })).toBe('conversations')
    expect(tabs.tabOf({ name: 'tasks' })).toBe('tasks')
    expect(tabs.tabOf({ name: 'agents' })).toBe('agents')
    expect(tabs.tabOf({ name: 'settings' })).toBe('me')
    expect(tabs.tabOf({ name: 'settings', app: true })).toBeNull()
    expect(tabs.tabOf({ name: 'chat', id: 'c1' })).toBeNull()
    expect(tabs.tabOf({ name: 'computers' })).toBeNull()
  })
})
