import { PluginError, PluginHostError, type PluginCallFields, type PluginCommandHandler, type PluginCommandResult, type PluginView, type PluginViewFields, type PluginViewListItem, type PluginViewNode, type PluginViewTarget } from '@antumi/plugin-sdk'
import { STATE_LABEL, summarize, type Entry, type Summary } from './changes.js'
import { keepEnd, text } from './language.js'

// A list holds 100 items, and a whole view 64 KB: one cap across all states keeps both.
export const SHOWN_FILES = 100
// An overview card is glanced at; ten tasks are enough, the count says the rest.
const SHOWN_TASKS = 10
const TITLE_MAX = 120
const SUBTITLE_MAX = 240
const BADGE_COMMAND = 'badgeCount'

const workspaceOf = (target: PluginViewTarget) => target.kind === 'task' ? { taskId: target.id } : { conversationId: target.id }
const basename = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path

function describe(entry: Entry, many: boolean): PluginViewListItem {
  const { file } = entry
  const lines = file.additions === null && file.deletions === null ? [] : [`+${file.additions ?? 0} −${file.deletions ?? 0}`]
  const parts = [...(many ? [basename(entry.project)] : []), ...(file.oldPath ? [`← ${file.oldPath}`] : []), ...lines]
  return { title: keepEnd(file.path, TITLE_MAX), icon: 'file', ...(parts.length ? { subtitle: keepEnd(parts.join(' · '), SUBTITLE_MAX) } : {}) }
}

// The groups as sections, the first SHOWN_FILES files in all; what is left out is said, not hidden.
function groupSections(summary: Summary, context: PluginCallFields): PluginViewNode[] {
  let room = SHOWN_FILES
  const sections: PluginViewNode[] = []
  for (const group of summary.groups) {
    const label = STATE_LABEL[group.state]
    const shown = group.entries.slice(0, room)
    room -= shown.length
    sections.push({
      type: 'section',
      title: `${text(context, label.zh, label.en)} · ${group.entries.length}`,
      // A group with nothing room left still counts in its title.
      children: shown.length > 0 ? [{ type: 'list', items: shown.map((entry) => describe(entry, summary.projects > 1)) }] : []
    })
  }
  return sections
}

function notes(summary: Summary, context: PluginCallFields): PluginViewNode[] {
  const hidden = Math.max(0, summary.total - SHOWN_FILES)
  const lines = [
    ...(hidden > 0 ? [text(context, `只列出前 ${SHOWN_FILES} 个文件，另有 ${hidden} 个未显示。`, `Showing the first ${SHOWN_FILES} files; ${hidden} more are not shown.`)] : []),
    ...(summary.truncated ? [text(context, 'Antumi 每个项目最多给出 500 个文件，这里的数目是下限。', 'Antumi gives at most 500 files per project, so these counts are a lower bound.')] : [])
  ]
  return lines.length ? [{ type: 'detail', markdown: lines.join('\n\n') }] : []
}

const countText = (summary: Summary): string => `${summary.total}${summary.truncated ? '+' : ''}`

async function changesView(context: PluginViewFields): Promise<PluginView> {
  const { target } = context
  if (!target) return { children: [{ type: 'detail', markdown: text(context, '这个面板要跟随一个任务或对话。', 'This panel follows a task or a conversation.') }] }
  const kind = target.kind === 'task' ? text(context, '任务的改动', 'Task changes') : text(context, '对话尚未提交的改动', 'Uncommitted changes')
  let projects
  try { projects = (await context.host.call('workspace.changes', workspaceOf(target))).projects } catch (error) {
    // Deleted or never started: nothing to list.
    if (error instanceof PluginHostError && error.code === 'not-found') return { title: kind, children: [{ type: 'detail', markdown: text(context, '找不到这个任务或对话的工作区。', 'No workspace found for this task or conversation.') }] }
    throw error
  }
  const summary = summarize(projects)
  if (summary.total === 0) return { title: kind, children: [{ type: 'detail', markdown: text(context, '还没有文件改动。', 'No changed files yet.') }] }
  const badge: PluginViewNode[] = target.kind === 'task'
    ? [{ type: 'actions', actions: [{ label: text(context, '把文件数标在任务上', 'Badge the task with the count'), command: BADGE_COMMAND }] }]
    : []
  return {
    title: kind,
    children: [
      { type: 'stat', label: text(context, '文件', 'Files'), value: countText(summary), ...(summary.truncated ? { tone: 'warning' as const } : {}) },
      { type: 'stat', label: text(context, '项目', 'Projects'), value: String(summary.projects) },
      ...groupSections(summary, context),
      ...notes(summary, context),
      ...badge
    ]
  }
}

async function reviewView(context: PluginViewFields): Promise<PluginView> {
  const { tasks, total } = await context.host.call('tasks.list', { status: ['review'], limit: SHOWN_TASKS })
  const more = total - tasks.length
  return {
    title: text(context, '待评审的任务', 'Tasks in review'),
    children: [
      { type: 'stat', label: text(context, '评审中', 'In review'), value: String(total), ...(total > 0 ? { tone: 'warning' as const } : {}) },
      {
        type: 'list',
        items: tasks.map((task) => ({ title: keepEnd(task.title, TITLE_MAX) || '…', icon: 'pull-request' as const })),
        empty: text(context, '没有任务在等评审。', 'No task is waiting for review.')
      },
      ...(more > 0 ? [{ type: 'detail' as const, markdown: text(context, `另有 ${more} 个任务未显示。`, `${more} more tasks are not shown.`) }] : []),
      { type: 'detail', markdown: text(context, '打开一个任务，再点状态栏里的「改动文件」，可以看到它改了哪些文件。', 'Open a task, then press "Changed files" in the status bar to see what it changed.') }
    ]
  }
}

async function badgeCount(args: Parameters<PluginCommandHandler>[0], context: PluginCallFields): Promise<PluginCommandResult> {
  const target = args?.target
  if (target?.kind !== 'task') throw new PluginError(text(context, '请在任务的「改动文件」面板里按这个按钮', 'Press this button in a task\'s "Changed files" panel'))
  const summary = summarize((await context.host.call('workspace.changes', { taskId: target.id })).projects)
  if (summary.total === 0) {
    await context.host.call('ui.clearBadge', { target: { kind: 'task', id: target.id } })
    return { notice: text(context, '没有文件改动，已清除徽标', 'No changed files; the badge is cleared') }
  }
  await context.host.call('ui.setBadge', {
    target: { kind: 'task', id: target.id },
    text: text(context, `${countText(summary)} 个文件`, `${countText(summary)} files`),
    tone: summary.truncated ? 'warning' : 'neutral'
  })
  return { notice: text(context, `已把 ${countText(summary)} 个文件标在任务上`, `Badged the task with ${countText(summary)} files`) }
}

export function createHandlers() {
  return {
    views: { changes: changesView, review: reviewView },
    commands: { [BADGE_COMMAND]: badgeCount }
  }
}
