import {
  PLUGIN_CHANGED_FILES_LIMIT, PLUGIN_DIFF_BYTES,
  type ChangedFile, type Conversation, type FileDiff, type FolderChanges, type PluginChangedFile, type PluginProjectChanges, type PluginPullRequest, type PullRequestLink, type RepoChanges, type Task
} from '@antumi/protocol'
import type { PluginHostHandlers } from './plugin-host'
import { notFound, reading } from './plugin-refusal'
import { pluginVisibleConversation } from './plugin-targets'

const STATE: Record<ChangedFile['kind'], PluginChangedFile['state']> = { added: 'added', modified: 'modified', deleted: 'deleted', renamed: 'renamed', untracked: 'untracked' }

function files(changed: readonly ChangedFile[]): Pick<PluginProjectChanges, 'files' | 'truncated'> {
  return {
    files: changed.slice(0, PLUGIN_CHANGED_FILES_LIMIT).map((file) => ({ path: file.path, oldPath: file.oldPath, state: STATE[file.kind], additions: file.additions, deletions: file.deletions })),
    truncated: changed.length > PLUGIN_CHANGED_FILES_LIMIT
  }
}

// The one place a task's or a conversation's changes become what a plugin reads.
export function pluginTaskChanges(repo: RepoChanges): PluginProjectChanges {
  return { path: repo.path, branch: repo.branch, commits: repo.base === null ? null : repo.commits.length, ...files(repo.files) }
}

export function pluginFolderChanges(folder: FolderChanges): PluginProjectChanges {
  return { path: folder.path, branch: folder.branch, commits: folder.commits?.length ?? null, ...files(folder.files) }
}

// A diff cut at PLUGIN_DIFF_BYTES on a character boundary, truncated where core or this cut it.
export function pluginDiff(diff: FileDiff): FileDiff {
  const bytes = Buffer.from(diff.diff, 'utf8')
  if (bytes.length <= PLUGIN_DIFF_BYTES) return diff
  return { diff: new TextDecoder().decode(bytes.subarray(0, PLUGIN_DIFF_BYTES)).replace(/�$/, ''), truncated: true }
}

export function pluginPullRequest(link: PullRequestLink): PluginPullRequest {
  const { status } = link
  const checks = status ? {
    passed: status.checks.filter((check) => check.state === 'success' || check.state === 'skipped' || check.state === 'neutral').length,
    failed: status.checks.filter((check) => check.state === 'failure').length,
    pending: status.checks.filter((check) => check.state === 'queued' || check.state === 'running').length
  } : null
  return {
    project: link.repoPath, number: link.number, url: link.url, headBranch: link.headBranch, base: link.base,
    state: status?.state ?? null, draft: status?.draft ?? null, title: status?.title ?? null, mergeable: status?.mergeable ?? null,
    checks, fetchedAt: link.fetchedAt
  }
}

export type PluginWorkspaceDeps = {
  task(id: string): Task | null
  conversation(id: string): Conversation
  taskChanges(id: string): Promise<RepoChanges[]>
  taskDiff(id: string, project: string, file: string): Promise<FileDiff>
  conversationChanges(id: string): Promise<FolderChanges[]>
  conversationDiff(id: string, project: string, file: string): Promise<FileDiff>
  pullRequests(taskId: string): readonly PullRequestLink[]
}

type Target = { taskId: string } | { conversationId: string }

export function pluginWorkspaceMethods(deps: PluginWorkspaceDeps): PluginHostHandlers {
  const task = (id: string) => {
    const found = deps.task(id)
    if (!found) throw notFound(`任务 ${id}`)
    return found
  }
  const conversation = (id: string) => pluginVisibleConversation(id, deps.conversation)
  // A folder Antumi made for a conversation is no project of the user's (pluginConversation lists
  // none): its path, inside Antumi's home, is not a plugin's to read.
  const changes = async (target: Target): Promise<PluginProjectChanges[]> => {
    if ('taskId' in target) return (await deps.taskChanges(task(target.taskId).id)).map(pluginTaskChanges)
    const found = await conversation(target.conversationId)
    return found.managedWorkspace ? [] : (await deps.conversationChanges(found.id)).map(pluginFolderChanges)
  }
  return {
    'workspace.changes': async (target) => ({ projects: await changes(target) }),
    'workspace.diff': async (target) => {
      const diff = 'taskId' in target
        ? () => deps.taskDiff(task(target.taskId).id, target.project, target.file)
        : async () => {
          const found = await conversation(target.conversationId)
          if (found.managedWorkspace) throw notFound(`${target.project} 里的 ${target.file}`)
          return deps.conversationDiff(found.id, target.project, target.file)
        }
      return pluginDiff(await reading(`${target.project} 里的 ${target.file}`, diff))
    },
    'workspace.pullRequest': async ({ taskId }) => ({ pullRequests: deps.pullRequests(task(taskId).id).map(pluginPullRequest) })
  }
}
