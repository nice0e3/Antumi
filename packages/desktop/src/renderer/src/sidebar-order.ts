import { useRef, useState, type DragEvent } from 'react'

import type { ItemGroup } from './conversation-list-items'
import type { Preferences } from './preferences'

type SidebarOrder = Preferences['conversationSidebarOrder']
type Unsaved = 'first' | 'last'
type Edge = 'before' | 'after'

export const PROJECT_ORDER_SCOPE = 'projects'
export const sidebarChildScope = (root: string) => `children:${root}`

function completeOrder(saved: readonly string[], current: readonly string[], unsaved: Unsaved): string[] {
  const known = new Set(saved)
  const fresh = current.filter((id) => !known.has(id))
  return unsaved === 'first' ? [...fresh, ...saved] : [...saved, ...fresh]
}

export function applySidebarOrder<T>(items: readonly T[], order: readonly string[], idOf: (item: T) => string, unsaved: Unsaved): T[] {
  const positions = new Map(order.map((id, index) => [id, index]))
  const fallback = unsaved === 'first' ? -1 : order.length
  return items.toSorted((a, b) => (positions.get(idOf(a)) ?? fallback) - (positions.get(idOf(b)) ?? fallback))
}

export function moveSidebarItem(saved: readonly string[], current: readonly string[], id: string, target: string, edge: Edge, unsaved: Unsaved): string[] | undefined {
  if (id === target || !current.includes(id) || !current.includes(target)) return
  // Keep hidden entries in the saved order and write fresh rows on the same side they appeared on.
  const order = completeOrder(saved, current, unsaved).filter((entry) => entry !== id)
  order.splice(order.indexOf(target) + (edge === 'after' ? 1 : 0), 0, id)
  return order
}

export function sidebarKeyboardMove(order: readonly string[], id: string, direction: -1 | 1) {
  const from = order.indexOf(id)
  if (from < 0) return
  const to = from + direction
  const target = order[to]
  if (target === undefined) return
  const edge: Edge = direction === -1 ? 'before' : 'after'
  return { target, edge, revealThrough: Math.max(from, to) }
}

export function orderSidebarGroups(groups: readonly ItemGroup[], order: SidebarOrder) {
  const scopes = new Map<string, string[]>()
  const arranged = applySidebarOrder(groups, order.projects, (group) => group.key, 'last')
    .sort((a, b) => a.rank - b.rank)
    .map((group) => {
      if (!group.project) return group
      const families = applySidebarOrder(group.families, order.rows[group.key] ?? [], (family) => family.item.id, 'first')
        .map((family) => {
          if (!family.children.length) return family
          const root = family.item.id
          const children = applySidebarOrder(family.children, order.children[root] ?? [], (child) => child.item.id, 'first')
          scopes.set(sidebarChildScope(root), children.map((child) => child.item.id))
          return { ...family, children }
        })
      scopes.set(group.key, families.map((family) => family.item.id))
      return { ...group, families }
    })
  scopes.set(PROJECT_ORDER_SCOPE, arranged.filter((group) => group.project).map((group) => group.key))
  return { groups: arranged, scopes }
}

export function removeSidebarItem(order: SidebarOrder, id: string): SidebarOrder {
  let changed = false
  const prune = (scopes: SidebarOrder['rows'], deletedRoot?: string) =>
    Object.fromEntries(Object.entries(scopes).flatMap(([scope, ids]) => {
      const remaining = ids.filter((entry) => entry !== id)
      if (scope === deletedRoot || remaining.length !== ids.length) changed = true
      return scope !== deletedRoot && remaining.length ? [[scope, remaining]] : []
    }))
  const rows = prune(order.rows)
  const children = prune(order.children, id)
  return changed ? { ...order, rows, children } : order
}

type RowLocation = { scope: string; id: string }
type DropLocation = RowLocation & { edge: Edge }

function dropLocation(event: DragEvent<HTMLElement>, target: RowLocation): DropLocation {
  const { top, height } = event.currentTarget.getBoundingClientRect()
  return { ...target, edge: event.clientY < top + height / 2 ? 'before' : 'after' }
}

// A row moved to another project's group: taken out of the saved order it sat in and put at the end
// of the target's. null fromScope: a row with no saved order, as in 无项目.
export function moveSidebarRowToProject(order: SidebarOrder, fromScope: string | null, toScope: string, id: string): SidebarOrder {
  if (fromScope === toScope) return order
  const source = fromScope === null ? undefined : order.rows[fromScope]
  const target = order.rows[toScope] ?? []
  if (!source?.includes(id) && target.includes(id)) return order
  const rows = { ...order.rows }
  if (fromScope !== null && source) {
    const remaining = source.filter((entry) => entry !== id)
    if (remaining.length) rows[fromScope] = remaining
    else delete rows[fromScope]
  }
  rows[toScope] = [...target.filter((entry) => entry !== id), id]
  return { ...order, rows }
}

// scope: the saved order the row sits in, when the list is ordered by hand (a child's is its family's).
export type ProjectDragSource = { id: string; title: string; project: string | null; scope?: string }

// A row dropped on another project's group moves to that project; the source project's own manual
// order keeps its place among its remaining rows (see useSidebarOrderDrag). A projectless row
// (project null) may move into any project's group.
export function useSidebarProjectDrag(onMove: (source: ProjectDragSource, project: string) => void) {
  const source = useRef<ProjectDragSource | null>(null)
  const [hover, setHover] = useState<string | null>(null)

  const finish = () => {
    source.current = null
    setHover(null)
  }

  const match = (project: string) => source.current !== null && source.current.project !== project

  return {
    start: (item: ProjectDragSource) => { source.current = item },
    finish,
    target: (project: string) => ({
      'data-project-drop': hover === project ? 'true' : undefined,
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (!match(project)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        setHover((previous) => previous === project ? previous : project)
      },
      onDragLeave: (event: DragEvent<HTMLElement>) => {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
        setHover((previous) => previous === project ? null : previous)
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        const dragging = source.current
        if (!dragging || !match(project)) return
        event.preventDefault()
        onMove(dragging, project)
        finish()
      },
    }),
  }
}

export function useSidebarOrderDrag(onMove: (source: RowLocation, target: DropLocation) => void) {
  const source = useRef<RowLocation | null>(null)
  const [hover, setHover] = useState<DropLocation | null>(null)

  const finish = () => {
    source.current = null
    setHover(null)
  }

  const match = ({ scope, id }: RowLocation) => source.current?.scope === scope && source.current.id !== id

  return {
    start: (item: RowLocation) => { source.current = item },
    finish,
    target: (item: RowLocation) => ({
      'data-sidebar-drop': hover?.scope === item.scope && hover.id === item.id ? hover.edge : undefined,
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (!match(item)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        const next = dropLocation(event, item)
        setHover((previous) => previous?.scope === next.scope && previous.id === next.id && previous.edge === next.edge ? previous : next)
      },
      onDragLeave: (event: DragEvent<HTMLElement>) => {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
        setHover((previous) => previous?.scope === item.scope && previous.id === item.id ? null : previous)
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        const dragging = source.current
        if (!dragging || !match(item)) return
        event.preventDefault()
        onMove(dragging, dropLocation(event, item))
        finish()
      },
    }),
  }
}
