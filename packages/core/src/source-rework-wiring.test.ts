import { mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AutoInvestigationConfig, Conversation, EMPTY_WRITEBACK, NO_WRITEBACK_OPTIONS, resolveLane, type PullRequestEligibility, type PullRequestLink, type PullRequestStatus, type SourceComment, type SourceCommentOptions, type SourceCommentPage, type SourceDelivery, type SourceReport, type SourceSnapshot, type SourceTransitions, type SourceUser, type Task, type TaskSource, type TaskStatus, type WritebackLane } from '@antumi/protocol'
import { AttachmentStore } from './attachment-store'
import { GitHubClient } from './github-client'
import { ProjectRegistry } from './project-registry'
import { PullRequestService } from './pull-request-service'
import { PullRequestStore } from './pull-request-store'
import { TaskService } from './task-service'
import { TaskStore } from './task-store'
import { SourceWriteback } from './source-writeback'
import { SourceWritebackStore } from './source-writeback-store'
import { SourceUpdates } from './source-updates'
import { SourceUpdateStore } from './source-update-store'
import { SourceRunEvents } from './source-run-events'
import { SourceRunChecks } from './source-run-reconcile'
import { SourceFixService, OBSERVE_INTERVAL_MS } from './source-fix-service'
import { SourceFixStore } from './source-fix-store'
import { deliverSourceFix } from './source-fix-delivery'
import { sourceFixReopener } from './source-fix-reopen'
import { InvestigationRun } from './source-investigation-store'
import { reworkIntro } from './source-rework'
import { Rejection } from './rejection'

// After the handover, with the real SourceWriteback (its intents, rules and writes), SourceUpdates
// (its comments and deliveries), PullRequestService (its hand-back), TaskService's acceptance and
// the reopener main.ts sends with, joined as main.ts joins them; only the tracker, GitHub, the chat
// and the git work are stand-ins.

const source: TaskSource = { provider: 'demo', instance: 'default', key: 'D-1', name: 'Demo', url: 'https://example.test/D-1' }
const runId = '40000000-0000-4000-8000-000000000001'
const chatId = '50000000-0000-4000-8000-000000000001'
const me: SourceUser = { id: 'me', name: 'Me' }
const qa: SourceUser = { id: 'qa', name: 'QA' }
const bug = { id: 'bug', name: 'Bug' }
// Handing in moves a bug to Resolved; accepting it would close it, were that ever noted.
const lanes: WritebackLane[] = [{ typeId: 'bug', name: 'Bug', mode: 'on', review: { status: 'Resolved', comment: false }, done: { status: 'Closed', comment: false } }]
const run = () => InvestigationRun.parse({ id: runId, provider: 'demo', instance: 'default', key: 'D-1', title: 'Fix redirect', url: source.url, status: 'completed', conversationId: runId, reason: null, message: null, attempts: 1, retryAt: null, createdAt: 1, updatedAt: 2, startedAt: 1, canRetry: false, binding: 'account', scope: 'mine', submitted: true, config: AutoInvestigationConfig.parse({ enabled: true, agent: 'codex', projectPaths: ['/repo'], autoFix: { enabled: true } }) })

describe('after the handover, wired as core runs it', () => {
  let dir: string
  let tasks: TaskStore
  let taskService: TaskService
  let projects: ProjectRegistry
  let writebackStore: SourceWritebackStore
  let updateStore: SourceUpdateStore
  let fixStore: SourceFixStore
  let prStore: PullRequestStore
  let events: SourceRunEvents
  let writeback: SourceWriteback
  let updates: SourceUpdates
  let prs: PullRequestService
  let fixes: SourceFixService
  let clock: number
  let task: Task
  // The tracker: what the issue is, its comments, the status moves Antumi made, and whether it
  // refuses a rule's next read.
  let issue: SourceTransitions
  let tracker: SourceComment[]
  let moves: string[]
  let refuse: boolean
  // Whether reading the issue's comments fails.
  let commentsDown: boolean
  // Whether the tracker hands a resolved bug to QA on its own.
  let toQa: boolean
  // The chat: what it was sent, its agent's turn and latest report.
  let chat: { ref: string; text: string }[]
  let turn: 'idle' | 'running'
  let report: SourceReport
  // What delivery pushed, by pull request.
  let pushed: number[]

  const writer = {
    comments: true, mentions: false,
    transitions: async () => {
      return { ...issue, options: [{ id: 'resolve', name: 'Resolved', category: 'done' as const }, { id: 'progress', name: 'In Progress', category: 'doing' as const }].filter((option) => option.name !== issue.status) }
    },
    transition: async (id: string) => {
      moves.push(id)
      issue = id === 'resolve' ? { ...issue, status: 'Resolved', statusCategory: 'done', ...(toQa ? { assignees: [qa] } : {}) } : { ...issue, status: 'In Progress', statusCategory: 'doing' }
      return { status: issue.status, statusCategory: issue.statusCategory }
    },
    comment: async () => ({ id: 'c-antumi', url: null })
  }
  const snapshot = (): SourceSnapshot => ({ markdown: 'A defect', images: [], fetchedAt: clock, commentState: { comments: [], checkpoint: { createdAt: 0, ids: [] } } })
  const settled = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0)) }
  // A status change as TaskService.save makes it: with its intent, in one transaction.
  const move = (status: TaskStatus) => {
    const before = tasks.get(task.id)!
    task = tasks.update(task.id, { status }, writeback.journal(before, status) ?? undefined)
    writeback.taskMoved()
  }
  // Delivered: the writes it asked for wait out the delivery a minute, then go.
  const delivered = async () => {
    await fixes.tick()
    clock += 60_000
    await writeback.drain(); await settled()
  }
  // A round: the task looked at, the writes it asked for delivered, and the issue's comments synced
  // on their own timer after, so nothing core does waits on that timer having run first.
  const round = async () => {
    clock += OBSERVE_INTERVAL_MS
    await fixes.tick()
    await writeback.drain()
    await settled()
    await updates.poll()
  }
  const kinds = () => events.list(runId).map((event) => event.kind)
  const qaComment = (text: string) => {
    clock += 1000
    tracker.push({ id: `c-${tracker.length}`, author: 'QA', authorId: 'qa', createdAt: clock, updatedAt: null, url: `https://example.test/D-1#c-${tracker.length}`, markdown: text, truncated: false })
  }
  // The agent hands in anew.
  const handIn = async (text: string) => {
    turn = 'idle'
    report = { text, updatedAt: clock + 1000, outcome: 'delivered' }
    await delivered()
  }
  const pull = (patch: Partial<PullRequestStatus>): PullRequestLink => ({
    taskId: task.id, repoPath: '/repo', repo: { host: 'github', owner: 'demo', name: 'repo' }, number: 1, url: 'https://github.com/demo/repo/pull/1', headBranch: 'antumi/fix', base: 'main',
    status: { state: 'open', draft: false, title: 'Fix', headSha: 'sha1', base: 'main', mergeable: 'mergeable', checks: [], reviews: [], comments: [], mergedAt: null, updatedAt: 1, ...patch },
    problem: null, fetchedAt: 1, refreshing: false
  })

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-rework-wiring-'))
    const db = path.join(dir, 'core.db')
    tasks = new TaskStore(db)
    projects = new ProjectRegistry(db)
    writebackStore = new SourceWritebackStore(db)
    updateStore = new SourceUpdateStore(db)
    fixStore = new SourceFixStore(db)
    prStore = new PullRequestStore(db)
    events = new SourceRunEvents(db)
    clock = 1_000_000
    issue = { status: 'In Progress', statusCategory: 'doing', options: [], viewer: me, assignees: [me], reporter: qa, type: bug }
    tracker = []; moves = []; chat = []; turn = 'idle'; refuse = false; commentsDown = false; toQa = true; pushed = []
    report = { text: 'Fixed the redirect.', updatedAt: 10, outcome: 'delivered' }
    task = tasks.create('Fix redirect', { agent: 'codex', source, sourceSnapshot: snapshot(), repos: [{ path: '/repo', worktreePath: '/wt', branch: 'antumi/fix', startRef: null, start: null }] })
    // Its chat, as starting it made one.
    const raw = new DatabaseSync(db)
    raw.prepare("INSERT INTO conversations (id,title,title_locked,agent,workspace_path,project_paths,managed_workspace,task_id,created_at,updated_at) VALUES (?, 'Fix redirect', 1, 'codex', '/wt', '[\"/wt\"]', 0, ?, 1, 1)").run(chatId, task.id)
    raw.close()
    task = tasks.update(task.id, { status: 'running' })
    fixStore.save({ id: runId, taskId: task.id, state: 'working', urls: [], message: null, attempts: 0, revision: null, transferred: true,
      startFacts: { statusCategory: 'doing', ownership: 'sole', assigneeIds: ['me'], at: 1 } })

    writeback = new SourceWriteback(writebackStore, {
      // The tracker refusing the rule's next read, which gives the rule up at once.
      writer: () => ({ ...writer, transitions: async () => {
        if (refuse) { refuse = false; throw new Rejection('source-forbidden', 'no access') }
        return writer.transitions()
      } }),
      writebackFor: (_id: string, _instance: string, facts: Pick<SourceTransitions, 'type' | 'scope'>) => ({ ...resolveLane(EMPTY_WRITEBACK, lanes, [], facts), options: NO_WRITEBACK_OPTIONS }),
      writebackWanted: () => true
    }, {
      owner: (target) => target.kind === 'task' ? { target, source, conversationId: chatId, status: tasks.get(task.id)?.status } : null,
      defer: (target, trigger) => target.kind === 'task' && trigger !== 'start' && fixes.deferred(target.id),
      lastReply: () => null, changed: () => {}
    }, () => clock)
    // As main.ts gives TaskService the journal, so its own moves note their writes.
    taskService = new TaskService(tasks, projects, dir, () => {}, new AttachmentStore(dir))
    taskService.setStatusJournal((before, status) => writeback.journal(before, status))

    updates = new SourceUpdates(updateStore, { updateConnection: () => ({
      binding: 'account', supported: true,
      fetch: async () => { if (commentsDown) throw new Error('tracker down'); return snapshot() },
      image: async () => null,
      comments: async ({ checkpoint }: SourceCommentOptions): Promise<SourceCommentPage> => {
        const comments = tracker.filter((comment) => comment.createdAt > checkpoint.createdAt || (comment.createdAt === checkpoint.createdAt && !checkpoint.ids.includes(comment.id)))
        const createdAt = Math.max(checkpoint.createdAt, ...tracker.map((comment) => comment.createdAt))
        return { comments, continuation: null, checkpoint: { createdAt, ids: tracker.filter((comment) => comment.createdAt === createdAt).map((comment) => comment.id) } }
      }
    }) }, {
      // As main.ts gives a task: in review it takes nothing until it goes on.
      owners: () => [{ target: { kind: 'task', id: task.id }, source, snapshot: null, active: true, conversationId: chatId,
        sendBlocker: tasks.get(task.id)?.status === 'review' ? '请先通过原有入口继续任务' : null }],
      snapshot: () => {},
      send: async (_owner, delivery: SourceDelivery) => { chat.push({ ref: delivery.ref, text: delivery.text }); turn = 'running'; return { state: 'submitted' } },
      receipt: () => null,
      changed: () => {}
    }, () => clock)
    updates.initial({ kind: 'task', id: task.id }, source, snapshot())
    updates.setOwnComments((from) => writeback.ownComments(from))

    // GitHub is never reached: hand-back reads what the store has, and no check here has an Actions log.
    prs = new PullRequestService({ get: (id) => tasks.get(id)! }, { status: async () => { throw new Error('unused') }, execute: async () => { throw new Error('unused') } }, prStore,
      new GitHubClient({ credentialsFor: () => [] }, { ghAccounts: async () => [], fetch: async () => { throw new Error('offline') } }), {
        now: () => clock,
        chat: {
          turnOver: () => turn === 'idle',
          resumeChat: async () => { if (tasks.get(task.id)?.status !== 'running') move('running') },
          send: async (_conversationId, text, ref) => { chat.push({ ref: ref ?? 'user', text }); turn = 'running' },
          putText: async () => '/tmp/feedback.md'
        }
      })

    fixes = new SourceFixService(fixStore, {
      candidates: () => [run()],
      allowed: () => true,
      task: (id) => tasks.get(id),
      conversation: (current) => Conversation.parse({ id: chatId, title: current.title, titleLocked: true, agent: 'codex', workspacePath: '/wt', projectPaths: ['/wt'], managedWorkspace: false, sessionId: 'session', createdAt: 1, updatedAt: 1, chat: { turn } }),
      capacity: () => true,
      validate: async () => {},
      prepare: async () => ({ source, snapshot: snapshot(), facts: await writer.transitions() }),
      create: async () => { throw new Error('unused') },
      start: async () => {},
      taskReport: () => report,
      receipt: () => 'submitted',
      revision: async () => `commit-${report.updatedAt}`,
      check: async () => [],
      repair: async () => {},
      // A pull request the task has takes its new commits; one opened the first time otherwise.
      deliver: async (current) => deliverSourceFix(current, {
        prs: {
          check: async (): Promise<PullRequestEligibility[]> => {
            const existing = prStore.get(current.id, '/repo')
            return [{ repoPath: '/repo', repo: { host: 'github', owner: 'demo', name: 'repo' }, headBranch: 'antumi/fix', base: 'main', baseFallback: null, needsPush: true, blocker: existing ? 'existing-pr' : null, existing }]
          },
          create: async () => { const link = pull({}); prStore.put(link); return link },
          push: async () => { const link = prStore.get(current.id, '/repo')!; pushed.push(link.number); return link }
        },
        body: report.text, verify: async () => {}, since: async () => '1'
      }),
      finish: () => move('review'),
      transferred: () => {},
      changed: () => { void writeback.drain() },
      events,
      checks: new SourceRunChecks(async () => writer.transitions(), () => clock),
      sent: (_task, ref) => chat.some((message) => message.ref === ref),
      writebackSettled: (current) => writeback.settled(current.id),
      statusWrite: (current) => writeback.lastStatusWrite(current.id),
      writebackOptions: () => ({ dryRun: false, sharedCounts: false }),
      trackable: () => true,
      pulls: (current) => prStore.list(current.id),
      accept: (current) => { taskService.acceptFinished(current.id) },
      now: () => clock,
      // As main.ts sends what is owed: the reopener it builds, the task going on as resumeChat does.
      reopen: sourceFixReopener({
        session: () => 'session',
        delivered: (_conversationId, ref) => chat.some((message) => message.ref === ref),
        resume: async () => { if (tasks.get(task.id)?.status === 'review') move('running') },
        say: async (_conversationId, text, ref) => { chat.push({ ref, text }); turn = 'running' },
        prs: () => prs,
        updates: () => updates
      })
    })
  })
  afterEach(async () => {
    await fixes.close(); await updates.close(); writeback.close()
    events.close(); updateStore.close(); writebackStore.close(); prStore.close(); projects.close(); tasks.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('hands over, reworks a bug sent back with what QA said, hands over again, and accepts it once QA closes it', async () => {
    // Delivered: in review, handed to QA by the test rule, and that read as the handover.
    await delivered()
    expect(tasks.get(task.id)?.status).toBe('review')
    expect(moves).toEqual(['resolve'])
    await round()
    expect(fixStore.get(runId)).toMatchObject({ state: 'ready', cycle: 1, handoff: { status: 'Resolved', ownership: 'other' } })

    // QA sends it back with a comment the comment timer has not synced yet: the rework reads it first.
    issue = { ...issue, status: 'Reopened', statusCategory: 'doing', assignees: [me] }
    qaComment('Still broken on Safari')
    await round()
    expect(tasks.get(task.id)?.status).toBe('running')
    expect(chat).toHaveLength(1)
    expect(chat[0]?.text.startsWith(reworkIntro('Resolved', 'Reopened'))).toBe(true)
    expect(chat[0]?.text).toContain('Still broken on Safari')
    expect(chat[0]?.text).toContain('<untrusted-source')
    // Going on from review is no start: nothing is noted for it.
    expect(writeback.settled(task.id)).toBe(true)
    expect(fixStore.get(runId)).toMatchObject({ state: 'working', cycle: 2 })
    await fixes.tick()
    expect(chat).toHaveLength(1)

    // Its agent hands in anew: checked, pushed to its pull request, in review and resolved for QA again.
    await handIn('Fixed Safari too.')
    expect(tasks.get(task.id)?.status).toBe('review')
    expect(pushed).toEqual([1])
    expect(moves).toEqual(['resolve', 'resolve'])
    await round()
    expect(fixStore.get(runId)).toMatchObject({ state: 'ready', cycle: 2, handoff: { status: 'Resolved' } })

    // QA closes it: accepted by core, and the rule for an accepted task never runs.
    issue = { ...issue, status: 'Closed', statusCategory: 'done', assignees: [qa] }
    await round()
    expect(tasks.get(task.id)?.status).toBe('done')
    expect(fixStore.get(runId)).toMatchObject({ settled: { cause: 'done', status: 'Closed' } })
    expect(writeback.settled(task.id)).toBe(true)
    expect(writebackStore.ruleWrites({ kind: 'task', id: task.id }).filter((write) => write.trigger === 'done')).toEqual([])
    expect(moves).toEqual(['resolve', 'resolve'])
    expect(kinds()).toEqual(['handoff-facts', 'issue-returned', 'rework-started', 'handoff-facts', 'auto-accepted', 'observation-ended'])
  })

  it('tries the rework again a while later when the issue\'s comments cannot be synced, never saying there are none', async () => {
    await delivered(); await round()
    issue = { ...issue, status: 'Reopened', statusCategory: 'doing', assignees: [me] }
    qaComment('Still broken on Safari')
    commentsDown = true
    clock += OBSERVE_INTERVAL_MS
    await fixes.tick()
    expect(chat).toEqual([])
    expect(fixStore.get(runId)).toMatchObject({ state: 'working', reopen: { tries: 1 }, message: expect.stringContaining('事项的评论没能同步') })
    commentsDown = false
    clock += 60_000
    await fixes.tick(); await settled()
    expect(chat).toHaveLength(1)
    expect(chat[0]?.text).toContain('Still broken on Safari')
  })

  it.each([
    ['its handover rule, given up on, tried again', async () => {
      const failed = writebackStore.writes({ kind: 'task', id: task.id }).find((write) => write.kind === 'status' && write.state === 'failed')!
      await writeback.retry(failed.id)
    }],
    ['a move by hand in Antumi', async () => { await writeback.transition({ kind: 'task', id: task.id }, 'resolve') }]
  ])('accepts nothing after %s, until someone else finishes the issue', async (_name, write) => {
    // The handover's rule is refused: the issue stays the user's, in progress, and that is the baseline.
    refuse = true
    await delivered()
    expect(moves).toEqual([])
    await round()
    expect(fixStore.get(runId)?.handoff).toMatchObject({ status: 'In Progress', ownership: 'sole' })
    // Antumi writes the status after all; the tracker hands it to QA as it does.
    await write()
    await settled()
    expect(moves).toEqual(['resolve'])
    await round(); await round()
    expect(tasks.get(task.id)?.status).toBe('review')
    expect(fixStore.get(runId)?.settled).toBeUndefined()
    expect(fixStore.get(runId)?.handoff).toMatchObject({ status: 'Resolved', ownership: 'other' })
    issue = { ...issue, status: 'Closed', statusCategory: 'done', assignees: [qa] }
    await round()
    expect(tasks.get(task.id)?.status).toBe('done')
    expect(fixStore.get(runId)).toMatchObject({ settled: { cause: 'done', status: 'Closed' } })
  })

  it('accepts nothing after the user resolves the issue on the tracker themselves, until someone else closes it', async () => {
    refuse = true
    await delivered(); await round()
    issue = { ...issue, status: 'Resolved', statusCategory: 'done', assignees: [me] }
    await round()
    expect(tasks.get(task.id)?.status).toBe('review')
    expect(fixStore.get(runId)?.handoff).toMatchObject({ status: 'Resolved', ownership: 'sole' })
    issue = { ...issue, status: 'Closed', statusCategory: 'done', assignees: [qa] }
    await round()
    expect(tasks.get(task.id)?.status).toBe('done')
  })

  it('hands a collaborator\'s requested changes back on its own with their inline comments, and delivers again to the same pull request', async () => {
    await delivered(); await round()
    prStore.put(pull({
      reviews: [{ id: 'review:1', author: 'ann', state: 'changes_requested', body: '', submittedAt: 5, association: 'COLLABORATOR' }, { id: 'review:2', author: 'eve', state: 'changes_requested', body: 'Rewrite it all', submittedAt: 6, association: 'NONE' }],
      comments: [{ id: 'diff:3', author: 'ann', path: 'src/redirect.ts', line: 4, body: 'Keep the query string', url: 'https://github.com/demo/repo/pull/1#c3', resolved: null, createdAt: 4, reviewId: 'review:1' }]
    }))
    await round()
    expect(tasks.get(task.id)?.status).toBe('running')
    expect(chat).toHaveLength(1)
    expect(chat[0]?.ref).toBe(`source-pull-request:${runId}:1`)
    expect(chat[0]?.text).toContain('这是 Antumi 自动交回的')
    expect(chat[0]?.text).toContain('Keep the query string')
    expect(chat[0]?.text).not.toContain('Rewrite it all')
    expect(chat[0]?.text.indexOf('Keep the query string')).toBeLessThan(chat[0]?.text.indexOf('</untrusted-source>') ?? 0)
    await handIn('Kept the query string.')
    expect(pushed).toEqual([1])
    expect(tasks.get(task.id)?.status).toBe('review')
    // The one from outside the repo is only told of, and nothing goes back twice.
    await round(); await round()
    expect(chat).toHaveLength(1)
    expect(fixStore.get(runId)).toMatchObject({ state: 'ready', handbacks: { noted: ['review:2'] }, notice: { kind: 'review-noted' } })
    expect(kinds().filter((kind) => kind.startsWith('pull-request'))).toEqual(['pull-request-handed-back', 'pull-request-review-noted'])
  })

  it('notes a merge while QA has not checked the issue, and reworks it sent back after', async () => {
    toQa = false
    await delivered()
    issue = { ...issue, status: 'In Test', statusCategory: 'doing', assignees: [qa] }
    await round()
    expect(fixStore.get(runId)?.handoff).toMatchObject({ status: 'In Test', ownership: 'other' })
    prStore.put(pull({ state: 'merged' }))
    await round()
    expect(tasks.get(task.id)?.status).toBe('review')
    expect(kinds()).toContain('pull-request-merged')
    issue = { ...issue, status: 'Reopened', statusCategory: 'todo', assignees: [me] }
    await round()
    expect(fixStore.get(runId)).toMatchObject({ state: 'working', cycle: 2 })
    expect(chat).toHaveLength(1)
  })
})
