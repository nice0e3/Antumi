import { create } from 'zustand'
import type { Route } from './navigation'

// The four tabs of the home screen. A tab mounts on its first visit and stays mounted, so visited
// keeps the ones opened so far.

export const HOME_TABS = ['conversations', 'tasks', 'agents', 'me'] as const
export type HomeTab = typeof HOME_TABS[number]

export const useHomeTabs = create<{ tab: HomeTab; visited: readonly HomeTab[] }>()(() => ({ tab: 'conversations', visited: ['conversations'] }))

export function selectTab(tab: HomeTab): void {
  useHomeTabs.setState((state) => ({ tab, visited: state.visited.includes(tab) ? state.visited : [...state.visited, tab] }))
}

// The tab a route stands for, or null for a screen of its own. Settings opened for the app alone,
// with no computer picked, stays a screen: the home screen needs a computer.
export function tabOf(route: Route): HomeTab | null {
  switch (route.name) {
    case 'conversations': return 'conversations'
    case 'tasks': return 'tasks'
    case 'agents': return 'agents'
    case 'settings': return route.app ? null : 'me'
    default: return null
  }
}
