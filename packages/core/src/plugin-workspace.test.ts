import { describe, expect, it, vi } from 'vitest'
import { PluginManifest, PLUGIN_CHANGED_FILES_LIMIT, PLUGIN_DIFF_BYTES, type Conversation, type PullRequestLink, type RepoChanges, type Task } from '@antumi/protocol'
import { PluginHost } from './plugin-host'
import { pluginDiff, pluginFolderChanges, pluginPullRequest, pluginTaskChanges, pluginWorkspaceMethods } from './plugin-workspace'
import { Rejection } from './rejection'

const manifest = (scopes: string[]) => PluginManifest.parse({
  id: 'acme.board', version: '1.0.0', engines: { antumi: '>=0.1.0' }, entry: { runtime: 'node', main: 'main.mjs' },
  contributes: { sources: [], pages: [{ id: 'p', label: 'P', entry: 'page/index.html' }] }, access: { antumi: scopes.map((scope) => ({ scope })) }
})
const file = (index: number) => ({ path: `src/f${index}.ts`, oldPath: null, kind: 'modified' as const, additions: 1, deletions: 0 })
const link: PullRequestLink = {
  taskId: 't1', repoPath: '/code/app', repo: { host: 'gitlab', owner: 'team', name: 'app', origin: 'https://git.example.test' }, number: 7,
  url: 'https://git.example.test/team/app/-/merge_requests/7', headBranch: 'antumi/fix', base: 'main', fetchedAt: 5, refreshing: false, problem: null,
  status: {
    state: 'open', draft: false, title: 'Fix', headSha: 'abc', base: 'main', mergeable: 'mergeable', mergedAt: null, updatedAt: 4,
    checks: [{ id: '1', name: 'ci', state: 'success', url: null, completedAt: 1 }, { id: '2', name: 'lint', state: 'failure', url: null, completedAt: 1 }, { id: '3', name: 'e2e', state: 'running', url: null, completedAt: null }],
    reviews: [{ id: 'r', author: 'bob', state: 'approved', body: 'lgtm', submittedAt: 1 }],
    comments: [{ id: 'c', author: 'bob', path: null, line: null, body: 'private remark', url: 'https://x', resolved: null, createdAt: 1 }]
  }
}

describe('plugin workspace', () => {
  it('maps changes to paths and their state, capping the files', () => {
    const repo: RepoChanges = { path: '/code/app', branch: 'antumi/fix', base: 'abc', commits: [{ sha: 'a', subject: 's' }], files: Array.from({ length: PLUGIN_CHANGED_FILES_LIMIT + 1 }, (_, index) => file(index)) }
    const mapped = pluginTaskChanges(repo)
    expect(mapped).toMatchObject({ path: '/code/app', branch: 'antumi/fix', commits: 1, truncated: true })
    expect(mapped.files).toHaveLength(PLUGIN_CHANGED_FILES_LIMIT)
    expect(mapped.files[0]).toEqual({ path: 'src/f0.ts', oldPath: null, state: 'modified', additions: 1, deletions: 0 })
    expect(pluginTaskChanges({ ...repo, base: null, commits: [], files: [] })).toEqual({ path: '/code/app', branch: 'antumi/fix', commits: null, files: [], truncated: false })
    expect(pluginFolderChanges({ path: '/code/app', branch: 'main', head: 'abc', commits: null, files: [{ ...file(1), kind: 'untracked' }] })).toMatchObject({ commits: null, files: [{ state: 'untracked' }] })
  })

  it('caps a diff in bytes, saying so', () => {
    expect(pluginDiff({ diff: '+a', truncated: false })).toEqual({ diff: '+a', truncated: false })
    const long = pluginDiff({ diff: '界'.repeat(PLUGIN_DIFF_BYTES), truncated: false })
    expect(long.truncated).toBe(true)
    expect(Buffer.byteLength(long.diff)).toBeLessThanOrEqual(PLUGIN_DIFF_BYTES)
    expect(long.diff).not.toContain('�')
  })

  it('gives a pull request\'s state and counts, none of its comments or reviewers', () => {
    const mapped = pluginPullRequest(link)
    expect(mapped).toEqual({
      project: '/code/app', number: 7, url: link.url, headBranch: 'antumi/fix', base: 'main', state: 'open', draft: false, title: 'Fix',
      mergeable: 'mergeable', checks: { passed: 1, failed: 1, pending: 1 }, fetchedAt: 5
    })
    expect(JSON.stringify(mapped)).not.toMatch(/private remark|bob|lgtm/)
    expect(pluginPullRequest({ ...link, status: null })).toMatchObject({ state: null, checks: null, title: null })
  })

  it('reads a task\'s or a conversation\'s changes, never a locked conversation\'s or a member\'s', async () => {
    const locked = conversationOf('c2', { channelId: '00000000-0000-4000-8000-000000000001', platform: 'slack', asker: 'U', place: 'C' })
    const deps = {
      task: (id: string) => (id === 't1' ? taskOf(id) : null),
      conversation: (id: string) => {
        if (id === 'c1') return conversationOf('c1', null)
        if (id === 'c2') return locked
        if (id === 'c3') return { ...conversationOf('c3', null), helperOf: 'c1' }
        if (id === 'c4') return { ...conversationOf('c4', null), managedWorkspace: true, projectPaths: ['/antumi/workspaces/c4'] }
        throw new Rejection('conversation-not-found')
      },
      taskChanges: vi.fn(async () => [{ path: '/code/app', branch: 'b', base: 'abc', commits: [], files: [file(1)] }]),
      taskDiff: vi.fn(async () => { throw new Rejection('repo-not-found') }),
      conversationChanges: vi.fn(async () => []),
      conversationDiff: vi.fn(async () => ({ diff: '+x', truncated: false })),
      pullRequests: () => [link]
    }
    const host = new PluginHost()
    host.register(pluginWorkspaceMethods(deps))
    const call = (method: string, params: unknown, scopes = ['workspace:read']) => host.call({ manifest: manifest(scopes), signal: AbortSignal.timeout(5000) }, method, params)
    expect(await call('workspace.changes', { taskId: 't1' })).toMatchObject({ result: { projects: [{ path: '/code/app', files: [{ path: 'src/f1.ts' }] }] } })
    expect(await call('workspace.changes', { conversationId: 'c1' })).toEqual({ result: { projects: [] } })
    expect(await call('workspace.changes', { conversationId: 'c2' })).toMatchObject({ error: { code: 'not-found' } })
    expect(await call('workspace.changes', { conversationId: 'gone' })).toMatchObject({ error: { code: 'not-found' } })
    expect(await call('workspace.changes', { conversationId: 'c3' })).toMatchObject({ error: { code: 'not-found' } })
    expect(await call('workspace.diff', { conversationId: 'c3', project: '/code/app', file: 'a' })).toMatchObject({ error: { code: 'not-found' } })
    // A folder Antumi made for the conversation is not shown, as the conversation lists no project.
    expect(await call('workspace.changes', { conversationId: 'c4' })).toEqual({ result: { projects: [] } })
    expect(await call('workspace.diff', { conversationId: 'c4', project: '/antumi/workspaces/c4', file: 'a' })).toMatchObject({ error: { code: 'not-found' } })
    expect(deps.conversationChanges).not.toHaveBeenCalledWith('c4')
    expect(deps.conversationDiff).not.toHaveBeenCalledWith('c4', expect.anything(), expect.anything())
    expect(await call('workspace.diff', { taskId: 't1', project: '/code/other', file: 'a' })).toMatchObject({ error: { code: 'not-found' } })
    expect(await call('workspace.diff', { conversationId: 'c1', project: '/code/app', file: 'a' })).toEqual({ result: { diff: '+x', truncated: false } })
    expect(await call('workspace.pullRequest', { taskId: 't1' })).toMatchObject({ result: { pullRequests: [{ number: 7 }] } })
    expect(await call('workspace.pullRequest', { taskId: 't1' }, ['tasks:read'])).toMatchObject({ error: { code: 'access-denied' } })
    expect(deps.conversationChanges).not.toHaveBeenCalledWith('c2')
  })
})

function taskOf(id: string): Task {
  return { id, title: 'T', slug: null, details: '', status: 'running', repos: [], dependsOn: [], agent: 'claude', derivedFrom: null, abandonReason: null, attempts: [], source: null, sourceSnapshot: null, images: [], awaitingInput: false, conversationId: null, plan: null, launch: {}, createdAt: 1, updatedAt: 1 }
}

function conversationOf(id: string, channel: Conversation['channel']): Conversation {
  return { id, title: 'C', titleLocked: false, agent: 'claude', workspacePath: '/code/app', projectPaths: ['/code/app'], managedWorkspace: false, sessionId: null, createdAt: 1, updatedAt: 1, channel }
}
