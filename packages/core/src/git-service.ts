import path from 'node:path'
import type { AgentKind, GitTarget, GitAction, GitResult, GitStatus, GitHistory, GitDetail, GitComparison, GitOutgoing, GitProject, FileDiff } from '@antumi/protocol'
import { checkGitOperation, PLAN_TOOLS } from '@antumi/protocol'
import type { TaskService } from './task-service'
import type { ConversationService } from './conversation-service'
import { git, gitOrNull } from './git-changes'
import { folderHead } from './conversation-changes'
import { projectHead } from './workspace'
import { commitAll } from './project-commit'
import { Rejection } from './rejection'
import { checkoutKey, checkoutKeys, commitRef, committedDiff, conflictFiles, filesBetween, gitOperation, logCommits, picking, repositoryKey, writeGit } from './git-repository'
import { abortOperation, clearDirectRebase, continueOperation, parseTrack, pickCommit, rebaseBranch, rebasing, updateBranch } from './git-update'
import { outgoingCommits, pushBranch, trackBranch } from './git-push'
import type { GitFavoriteStore } from './git-favorite-store'
import { gitWorkspaces, gitWorktreeFields, worktreeFieldPath } from './git-workspaces'

// A remote the repository has, never one that reads as an option.
const remoteIn = (status: GitStatus) => (remote: string) => {
  if (!status.remotes.includes(remote) || remote.startsWith('-')) throw new Rejection('git-no-remote', '请选择已配置的 remote。')
  return remote
}

const validBranchName = (dir: string) => async (name: string) => {
  if (name.startsWith('-') || !await writeGit(dir, ['check-ref-format', '--branch', name]).then((output) => output === name, () => false)) throw new Rejection('invalid-branch-name')
}

export class GitService {
  private readonly locked = new Set<string>()
  // Who waits for a repository's lock to go, by its key.
  private readonly unlocking = new Map<string, Set<() => void>>()
  // How long a message waits for a git operation in its repository to end; a test may shorten it.
  guardWaitMs = 30_000
  constructor(private readonly tasks: Pick<TaskService, 'get' | 'list' | 'isLaunching'>, private readonly conversations: Pick<ConversationService, 'get' | 'listAll' | 'recordGitChange' | 'isGitPending'>, private readonly favorites: GitFavoriteStore, private readonly changed: () => void = () => {}) {}

  private directory(target: GitTarget): string {
    if (target.kind === 'project') {
      if (!path.isAbsolute(target.project)) throw new Rejection('invalid-params', '请选择项目的绝对路径。')
      return path.normalize(target.project)
    }
    if (target.kind === 'conversation') {
      const conversation = this.conversations.get(target.id)
      if (conversation.taskId) throw new Rejection('task-conversation', '请从任务的分支页管理 worktree。')
      if (conversation.projectPaths.includes(target.project)) return target.project
    } else {
      const repo = this.tasks.get(target.id).repos.find((repo) => repo.path === target.project)
      if (repo?.worktreePath) return repo.worktreePath
      if (repo) throw new Rejection('git-no-worktree', '任务 worktree 不存在，请先开始执行任务。')
    }
    throw new Rejection('repo-not-found', '项目不属于这个任务或会话。')
  }

  // Who writes a message for a target's changes, and where they are: its own agent, in its folder.
  writer(target: GitTarget): { agent: AgentKind; dir: string } {
    if (target.kind === 'project') throw new Rejection('missing-agent', '项目提交需要填写提交信息。')
    const dir = this.directory(target)
    const agent = target.kind === 'conversation' ? this.conversations.get(target.id).agent : this.tasks.get(target.id).agent
    if (!agent) throw new Rejection('missing-agent')
    return { agent, dir }
  }

  private async taskAt(dir: string) {
    const [checkout, tasks] = await Promise.all([checkoutKey(dir), this.taskCheckouts()])
    return checkout ? tasks(checkout) : undefined
  }

  private async taskCheckouts() {
    const repos = this.tasks.list().flatMap((task) => task.repos.flatMap((repo) => repo.worktreePath ? [{ task, repo, path: repo.worktreePath }] : []))
    const keys = await checkoutKeys(repos.map((repo) => repo.path))
    return (checkout: string) => repos.find((repo) => keys.get(repo.path) === checkout)
  }

  private async conversationCheckouts() {
    const conversations = this.conversations.listAll().filter((conversation) => !conversation.taskId)
    const keys = await checkoutKeys(conversations.flatMap((conversation) => conversation.projectPaths))
    return (checkout: string) => conversations.filter((conversation) => conversation.projectPaths.some((project) => keys.get(project) === checkout)).map((conversation) => conversation.id)
  }

  async openProject(project: string): Promise<GitProject> {
    const directory = await checkoutKey(this.directory({ kind: 'project', project }))
    if (!directory) throw new Rejection('repo-not-git', '这个目录不是 Git 工作区。')
    const [workspaces, tasks, conversations] = await Promise.all([gitWorkspaces(directory), this.taskCheckouts(), this.conversationCheckouts()])
    const keys = await checkoutKeys(workspaces.map((workspace) => workspace.path))
    for (const workspace of workspaces) {
      const checkout = keys.get(workspace.path)
      if (!checkout) continue
      workspace.taskId = tasks(checkout)?.task.id
      workspace.conversationIds.push(...conversations(checkout))
    }
    return { project: workspaces[0]?.path ?? directory, directory, workspaces }
  }

  // A message waits a while for a git operation in its repository rather than failing at once: the
  // user who started one often writes the moment it looks done.
  async guardAgent(dirs: readonly string[]): Promise<void> {
    const deadline = Date.now() + this.guardWaitMs
    for (const dir of dirs) {
      const key = await repositoryKey(dir)
      while (key && this.locked.has(key)) {
        if (!await this.unlocked(key, deadline - Date.now())) throw new Rejection('git-busy', 'Git 操作进行中，请完成后再发送消息。')
      }
    }
  }

  // Whether the key's lock went within ms.
  private unlocked(key: string, ms: number): Promise<boolean> {
    if (ms <= 0) return Promise.resolve(false)
    const waiters = this.unlocking.get(key) ?? new Set<() => void>()
    this.unlocking.set(key, waiters)
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); resolve(true) }
      const timer = setTimeout(() => { waiters.delete(done); resolve(false) }, ms)
      waiters.add(done)
    })
  }

  private unlock(keys: readonly string[]): void {
    for (const key of keys) {
      this.locked.delete(key)
      const waiters = this.unlocking.get(key)
      this.unlocking.delete(key)
      waiters?.forEach((done) => done())
    }
    this.changed()
  }

  // Holds the repositories' lock for run, and refuses while an agent works in one of those checkouts.
  async withRepositories<T>(dirs: readonly string[], run: () => Promise<T>, { exceptConversationId, switchTo }: { exceptConversationId?: string; switchTo?: string } = {}): Promise<T> {
    return this.locking(dirs, async () => {
      for (const dir of dirs) {
        const blocker = await this.checkoutBlocker(dir, exceptConversationId)
        if (!blocker) continue
        if (!switchTo) throw new Rejection('chat-busy')
        const branch = switchTo.replace(/^refs\/(heads|remotes)\//, '')
        throw new Rejection('branch-switch-busy', `目标分支「${branch}」。${blocker}`)
      }
      return run()
    })
  }

  // The lock alone: removing a worktree no agent uses leaves an agent at work in another checkout of
  // the same repository be, so that agent is no reason to wait.
  async withRepositoryLock<T>(dirs: readonly string[], run: () => Promise<T>): Promise<T> {
    return this.locking(dirs, () => run())
  }

  private async locking<T>(dirs: readonly string[], run: () => Promise<T>): Promise<T> {
    const keys = [...new Set((await Promise.all(dirs.map(repositoryKey))).filter((key): key is string => key !== null))]
    if (keys.some((key) => this.locked.has(key))) throw new Rejection('git-busy', '这个仓库已有 Git 操作进行中。')
    keys.forEach((key) => this.locked.add(key))
    this.changed()
    try {
      return await run()
    } finally { this.unlock(keys) }
  }

  // Which agent works, waits or starts in dir's checkout. One in another worktree of the same
  // repository is on a branch of its own, so it is no reason to hold git here.
  private async checkoutBlocker(dir: string, exceptConversationId?: string): Promise<string | null> {
    const checkout = await checkoutKey(dir)
    if (!checkout) return null
    const project = path.basename(dir)
    for (const task of this.tasks.list()) {
      if (!this.tasks.isLaunching(task.id)) continue
      for (const repo of task.repos) {
        if (await checkoutKey(repo.worktreePath ?? repo.path) === checkout) {
          return `任务「${task.title}」正在使用「${project}」启动。请等该任务的会话空闲后重试。`
        }
      }
    }
    for (const conversation of this.conversations.listAll()) {
      if (conversation.id === exceptConversationId) continue
      if (!conversation.starting && !this.conversations.isGitPending(conversation.id) && (!conversation.sessionId || conversation.chat?.turn === 'idle')) continue
      for (const folder of conversation.projectPaths) {
        if (await checkoutKey(folder) !== checkout) continue
        const title = `会话「${conversation.title}」`
        if (conversation.chat?.turn === 'awaiting') {
          const request = conversation.chat.request
          const waiting = request?.tool && PLAN_TOOLS.has(request.tool) ? '计划审批' : '你的确认或回复'
          return `${title}正在使用项目「${project}」，等待${waiting}。请回到该会话处理，等它空闲后重试。`
        }
        return `${title}正在使用「${project}」的工作目录。请等该会话空闲后重试。`
      }
    }
    return null
  }

  // Tasks share a few repositories: each folder is asked for its repository once, all at the same time.
  private async protectedRefs(key: string): Promise<Set<string>> {
    const repos = this.tasks.list().flatMap((task) => task.repos.filter((repo) => repo.branch))
    const folders = [...new Set(repos.flatMap((repo) => repo.worktreePath ? [repo.worktreePath, repo.path] : [repo.path]))]
    const keys = new Map(await Promise.all(folders.map(async (folder) => [folder, await repositoryKey(folder)] as const)))
    return new Set(repos.filter((repo) => (keys.get(repo.worktreePath ?? repo.path) ?? keys.get(repo.path)) === key).map((repo) => `refs/heads/${repo.branch}`))
  }

  async status(target: GitTarget): Promise<GitStatus> {
    const dir = this.directory(target)
    const key = await repositoryKey(dir)
    const empty: GitStatus = { git: false, directory: dir, branch: null, head: null, upstream: null, ahead: 0, behind: 0, changes: 0, branches: [], remotes: [], blocker: null, operation: null, conflicts: [] }
    if (!key) return empty
    const favorites = this.favorites.list(key)
    const [head, sha, listing, worktrees, remotes, protectedRefs, busy, operation, conflicts, tags, reflog, binding] = await Promise.all([
      projectHead(dir), gitOrNull(dir, ['rev-parse', 'HEAD']),
      git(dir, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)%00%(objectname)%00%(upstream)%00%(upstream:track,nobracket)', 'refs/heads', 'refs/remotes']),
      gitWorktreeFields(dir), git(dir, ['remote']), this.protectedRefs(key), this.checkoutBlocker(dir), gitOperation(dir), conflictFiles(dir),
      git(dir, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(*objectname)%00%(objecttype)%00%(*objecttype)', 'refs/tags']),
      gitOrNull(dir, ['reflog', 'show', '--format=%gs', '--max-count=500', 'HEAD']), this.taskAt(dir)
    ])
    const holders = new Map<string, string>()
    let folder = ''
    for (const field of worktrees) {
      const worktree = worktreeFieldPath(field)
      if (worktree !== null) folder = worktree
      if (field.startsWith('branch ')) holders.set(field.slice(7), folder)
    }
    const directory = await checkoutKey(dir) ?? dir
    const localRefs = new Set(listing.split('\n').map((line) => line.split('\0')[0]).filter((ref) => ref?.startsWith('refs/heads/')))
    return {
      ...empty, git: true, directory, branch: head.detached ? null : head.branch, head: sha,
      upstream: head.upstream ?? null, ahead: head.ahead ?? 0, behind: head.behind ?? 0, changes: head.changes ?? 0,
      remotes: remotes.trim().split('\n').filter(Boolean), operation, conflicts, rebase: operation === 'other' && await rebasing(dir), picking: operation === 'other' ? await picking(dir) : undefined,
      blocker: busy ? 'Agent 正在处理、等待批准或启动，请等这一轮结束。' : this.locked.has(key) ? 'Git 操作进行中。' : null,
      taskId: binding?.task.id, readOnly: directory.split(/[\\/]/).includes('.planning'),
      tags: tags.split('\n').filter(Boolean).flatMap((line) => {
        const [ref = '', sha = '', peeled = '', type = '', peeledType = ''] = line.split('\0')
        return type === 'commit' || peeledType === 'commit' ? [{ ref, name: ref.slice('refs/tags/'.length), sha: peeled || sha }] : []
      }),
      recentBranches: [...new Set((reflog ?? '').split('\n').flatMap((line) => {
        const match = /^checkout: moving from (.+) to (.+)$/.exec(line)
        return match ? [match[2] ?? '', match[1] ?? ''] : []
      }).filter((name) => name !== head.branch && localRefs.has(`refs/heads/${name}`)).map((name) => `refs/heads/${name}`))].slice(0, 5),
      branches: listing.split('\n').filter(Boolean).flatMap((line) => {
        const [ref = '', sha = '', upstream = '', track = ''] = line.split('\0')
        const remote = /^refs\/remotes\/([^/]+)\/(.+)$/.exec(ref)
        if (remote?.[2] === 'HEAD') return []
        return [{ ref, name: remote?.[2] ?? ref.slice('refs/heads/'.length), remote: remote?.[1] ?? null, sha, upstream: upstream || null, worktree: holders.get(ref) ?? null, protected: protectedRefs.has(ref), favorite: favorites.has(ref), ...(upstream ? parseTrack(track) : {}) }]
      })
    }
  }

  async favorite(target: GitTarget, ref: string, favorite: boolean): Promise<void> {
    const dir = this.directory(target)
    const key = await repositoryKey(dir)
    if (!key) throw new Rejection('repo-not-git')
    if (!/^refs\/(heads|remotes)\//.test(ref)) throw new Rejection('branch-not-found')
    await commitRef(dir, ref)
    this.favorites.set(key, ref, favorite)
    this.changed()
  }

  async history(target: GitTarget, ref: string, offset: number, query: string, snapshot?: string[]): Promise<GitHistory> {
    const dir = this.directory(target)
    const head = await gitOrNull(dir, ['rev-parse', '--verify', 'HEAD'])
    const tips = snapshot
      ? snapshot.map((sha) => { if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new Rejection('invalid-params', '分页起点必须是完整提交 SHA。'); return sha })
      : ref === 'all' ? [...new Set([...(await git(dir, ['for-each-ref', '--format=%(objectname)', 'refs/heads', 'refs/remotes'])).trim().split('\n').filter(Boolean), ...(head ? [head] : [])])] : head ? [await commitRef(dir, ref)] : []
    if (!tips.length) return { commits: [], tips, next: null }
    const commits: GitHistory['commits'] = []
    const needle = query.trim().toLowerCase()
    let scanned = offset
    let more = false
    // Bound work per request even when a search matches almost nothing.
    do {
      const pageStart = scanned
      const page = await logCommits(dir, tips, scanned)
      more = page.length > 100
      for (const commit of page.slice(0, 100)) {
        scanned++
        if (!needle || `${commit.subject}\n${commit.author}`.toLowerCase().includes(needle) || commit.sha.startsWith(needle)) commits.push(commit)
        if (commits.length === 100) { more = more || scanned < pageStart + page.length; break }
      }
    } while (more && commits.length < 100 && scanned - offset < 1000)
    return { commits, tips, next: more ? scanned : null }
  }

  // Local branches first, then remote ones; a remote's HEAD only points at one of its branches.
  async containing(target: GitTarget, ref: string): Promise<{ name: string; remote: boolean }[]> {
    const dir = this.directory(target)
    const sha = await commitRef(dir, ref)
    const refs = await git(dir, ['for-each-ref', '--contains', sha, '--format=%(refname)%00%(symref)', 'refs/heads', 'refs/remotes'])
    return refs.split('\n').flatMap((line) => {
      const [name = '', symref = ''] = line.split('\0')
      return name && !symref ? [{ name: name.replace(/^refs\/(heads|remotes)\//, ''), remote: name.startsWith('refs/remotes/') }] : []
    })
  }

  async detail(target: GitTarget, ref: string, requestedParent?: string): Promise<GitDetail> {
    const dir = this.directory(target)
    const sha = await commitRef(dir, ref)
    const commit = (await logCommits(dir, ['--max-count=1', sha]))[0]
    if (!commit) throw new Rejection('branch-not-found')
    const parent = requestedParent ?? commit.parents[0] ?? null
    if (parent && !commit.parents.includes(parent)) throw new Rejection('invalid-params', '不是这个提交的父提交。')
    return { commit, parent, message: (await git(dir, ['show', '--no-patch', '--no-show-signature', '--format=%B', sha])).trimEnd(), files: await filesBetween(dir, parent, sha) }
  }

  async diff(target: GitTarget, base: string | null, ref: string, file: string): Promise<FileDiff> {
    const dir = this.directory(target)
    return committedDiff(dir, base ? await commitRef(dir, base) : null, await commitRef(dir, ref), file)
  }

  async compare(target: GitTarget, ref: string, direct: boolean): Promise<GitComparison> {
    const dir = this.directory(target)
    const [base, targetSha] = await Promise.all([commitRef(dir, 'HEAD'), commitRef(dir, ref)])
    const ancestor = await gitOrNull(dir, ['merge-base', base, targetSha])
    if (!direct && !ancestor) throw new Rejection('git-unrelated', '没有共同祖先，请选择两端直接比较。')
    const counts = (await git(dir, ['rev-list', '--left-right', '--count', `${base}...${targetSha}`])).trim().split(/\s+/).map(Number)
    const sides = new Map((await git(dir, ['rev-list', '--left-right', `${base}...${targetSha}`])).trim().split('\n').map((line) => [line.slice(1), line.startsWith('<') ? 'current' as const : 'target' as const]))
    const commits = (await logCommits(dir, [`${base}...${targetSha}`])).slice(0, 100).map((commit) => ({ ...commit, side: sides.get(commit.sha) }))
    return { base: direct ? base : ancestor ?? base, target: targetSha, ancestor, ahead: counts[0] ?? 0, behind: counts[1] ?? 0, commits, files: await filesBetween(dir, direct ? base : ancestor, targetSha) }
  }

  async outgoing(target: GitTarget, remote: string, name: string): Promise<GitOutgoing> {
    const dir = this.directory(target)
    const status = await this.status(target)
    return outgoingCommits(dir, status, remote, name, { remoteAt: remoteIn(status), validName: validBranchName(dir) })
  }

  // ownTurn: the agent of this checkout asked for it from within its turn (opening a pull request
  // through Antumi's tools) and waits on it, so its turn running is no reason to refuse.
  async execute(target: GitTarget, action: GitAction, { ownTurn = false }: { ownTurn?: boolean } = {}): Promise<GitResult> {
    const dir = this.directory(target)
    const key = await repositoryKey(dir)
    if (!key) throw new Rejection('repo-not-git')
    if (this.locked.has(key)) throw new Rejection('git-busy', '这个仓库已有 Git 操作进行中。')
    this.locked.add(key)
    this.changed()
    try {
      const status = await this.status(target)
      const blocker = checkGitOperation(target.kind, action, !ownTurn && Boolean(await this.checkoutBlocker(dir)), status)
      if (blocker) throw new Rejection(blocker)
      const binding = await this.taskAt(dir)
      const expectedBranch = target.kind === 'task' ? this.tasks.get(target.id).repos.find((repo) => repo.path === target.project)?.branch : binding?.repo.branch
      if (expectedBranch && status.branch !== expectedBranch && !(status.rebase && ['resolve', 'continue', 'abort'].includes(action.kind))) throw new Rejection('git-task-branch', 'worktree 的实际分支与任务绑定不符，请先在终端修复。')
      if (!status.operation) await clearDirectRebase(dir)
      const result = await this.perform(dir, key, status, action)
      const after = await projectHead(dir)
      const moved = ['switch', 'detach', 'merge', 'rebase', 'pull', 'continue', 'abort', 'resolve'].includes(action.kind) || (action.kind === 'update' && action.ref === `refs/heads/${status.branch}`) || (action.kind === 'create' && action.checkout) || (action.kind === 'rename' && action.ref === `refs/heads/${status.branch}`)
      if (moved) {
        // Every conversation in this checkout hears of it. Hundreds of conversations share a few
        // folders, so each folder is asked for its checkout, and its head, once, all at the same time.
        const conversations = this.conversations.listAll()
        const root = await gitOrNull(dir, ['rev-parse', '--show-toplevel'])
        const folders = [...new Set(conversations.flatMap((conversation) => conversation.projectPaths))]
        const roots = await Promise.all(folders.map((folder) => gitOrNull(folder, ['rev-parse', '--show-toplevel'])))
        const here = new Set(folders.filter((_, index) => roots[index] === root))
        const checkedOut = action.kind === 'switch' || action.kind === 'detach' || (action.kind === 'create' && action.checkout)
        const starts = new Map(checkedOut ? await Promise.all([...here].map(async (folder) => [folder, await folderHead(folder)] as const)) : [])
        for (const conversation of conversations) {
          for (const project of conversation.projectPaths) {
            if (here.has(project)) this.conversations.recordGitChange(conversation.id, project, after.branch ?? '分离 HEAD', starts.get(project) ?? undefined)
          }
        }
      }
      return result
    } finally { this.unlock([key]) }
  }

  private async perform(dir: string, key: string, status: GitStatus, action: GitAction): Promise<GitResult> {
    const branchAt = (ref: string) => {
      const branch = status.branches.find((branch) => branch.ref === ref)
      if (!branch) throw new Rejection('branch-not-found')
      return branch
    }
    const validName = validBranchName(dir)
    const remoteAt = remoteIn(status)
    const requireBranch = () => {
      if (!status.branch) throw new Rejection('git-no-branch', '请先检出一个本地分支。')
      return status.branch
    }
    const push = (change: { remote?: string; name?: string; from?: string; force?: boolean } = {}) => pushBranch(dir, status, change, { remoteAt, validName })
    switch (action.kind) {
      case 'create': {
        await validName(action.name)
        const sha = await commitRef(dir, action.ref)
        await writeGit(dir, action.ref.startsWith('refs/remotes/') ? (action.checkout ? ['switch', '--track', '-c', action.name, action.ref] : ['branch', '--track', action.name, action.ref]) : action.checkout ? ['switch', '-c', action.name, sha] : ['branch', action.name, sha])
        return { state: 'done', branch: action.name }
      }
      case 'tag': {
        if (action.name.startsWith('-') || !await writeGit(dir, ['check-ref-format', `refs/tags/${action.name}`]).then(() => true, () => false)) throw new Rejection('invalid-tag-name')
        await writeGit(dir, ['tag', action.name, await commitRef(dir, action.ref)])
        break
      }
      case 'detach':
        await writeGit(dir, ['switch', '--detach', await commitRef(dir, action.ref)])
        break
      case 'switch': {
        const branch = branchAt(action.ref)
        await validName(branch.name)
        if (branch.worktree && path.resolve(branch.worktree) !== path.resolve(status.directory)) throw new Rejection('branch-elsewhere')
        if (branch.remote) {
          const local = status.branches.find((entry) => entry.ref === `refs/heads/${branch.name}`)
          if (local && local.upstream !== branch.ref) throw new Rejection('git-tracking-conflict', '同名本地分支跟踪不同目标，请从远端分支新建其他名称的分支。')
          if (local?.worktree && path.resolve(local.worktree) !== path.resolve(status.directory)) throw new Rejection('branch-elsewhere')
          await writeGit(dir, local ? ['switch', branch.name] : ['switch', '--track', '-c', branch.name, `${branch.remote}/${branch.name}`])
        } else await writeGit(dir, ['switch', branch.name])
        return { state: 'done', branch: branch.name }
      }
      case 'rename':
      case 'delete': {
        const branch = branchAt(action.ref)
        await validName(branch.name)
        if (branch.protected) throw new Rejection('git-protected', '任务绑定的分支不能重命名或删除。')
        if (branch.worktree && (action.kind === 'delete' || path.resolve(branch.worktree) !== path.resolve(status.directory))) throw new Rejection('branch-elsewhere', '分支正在被 worktree 使用。')
        if (action.kind === 'rename') {
          if (branch.remote) throw new Rejection('git-operation-failed', '只支持重命名本地分支。')
          await validName(action.name)
          await writeGit(dir, ['branch', '-m', branch.name, action.name])
          this.favorites.rename(key, branch.ref, `refs/heads/${action.name}`)
          return { state: 'done', branch: action.name }
        }
        if (branch.remote) {
          await writeGit(dir, ['push', remoteAt(branch.remote), '--delete', branch.name])
          if (await gitOrNull(dir, ['rev-parse', '--verify', branch.ref])) await writeGit(dir, ['update-ref', '-d', branch.ref, branch.sha])
        } else await writeGit(dir, ['branch', '-d', branch.name])
        this.favorites.set(key, branch.ref, false)
        break
      }
      case 'fetch':
        await writeGit(dir, action.remote ? ['fetch', remoteAt(action.remote)] : ['fetch', '--all'])
        break
      case 'pull': {
        requireBranch()
        if (!status.upstream) throw new Rejection('git-no-upstream', '当前分支没有 upstream，请先推送并建立跟踪。')
        const tracked = status.branches.find((entry) => entry.ref === `refs/heads/${status.branch}`)?.upstream
        const remote = tracked ? /^refs\/remotes\/([^/]+)\/(.+)$/.exec(tracked) : null
        if (!remote?.[1] || !remote[2]) throw new Rejection('git-no-upstream')
        await writeGit(dir, ['pull', '--ff-only', remoteAt(remote[1]), remote[2]])
        break
      }
      case 'update': return updateBranch(dir, status, action.ref, action.method, remoteAt)
      case 'push': return push(action)
      case 'track': return trackBranch(dir, status, action.ref, action.upstream)
      case 'commit': {
        requireBranch()
        const commit = await commitAll(dir, action.message, action.amend)
        if (!action.push) return { state: 'done', ...commit }
        try { return { ...await push(), commit: commit.commit } }
        catch (error) { throw new Rejection('git-push-after-commit-failed', `已提交 ${commit.commit}，但推送失败，本地提交已保留。${error instanceof Error ? error.message : ''}`) }
      }
      case 'merge': {
        requireBranch()
        await commitRef(dir, action.ref)
        try { await writeGit(dir, ['merge', '--no-edit', action.ref]) }
        catch (error) {
          if (await gitOperation(dir) === 'merge' && (await conflictFiles(dir)).length) return { state: 'conflicts' }
          throw error
        }
        break
      }
      case 'rebase': {
        requireBranch()
        return rebaseBranch(dir, await commitRef(dir, action.ref))
      }
      case 'cherryPick':
      case 'revert': {
        requireBranch()
        return pickCommit(dir, action.kind === 'revert' ? 'revert' : 'cherry-pick', await commitRef(dir, action.sha))
      }
      case 'resolve': {
        if (!status.conflicts.includes(action.file)) throw new Rejection('file-not-changed', '文件不在当前冲突列表中。')
        await writeGit(dir, ['add', '--', action.file])
        break
      }
      case 'continue': return continueOperation(dir, status)
      case 'abort': return abortOperation(dir, status)
    }
    return { state: 'done' }
  }
}
