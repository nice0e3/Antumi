import { beforeEach, describe, expect, it, vi } from 'vitest'

let nav: typeof import('./navigation')
let tabs: typeof import('./home-tabs')
let pushed: { name: string; params: Record<string, unknown> }[]
let resets: { name: string; params: Record<string, unknown> }[][]
let canGoBack: boolean

beforeEach(async () => {
  vi.resetModules()
  pushed = []
  resets = []
  canGoBack = true
  nav = await import('./navigation')
  tabs = await import('./home-tabs')
  nav.setNavigationAdapter({
    push: (name, params) => pushed.push({ name, params }),
    goBack: () => canGoBack,
    reset: (routes) => resets.push(routes)
  })
})

describe('the native navigation bridge', () => {
  it('keeps the pushed route object once the native route appears', () => {
    const chat = { name: 'chat', id: 'c1' } as const
    nav.push(chat)
    expect(nav.useNavigation.getState().stack.at(-1)).toBe(chat)
    expect(pushed[0]).toMatchObject({ name: 'chat', params: { id: 'c1' } })
    const rid = String(pushed[0]?.params._rid)
    nav.syncNativeRoutes([
      { key: 'root', name: 'computers' },
      { key: 'chat-key', name: 'chat', params: { id: 'c1', _rid: rid } }
    ])
    expect(nav.useNavigation.getState().stack.at(-1)).toBe(chat)
  })

  it('drops the route after a native back swipe', () => {
    const chat = { name: 'chat', id: 'c1' } as const
    nav.push(chat)
    const rid = String(pushed[0]?.params._rid)
    nav.syncNativeRoutes([{ key: 'root', name: 'computers' }, { key: 'chat-key', name: 'chat', params: { id: 'c1', _rid: rid } }])
    nav.syncNativeRoutes([{ key: 'root', name: 'computers' }])
    const stack = nav.useNavigation.getState().stack
    expect(stack).toHaveLength(1)
    expect(stack[0]?.name).toBe('computers')
  })

  it('resets to the home screen plus the target screen', () => {
    const task = { name: 'task', id: 't1' } as const
    nav.reset(task)
    expect(resets[0]?.map((route) => route.name)).toEqual(['conversations', 'task'])
    expect(nav.useNavigation.getState().stack.at(-1)).toBe(task)
  })

  it('keeps the computer list alone at the bottom', () => {
    nav.reset({ name: 'computers' })
    expect(resets[0]?.map((route) => route.name)).toEqual(['computers'])
  })

  it('resets to a tab as the home screen with that tab selected', () => {
    nav.reset({ name: 'tasks' })
    expect(resets[0]?.map((route) => route.name)).toEqual(['conversations'])
    expect(tabs.useHomeTabs.getState()).toMatchObject({ tab: 'tasks', visited: ['conversations', 'tasks'] })
    nav.reset({ name: 'conversations' })
    expect(tabs.useHomeTabs.getState().tab).toBe('conversations')
  })

  it('goes back to the home screen for a pushed tab instead of stacking it', () => {
    nav.reset({ name: 'conversations' })
    nav.push({ name: 'chat', id: 'c1' })
    nav.push({ name: 'settings' })
    expect(pushed.map((route) => route.name)).toEqual(['chat'])
    expect(nav.useNavigation.getState().stack.map((route) => route.name)).toEqual(['conversations'])
    expect(tabs.useHomeTabs.getState().tab).toBe('me')
  })

  it('starts from the home screen when a tab is pushed over the computer list', () => {
    nav.reset({ name: 'computers' })
    nav.push({ name: 'agents' })
    expect(resets[1]?.map((route) => route.name)).toEqual(['conversations'])
    expect(tabs.useHomeTabs.getState().tab).toBe('agents')
  })

  it('pushes settings for the app alone as a screen of its own', () => {
    nav.push({ name: 'settings', app: true })
    expect(pushed[0]).toMatchObject({ name: 'settings', params: { app: true } })
  })

  it('asks the native stack whether it can go back', () => {
    expect(nav.pop()).toBe(true)
    canGoBack = false
    expect(nav.pop()).toBe(false)
  })

  it('queues actions while the navigator is unmounted', () => {
    nav.setNavigationAdapter(null)
    const chat = { name: 'chat', id: 'c1' } as const
    nav.push(chat)
    expect(pushed).toHaveLength(0)
    nav.setNavigationAdapter({
      push: (name, params) => pushed.push({ name, params }),
      goBack: () => canGoBack,
      reset: (routes) => resets.push(routes)
    })
    expect(pushed[0]).toMatchObject({ name: 'chat', params: { id: 'c1' } })
  })
})
