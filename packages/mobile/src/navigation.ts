import { create } from 'zustand'
import type { AgentKind } from '@antumi/protocol'
import { selectTab, tabOf } from './home-tabs'

// The screens keep calling push/pop/reset; React Navigation owns the native stack behind them.
// The 'conversations' route is the home screen, which holds the four tabs: a route standing for a
// tab (see tabOf) selects it there rather than stacking a screen.

export type Route =
  // No computer picked: the paired computers and pairing, with nothing under it.
  | { name: 'computers' }
  // link: a pairing link the app was opened with, paired at once.
  | { name: 'pair'; link?: string }
  | { name: 'conversations' }
  | { name: 'routine'; id: string }
  | { name: 'chat'; id: string }
  | { name: 'delegations'; id: string }
  | { name: 'agents' }
  | { name: 'agent'; id: string }
  | { name: 'handoff'; id: string }
  // agent: the one a new conversation starts with, picked from the 智能体 tab.
  | { name: 'new'; agent?: AgentKind }
  | { name: 'quota'; target: string }
  | { name: 'tasks' }
  // sendBack: opened to send it back, its sentence box open.
  | { name: 'task'; id: string; sendBack?: boolean }
  | { name: 'newTask' }
  // computer: the paired computer whose SSH settings this is.
  | { name: 'ssh'; computer: string }
  | { name: 'sshPair' }
  | { name: 'sshKeys' }
  // app: opened from the computer list, so about the app alone, not the computer last connected.
  | { name: 'settings'; app?: boolean }

export type RouteName = Route['name']

// What React Navigation carries per screen. _rid links a native route back to the Route object
// that push() made, so code holding that object still recognises the screen after a state change.
export type RootParamList = {
  computers: undefined
  pair: { link?: string } | undefined
  conversations: undefined
  routine: { id: string }
  chat: { id: string }
  delegations: { id: string }
  agent: { id: string }
  handoff: { id: string }
  new: { agent?: AgentKind } | undefined
  quota: { target: string }
  task: { id: string; sendBack?: boolean }
  newTask: undefined
  ssh: { computer: string }
  sshPair: undefined
  sshKeys: undefined
  settings: { app?: boolean } | undefined
}

export type NativeRoute = { key: string; name: string; params?: Record<string, unknown> }

export type NavigationAdapter = {
  push(name: RouteName, params: Record<string, unknown>): void
  goBack(): boolean
  reset(routes: { name: RouteName; params: Record<string, unknown> }[]): void
}

export const useNavigation = create<{ stack: Route[] }>()(() => ({ stack: [{ name: 'computers' }] }))

let adapter: NavigationAdapter | null = null
let queued: (() => void)[] = []
let nextRid = 0
// A pushed Route object waiting for the native route that will carry it.
const pending = new Map<string, Route>()
// The object each surviving native route maps to, so its identity survives gesture-back.
const byKey = new Map<string, Route>()

function paramsOf(route: Route): Record<string, unknown> {
  const { name: _name, ...params } = route
  return params
}

function routeFrom(name: string, params: Record<string, unknown> | undefined): Route {
  const { _rid: _ignored, ...rest } = params ?? {}
  return { name, ...rest } as Route
}

function send(action: () => void): void {
  if (adapter) action()
  else queued.push(action)
}

export function setNavigationAdapter(next: NavigationAdapter | null): void {
  adapter = next
  if (!next) return
  const actions = queued
  queued = []
  for (const action of actions) action()
}

// A new object each time: code holding the route it saw tells a later reset apart by identity.
const home = (): Route => ({ name: 'conversations' })

export function push(route: Route): void {
  const tab = tabOf(route)
  if (tab) {
    showHome()
    selectTab(tab)
    return
  }
  const rid = `r${++nextRid}`
  pending.set(rid, route)
  useNavigation.setState((state) => ({ stack: [...state.stack, route] }))
  send(() => adapter!.push(route.name, { ...paramsOf(route), _rid: rid }))
}

// false when already at the bottom, for the back button to leave the app.
export function pop(): boolean {
  if (adapter) {
    if (!adapter.goBack()) return false
    useNavigation.setState((state) => ({ stack: state.stack.slice(0, -1) }))
    return true
  }
  // No native stack yet (a test, or the container is still mounting).
  const { stack } = useNavigation.getState()
  if (stack.length <= 1) return false
  useNavigation.setState({ stack: stack.slice(0, -1) })
  return true
}

// Back to the home screen where it is in the stack, else the stack starts over from it.
function showHome(): void {
  const { stack } = useNavigation.getState()
  if (!stack.some((each) => each.name === 'conversations')) return reset(home())
  while (useNavigation.getState().stack.at(-1)?.name !== 'conversations' && pop()) { /* one screen at a time */ }
}

export function reset(route: Route): void {
  const tab = tabOf(route)
  if (tab) selectTab(tab)
  const stack: Route[] = route.name === 'computers' ? [route] : tab ? [home()] : [home(), route]
  const routes = stack.map((each) => {
    const rid = `r${++nextRid}`
    pending.set(rid, each)
    return { name: each.name, params: { ...paramsOf(each), _rid: rid } }
  })
  useNavigation.setState({ stack })
  send(() => adapter!.reset(routes))
}

// React Navigation's state, including a native back swipe, is the truth; mirror it here.
export function syncNativeRoutes(routes: NativeRoute[]): void {
  const live = new Set<string>()
  const stack: Route[] = []
  for (const native of routes) {
    live.add(native.key)
    let route = byKey.get(native.key)
    if (!route) {
      const rid = native.params?._rid
      route = (typeof rid === 'string' ? pending.get(rid) : undefined) ?? routeFrom(native.name, native.params)
      if (typeof rid === 'string') pending.delete(rid)
      byKey.set(native.key, route)
    }
    stack.push(route)
  }
  for (const key of byKey.keys()) if (!live.has(key)) byKey.delete(key)
  useNavigation.setState({ stack: stack.length > 0 ? stack : [{ name: 'computers' }] })
}
