import { useLayoutEffect } from 'react'
import { computerOf, rememberProjectFilter, useSession } from './session'
import type { ProjectFilterTab } from './storage'

export function useProjectFilter(tab: ProjectFilterTab, projects: readonly string[]) {
  const key = useSession((s) => s.current)
  const saved = useSession((s) => computerOf(s)?.projectFilters?.[tab] ?? null)
  const ready = useSession((s) => s.status === 'online' && s.listsReady)
  const project = saved !== null && projects.includes(saved) ? saved : null
  // Cached conversations and the first half of a refresh can lack a task's primary project.
  useLayoutEffect(() => {
    if (ready && saved !== null && project === null) void rememberProjectFilter(key, tab, null)
  }, [key, tab, ready, saved, project])
  return { project, setProject: (value: string | null) => void rememberProjectFilter(key, tab, value) }
}
