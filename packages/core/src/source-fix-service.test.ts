import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AutoInvestigationConfig, Conversation, NO_WRITEBACK_OPTIONS, SourceSnapshot, type PullRequestCheck, type PullRequestLink, type PullRequestReview, type SourceDelivery, type SourceReport, type SourceTaskProposal, type SourceTransitions, type SourceWrite, type Task, type WritebackOptions } from '@antumi/protocol'
import { InvestigationRun } from './source-investigation-store'
import { OBSERVE_LIMIT_MS, SourceFixService, type FixContext } from './source-fix-service'
import { SourceFixStore, type Reopen } from './source-fix-store'
import { Rejection } from './rejection'
import { TaskStore } from './task-store'
import { ConversationStore } from './conversation-store'
import { SourceRunEvents } from './source-run-events'
import { RECONCILE_INTERVAL_MS, SourceRunChecks, runFacts } from './source-run-reconcile'
import { SourceQuestionLoop } from './source-question-loop'
import { SourceQuestionStore } from './source-question-store'
import { REPLY_WINDOW_MS } from './source-question'
import type { StoredComment } from './source-update-store'

const source = { provider: 'demo', instance: 'default', key: 'D-1', name: 'Demo', url: 'https://demo.test/D-1' }
const snapshot = SourceSnapshot.parse({ markdown: 'A reproducible defect', fetchedAt: 1, images: [] })
const id = '10000000-0000-4000-8000-000000000001'
const run = (key = id) => InvestigationRun.parse({ id: key, provider: 'demo', instance: 'default', key: 'D-1', title: 'Fix redirect', url: source.url, status: 'completed', conversationId: key, reason: null, message: null, attempts: 1, retryAt: null, createdAt: 1, updatedAt: 2, startedAt: 1, canRetry: false, binding: 'account', scope: 'mine', submitted: true, config: AutoInvestigationConfig.parse({ enabled: true, agent: 'codex', projectPaths: ['/repo'], autoFix: { enabled: true } }) })
let dir: string
let db: DatabaseSync
let tasks: TaskStore
let store: SourceFixStore
let service: SourceFixService
let candidates: InvestigationRun[]
// null: the source cannot say for now, as after a failed refresh.
let allowed: boolean | null
let facts: SourceTransitions | null
let proposal: SourceTaskProposal
let report: SourceReport | null
let turn: 'running' | 'idle' | 'awaiting'
let receipt: 'submitted' | 'uncertain' | null
let revision: string
let checks: string[] | null
let delivered: number
let started: string[]
let sent: string[]
let sequence: string[]
let duringCheck: (() => void) | null
let duringPrepare: (() => void) | null
let capacity: boolean
let legacy: boolean
let events: SourceRunEvents
let clock: number
let unreadable: boolean
let stoppedTurns: string[]
// The task's agent: gone once session is null. onStop stands in for how a stop ends it.
let session: string | null
let onStop: (() => Promise<void>) | null
let resumed: string[]
let resumeFails: boolean
// The agent between its start and being ready, and what happens meanwhile.
let starting: boolean
let onResume: (() => Promise<void>) | null
// Whether the handover's writes are done with.
let writesSettled: boolean
let dryRun: boolean
let sharedCounts: boolean
// What core sent the agent after the handover, and how the next try goes.
let reopened: Reopen[]
let reopening: boolean | Error
// The task's pull requests as core last polled them, and whether the source says what the issue is.
let pullLinks: PullRequestLink[]
let tracked: boolean
// Tasks core accepted on its own, and whether the next try at it fails.
let accepted: string[]
let acceptFails: boolean
// What the next delivery fails with, once.
let delivering: Error | null
// What the next start fails with, until it is cleared.
let startFails: Error | null
// Antumi's latest write of the issue's status.
let statusWrite: { pending: boolean; key: string; result: string | null } | null

const testDependencies = (): ConstructorParameters<typeof SourceFixService>[1] => ({
  candidates: () => candidates,
  allowed: () => allowed,
  taskReport: () => report,
  task: (taskId) => tasks.get(taskId),
  conversation: (task) => task.conversationId ? Conversation.parse({ id: task.conversationId, title: task.title, titleLocked: true, agent: 'codex', workspacePath: '/wt', projectPaths: ['/wt'], managedWorkspace: false, sessionId: session, createdAt: 1, updatedAt: 1, chat: { turn }, ...(starting ? { starting: true } : {}) }) : null,
  capacity: () => capacity,
  validate: async () => {},
  prepare: async () => { duringPrepare?.(); return { source, snapshot, facts } },
  create: async (_run, context: FixContext, task, link) => tasks.create(task.title, { agent: task.agent, details: task.details, launch: { model: task.model ?? null, effort: task.effort ?? null, modelProvider: task.modelProvider ?? null }, dependsOn: task.dependsOn, source: context.source, sourceSnapshot: context.snapshot, repos: task.repos.map((repo) => ({ path: repo.path, worktreePath: null, branch: null, startRef: repo.startRef ?? null, start: null, reference: repo.reference ?? false })) }, legacy ? { id: link.id, write: link.write } : link),
  start: async (task) => {
    if (startFails) throw startFails
    started.push(task.id)
    if (task.sourceInvestigationConversationId) {
      if (!task.conversationId) tasks.adoptInvestigation(task.id, task.sourceInvestigationConversationId, null)
      receipt = 'submitted'
    } else db.prepare("INSERT INTO conversations (id,title,title_locked,agent,workspace_path,project_paths,managed_workspace,task_id,created_at,updated_at) VALUES (?, 'Fix redirect', 1, 'codex', '/wt', '[\"/wt\"]', 0, ?, 1, 1)").run(randomUUID(), task.id)
    tasks.update(task.id, { status: 'running' })
  },
  receipt: (task) => task.conversationId ? receipt : null,
  revision: async () => revision,
  check: async () => { sequence.push('check'); duringCheck?.(); return checks },
  repair: async (_task, _text, ref) => { sent.push(ref); turn = 'running'; if (report) report = { ...report, updatedAt: report.updatedAt + 1 } },
  deliver: async () => { sequence.push('pr'); if (delivering) { const error = delivering; delivering = null; throw error } delivered++; return { urls: ['https://github.com/demo/repo/pull/1'], local: [] } },
  finish: (task: Task) => { sequence.push('review'); tasks.update(task.id, { status: 'review' }) },
  transferred: () => {},
  changed: () => {},
  events,
  checks: new SourceRunChecks(async () => { if (unreadable) throw new Error('rate limited'); return facts }, () => clock),
  stopTurn: async (task) => { stoppedTurns.push(task.id); if (onStop) await onStop(); else turn = 'idle' },
  sent: (_task, ref) => sent.includes(ref),
  resume: async (task) => {
    if (resumeFails) throw new Error('the agent would not start')
    resumed.push(task.id)
    if (onResume) await onResume()
    session = 'session'; starting = false; turn = 'idle'
  },
  writebackSettled: () => writesSettled,
  statusWrite: () => statusWrite,
  now: () => clock,
  writebackOptions: () => ({ dryRun, sharedCounts }),
  reopen: async (task, step) => {
    reopened.push(step)
    if (reopening instanceof Error) throw reopening
    if (tasks.get(task.id)?.status === 'review') tasks.update(task.id, { status: 'running' })
    if (reopening) { sent.push(step.ref); turn = 'running' }
    return reopening
  },
  pulls: () => pullLinks,
  trackable: () => tracked,
  accept: (task) => {
    if (acceptFails) throw new Error('run-in-progress')
    accepted.push(task.id)
    tasks.update(task.id, { status: 'done' })
  }
})
const make = () => new SourceFixService(store, testDependencies())
// The investigation opening its task, then core taking it from there.
const open = async (fixes = service) => { const task = await fixes.create(run(), proposal); await fixes.tick(); return task }

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-source-fix-'))
  tasks = new TaskStore(path.join(dir, 'core.db'))
  store = new SourceFixStore(path.join(dir, 'core.db'))
  db = new DatabaseSync(path.join(dir, 'core.db'))
  const chats = new ConversationStore(path.join(dir, 'core.db'))
  chats.create('codex', '/repo', ['/repo'], id, {}, null, null, null, null, { source, title: 'Fix redirect', automaticId: id })
  chats.close()
  candidates = [run()]; allowed = true; legacy = false
  facts = { status: 'Open', statusCategory: 'todo', options: [], viewer: { id: 'me', name: 'Me' }, assignees: [{ id: 'me', name: 'Me' }], type: { id: 'bug', name: 'Bug' } }
  proposal = { title: 'Fix redirect', details: 'Preserve the return URL and add a regression test.', agent: 'codex', repos: [{ path: '/repo' }] }
  report = { text: 'Fixed the redirect.', updatedAt: 3, outcome: 'delivered' }
  events = new SourceRunEvents(path.join(dir, 'core.db'))
  clock = 0; unreadable = false; writesSettled = true; dryRun = false; sharedCounts = false; reopened = []; reopening = true; pullLinks = []; tracked = true; accepted = []; acceptFails = false; statusWrite = null; delivering = null; stoppedTurns = []; session = 'session'; onStop = null; resumed = []; resumeFails = false; starting = false; onResume = null
  capacity = true; turn = 'running'; receipt = null; revision = 'commit-1'; checks = []; delivered = 0; started = []; sent = []; sequence = []; duringCheck = null; duringPrepare = null; startFails = null
  service = make()
})
afterEach(async () => { await service.close(); events.close(); db.close(); tasks.close(); rmSync(dir, { recursive: true, force: true }) })

it('creates one source-linked task atomically, refuses a second, and resumes after a restart', async () => {
  const task = await open()
  expect(store.get(id)?.taskId).toBe(task.id)
  expect(tasks.get(task.id)).toMatchObject({ source, conversationId: id, sourceInvestigationConversationId: id })
  await expect(service.create(run(), proposal)).rejects.toMatchObject({ reason: 'source-already-imported' })
  await service.tick()
  expect(tasks.list()).toHaveLength(1)
  // A new service reads the same durable row; neither the task nor its first message repeats.
  service = make()
  await service.tick()
  expect(tasks.list()).toHaveLength(1)
  expect(started).toHaveLength(1)
})

it('keeps the task parameters the investigation chose', async () => {
  const dependency = tasks.create('Prepare the API')
  tasks.update(dependency.id, { status: 'done' })
  proposal = {
    title: 'Repair the API redirect', details: 'Keep the return URL. Verify the API regression test.',
    agent: 'claude', model: 'worker-model', effort: 'high', modelProvider: null,
    dependsOn: [dependency.id],
    repos: [{ path: '/api', startRef: 'refs/heads/develop' }, { path: '/web', reference: true }]
  }
  const linked = await open()
  expect(linked).toMatchObject({ title: proposal.title, details: proposal.details, agent: 'claude', dependsOn: [dependency.id], launch: { model: 'worker-model', effort: 'high', modelProvider: null } })
  expect(linked.repos.map(({ path, startRef, reference }) => ({ path, startRef, reference: !!reference }))).toEqual([
    { path: '/api', startRef: 'refs/heads/develop', reference: false }, { path: '/web', startRef: null, reference: true }
  ])
})

it('opens a task whoever the issue is assigned to, and for any type but a pull request', async () => {
  facts = { ...facts!, assignees: [{ id: 'qa', name: 'QA' }], type: { id: 'story', name: 'Story' } }
  await open()
  expect(tasks.list()).toHaveLength(1)
})

it.each([
  ['a pull request', () => { facts = { ...facts!, type: { id: 'pull-request', name: 'Pull Request' } } }, 'source-pull-request'],
  ['a finished issue', () => { facts = { ...facts!, statusCategory: 'done' } }, 'source-done'],
  ['a source not allowing tasks', () => { allowed = false }, 'invalid-configuration']
])('refuses %s with why, and creates nothing', async (_name, arrange, reason) => {
  arrange()
  await expect(service.create(run(), proposal)).rejects.toMatchObject({ reason })
  expect(tasks.list()).toEqual([])
})

it('goes ahead for a source that says nothing of the issue', async () => {
  facts = null
  await open()
  expect(tasks.list()).toHaveLength(1)
})

it('returns what the worker check refuses, so the investigation can correct it', async () => {
  const invalid = new SourceFixService(store, { ...testDependencies(), validate: async () => { throw new Error('worker-model is unavailable') } })
  await expect(invalid.create(run(), proposal)).rejects.toThrow('worker-model is unavailable')
  expect(tasks.list()).toEqual([])
  expect(started).toEqual([])
})

it('does not create a task when the source is in dry-run mode', async () => {
  const dry = new SourceFixService(store, { ...testDependencies(), prepare: async () => ({ source, snapshot, facts, dryRun: true }) })
  await expect(dry.create(run(), proposal)).rejects.toMatchObject({ reason: 'source-dry-run' })
  expect(tasks.list()).toEqual([])
})

it('creates the task at once and starts it when its agent has room', async () => {
  capacity = false
  const task = await open()
  expect(started).toEqual([])
  expect(store.get(id)).toMatchObject({ taskId: task.id, state: 'preparing' })
  capacity = true; await service.tick()
  expect(started).toEqual([task.id])
})

it('keeps waiting when the first start meets a route that is still shutting down', async () => {
  startFails = new Rejection('provider-route-busy')
  const task = await open()
  expect(started).toEqual([])
  expect(store.get(id)).toMatchObject({ state: 'preparing' })
  startFails = null
  await service.tick()
  expect(started).toEqual([task.id])
  expect(store.get(id)?.state).toBe('working')
})

it('reserves one task when two proposals arrive together', async () => {
  candidates = [{ ...run(), status: 'running' }]
  const [first, duplicate] = await Promise.allSettled([service.create(run(), proposal), service.create(run(), proposal)])
  expect(first.status).toBe('fulfilled')
  expect(duplicate).toMatchObject({ status: 'rejected', reason: { reason: 'source-already-imported' } })
  expect(tasks.list()).toHaveLength(1)
})

it('waits for the original turn and recovers an attached task before its first instruction', async () => {
  candidates = [{ ...run(), status: 'running' }]
  const task = await open()
  expect(store.get(id)).toMatchObject({ state: 'preparing', message: '等待分析结束' })
  expect(tasks.get(task.id)?.conversationId).toBeNull()
  expect(started).toEqual([])

  candidates = [run()]
  tasks.adoptInvestigation(task.id, id, null)
  tasks.update(task.id, { status: 'running' })
  await service.tick()
  expect(started).toEqual([task.id])
  expect(tasks.get(task.id)?.conversationId).toBe(id)
})

it('pauses an attached task when the first instruction has an uncertain receipt', async () => {
  candidates = [{ ...run(), status: 'running' }]
  const task = await open()
  candidates = [run()]
  tasks.adoptInvestigation(task.id, id, null)
  receipt = 'uncertain'
  await service.tick()
  expect(started).toEqual([])
  expect(store.get(id)?.state).toBe('waiting-user')
})

it('stops automation when the user takes over the reserved investigation', async () => {
  candidates = [{ ...run(), status: 'running' }]
  await open()
  service.takeover(id)
  candidates = [run()]
  await service.tick()
  expect(started).toEqual([])
  expect(store.get(id)?.state).toBe('handed-over')
})

it('waits through member turns, returns failed checks to the team and submits only after it finishes', async () => {
  let state: 'running' | 'paused' | 'review' = 'running'
  service = new SourceFixService(store, { ...testDependencies(), squadState: () => state })
  const task = await open()
  tasks.update(task.id, { squadId: randomUUID() })
  turn = 'idle'
  await service.tick()
  session = null
  await service.tick()
  expect(store.get(id)?.state).toBe('working')
  expect(sequence).toEqual([])

  state = 'paused'
  await service.tick()
  await service.tick()
  expect(store.get(id)?.state).toBe('waiting-user')
  state = 'running'
  await service.tick()
  expect(store.get(id)?.state).toBe('working')
  state = 'review'
  checks = ['lint failed']
  await service.tick()
  expect(resumed).toEqual([task.id])
  expect(sent).toEqual([`source-fix-check:${id}:1`])
  expect(sequence).toEqual(['check'])
  checks = []
  turn = 'idle'
  session = null
  await service.tick()
  expect(sequence).toEqual(['check', 'check', 'pr', 'review'])
  expect(started).toEqual([task.id])
})

it('checks before opening a PR and enters review only after delivery', async () => {
  await open(); turn = 'idle'; await service.tick()
  expect(sequence).toEqual(['check', 'pr', 'review'])
  expect(store.get(id)).toMatchObject({ state: 'ready', urls: ['https://github.com/demo/repo/pull/1'] })
  await service.tick(); expect(delivered).toBe(1)
})

it('waits a round rather than hands a task over while the source cannot be read, and goes on once it can', async () => {
  await open(); allowed = null; turn = 'idle'; await service.tick()
  expect(store.get(id)?.state).toBe('working'); expect(delivered).toBe(0)
  allowed = true; await service.tick()
  expect(store.get(id)?.state).toBe('ready')
})

it('holds the push, still opening the PR, where the source cannot be read just before it', async () => {
  await open()
  duringPrepare = () => { allowed = null }
  turn = 'idle'; await service.tick()
  expect(store.get(id)?.state).toBe('opening-pr'); expect(delivered).toBe(0)
  duringPrepare = null; allowed = true; await service.tick()
  expect(store.get(id)?.state).toBe('ready'); expect(delivered).toBe(1)
})

it('runs another pass for one asked for while a pass runs, however late', async () => {
  await open()
  const idle = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0)) }
  for (let hops = 0; hops < 10; hops++) {
    await service.close()
    store = new SourceFixStore(path.join(dir, 'core.db'))
    let reads = 0
    service = new SourceFixService(store, { ...testDependencies(), candidates: () => {
      if (!reads++) {
        let later = Promise.resolve()
        for (let i = 0; i < hops; i++) later = later.then(() => {})
        void later.then(() => service.tick())
      }
      return candidates
    } })
    void service.tick()
    await idle()
    expect(reads, `asked ${hops} hops after the pass read`).toBeGreaterThanOrEqual(2)
  }
})

it('does not deliver without project checks or when the agent needs input', async () => {
  await open(); checks = null; turn = 'idle'; await service.tick()
  expect(store.get(id)?.state).toBe('waiting-user'); expect(delivered).toBe(0)
})

it('goes on once the user answers the task agent, also after a restart', async () => {
  await open(); turn = 'awaiting'; await service.tick()
  expect(store.get(id)).toMatchObject({ state: 'waiting-user', awaitsAnswer: true })
  await service.tick(); expect(store.get(id)?.state).toBe('waiting-user')
  turn = 'running'; service = make()
  await service.tick(); expect(store.get(id)).toMatchObject({ state: 'working', awaitsAnswer: false, message: null })
  turn = 'idle'; await service.tick()
  expect(store.get(id)?.state).toBe('ready'); expect(delivered).toBe(1)
})

it('leaves a wait that is not on an answer for the user to clear', async () => {
  await open(); report = null; turn = 'idle'; await service.tick()
  expect(store.get(id)?.state).toBe('waiting-user')
  report = { text: 'Fixed the redirect.', updatedAt: 4, outcome: 'delivered' }; await service.tick()
  expect(store.get(id)?.state).toBe('waiting-user'); expect(delivered).toBe(0)
})

it('returns failed checks to the same task with stable references, then stops after three attempts', async () => {
  await open(); checks = ['test failed']
  for (let i = 0; i < 3; i++) { turn = 'idle'; await service.tick() }
  expect(tasks.list()).toHaveLength(1)
  expect(sent).toEqual([`source-fix-check:${id}:1`, `source-fix-check:${id}:2`])
  expect(store.get(id)).toMatchObject({ state: 'failed', attempts: 3 })
  expect(delivered).toBe(0)
})

it('will not deliver if code changes during checks', async () => {
  await open(); turn = 'idle'; duringCheck = () => { revision = 'commit-2' }; await service.tick()
  expect(delivered).toBe(0); expect(store.get(id)?.state).toBe('failed')
})

it('rechecks the issue before external delivery and keeps the local task', async () => {
  await open(); turn = 'idle'; facts = { ...facts!, statusCategory: 'done' }; await service.tick()
  expect(delivered).toBe(0); expect(tasks.list()).toHaveLength(1); expect(store.get(id)?.state).toBe('waiting-user')
})

it('still supports takeover for older tasks with separate conversations', async () => {
  legacy = true
  receipt = 'submitted'
  const task = await open()
  service.takeover(id)
  expect(store.get(id)?.state).toBe('working')
  service.takeover(tasks.get(task.id)!.conversationId!)
  expect(store.get(id)?.state).toBe('handed-over')
})

it('never re-creates a deleted task', async () => {
  const task = await open(); tasks.delete(task.id)
  await service.tick()
  expect(tasks.list()).toHaveLength(0); expect(store.get(id)?.state).toBe('failed')
})

it('does not treat a missing delivery report as permission to publish a PR', async () => {
  await open(); turn = 'idle'; report = null; await service.tick()
  expect(delivered).toBe(0)
  expect(store.get(id)?.state).toBe('waiting-user')
})

it('does not overwrite takeover during the task creation transaction', async () => {
  const record = store.save({ id, taskId: null, state: 'preparing', urls: [], message: null, attempts: 0, revision: null })
  const link = store.taskLink(record, source)
  store.save({ ...record, state: 'handed-over' })
  expect(() => tasks.create('Should roll back', { source, sourceSnapshot: snapshot }, link)).toThrow()
  expect(tasks.list()).toEqual([])
  expect(store.get(id)?.state).toBe('handed-over')
})

it('refuses a second task for an issue imported by hand, and lets the investigation try again', async () => {
  const manual = tasks.create('Manual task', { source, sourceSnapshot: snapshot })
  await expect(service.create(run(), proposal)).rejects.toMatchObject({ reason: 'source-already-imported' })
  expect(store.get(id)?.state).toBe('failed')
  tasks.delete(manual.id)
  await open()
  expect(tasks.list()).toHaveLength(1)
})

it('marks a record core stopped before its task as failed, for the investigation to open again', async () => {
  store.save({ id, taskId: null, state: 'preparing', urls: [], message: null, attempts: 0, revision: null })
  await service.tick()
  expect(store.get(id)?.state).toBe('failed')
  await open()
  expect(tasks.list()).toHaveLength(1)
})

it('stops before publishing if the user takes over during project checks', async () => {
  const task = await open(); turn = 'idle'; duringCheck = () => service.takeover(tasks.get(task.id)!.conversationId!)
  await service.tick()
  expect(delivered).toBe(0)
  expect(store.get(id)?.state).toBe('handed-over')
})

it('keeps the facts the task started from, and none where the source cannot say', async () => {
  await open()
  expect(store.get(id)?.startFacts).toMatchObject({ statusCategory: 'todo', ownership: 'sole', assigneeIds: ['me'] })
  expect(events.list(id)).toMatchObject([{ kind: 'start-facts', detail: { stage: 'execution', ownership: 'sole' } }])
})

it('keeps no start where the source cannot say', async () => {
  facts = null
  await open()
  expect(store.get(id)?.startFacts).toBeUndefined()
  expect(events.list(id)).toEqual([])
})

// Lets a read started by a pass settle.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
// The task at work on the user's issue, then the issue read five minutes on as it is now.
async function changed(now: Partial<SourceTransitions>) {
  const task = await open()
  await service.tick(); await settle()
  expect(store.get(id)?.state).toBe('working')
  facts = { ...facts!, ...now }
  clock += RECONCILE_INTERVAL_MS
  await service.tick(); await settle()
  return task
}

it('stops a task without taking it over once its issue is closed, and keeps it stopped', async () => {
  const task = await changed({ status: 'Closed', statusCategory: 'done' })
  expect(store.get(id)).toMatchObject({ state: 'waiting-user', message: '事项已被完成或关闭', awaitsAnswer: false, interrupted: true, stop: { cause: 'done', at: expect.any(Number) } })
  expect(stoppedTurns).toEqual([task.id])
  // Nothing of core's own wakes it meanwhile: a delegation's result, a usage limit's resume.
  expect(service.halted(task.id)).toBe(true)
  expect(events.list(id).map((event) => event.kind)).toEqual(['start-facts', 'reconcile-stopped'])
  // The turn it cut short ended with nothing delivered: that is not what it waits on.
  report = null
  await service.tick()
  expect(store.get(id)).toMatchObject({ state: 'waiting-user', message: '事项已被完成或关闭' })
  expect(tasks.get(task.id)?.status).toBe('running')
  service = make()
  await service.tick()
  expect(store.get(id)).toMatchObject({ state: 'waiting-user', stop: { cause: 'done' } })
  expect(sequence).toEqual([])
})

it('stops a task once its issue is reassigned, naming to whom', async () => {
  await changed({ assignees: [{ id: 'qa', name: 'QA' }] })
  expect(store.get(id)).toMatchObject({ state: 'waiting-user', message: '事项已改派给 QA', stop: { cause: 'reassigned', assignee: 'QA' } })
})

it('goes on for an issue that was never the user\'s, and when the issue cannot be read', async () => {
  facts = { ...facts!, assignees: [{ id: 'qa', name: 'QA' }] }
  await changed({ assignees: [{ id: 'dev', name: 'Dev' }] })
  expect(store.get(id)?.state).toBe('working')
  unreadable = true
  clock += RECONCILE_INTERVAL_MS
  await service.tick(); await settle()
  expect(store.get(id)?.state).toBe('working')
  expect(stoppedTurns).toEqual([])
})

it('keeps a stop that comes while the task is being checked', async () => {
  await open()
  turn = 'idle'
  duringCheck = () => store.save({ ...store.get(id)!, state: 'waiting-user', message: '事项已被完成或关闭', stop: { cause: 'done', at: 1 } })
  await service.tick()
  expect(store.get(id)).toMatchObject({ state: 'waiting-user', stop: { cause: 'done' } })
  expect(delivered).toBe(0)
})

it('goes on from the issue as it is now, telling the agent once', async () => {
  const task = await changed({ assignees: [{ id: 'qa', name: 'QA' }] })
  const at = store.get(id)!.stop!.at
  await service.proceed(id)
  expect(store.get(id)).toMatchObject({ state: 'working', message: null, startFacts: { ownership: 'other', assigneeIds: ['qa'] } })
  expect(store.get(id)?.stop).toBeUndefined()
  await service.tick()
  expect(sent).toEqual([`source-continue:${id}:${at}`])
  expect(events.list(id).at(-1)).toMatchObject({ kind: 'user-continued', detail: { stage: 'execution', ref: sent[0] } })
  await expect(service.proceed(id)).rejects.toMatchObject({ reason: 'invalid-params' })
  // The same change does not stop it again, and neither a retry nor a restart tells it twice.
  clock += RECONCILE_INTERVAL_MS
  await service.tick(); await settle()
  service = make()
  await service.tick(); await settle()
  expect(sent).toHaveLength(1)
  expect(store.get(id)?.state).toBe('working')
  // Its turn done, it is checked and delivered as before.
  turn = 'idle'; report = { ...report!, updatedAt: report!.updatedAt + 1 }
  await service.tick()
  expect(tasks.get(task.id)?.status).toBe('review')
  expect(delivered).toBe(1)
})

it('lets the user take over a stopped task', async () => {
  await changed({ statusCategory: 'done' })
  service.takeover(id)
  expect(store.get(id)?.state).toBe('handed-over')
  await expect(service.proceed(id)).rejects.toMatchObject({ reason: 'invalid-params' })
})

it('stops what the issue changed under in an agent its stop ends, starts it again and tells it to go on', async () => {
  // The agent obeys the cancel only by exiting, as one killed after its grace does.
  onStop = async () => { turn = 'idle'; session = null }
  const task = await changed({ assignees: [{ id: 'qa', name: 'QA' }] })
  expect(session).toBeNull()
  const at = store.get(id)!.stop!.at
  await service.proceed(id)
  expect(resumed).toEqual([task.id])
  expect(store.get(id)?.state).toBe('working')
  await service.tick()
  expect(sent).toEqual([`source-continue:${id}:${at}`])
})

it('does not stop again the agent it starts to go on', async () => {
  onStop = async () => { turn = 'idle'; session = null }
  await changed({ statusCategory: 'done' })
  // Starting announces the conversation, which runs a pass while the stop still stands.
  onResume = async () => { session = 'session'; starting = true; await service.tick() }
  await service.proceed(id)
  expect(stoppedTurns).toHaveLength(1)
  expect(store.get(id)?.state).toBe('working')
})

it('waits for a stop still under way before going on, rather than failing the task', async () => {
  let ended!: () => void
  onStop = () => new Promise<void>((resolve) => { ended = () => { turn = 'idle'; session = null; resolve() } })
  await changed({ statusCategory: 'done' })
  const going = service.proceed(id)
  await settle()
  expect(resumed).toEqual([])
  ended()
  await going
  expect(resumed).toHaveLength(1)
  await service.tick()
  expect(store.get(id)?.state).toBe('working')
  expect(sent).toHaveLength(1)
})

it('stays stopped, with a reason to try again, where the agent cannot be started again', async () => {
  onStop = async () => { turn = 'idle'; session = null }
  await changed({ statusCategory: 'done' })
  resumeFails = true
  await expect(service.proceed(id)).rejects.toMatchObject({ reason: 'agent-exited', message: expect.stringContaining('请稍后再点继续') })
  expect(store.get(id)).toMatchObject({ state: 'waiting-user', stop: { cause: 'done' } })
  resumeFails = false
  await service.proceed(id)
  expect(store.get(id)?.state).toBe('working')
})

it('stops at the push for a reassignment the check outran, and delivers once the user goes on', async () => {
  const task = await open()
  turn = 'idle'
  duringCheck = () => { facts = { ...facts!, assignees: [{ id: 'qa', name: 'QA' }] } }
  await service.tick()
  expect(store.get(id)).toMatchObject({ state: 'waiting-user', message: '事项已改派给 QA', interrupted: false, stop: { cause: 'reassigned', assignee: 'QA' } })
  expect(stoppedTurns).toEqual([])
  expect(delivered).toBe(0)
  duringCheck = null
  await service.proceed(id)
  await service.tick()
  // Its turn was not cut short: nothing to tell it, the delivery checked and made again.
  expect(sent).toEqual([])
  expect(sequence).toEqual(['check', 'check', 'pr', 'review'])
  expect(tasks.get(task.id)?.status).toBe('review')
})

it('delivers after the user went on from a closed issue', async () => {
  const task = await changed({ status: 'Closed', statusCategory: 'done' })
  await service.proceed(id)
  await service.tick()
  turn = 'idle'; report = { ...report!, updatedAt: report!.updatedAt + 1 }
  await service.tick()
  expect(store.get(id)?.state).toBe('ready')
  expect(tasks.get(task.id)?.status).toBe('review')
})

it('opens the task of an analysis the user went on with from a closed issue, from the facts they saw', async () => {
  facts = { ...facts!, statusCategory: 'done' }
  const confirmed = { statusCategory: 'done' as const, ownership: 'sole' as const, assigneeIds: ['me'], at: 1 }
  await service.create({ ...run(), startFacts: confirmed }, proposal)
  expect(store.get(id)?.startFacts).toMatchObject({ statusCategory: 'done' })
  await expect(make().create({ ...run('10000000-0000-4000-8000-000000000002') }, proposal)).rejects.toMatchObject({ reason: 'source-done' })
})

it('takes the analysis\'s start where the issue has left it since, so the task stops for that change too', async () => {
  facts = { ...facts!, assignees: [{ id: 'qa', name: 'QA' }] }
  const analysis = { statusCategory: 'todo' as const, ownership: 'sole' as const, assigneeIds: ['me'], at: 1 }
  await service.create({ ...run(), startFacts: analysis }, proposal)
  expect(store.get(id)?.startFacts).toEqual(analysis)
  // The analysis going on from the reassignment brings the task along.
  const now = runFacts(facts!, 2)
  service.analysisContinued(id, now)
  expect(store.get(id)?.startFacts).toEqual(now)
  expect(events.list(id).at(-1)).toMatchObject({ kind: 'start-facts', detail: { stage: 'execution', ownership: 'other' } })
})

it('takes the next read as the start when going on could not read the issue', async () => {
  await changed({ statusCategory: 'done' })
  unreadable = true
  await service.proceed(id)
  expect(store.get(id)).toMatchObject({ state: 'working', startPending: true })
  expect(store.get(id)?.startFacts).toBeUndefined()
  await service.tick()
  unreadable = false
  clock += RECONCILE_INTERVAL_MS
  await service.tick(); await settle()
  expect(store.get(id)).toMatchObject({ state: 'working', startFacts: { statusCategory: 'done' } })
  expect(store.get(id)?.startPending).toBeUndefined()
  facts = { ...facts!, assignees: [{ id: 'qa', name: 'QA' }] }
  clock += RECONCILE_INTERVAL_MS
  await service.tick(); await settle()
  expect(store.get(id)?.stop).toMatchObject({ cause: 'reassigned' })
})

it('stops again a stopped task whose turn runs all the same, and tells it to go on later', async () => {
  const task = await open()
  await service.tick()
  // As left by a core that went down between keeping the stop and ending the turn.
  store.save({ ...store.get(id)!, state: 'waiting-user', message: '事项已被完成或关闭', stop: { cause: 'done', at: 7 } })
  expect(service.halted(task.id)).toBe(true)
  await service.tick(); await settle()
  expect(stoppedTurns).toEqual([task.id])
  expect(store.get(id)).toMatchObject({ state: 'waiting-user', interrupted: true })
  await service.tick(); await settle()
  expect(stoppedTurns).toHaveLength(1)
  await service.proceed(id)
  await service.tick()
  expect(sent).toEqual([`source-continue:${id}:7`])
  expect(service.halted(task.id)).toBe(false)
})

it('stops all the same when its history cannot be written', async () => {
  const broken = new SourceRunEvents(path.join(dir, 'core.db'))
  broken.close()
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  service = new SourceFixService(store, { ...testDependencies(), events: broken })
  const task = await changed({ statusCategory: 'done' })
  expect(store.get(id)).toMatchObject({ state: 'waiting-user', stop: { cause: 'done' } })
  expect(stoppedTurns).toEqual([task.id])
  error.mockRestore()
})

it('names many assignees without failing the stop', async () => {
  await changed({ assignees: Array.from({ length: 50 }, (_, index) => ({ id: `u${index}`, name: 'N'.repeat(300) })) })
  expect(store.get(id)).toMatchObject({ state: 'waiting-user', stop: { cause: 'reassigned', assignee: expect.stringMatching(/等 50 人$/) } })
})

it('reads a start a later core wrote in a shape it does not know as no start', async () => {
  await open()
  const record = store.get(id)!
  db.prepare('UPDATE source_fixes SET data=? WHERE id=?').run(JSON.stringify({ ...record, startFacts: { ...record.startFacts, ownership: 'delegated' } }), id)
  expect(store.get(id)).toMatchObject({ state: record.state })
  expect(store.get(id)?.startFacts).toBeUndefined()
  const run = InvestigationRun.parse({ ...candidates[0], startFacts: { statusCategory: 'blocked', ownership: 'sole', assigneeIds: [], at: 1 } })
  expect(run.startFacts).toBeUndefined()
})

describe('asking on the issue', () => {
  let questionStore: SourceQuestionStore
  let askOptions: WritebackOptions
  let posted: string[]
  let writes: Map<string, SourceWrite>
  let issueComments: StoredComment[]
  let delivered: string[]
  // How a try at sending the reply comes back.
  let sending: SourceDelivery['state'] | Error
  let now: number
  const loop = () => new SourceQuestionLoop(questionStore, {
    options: () => askOptions,
    ask: async (target, request) => {
      await Promise.resolve()
      const existing = writes.get(request.writeId)
      if (existing) return existing
      posted.push(request.text)
      request.posting({ mentions: [{ id: 'pm', name: 'PM' }], reporter: { id: 'pm', name: 'PM' }, viewer: { id: 'me', name: 'Me' } })
      const write: SourceWrite = { id: request.writeId, target, provider: 'demo', instance: 'default', key: 'D-1', kind: 'comment', trigger: 'manual', detail: request.text, origin: 'report',
        state: 'sent', result: `c-q${posted.length}`, url: `https://demo.test/D-1#q${posted.length}`, reason: null, createdAt: now, updatedAt: now, purpose: 'question' }
      writes.set(write.id, write)
      // The question comes back with the next sync, dated by the tracker.
      issueComments.push({ id: `c-q${posted.length}`, author: 'Me', authorId: 'me', createdAt: now, updatedAt: null, url: `https://demo.test/D-1#q${posted.length}`, markdown: request.text, truncated: false, sequence: 0 })
      return write
    },
    write: (writeId) => writes.get(writeId), found: () => {}, repost: async () => null,
    comments: () => issueComments,
    own: () => new Set([...writes.values()].flatMap((write) => (write.result ? [write.result] : []))),
    send: async (_target, requestId, through) => {
      delivered.push(requestId)
      if (sending instanceof Error) throw sending
      if (sending === 'submitted') turn = 'running'
      return { state: sending, error: null, commentIds: issueComments.filter((comment) => comment.sequence <= through).map((comment) => comment.id) }
    },
    delivered: () => false,
    events,
    changed: () => {}
  }, () => now)
  const asking = () => new SourceFixService(store, { ...testDependencies(), questions: loop() })
  const reply = (commentId: string, patch: Partial<StoredComment> = {}): StoredComment =>
    ({ id: commentId, author: 'PM', authorId: 'pm', createdAt: now + 1000, updatedAt: null, url: `https://demo.test/D-1#${commentId}`, markdown: 'Chrome 120', truncated: false, sequence: issueComments.length + 1, ...patch })
  // Lets a post finish and the passes it asks for run.
  const settle = async () => { for (let i = 0; i < 3; i++) { await new Promise((resolve) => setTimeout(resolve, 0)); await service.tick() } }
  // The task's turn ends with a report asking something.
  async function asks(question = 'Which browser shows it?', updatedAt = 10) {
    report = { text: 'Need the browser.', updatedAt, outcome: 'needs_input', question }
    turn = 'idle'
    await settle()
  }
  beforeEach(async () => {
    questionStore = new SourceQuestionStore(path.join(dir, 'core.db'))
    askOptions = { ...NO_WRITEBACK_OPTIONS, askOnIssue: true }
    posted = []; writes = new Map(); issueComments = []; delivered = []; sending = 'submitted'; now = 1_000_000
    await service.close()
    store = new SourceFixStore(path.join(dir, 'core.db'))
    service = asking()
    await open()
  })
  afterEach(() => { questionStore.close() })

  it('asks in a round of rework as a round of its own, three times again', async () => {
    for (const at of [10, 20, 30]) {
      await asks(`Question ${at}?`, at)
      store.save({ ...store.get(id)!, state: 'working', awaitsReply: undefined, message: null })
    }
    expect(posted).toHaveLength(3)
    // Sent back: the next round, whose agent may ask once more.
    store.save({ ...store.get(id)!, cycle: 2 })
    await asks('Which Safari version?', 40)
    expect(posted).toHaveLength(4)
    expect(questionStore.forRun(id).find((question) => question.reportAt === 40)).toMatchObject({ cycle: 2, posted: true })
  })

  it('asks on the issue and keeps waiting, a restart included', async () => {
    await asks()
    expect(posted).toEqual(['Which browser shows it?'])
    expect(store.get(id)).toMatchObject({ state: 'waiting-user', awaitsReply: true, message: '已在事项上提问，等 PM 回复', question: { state: 'asked', url: 'https://demo.test/D-1#q1' } })
    expect(service.deferred(tasks.list()[0]!.id)).toBe(true)
    await settle()
    service = asking()
    await settle()
    expect(store.get(id)).toMatchObject({ state: 'waiting-user', awaitsReply: true })
    expect(posted).toHaveLength(1)
    expect(delivered).toEqual([])
  })

  it('goes on once the reporter replies, delivering once, and not for anyone else', async () => {
    await asks()
    issueComments.push(reply('c-1', { authorId: 'passer' }), reply('c-2', { bot: true }), reply('c-3', { authorId: undefined }))
    await settle()
    expect(delivered).toEqual([])
    expect(store.get(id)).toMatchObject({ state: 'waiting-user', question: { unattributed: true } })
    issueComments.push(reply('c-4', { sequence: 4 }))
    await settle()
    expect(delivered).toHaveLength(1)
    expect(store.get(id)).toMatchObject({ state: 'working', message: null, question: { state: 'answered', answeredBy: 'PM' } })
    service = asking()
    await settle()
    expect(delivered).toHaveLength(1)
    // The turn the reply started ends with the agent's delivery: it is checked and handed in as ever.
    report = { text: 'Fixed for Chrome.', updatedAt: 11, outcome: 'delivered' }
    turn = 'idle'
    await settle()
    expect(store.get(id)?.state).toBe('ready')
  })

  it('keeps waiting, its question open, while the source cannot be read for now', async () => {
    await asks()
    allowed = null
    issueComments.push(reply('c-1'))
    await settle()
    expect(store.get(id)).toMatchObject({ state: 'waiting-user', awaitsReply: true, question: { state: 'asked' } })
    expect(delivered).toEqual([])
    allowed = true
    await settle()
    expect(delivered).toHaveLength(1)
    expect(store.get(id)?.state).toBe('working')
  })

  it('stops waiting once the source turns automation off', async () => {
    await asks()
    allowed = false
    await settle()
    expect(store.get(id)).toMatchObject({ state: 'handed-over', question: { state: 'cancelled' } })
  })

  it('tries a reply it cannot hand over again after 1, 5 and 15 minutes, then gives the task to the user', async () => {
    await asks()
    sending = new Rejection('source-update-send-blocked', '请先通过原有入口继续任务')
    issueComments.push(reply('c-1'))
    await settle()
    expect(delivered).toHaveLength(1)
    expect(store.get(id)).toMatchObject({ state: 'waiting-user', awaitsReply: true, message: '事项上有回复，还没能送达 Agent，稍后再试：请先通过原有入口继续任务' })
    await settle()
    expect(delivered).toHaveLength(1)
    for (const wait of [60_000, 5 * 60_000, 15 * 60_000]) { now += wait; await settle() }
    expect(delivered).toHaveLength(4)
    expect(store.get(id)).toMatchObject({ state: 'waiting-user', message: '事项上有回复但没能送达 Agent，请在「来源更新」里发送（请先通过原有入口继续任务）', question: { state: 'undelivered' } })
    expect(store.get(id)?.awaitsReply).toBeUndefined()
    now += 60 * 60_000
    await settle()
    expect(delivered).toHaveLength(4)
  })

  it('hands nothing to the agent while the issue cannot be read before it wakes, and tries again later', async () => {
    await asks()
    unreadable = true
    issueComments.push(reply('c-1'))
    await settle()
    expect(delivered).toEqual([])
    expect(store.get(id)).toMatchObject({ state: 'waiting-user', awaitsReply: true, message: '事项上有回复，还没能送达 Agent，稍后再试：读不到事项，没能核对它有没有变化' })
    unreadable = false
    now += 60_000
    await settle()
    expect(delivered).toHaveLength(1)
    expect(store.get(id)?.state).toBe('working')
  })

  it('takes a reply held in the queue as not delivered', async () => {
    await asks()
    sending = 'held'
    issueComments.push(reply('c-1'))
    await settle()
    expect(store.get(id)).toMatchObject({ state: 'waiting-user', awaitsReply: true, question: { state: 'asked' } })
    sending = 'submitted'
    now += 60_000
    await settle()
    expect(store.get(id)).toMatchObject({ state: 'working', question: { state: 'answered' } })
  })

  it('drops its question where the agent rewrote its report while it waited', async () => {
    await asks()
    report = { text: 'Found it myself.', updatedAt: 20, outcome: 'needs_input', question: 'Something else?' }
    await settle()
    expect(store.get(id)).toMatchObject({ state: 'waiting-user', message: 'Agent 需要你补充信息：没有找到要问的问题', question: { state: 'cancelled' } })
    expect(events.list(id).at(-1)).toMatchObject({ kind: 'question-cancelled', detail: { stage: 'execution', reason: 'report-changed' } })
    expect(questionStore.open()).toEqual([])
  })

  it('waits on the user as before where the source does not ask', async () => {
    askOptions = NO_WRITEBACK_OPTIONS
    await asks()
    expect(posted).toEqual([])
    expect(store.get(id)).toMatchObject({ state: 'waiting-user', message: 'Agent 没有交付可验证的改动，请查看任务总结' })
    expect(store.get(id)?.awaitsReply).toBeUndefined()
  })

  it('hands a fourth question to the user', async () => {
    for (let round = 1; round <= 4; round++) {
      await asks(`Question ${round}?`, 10 + round)
      if (round === 4) break
      issueComments.push(reply(`c-${round}`, { createdAt: now + round * 10_000, sequence: round }))
      await settle()
      expect(store.get(id)?.state).toBe('working')
    }
    expect(posted).toEqual(['Question 1?', 'Question 2?', 'Question 3?'])
    expect(store.get(id)).toMatchObject({ state: 'waiting-user', message: 'Agent 需要你补充信息：这一轮已经在事项上问过 3 次，不再提问' })
    expect(store.get(id)?.awaitsReply).toBeUndefined()
  })

  it('gives up after three days with no reply that takes it on', async () => {
    await asks()
    now += REPLY_WINDOW_MS
    await settle()
    expect(store.get(id)).toMatchObject({ state: 'waiting-user', message: '事项上的提问 72 小时没有能接着做的回复，需要你处理', question: { state: 'expired' } })
  })

  it('drops the question once the user takes over', async () => {
    await asks()
    service.takeover(id)
    issueComments.push(reply('c-1'))
    await settle()
    expect(delivered).toEqual([])
    expect(store.get(id)?.state).toBe('handed-over')
    expect(events.list(id).at(-1)).toMatchObject({ kind: 'question-cancelled', detail: { stage: 'execution', reason: 'user-took-over' } })
  })

  it('stops rather than wakes where the issue was closed while it waited', async () => {
    await asks()
    facts = { ...facts!, status: 'Closed', statusCategory: 'done' }
    issueComments.push(reply('c-1'))
    await settle()
    expect(delivered).toEqual([])
    expect(store.get(id)).toMatchObject({ state: 'waiting-user', stop: { cause: 'done' }, interrupted: false, question: { state: 'held' } })
    expect(store.get(id)?.awaitsReply).toBeUndefined()
    expect(events.list(id).at(-2)).toMatchObject({ kind: 'question-held', detail: { commentId: 'c-1' } })
    // The user saw the change and goes on: the reply that came goes to the agent, once.
    await service.proceed(id)
    expect(store.get(id)).toMatchObject({ state: 'waiting-user', awaitsReply: true, message: '事项上的回复正在交给 Agent' })
    await settle()
    expect(delivered).toHaveLength(1)
    expect(sent).toEqual([])
    expect(store.get(id)).toMatchObject({ state: 'working', question: { state: 'answered', answeredBy: 'PM' } })
    await settle()
    expect(delivered).toHaveLength(1)
  })

  it('drops a reply held for going on once the user takes the stopped task over', async () => {
    await asks()
    facts = { ...facts!, status: 'Closed', statusCategory: 'done' }
    issueComments.push(reply('c-1'))
    await settle()
    service.takeover(id)
    expect(store.get(id)?.state).toBe('handed-over')
    expect(events.list(id).at(-1)).toMatchObject({ kind: 'question-cancelled', detail: { reason: 'user-took-over' } })
  })

  it('starts the agent again where it exited while waiting, then delivers', async () => {
    await asks()
    session = null
    issueComments.push(reply('c-1'))
    await settle()
    expect(resumed).toHaveLength(1)
    expect(delivered).toHaveLength(1)
    expect(store.get(id)?.state).toBe('working')
  })

  it('waits on the user with what blocked the agent', async () => {
    report = { text: 'Cannot reach staging.', updatedAt: 10, outcome: 'blocked', blocker: 'No access to staging' }
    turn = 'idle'
    await settle()
    expect(posted).toEqual([])
    expect(store.get(id)).toMatchObject({ state: 'waiting-user', message: 'Agent 遇到阻碍：No access to staging' })
  })
})

describe('after the handover', () => {
  // The task delivered and in review, its handover read where it should be.
  async function handed(handover?: () => void) {
    await open(); turn = 'idle'; await service.tick()
    expect(store.get(id)?.state).toBe('ready')
    handover?.()
    await service.tick()
  }

  it('reads the issue as handed over once its writes are done with, and keeps it over a restart', async () => {
    writesSettled = false
    await handed()
    expect(store.get(id)?.handoff).toBeUndefined()
    writesSettled = true
    facts = { ...facts!, status: 'Resolved', statusCategory: 'done', assignees: [{ id: 'qa', name: 'QA' }] }
    clock = 1000
    await service.tick()
    expect(store.get(id)).toMatchObject({ state: 'ready', cycle: 1, handoff: { status: 'Resolved', statusCategory: 'done', ownership: 'other', assigneeIds: ['qa'] } })
    expect(events.list(id).filter((event) => event.kind === 'handoff-facts')).toHaveLength(1)
    service = make()
    await service.tick()
    expect(store.get(id)).toMatchObject({ cycle: 1, handoff: { status: 'Resolved' } })
    expect(events.list(id).filter((event) => event.kind === 'handoff-facts')).toHaveLength(1)
  })

  const me = { id: 'me', name: 'Me' }
  const qa = { id: 'qa', name: 'QA' }
  const later = 15 * 60_000
  // Handed over as resolved and given to QA, as a test rule does.
  async function handedToQa() {
    await handed(() => { facts = { ...facts!, status: 'Resolved', statusCategory: 'done', assignees: [qa] } })
    expect(store.get(id)?.handoff).toMatchObject({ status: 'Resolved', ownership: 'other' })
  }
  // The issue as the next round reads it.
  async function issue(status: string, statusCategory: SourceTransitions['statusCategory'], assignees = [me]) {
    facts = { ...facts!, status, statusCategory, assignees }
    clock += later
    await service.tick()
  }
  const kinds = () => events.list(id).map((event) => event.kind)

  it('reworks a task sent back to the user, then delivers and hands it over again', async () => {
    await handedToQa()
    const task = tasks.list()[0]!
    await issue('Reopened', 'doing')
    expect(reopened).toEqual([expect.objectContaining({ kind: 'rework', ref: `source-rework:${id}:2`, from: 'Resolved', to: 'Reopened', tries: 0 })])
    expect(tasks.get(task.id)?.status).toBe('running')
    expect(store.get(id)).toMatchObject({ state: 'working', cycle: 2, returned: { from: 'Resolved', to: 'Reopened' }, notice: { kind: 'returned' }, startFacts: { ownership: 'sole' } })
    expect(store.get(id)?.reopen).toBeUndefined()
    expect(store.get(id)?.handoff).toBeUndefined()
    expect(kinds()).toEqual(expect.arrayContaining(['issue-returned', 'rework-started']))
    // The report from the last round is no delivery.
    turn = 'idle'; await service.tick()
    expect(store.get(id)).toMatchObject({ state: 'waiting-user', message: 'Agent 没有交付可验证的改动，请查看任务总结' })
    expect(delivered).toBe(1)
    // Going on from there is the user's; a new report in a fresh round delivers.
    store.save({ ...store.get(id)!, state: 'working', message: null })
    report = { text: 'Fixed the redirect again.', updatedAt: Date.now() + 1000, outcome: 'delivered' }
    await service.tick()
    expect(sequence).toEqual(['check', 'pr', 'review', 'check', 'pr', 'review'])
    expect(store.get(id)).toMatchObject({ state: 'ready', cycle: 2 })
    expect(reopened).toHaveLength(1)
    await issue('Resolved', 'done', [qa])
    expect(store.get(id)).toMatchObject({ state: 'ready', cycle: 2, handoff: { status: 'Resolved' } })
  })

  it('records the new handover right after a rework, without waiting out the read interval', async () => {
    await handedToQa()
    await issue('Reopened', 'doing')
    expect(store.get(id)?.handoff).toBeUndefined()
    report = { text: 'Fixed the redirect again.', updatedAt: Date.now() + 1000, outcome: 'delivered' }
    turn = 'idle'
    // Minutes later, well inside the interval the return itself was read in.
    clock += 2 * 60_000
    await service.tick()
    expect(store.get(id)).toMatchObject({ state: 'ready', cycle: 2 })
    facts = { ...facts!, status: 'Resolved', statusCategory: 'done', assignees: [qa] }
    await service.tick()
    expect(store.get(id)).toMatchObject({ cycle: 2, handoff: { status: 'Resolved', ownership: 'other' } })
  })

  it('only tells of a task sent back to someone else, once', async () => {
    await handedToQa()
    await issue('Reopened', 'doing', [qa])
    expect(reopened).toEqual([])
    expect(store.get(id)).toMatchObject({ state: 'ready', notice: { kind: 'returned-elsewhere' } })
    await issue('Reopened', 'doing', [qa])
    expect(kinds().filter((kind) => kind === 'returned-elsewhere')).toHaveLength(1)
    // Handed to the user after all: that is sent back.
    await issue('Reopened', 'doing')
    expect(reopened).toHaveLength(1)
  })

  it('hands the user a task sent back once its rounds are spent', async () => {
    await handedToQa()
    store.save({ ...store.get(id)!, cycle: 3 })
    await issue('Reopened', 'doing')
    expect(reopened).toEqual([])
    expect(store.get(id)).toMatchObject({ state: 'ready', settled: { cause: 'cycle-limit', attention: true }, notice: { kind: 'settled' } })
    expect(store.get(id)?.message).toContain('已到第 3 个周期')
    await issue('Reopened', 'doing')
    expect(kinds().filter((kind) => kind === 'observation-ended')).toHaveLength(1)
  })

  it.each([
    ['the issue cannot be read', () => { unreadable = true }],
    ['the source cannot be told of for now', () => { allowed = null }],
    ['the source is in a dry run', () => { dryRun = true }],
    ['the source no longer allows automatic tasks', () => { allowed = false }]
  ])('does nothing while %s, and acts once it can', async (_name, arrange) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await handedToQa()
    arrange()
    await issue('Reopened', 'doing')
    expect(reopened).toEqual([])
    expect(store.get(id)).toMatchObject({ state: 'ready', handoff: { status: 'Resolved' } })
    expect(store.get(id)?.settled).toBeUndefined()
    unreadable = false; allowed = true; dryRun = false
    await issue('Reopened', 'doing')
    expect(reopened).toHaveLength(1)
    error.mockRestore()
  })

  it('leaves a task the user took over alone', async () => {
    await handedToQa()
    service.takeover(id)
    await issue('Reopened', 'doing')
    expect(reopened).toEqual([])
    expect(store.get(id)?.state).toBe('handed-over')
  })

  it('keeps its round over a restart and sends the go-ahead under the same ref, until it goes', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await handedToQa()
    reopening = new Error('comments would not sync')
    await issue('Reopened', 'doing')
    expect(store.get(id)).toMatchObject({ state: 'working', cycle: 2, reopen: { tries: 1, retryAt: clock + 60_000 }, message: '返工还没能交给 Agent，稍后再试：comments would not sync' })
    const { requestId } = reopened[0]!.kind === 'rework' ? reopened[0]! : { requestId: '' }
    service = make()
    reopening = true
    await service.tick()
    expect(reopened).toHaveLength(1)
    clock += 60_000
    await service.tick()
    expect(reopened.map((step) => step.ref)).toEqual([`source-rework:${id}:2`, `source-rework:${id}:2`])
    expect(reopened[1]).toMatchObject({ requestId, tries: 1 })
    expect(store.get(id)).toMatchObject({ message: '事项被打回，正在返工' })
    expect(store.get(id)?.reopen).toBeUndefined()
    await service.tick()
    expect(reopened).toHaveLength(2)
    error.mockRestore()
  })

  it('waits out an agent at capacity without counting it, then backs off 1, 5 and 15 minutes before handing the user a rework it could not send', async () => {
    await handedToQa()
    reopening = new Rejection('agent-capacity')
    await issue('Reopened', 'doing')
    for (let pass = 0; pass < 5; pass++) await service.tick()
    expect(reopened).toHaveLength(6)
    expect(store.get(id)).toMatchObject({ state: 'working', reopen: { tries: 0 }, message: '等待执行 Agent 空出位置，再把返工交给它' })
    reopening = false
    const tries = async (count: number) => { await service.tick(); expect(reopened).toHaveLength(6 + count) }
    await tries(1)
    expect(store.get(id)?.reopen).toMatchObject({ tries: 1 })
    clock += 59_000; await tries(1)
    clock += 1_000; await tries(2)
    clock += 5 * 60_000; await tries(3)
    clock += 15 * 60_000; await tries(4)
    expect(store.get(id)).toMatchObject({ state: 'waiting-user', message: '没能把返工交给 Agent：消息还没有送出' })
  })

  it('waits out a provider route that is still coming down without counting it', async () => {
    await handedToQa()
    reopening = new Rejection('provider-route-busy')
    await issue('Reopened', 'doing')
    for (let pass = 0; pass < 5; pass++) await service.tick()
    expect(reopened).toHaveLength(6)
    expect(store.get(id)).toMatchObject({ state: 'working', reopen: { tries: 0 }, message: '等待执行 Agent 空出位置，再把返工交给它' })
    // Once the agent is free the rework goes out, on the try it had been waiting on.
    reopening = true
    await service.tick()
    expect(reopened).toHaveLength(7)
    expect(store.get(id)).toMatchObject({ state: 'working', message: '事项被打回，正在返工' })
    expect(store.get(id)?.reopen).toBeUndefined()
  })

  it('stops a rework whose issue is handed elsewhere as it runs, as any running task', async () => {
    await handedToQa()
    await issue('Reopened', 'doing')
    expect(store.get(id)?.state).toBe('working')
    facts = { ...facts!, assignees: [qa] }
    clock += 5 * 60_000
    await service.tick()
    expect(store.get(id)).toMatchObject({ state: 'waiting-user', stop: { cause: 'reassigned', assignee: 'QA' } })
  })

  const pullRequest = (checks: PullRequestCheck[] = [], reviews: PullRequestReview[] = [], state: 'open' | 'merged' = 'open', headSha = 'sha1'): PullRequestLink => ({
    taskId: tasks.list()[0]?.id ?? '', repoPath: '/repo', repo: { host: 'github', owner: 'demo', name: 'repo' }, number: 1, url: 'https://github.com/demo/repo/pull/1', headBranch: 'antumi/fix', base: 'main',
    status: { state, draft: false, title: 'Fix', headSha, base: 'main', mergeable: 'mergeable', checks, reviews, comments: [], mergedAt: null, updatedAt: 1 }, problem: null, fetchedAt: 1, refreshing: false
  })
  const changesRequested = (reviewId = 'r1', association = 'MEMBER'): PullRequestReview => ({ id: reviewId, author: 'ann', state: 'changes_requested', body: 'Add a test', submittedAt: 1, association })
  const failing: PullRequestCheck = { id: 'ci', name: 'ci', state: 'failure', url: null, completedAt: 1 }
  // The agent answers what it was handed, and core delivers again.
  async function redelivered() {
    turn = 'idle'
    report = { text: 'Addressed the feedback.', updatedAt: Date.now() + 1000, outcome: 'delivered' }
    await service.tick()
    expect(store.get(id)).toMatchObject({ state: 'ready', message: null })
  }

  it('hands requested changes back once, then delivers again in the same round', async () => {
    await handedToQa()
    const task = tasks.list()[0]!
    pullLinks = [pullRequest([], [changesRequested()])]
    await service.tick()
    expect(reopened).toEqual([expect.objectContaining({ kind: 'pull', ref: `source-pull-request:${id}:1`, repoPath: '/repo', number: 1, handoff: 'reviews', ids: ['r1'] })])
    expect(tasks.get(task.id)?.status).toBe('running')
    expect(store.get(id)).toMatchObject({ state: 'working', cycle: 1, message: 'PR #1 要求修改的评审已交回 Agent（这个 PR 第 1 次）', notice: { kind: 'handed-back' } })
    expect(service.taskRun(task.id)).toBe(id)
    await redelivered()
    expect(delivered).toBe(2)
    // The same review, still on the pull request, is not handed back again.
    clock += later
    await service.tick(); await service.tick()
    expect(reopened).toHaveLength(1)
    expect(kinds().filter((kind) => kind === 'pull-request-handed-back')).toHaveLength(1)
    expect(store.get(id)).toMatchObject({ state: 'ready', cycle: 1 })
  })

  it('hands a failed check back once per head, and the user the fourth time', async () => {
    await handedToQa()
    for (const [round, head] of ['sha1', 'sha2', 'sha3'].entries()) {
      pullLinks = [pullRequest([failing], [], 'open', head)]
      await service.tick()
      expect(reopened).toHaveLength(round + 1)
      expect(reopened[round]).toMatchObject({ kind: 'pull', handoff: 'checks', ids: ['ci'] })
      await redelivered()
      // The same head failing still is the failure handed back already.
      await service.tick()
      expect(reopened).toHaveLength(round + 1)
    }
    pullLinks = [pullRequest([failing], [], 'open', 'sha4')]
    await service.tick()
    expect(reopened).toHaveLength(3)
    expect(store.get(id)).toMatchObject({ state: 'ready', settled: { cause: 'pull-limit', attention: true } })
    expect(store.get(id)?.message).toContain('已自动交回 Agent 3 次')
  })

  it('follows the pull requests alone where the source says nothing of the issue', async () => {
    tracked = false
    await handed()
    expect(store.get(id)?.handoff).toBeUndefined()
    pullLinks = [pullRequest([], [changesRequested()])]
    await service.tick()
    expect(reopened).toHaveLength(1)
  })

  it('hands nothing back where the issue cannot be read this round', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await handedToQa()
    unreadable = true
    clock += later
    pullLinks = [pullRequest([failing])]
    await service.tick()
    expect(reopened).toEqual([])
    error.mockRestore()
  })

  it('accepts a task whose issue someone else closed, and follows it no further', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await handedToQa()
    const task = tasks.list()[0]!
    acceptFails = true
    await issue('Closed', 'done', [qa])
    expect(accepted).toEqual([])
    expect(store.get(id)?.settled).toBeUndefined()
    acceptFails = false
    await issue('Closed', 'done', [qa])
    expect(accepted).toEqual([task.id])
    expect(tasks.get(task.id)?.status).toBe('done')
    expect(store.get(id)).toMatchObject({ state: 'ready', settled: { cause: 'done', status: 'Closed', assignee: 'QA' }, notice: { kind: 'accepted' }, message: '事项已在平台上变为「Closed」（处理人 QA），任务已自动验收' })
    expect(kinds()).toEqual(expect.arrayContaining(['auto-accepted', 'observation-ended']))
    await issue('Reopened', 'doing')
    expect(reopened).toEqual([])
    error.mockRestore()
  })

  it('says once that a busy task could not be accepted, however often it tries', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await handedToQa()
    acceptFails = true
    await issue('Closed', 'done', [qa])
    await issue('Closed', 'done', [qa])
    await issue('Closed', 'done', [qa])
    expect(error.mock.calls.filter(([text]) => String(text).includes('accepting a task finished elsewhere failed'))).toHaveLength(1)
    acceptFails = false
    await issue('Closed', 'done', [qa])
    expect(accepted).toHaveLength(1)
    error.mockRestore()
  })

  it('finishes an acceptance core stopped in the middle of', async () => {
    await handedToQa()
    const task = tasks.list()[0]!
    // Core went down once the task moved, before the record said so.
    store.save({ ...store.get(id)!, accepting: { settled: { cause: 'done', at: 5, status: 'Closed', assignee: 'QA' }, message: '事项已在平台上变为「Closed」（处理人 QA），任务已自动验收' } })
    tasks.update(task.id, { status: 'done' })
    service = make()
    await service.tick()
    expect(store.get(id)).toMatchObject({ settled: { cause: 'done', status: 'Closed' }, notice: { kind: 'accepted' } })
    expect(store.get(id)?.accepting).toBeUndefined()
    expect(kinds()).toEqual(expect.arrayContaining(['auto-accepted', 'observation-ended']))
  })

  it('stops following a task 30 days after its handover, leaving it in review', async () => {
    await handedToQa()
    clock += OBSERVE_LIMIT_MS - 1
    await service.tick()
    expect(store.get(id)?.settled).toBeUndefined()
    clock += 1
    await issue('Reopened', 'doing')
    expect(reopened).toEqual([])
    expect(store.get(id)).toMatchObject({ state: 'ready', settled: { cause: 'expired' }, notice: { kind: 'settled' }, message: '交接后已跟进 30 天，不再跟进，任务留在待验收' })
    expect(tasks.list()[0]?.status).toBe('review')
  })

  it('accepts a task once every pull request of it is merged, where the issue says nothing', async () => {
    tracked = false
    await handed()
    pullLinks = [pullRequest([], [], 'merged')]
    await service.tick()
    expect(accepted).toHaveLength(1)
    expect(store.get(id)).toMatchObject({ settled: { cause: 'merged' }, message: '任务的 PR 已全部合并，任务已自动验收' })
  })

  it('only notes a merge while the issue is not finished, and reworks it sent back after', async () => {
    await handed(() => { facts = { ...facts!, status: 'In Test', statusCategory: 'doing', assignees: [qa] } })
    pullLinks = [pullRequest([], [], 'merged')]
    await service.tick()
    expect(accepted).toEqual([])
    expect(kinds().filter((kind) => kind === 'pull-request-merged')).toHaveLength(1)
    expect(store.get(id)).toMatchObject({ state: 'ready', handbacks: { merged: ['/repo#1'] } })
    expect(store.get(id)?.settled).toBeUndefined()
    await service.tick()
    expect(kinds().filter((kind) => kind === 'pull-request-merged')).toHaveLength(1)
    await issue('Reopened', 'todo')
    expect(reopened).toEqual([expect.objectContaining({ kind: 'rework' })])
  })

  it('takes nothing from pull requests before the issue is read again', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await handedToQa()
    // Not yet due: the issue is read anyway, and sent back it is rework rather than a check to hand back.
    facts = { ...facts!, status: 'Reopened', statusCategory: 'doing', assignees: [me] }
    pullLinks = [pullRequest([failing])]
    await service.tick()
    expect(reopened).toEqual([expect.objectContaining({ kind: 'rework', from: 'Resolved', to: 'Reopened' })])
    error.mockRestore()
  })

  it('does not accept on a merge it cannot check against the issue', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await handed(() => { facts = { ...facts!, status: 'In Test', statusCategory: 'doing', assignees: [qa] } })
    unreadable = true
    pullLinks = [pullRequest([], [], 'merged')]
    await service.tick()
    expect(accepted).toEqual([])
    expect(kinds()).not.toContain('pull-request-merged')
    error.mockRestore()
  })

  it('reworks rather than hands over again an issue sent back during a round of pull request feedback', async () => {
    await handedToQa()
    pullLinks = [pullRequest([], [changesRequested()])]
    await service.tick()
    expect(reopened).toHaveLength(1)
    // QA sends it back and to the user while the agent works on the review.
    facts = { ...facts!, status: 'Reopened', statusCategory: 'doing', assignees: [me] }
    turn = 'idle'
    report = { text: 'Addressed the review.', updatedAt: Date.now() + 1000, outcome: 'delivered' }
    await service.tick()
    expect(delivered).toBe(1)
    expect(reopened).toEqual([expect.objectContaining({ kind: 'pull' }), expect.objectContaining({ kind: 'rework', from: 'Resolved', to: 'Reopened' })])
    expect(store.get(id)).toMatchObject({ state: 'working', cycle: 2 })
  })

  it('pushes a reworked branch again next pass when its pull request cannot be read, and hands over one merged that takes no new one', async () => {
    await handedToQa()
    pullLinks = [pullRequest([], [changesRequested()])]
    await service.tick()
    delivering = new Rejection('pull-request-status-unknown', '读不到 PR #1 现在的状态，稍后再推送')
    turn = 'idle'
    report = { text: 'Addressed the review.', updatedAt: Date.now() + 1000, outcome: 'delivered' }
    await service.tick()
    expect(store.get(id)).toMatchObject({ state: 'opening-pr', message: '读不到 PR #1 现在的状态，稍后再推送' })
    await service.tick()
    expect(store.get(id)).toMatchObject({ state: 'ready', message: null })
    expect(delivered).toBe(2)
  })

  it('hands the user a rework whose merged pull request takes no new one', async () => {
    await handedToQa()
    pullLinks = [pullRequest([], [changesRequested()])]
    await service.tick()
    delivering = new Rejection('pull-request-merged', 'PR #1 已经合并，返工的提交没能另开 PR：Validation Failed')
    turn = 'idle'
    report = { text: 'Addressed the review.', updatedAt: Date.now() + 1000, outcome: 'delivered' }
    await service.tick()
    expect(store.get(id)).toMatchObject({ state: 'waiting-user', message: 'PR #1 已经合并，返工的提交没能另开 PR：Validation Failed' })
  })

  it('hands back as many failed checks as a step holds, counting the rest', async () => {
    await handedToQa()
    pullLinks = [pullRequest(Array.from({ length: 120 }, (_, index) => ({ ...failing, id: `ci-${index}`, name: `ci-${index}` })))]
    await service.tick()
    expect(reopened).toHaveLength(1)
    expect(reopened[0]).toMatchObject({ kind: 'pull', more: 20 })
    expect(reopened[0]?.kind === 'pull' ? reopened[0].ids : []).toHaveLength(100)
    expect(store.get(id)?.message).toContain('另有 20 项没有列出')
    expect(store.get(id)?.reopen).toBeUndefined()
  })

  it('hands the user feedback the agent found beside its branch, with its reason', async () => {
    await handedToQa()
    pullLinks = [pullRequest([failing])]
    await service.tick()
    turn = 'idle'
    report = { text: 'Nothing to change here.', updatedAt: Date.now() + 1000, outcome: 'blocked', blocker: 'ci 失败在依赖下载，与这个分支无关' }
    await service.tick()
    expect(store.get(id)).toMatchObject({ state: 'waiting-user', message: 'Agent 遇到阻碍：ci 失败在依赖下载，与这个分支无关' })
    expect(delivered).toBe(1)
  })

  it('tells of changes asked for by someone the repo does not trust, and hands them back to nobody', async () => {
    await handedToQa()
    pullLinks = [pullRequest([], [changesRequested('r9', 'NONE')])]
    await service.tick()
    expect(reopened).toEqual([])
    expect(store.get(id)).toMatchObject({ state: 'ready', notice: { kind: 'review-noted' } })
    expect(store.get(id)?.message).toContain('不是仓库的协作者')
    await service.tick()
    expect(kinds().filter((kind) => kind === 'pull-request-review-noted')).toHaveLength(1)
  })

  it('follows a task handed to someone else after the handover, and reworks it handed back', async () => {
    await handed()
    expect(store.get(id)?.handoff).toMatchObject({ ownership: 'sole' })
    await issue('Open', 'todo', [qa])
    expect(accepted).toEqual([])
    expect(store.get(id)?.settled).toBeUndefined()
    expect(store.get(id)).toMatchObject({ state: 'ready', handoff: { status: 'Open', ownership: 'other', assigneeIds: ['qa'] } })
    await issue('Open', 'todo')
    expect(reopened).toEqual([expect.objectContaining({ kind: 'rework', from: 'Open', to: 'Open' })])
  })

  it('does not rework an issue given to the user from no one', async () => {
    await handed(() => { facts = { ...facts!, status: 'In Test', statusCategory: 'doing', assignees: [] } })
    await issue('In Test', 'doing')
    expect(reopened).toEqual([])
    expect(store.get(id)?.settled).toBeUndefined()
  })

  // A rule given up on and tried again, or a move by hand in Antumi: both are a write of its status.
  it('reads the issue as handed over again once Antumi writes its status, and accepts it only once someone else finishes it', async () => {
    // The handover's rule gave up: the issue stays the user's, in progress.
    statusWrite = { pending: false, key: 'w1:1', result: null }
    await handed(() => { facts = { ...facts!, status: 'In Progress', statusCategory: 'doing', assignees: [me] } })
    expect(store.get(id)?.handoff).toMatchObject({ status: 'In Progress', write: 'w1:1' })
    // Antumi writes it on, and the tracker hands it to QA as it does.
    statusWrite = { pending: true, key: 'w2:2', result: null }
    await issue('Resolved', 'done', [qa])
    expect(accepted).toEqual([])
    statusWrite = { pending: false, key: 'w2:3', result: 'Resolved' }
    await service.tick()
    expect(accepted).toEqual([])
    expect(store.get(id)?.handoff).toMatchObject({ status: 'Resolved', ownership: 'other', write: 'w2:3' })
    await issue('Closed', 'done', [qa])
    expect(accepted).toHaveLength(1)
  })

  it('takes the issue finished by Antumi\'s own write as no one else\'s doing', async () => {
    statusWrite = { pending: false, key: 'w1:1', result: null }
    await handed(() => { facts = { ...facts!, status: 'In Progress', statusCategory: 'doing', assignees: [me] } })
    // Read before the write's key is seen: still not someone else finishing it.
    statusWrite = { pending: false, key: 'w1:1', result: 'Resolved' }
    await issue('Resolved', 'done', [qa])
    expect(accepted).toEqual([])
    expect(store.get(id)?.handoff).toMatchObject({ status: 'Resolved' })
  })

  it('takes the user finishing the issue on the tracker as a handover, and accepts once someone else closes it', async () => {
    await handed(() => { facts = { ...facts!, status: 'In Progress', statusCategory: 'doing', assignees: [me] } })
    await issue('Resolved', 'done', [me])
    expect(accepted).toEqual([])
    expect(store.get(id)?.handoff).toMatchObject({ status: 'Resolved', ownership: 'sole' })
    expect(kinds().filter((kind) => kind === 'handoff-facts')).toHaveLength(2)
    await issue('Closed', 'done', [qa])
    expect(accepted).toHaveLength(1)
  })

  it('takes no handover facts from an issue it cannot read, and reads again later', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    unreadable = true
    await handed()
    expect(store.get(id)?.handoff).toBeUndefined()
    unreadable = false
    await service.tick()
    expect(store.get(id)?.handoff).toBeUndefined()
    clock += 15 * 60_000
    await service.tick()
    expect(store.get(id)?.handoff).toMatchObject({ status: 'Open' })
    error.mockRestore()
  })
})
