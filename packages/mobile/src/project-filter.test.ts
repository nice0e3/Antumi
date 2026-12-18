import { expect, it, vi } from 'vitest'
import { useProjectFilter } from './project-filter'

const { state, remember } = vi.hoisted(() => ({
  state: { current: 'pc', status: 'online', listsReady: false },
  remember: vi.fn()
}))
vi.mock('./session', () => ({
  useSession: (read: (s: typeof state) => unknown) => read(state),
  computerOf: () => ({ projectFilters: { conversations: '/work/app' } }),
  rememberProjectFilter: remember
}))
vi.mock('react', () => ({ useLayoutEffect: (effect: () => void) => effect() }))

it('restores the saved full path and only forgets it when complete online lists exclude it', () => {
  const filter = (paths: string[]) => useProjectFilter('conversations', paths).project
  expect(filter(['/else/app'])).toBeNull()
  expect(filter(['/else/app', '/work/app'])).toBe('/work/app')
  state.listsReady = true
  state.status = 'offline'
  expect(filter([])).toBeNull()
  expect(remember).not.toHaveBeenCalled()

  state.status = 'online'
  expect(filter(['/work/app'])).toBe('/work/app')
  expect(remember).not.toHaveBeenCalled()
  expect(filter(['/else/app'])).toBeNull()
  expect(remember).toHaveBeenCalledExactlyOnceWith('pc', 'conversations', null)
})
