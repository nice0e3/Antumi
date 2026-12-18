import type { PluginHostResult } from '@antumi/plugin-sdk'

export type ProjectChanges = PluginHostResult<'workspace.changes'>['projects'][number]
export type ChangedFile = ProjectChanges['files'][number]
export type FileState = ChangedFile['state']

// Antumi's own order for reading a change: what is new first, what went last.
const STATE_ORDER: readonly FileState[] = ['added', 'untracked', 'modified', 'renamed', 'deleted']
export const STATE_LABEL: Record<FileState, { zh: string; en: string }> = {
  added: { zh: '新增', en: 'Added' },
  untracked: { zh: '未跟踪', en: 'Untracked' },
  modified: { zh: '修改', en: 'Modified' },
  renamed: { zh: '重命名', en: 'Renamed' },
  deleted: { zh: '删除', en: 'Deleted' }
}

export type Entry = { project: string; file: ChangedFile }
export type Group = { state: FileState; entries: Entry[] }
export type Summary = {
  total: number
  projects: number
  // Any project's list was cut by Antumi, so the real total is higher.
  truncated: boolean
  groups: Group[]
}

export function summarize(projects: readonly ProjectChanges[]): Summary {
  const byState = new Map<FileState, Entry[]>()
  for (const project of projects) {
    for (const file of project.files) byState.set(file.state, [...(byState.get(file.state) ?? []), { project: project.path, file }])
  }
  const groups = STATE_ORDER.filter((state) => byState.has(state)).map((state) => ({ state, entries: byState.get(state) ?? [] }))
  return {
    total: groups.reduce((sum, group) => sum + group.entries.length, 0),
    projects: projects.filter((project) => project.files.length > 0).length,
    truncated: projects.some((project) => project.truncated),
    groups
  }
}
