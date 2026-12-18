import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentProfile, AutoInvestigationConfig, Conversation, NO_WRITEBACK_OPTIONS, Squad, type SourceDelivery, type SourceIssue, type SourceOutcome, type SourceReport, type SourceTaskProposal, type SourceTransitions, type SourceWrite, type WritebackOptions } from '@antumi/protocol'
import { TaskStore } from './task-store'
import { ConversationStore } from './conversation-store'
import { SourceInvestigationStore, type InvestigationRun } from './source-investigation-store'
import { SourceInvestigationService, investigationAnswering, investigationPermission, repairReply, type InvestigationSnapshot } from './source-investigation-service'
import { RECONCILE_INTERVAL_MS, SourceRunChecks } from './source-run-reconcile'
import { SourceRunEvents } from './source-run-events'
import { SourceQuestionLoop } from './source-question-loop'
import { SourceQuestionStore } from './source-question-store'
import { REPLY_WINDOW_MS } from './source-question'
import type { StoredComment } from './source-update-store'
import { proposalExecutor } from './source-hub'

const issue = (key: string): SourceIssue => ({ key, title: `Bug ${key}`, url: `https://example.test/${key}`, status: 'Open', statusCategory: 'todo', type: 'Bug', priority: null, updatedAt: null })
const enabled = AutoInvestigationConfig.parse({ enabled: true, agent: 'cursor', projectPaths: ['/project'], note: 'Check related tests', model: 'model', effort: 'high' })

describe('automatic source investigations', () => {
  let dir: string
  let tasks: TaskStore
  let store: SourceInvestigationStore
  let service: SourceInvestigationService
  let clock: number
  let snapshots: Map<string, InvestigationSnapshot>
  let conversations: Map<string, Conversation>
  let pendingDelivery: Set<string>
  let idle: Set<string>
  let receipts: Map<string, 'submitted' | 'uncertain'>
  let capacity: boolean
  let availability: string | null
  let validation: Promise<void> | null
  let launched: InvestigationRun[]
  let retried: InvestigationRun[]
  let recoveredImages: string[]
  let reports: Map<string, SourceOutcome>
  let issueFacts: SourceTransitions | null | Error
  let events: SourceRunEvents
  let stoppedTurns: string[]
  let sends: string[]
  // How a stop ends the agent, where it does more than end the turn.
  let onStop: ((id: string) => Promise<void>) | null
  let resumed: string[]
  let resumeFails: boolean
  // What happens while the agent starts again, before it is ready.
  let onResume: ((id: string) => Promise<void>) | null
  // Conversations whose task core stopped for its issue's change, and the tasks taken over.
  let haltedFixes: Set<string>
  let takenOverFixes: string[]
  let continuedWith: Array<[string, unknown]>
  let runEvents: () => SourceRunEvents
  let onSnapshot: (() => void) | null
  // The tracker as questions see it: the report saved, what the source allows, what was posted,
  // the comments synced and what was delivered.
  let saved: Map<string, SourceReport>
  let questionStore: SourceQuestionStore
  let askOptions: WritebackOptions
  let posted: string[]
  let postState: SourceWrite['state']
  let writes: Map<string, SourceWrite>
  let issueComments: StoredComment[]
  let delivered: string[]
  let sending: SourceDelivery['state'] | Error
  // The saved agents a hub may run as.
  let profiles: Map<string, AgentProfile>
  const createTask = vi.fn(async (proposal: SourceTaskProposal, _run: InvestigationRun) => tasks.create(proposal.title))
  const snapshot = () => snapshots.get('demo/default')!
  let team: Squad
  function makeService() {
    service = new SourceInvestigationService(store, {
      snapshot: (provider, instance) => { onSnapshot?.(); return snapshots.get(`${provider}/${instance}`) ?? null },
      validate: async () => { if (validation) await validation }, available: () => availability, capacity: () => capacity,
      hubProfile: (id) => profiles.get(id) ?? null,
      hubSquad: () => team,
      getConversation: (id) => conversations.get(id) ?? null,
      pendingDelivery: (id) => pendingDelivery.has(id),
      idle: (id) => idle.has(id), receipt: (id) => receipts.get(id) ?? null,
      launch: async (run) => {
        launched.push(run)
        conversations.set(run.id, Conversation.parse({ id: run.id, title: run.title, titleLocked: true, agent: run.config?.agent,
          workspacePath: '/project', projectPaths: ['/project'], managedWorkspace: false, sessionId: null,
          createdAt: clock, updatedAt: clock, autoInvestigationId: run.id,
          preparing: { step: 'issue', error: null }, ...(run.config?.profileId ? { profile: profiles.get(run.config.profileId) } : {}) }))
      },
      retry: async (run) => { retried.push(run); edit(run.id, { preparing: { step: 'issue', error: null } }) },
      resumeImages: async (run) => { recoveredImages.push(run.id) },
      investigationTask: (id) => tasks.taskForInvestigation(id),
      reportOutcome: (id) => reports.get(id),
      finishTask: (id, status) => tasks.update(tasks.taskForInvestigation(id)!.id, { status }),
      createTask,
      executor: (proposal, run) => proposalExecutor(proposal, run.config?.profileId, { saved: (id) => profiles.get(id) ?? null }),
      takeoverFix: (id) => { takenOverFixes.push(id) },
      fixHalted: (id) => haltedFixes.has(id),
      changed: () => {},
      checks: new SourceRunChecks(async () => { if (issueFacts instanceof Error) throw issueFacts; return issueFacts }, () => clock),
      events: runEvents(),
      stopTurn: async (id) => { stoppedTurns.push(id); if (onStop) await onStop(id); else { idle.add(id); edit(id, { chat: { turn: 'idle' } }) } },
      send: async (id, _text, ref) => { sends.push(ref); idle.delete(id); edit(id, { chat: { turn: 'running' } }) },
      sent: (_id, ref) => sends.includes(ref),
      resume: async (id) => {
        if (resumeFails) throw new Error('the agent would not start')
        resumed.push(id)
        if (onResume) await onResume(id)
        idle.add(id); edit(id, { sessionId: `session-${id}`, starting: undefined, chat: { turn: 'idle' } })
      },
      analysisContinued: (id, startFacts) => { continuedWith.push([id, startFacts]) },
      questions: new SourceQuestionLoop(questionStore, {
        options: () => askOptions,
        ask: async (target, request) => {
          await Promise.resolve()
          const existing = writes.get(request.writeId)
          if (existing) return existing
          posted.push(request.text)
          request.posting({ mentions: [{ id: 'pm', name: 'PM' }], reporter: { id: 'pm', name: 'PM' }, viewer: { id: 'me', name: 'Me' } })
          const write: SourceWrite = { id: request.writeId, target, provider: 'demo', instance: 'default', key: 'D-1', kind: 'comment', trigger: 'manual', detail: request.text, origin: 'report',
            state: postState, result: postState === 'sent' ? `c-q${posted.length}` : null, url: null, reason: postState === 'skipped' ? '演练模式，没有在事项上提问' : null, createdAt: clock, updatedAt: clock, purpose: 'question' }
          writes.set(write.id, write)
          // The question comes back with the next sync, dated by the tracker.
          if (write.result) issueComments.push({ id: write.result, author: 'Me', authorId: 'me', createdAt: clock, updatedAt: null, url: `https://example.test/D-1#${write.result}`, markdown: request.text, truncated: false, sequence: 0 })
          return write
        },
        write: (id) => writes.get(id), found: () => {}, repost: async () => null,
        comments: () => issueComments,
        own: () => new Set([...writes.values()].flatMap((write) => (write.result ? [write.result] : []))),
        send: async (target, requestId, through) => {
          delivered.push(requestId)
          if (sending instanceof Error) throw sending
          if (sending === 'submitted') { idle.delete(target.id); edit(target.id, { chat: { turn: 'running' } }) }
          return { state: sending, error: null, commentIds: issueComments.filter((comment) => comment.sequence <= through).map((comment) => comment.id) }
        },
        delivered: () => false,
        events: runEvents(),
        changed: () => service.changed()
      }, () => clock),
      report: (id) => saved.get(id) ?? null
    }, () => clock)
  }
  function edit(id: string, patch: Partial<Conversation>) {
    const current = conversations.get(id)
    if (!current) throw new Error('missing conversation')
    conversations.set(id, { ...current, ...patch })
  }
  async function discover(...keys: string[]) {
    snapshots.set('demo/default', { ...snapshot(), issues: keys.map(issue), refreshedAt: ++clock })
    service.accept(snapshot())
    await service.tick()
  }
  async function begin(id: string) {
    edit(id, { preparing: null, sessionId: `session-${id}`, chat: { turn: 'running' } })
    receipts.set(id, 'submitted')
    service.submitted(id)
    await service.tick()
  }
  function reserveTask(id: string) {
    const source = { provider: 'demo', instance: 'default', name: 'Demo', key: 'D-2', url: issue('D-2').url }
    const chats = new ConversationStore(path.join(dir, 'core.db'))
    chats.create('cursor', '/project', ['/project'], id, {}, null, null, null, null, { source, title: 'Bug D-2', automaticId: id })
    chats.close()
    edit(id, { source })
    return tasks.create('Bug D-2', { source }, { id: 'reserved-task', investigationId: id, investigationOnly: true, write() {} })
  }
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-auto-investigation-'))
    tasks = new TaskStore(path.join(dir, 'core.db'))
    store = new SourceInvestigationStore(path.join(dir, 'core.db'))
    clock = new Date(2026, 10, 11, 12).getTime()
    snapshots = new Map([['demo/default', { provider: 'demo', instance: 'default', binding: 'demo-account', scope: 'mine', issues: [issue('D-1')], handled: new Set(), healthy: true, refreshedAt: clock }]])
    profiles = new Map()
    pendingDelivery = new Set()
    conversations = new Map(); idle = new Set(); receipts = new Map(); capacity = true; availability = null; validation = null; launched = []; retried = []; recoveredImages = []
    reports = new Map()
    onSnapshot = null
    saved = new Map(); askOptions = { ...NO_WRITEBACK_OPTIONS, askOnIssue: true }; posted = []; postState = 'sent'; writes = new Map(); issueComments = []; delivered = []; sending = 'submitted'
    questionStore = new SourceQuestionStore(path.join(dir, 'core.db'))
    issueFacts = null; stoppedTurns = []; sends = []; onStop = null; resumed = []; resumeFails = false; onResume = null; haltedFixes = new Set(); takenOverFixes = []; continuedWith = []
    events = new SourceRunEvents(path.join(dir, 'core.db'))
    runEvents = () => events
    createTask.mockClear()
    makeService()
    service.reconciled()
  })
  afterEach(async () => { await service.stop(); questionStore.close(); events.close(); tasks.close(); rmSync(dir, { recursive: true, force: true }) })

  describe('GitHub team hub', () => {
    const leaderId = crypto.randomUUID()
    const config = { ...enabled, squadId: crypto.randomUUID(), permissionMode: 'bypass' as const }
    const proposal: SourceTaskProposal = { title: 'Repair', details: 'Test first', agent: 'cursor', model: 'override', profileId: crypto.randomUUID(), repos: [{ path: '/project' }] }
    beforeEach(() => {
      team = Squad.parse({ id: config.squadId, name: 'Delivery', leaderId, archivedAt: null, createdAt: 1, updatedAt: 1, members: [
        { id: leaderId, name: 'Lead', agent: 'claude', model: 'opus', effort: 'max', modelProvider: 'corp' },
        { id: crypto.randomUUID(), name: 'Build', agent: 'codex', capability: 'develop', role: 'implement' }
      ] })
      snapshots.set('github/default', { ...snapshot(), provider: 'github', binding: 'github-account' })
    })
    async function discoverIssue() {
      const next = { ...snapshots.get('github/default')!, issues: [issue('D-1'), issue('GH-2')] }
      snapshots.set('github/default', next)
      service.accept(next)
      await service.tick()
    }

    it('keeps a team on older saves and clears it on an explicit switch to the same engine', async () => {
      await service.save('github', 'default', config)
      const { squadId, ...older } = service.info('github', 'default').config
      expect(older).toEqual(AutoInvestigationConfig.parse({ ...enabled, agent: 'claude', model: undefined, effort: undefined }))
      await service.save('github', 'default', older)
      expect(service.info('github', 'default').config.squadId).toBe(squadId)
      await service.save('github', 'default', { ...older, squadId: null })
      expect(service.info('github', 'default').config.squadId).toBeUndefined()
    })

    it('rejects other sources, conflicting selections and teams unfit at save or claim', async () => {
      await expect(service.save('demo', 'default', config)).rejects.toMatchObject({ reason: 'invalid-params' })
      await expect(service.save('github', 'default', { ...config, profileId: crypto.randomUUID() })).rejects.toMatchObject({ reason: 'invalid-params' })
      await service.save('github', 'default', config)
      team = { ...team, members: team.members.map((member) => member.id === leaderId ? { ...member, agent: 'cursor' } : member) }
      await expect(service.save('github', 'default', config)).rejects.toMatchObject({ reason: 'agent-unattended-unsupported' })
      team = { ...team, archivedAt: clock }
      await expect(service.save('github', 'default', config)).rejects.toMatchObject({ reason: 'squad-archived' })
      await discoverIssue()
      expect(launched).toEqual([])
      expect(service.info('github', 'default').summary.reason).toBe('invalid-configuration')
      await service.save('github', 'default', { ...config, enabled: false })
    })

    it.each([false, true])('keeps one roster and one chat through a retry and the proposal (auto start: %s)', async (automatic) => {
      await service.save('github', 'default', { ...config, autoFix: { enabled: automatic } })
      await discoverIssue()
      const first = launched[0]!
      expect(first.config).toMatchObject({ agent: 'claude', model: 'opus', effort: 'max', modelProvider: 'corp', note: enabled.note })
      expect(first.squad).toEqual(team)
      service.failure(first.id, 'request-failed', 'offline')
      team = { ...team, name: 'Changed' }
      clock += 60_000
      await discoverIssue()
      expect(launched).toHaveLength(1)
      expect(retried).toHaveLength(1)
      expect(retried[0]).toMatchObject({ id: first.id, conversationId: first.id, squad: first.squad })
      expect(service.info('github', 'default').summary.today).toBe(1)
      edit(first.id, { source: { provider: 'github', instance: 'default', name: 'GitHub', key: first.key, url: first.url } })
      await begin(first.id)
      await service.proposeTask(first.id, proposal)
      const expected = { title: proposal.title, details: proposal.details, agent: 'claude', repos: proposal.repos }
      if (automatic) {
        expect(createTask).toHaveBeenCalledWith(expected, expect.objectContaining({ squad: first.squad }))
      } else {
        expect(createTask).not.toHaveBeenCalled()
        service.takeover(first.id)
        expect(service.taskDraft(first.id)).toEqual({ id: expect.any(String), task: expected, squadId: team.id })
      }
    })
  })

  it('keeps repair policy when an older client edits investigation settings and can disable the source', async () => {
    const autoFix = { enabled: true }
    await service.save('demo', 'default', { ...enabled, autoFix })
    await service.save('demo', 'default', { ...enabled, note: 'Changed by older client' })
    expect(service.info('demo', 'default').config.autoFix).toEqual(autoFix)
    await service.save('demo', 'default', { ...enabled, enabled: false })
    expect(service.info('demo', 'default').config.enabled).toBe(false)
  })

  it('runs again for a pass asked for as the last one ends, however late', async () => {
    await service.save('demo', 'default', enabled)
    const idle = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0)) }
    await idle()
    for (let hops = 0; hops < 10; hops++) {
      let reads = 0
      makeService()
      onSnapshot = () => {
        if (reads++) return
        let later = Promise.resolve()
        for (let i = 0; i < hops; i++) later = later.then(() => {})
        void later.then(() => service.tick())
      }
      service.reconciled()
      await idle()
      expect(reads, `asked ${hops} hops after the pass read`).toBeGreaterThanOrEqual(2)
    }
  })

  it('allows the coordinator to choose projects without a required project or type list', async () => {
    await service.save('demo', 'default', { ...enabled, projectPaths: [] })
    await discover('D-1', 'D-2')
    expect(launched[0]?.config).toMatchObject({ projectPaths: [] })
  })

  it('clears a legacy read-only eligibility block and uses the saved agent', async () => {
    await service.save('demo', 'default', enabled)
    const config = { ...enabled, agent: 'gemini' as const, permissionMode: 'ask' as const }
    store.saveSetting({ ...store.setting('demo', 'default')!, config, reason: 'agent-read-only-unsupported' })
    await discover('D-1', 'D-2')
    expect(launched).toHaveLength(1)
    expect(launched[0]).toMatchObject({ key: 'D-2', config })
    expect(service.info('demo', 'default').summary.reason).toBeNull()
  })

  it.each([
    ['开始修复。', 'as-proposed'],
    ['开始修复吧！', 'as-proposed'],
    ['就按这个方案修', 'as-proposed'],
    ['开始执行', 'as-proposed'],
    ['开始执行，这次不用建任务', null],
    ['就按这个方案执行', 'as-proposed'],
    ['Start work', 'as-proposed'],
    ['开始执行，只改 API，Web 作为参考', 'with-scope'],
    ['可以开始执行吗', null],
    ['先别开始执行', null],
    ['请帮我修复这个问题', 'as-proposed'],
    ['开始修复，只改 API，Web 作为参考', 'with-scope'],
    ['只改 API，Web 仅作参考', 'with-scope'],
    ['请修复 API，Web 只读', 'with-scope'],
    ['Start the repair, change the API only', 'with-scope'],
    ['可以开始修复吗', null],
    ['开始修复，如果不影响其他项目', null],
    ['开始修复，但是先别改代码', null],
    ['先别开始修复', null],
    ['只改 API 的话，会不会影响 Web', null],
    ['只改 API 的方案是什么', null],
    ['怎么修复这个问题？', null],
    ['修复这个问题之前，先解释一下', null]
  ])('recognizes only an explicit repair reply: %s', (text, intent) => {
    expect(repairReply(text)).toBe(intent)
  })

  it.each(['use-draft', 'first-draft', 'revise-scope', 'no-new-draft', 'failed-send', 'failed-turn', 'queued-correction'] as const)(
    'starts a repair from the original investigation chat only with a delivered reply and matching draft (%s)',
    async (variant) => {
      await service.save('demo', 'default', enabled)
      await discover('D-1', 'D-2')
      const id = launched[0]!.id
      const task = reserveTask(id)
      const start = vi.fn(async (_id: string, _draftId: string) => task)
      service.setRepairStarter(start)
      await begin(id)
      const proposal: SourceTaskProposal = { title: 'Fix API', details: 'Repair and test.', agent: 'claude', repos: [{ path: '/api' }] }
      if (variant !== 'first-draft') await service.proposeTask(id, proposal)
      idle.add(id)
      edit(id, { chat: { turn: 'idle' } })
      await service.tick()
      const previous = service.taskDraft(id)
      expect(service.beforeUserReply(id, '怎么修复这个问题？', 'question')).toBeUndefined()
      const scoped = variant === 'revise-scope' || variant === 'no-new-draft'
      const ref = 'repair-reply'
      const sent = service.beforeUserReply(id, scoped ? '只改 API，Web 作为参考' : '开始修复', ref)
      expect(sent).toBeTypeOf('function')
      service.takeover(id)
      sent?.(variant !== 'failed-send')
      const turn = { kind: 'turn', id: 'turn:another-message', stageId: 'stage', revision: 1, at: clock, state: 'completed', durationMs: 1, error: null } as const
      service.replyTurn(id, [turn])
      // A write receipt or an earlier turn ending can arrive before the driver turns busy.
      await service.tick()
      expect(start).not.toHaveBeenCalled()
      idle.delete(id)
      if (variant === 'first-draft') {
        expect(previous).toBeNull()
        await expect(service.proposeTask(id, proposal)).resolves.toEqual({ kind: 'draft', startsAfterReply: true })
      }
      if (variant === 'revise-scope') {
        await expect(service.proposeTask(id, { ...proposal, repos: [...proposal.repos, { path: '/web', reference: true }] }))
          .resolves.toEqual({ kind: 'draft', startsAfterReply: true })
        expect(service.taskDraft(id)?.id).not.toBe(previous?.id)
      }
      if (variant === 'queued-correction') service.beforeUserReply(id, '先别修', 'queued-correction', false)
      idle.add(id)
      service.replyTurn(id, [{ ...turn, id: `turn:${ref}`, state: variant === 'failed-turn' ? 'failed' : 'completed' }])
      await service.tick()
      await service.tick()
      if (variant === 'use-draft' || variant === 'first-draft' || variant === 'revise-scope') {
        expect(start).toHaveBeenCalledExactlyOnceWith(id, service.taskDraft(id)?.id)
      } else {
        expect(start).not.toHaveBeenCalled()
      }
    }
  )

  it('keeps analysis running through a delegated review and the turn processing its result', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    reserveTask(id)
    await begin(id)
    idle.add(id)
    edit(id, { chat: { turn: 'idle' }, delegation: { open: 1, awaiting: 0, writing: false } })
    await service.tick()
    expect(store.run(id)?.status).toBe('running')

    idle.delete(id)
    edit(id, { sessionId: null, chat: undefined })
    await service.tick()
    expect(store.run(id)?.status).toBe('running')
    pendingDelivery.add(id)
    edit(id, { delegation: undefined })
    await service.tick()
    expect(store.run(id)?.status).toBe('running')
    idle.add(id)
    edit(id, { sessionId: 'resumed', chat: { turn: 'idle' } })
    await service.tick()
    expect(store.run(id)?.status).toBe('running')

    pendingDelivery.delete(id)
    idle.delete(id)
    edit(id, { chat: { turn: 'running' }, delegation: undefined })
    await service.proposeTask(id, { title: 'Fix API', details: 'Repair and test.', agent: 'claude', repos: [{ path: '/api' }] })
    expect(service.taskDraft(id)).toBeNull()
    await service.tick()
    expect(store.run(id)?.status).toBe('running')
    idle.add(id)
    edit(id, { chat: { turn: 'idle' } })
    await service.tick()
    expect(store.run(id)?.status).toBe('completed')
    expect(service.taskDraft(id)?.task.title).toBe('Fix API')
  })

  it('waits for a blocked delegation without blocking the next investigation', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2', 'D-3')
    const id = launched[0]!.id
    await begin(id)
    idle.add(id)
    edit(id, { chat: { turn: 'idle' }, delegation: { open: 1, awaiting: 1, writing: false } })
    await service.tick()
    await service.tick()
    expect(store.run(id)?.status).toBe('waiting-user')
    expect(launched).toHaveLength(2)
    edit(id, { delegation: undefined })
    await service.tick()
    expect(store.run(id)?.status).toBe('completed')
  })

  it('yields the queue while a shared writer blocks a result and keeps the draft hidden until delivery finishes', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2', 'D-3')
    const id = launched[0]!.id
    reserveTask(id)
    await begin(id)
    await service.proposeTask(id, { title: 'Fix API', details: 'Repair and test.', agent: 'claude', repos: [{ path: '/api' }] })

    idle.add(id)
    pendingDelivery.add(id)
    edit(id, { chat: { turn: 'idle' }, delegationWaiting: {
      callIds: ['member'], reason: 'agent-call-writing', writers: [{ name: 'Developer', roots: ['/project'] }]
    } })
    await service.tick()
    expect(store.run(id)?.status).toBe('waiting-user')
    expect(launched).toHaveLength(2)
    expect(service.taskDraft(id)).toBeNull()

    edit(id, { delegationWaiting: null })
    await service.tick()
    expect(store.run(id)?.status).toBe('running')
    expect(service.taskDraft(id)).toBeNull()
    pendingDelivery.delete(id)
    idle.delete(id)
    edit(id, { chat: { turn: 'running' } })
    await service.tick()
    expect(service.taskDraft(id)).toBeNull()

    idle.add(id)
    edit(id, { chat: { turn: 'idle' } })
    await service.tick()
    expect(store.run(id)?.status).toBe('completed')
    expect(service.taskDraft(id)?.task.title).toBe('Fix API')
  })

  it.each([false, true])('lets the caller propose a task while handling a member question (auto-fix %s)', async (autoFix) => {
    await service.save('demo', 'default', { ...enabled, autoFix: { enabled: autoFix } })
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    reserveTask(id)
    await begin(id)
    idle.add(id)
    edit(id, { chat: { turn: 'idle' }, delegation: { open: 1, awaiting: 1, writing: false } })
    await service.tick()
    expect(store.run(id)?.status).toBe('waiting-user')

    idle.delete(id)
    edit(id, { chat: { turn: 'running' } })
    await expect(service.proposeTask(id, { title: 'Fix API', details: 'Repair and test.', agent: 'claude', repos: [{ path: '/api' }] }))
      .resolves.toMatchObject({ kind: autoFix ? 'task' : 'draft' })
    await service.tick()
    expect(store.run(id)?.status).toBe('running')
    expect(service.taskDraft(id)).toBeNull()
  })

  it('keeps tasks pending for incomplete conclusions and finishes when an answer arrives later', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    const task = reserveTask(id)
    await begin(id)
    reports.set(id, 'needs_input')
    idle.add(id)
    await service.tick()
    expect(service.pending(id)?.status).toBe('completed')
    expect(tasks.get(task.id)?.status).toBe('pending')
    service.reportSaved(id, 'answered')
    expect(tasks.get(task.id)?.status).toBe('done')
  })

  it.each(['cancelled', 'retryable', 'exited', 'uncertain'])('settles a precreated task according to the run result (%s)', async (variant) => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    const task = reserveTask(id)
    if (variant === 'cancelled' || variant === 'retryable') {
      service.failure(id, 'request-failed', 'network unavailable')
      if (variant === 'cancelled') service.cancel(id)
    } else {
      await begin(id)
      if (variant === 'exited') edit(id, { sessionId: null })
      else receipts.set(id, 'uncertain')
    }
    await service.tick()
    expect(tasks.get(task.id)?.status).toBe(variant === 'cancelled' || variant === 'exited' ? 'abandoned' : 'pending')
  })

  it('returns task creation errors to the active investigation so it can correct them', async () => {
    const autoFix = { enabled: true }
    await service.save('demo', 'default', { ...enabled, autoFix })
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    await begin(id)
    const proposal: SourceTaskProposal = { title: 'Fix API', details: 'Repair and test.', agent: 'claude', model: 'missing-model', repos: [{ path: '/api' }] }
    createTask.mockRejectedValueOnce(new Error('Model unavailable'))
    await expect(service.createTask(id, proposal)).rejects.toThrow('Model unavailable')
    const corrected = { ...proposal, model: 'available-model' }
    await expect(service.createTask(id, corrected)).resolves.toMatchObject({ title: 'Fix API' })
    expect(createTask).toHaveBeenLastCalledWith(corrected, expect.objectContaining({ id }))
    service.takeover(id)
    await expect(service.createTask(id, corrected)).rejects.toThrow()
    expect(createTask).toHaveBeenCalledTimes(2)
  })

  it.each(['issue type', 'legacy GitHub URL'])('rejects PR task proposals and hides earlier drafts based on the %s', async (metadata) => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    reserveTask(id)
    await begin(id)
    service.takeover(id)
    const proposal: SourceTaskProposal = { title: 'Fix API', details: 'Repair and test.', agent: 'claude', repos: [{ path: '/api' }] }
    await expect(service.proposeTask(id, proposal)).resolves.toEqual({ kind: 'draft' })
    expect(service.taskDraft(id)).not.toBeNull()

    const run = service.pending(id)!
    if (metadata === 'issue type') service.canonical(id, run.key, 'pull-request')
    else service.store.saveRun({ ...run, url: 'https://github.com/demo/repo/pull/187' })
    expect(service.taskDraft(id)).toBeNull()
    idle.add(id)
    expect(service.beforeUserReply(id, '开始修复', 'repair-reply')).toBeUndefined()
    await expect(service.proposeTask(id, proposal)).rejects.toMatchObject({ reason: 'source-pull-request' })
    await expect(service.createTask(id, proposal)).rejects.toMatchObject({ reason: 'source-pull-request' })
    expect(createTask).not.toHaveBeenCalled()
  })

  it('keeps the latest draft across restart and consumes it only when its task is created', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    await begin(id)
    const source = { provider: 'demo', instance: 'default', name: 'Demo', key: 'D-2', url: issue('D-2').url }
    edit(id, { source })
    const proposal: SourceTaskProposal = { title: 'Fix API', details: 'Repair and test.', agent: 'claude', repos: [{ path: '/api' }] }
    await expect(service.proposeTask(id, proposal)).resolves.toEqual({ kind: 'draft' })
    expect(service.taskDraft(id)).toBeNull()

    service.takeover(id)
    await expect(service.proposeTask(id, proposal)).resolves.toEqual({ kind: 'draft' })
    const previous = service.taskDraft(id)!
    await service.proposeTask(id, { ...proposal, details: 'Repair, test and document.' })
    const current = service.taskDraft(id)!
    expect(current.id).not.toBe(previous.id)
    expect(createTask).not.toHaveBeenCalled()
    expect(tasks.list()).toEqual([])

    await service.stop()
    store = new SourceInvestigationStore(path.join(dir, 'core.db'))
    makeService()
    expect(service.taskDraft(id)).toEqual(current)
    expect(() => tasks.create(previous.task.title, { source }, service.draftLink(id, previous.id))).toThrow('任务草稿已更新')
    expect(tasks.list()).toEqual([])
    const chats = new ConversationStore(path.join(dir, 'core.db'))
    chats.create('cursor', '/project', ['/project'], id, {}, null, null, null, null, { source, title: 'Bug D-2', automaticId: id })
    chats.close()
    const saved = tasks.create(current.task.title, { source, details: current.task.details }, service.draftLink(id, current.id))
    expect(saved).toMatchObject({ id: current.id, source, details: current.task.details, status: 'pending', sourceInvestigationConversationId: id, conversationId: null })
    expect(service.taskDraft(id)).toBeNull()
  })

  it('offers the repair draft when the investigation finishes and keeps it through completion', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    const source = { provider: 'demo', instance: 'default', name: 'Demo', key: 'D-2', url: issue('D-2').url }
    await begin(id)
    edit(id, { source })
    const proposal: SourceTaskProposal = { title: 'Fix API', details: 'Repair and test.', agent: 'claude', repos: [{ path: '/api' }] }
    await expect(service.proposeTask(id, proposal)).resolves.toEqual({ kind: 'draft' })
    expect(service.taskDraft(id)).toBeNull()

    idle.add(id)
    edit(id, { chat: { turn: 'idle' } })
    await service.tick()
    const draft = service.taskDraft(id)!
    expect(draft.task).toEqual({ ...proposal, repos: [{ path: path.normalize('/api') }] })
    expect(tasks.list()).toEqual([])
    expect(createTask).not.toHaveBeenCalled()

    const chats = new ConversationStore(path.join(dir, 'core.db'))
    chats.create('cursor', '/project', ['/project'], id, {}, null, null, null, null, { source, title: 'Bug D-2', automaticId: id })
    chats.close()
    const task = tasks.create(proposal.title, { source }, service.draftLink(id, draft.id))
    expect(task).toMatchObject({ id: draft.id, sourceInvestigationConversationId: id, conversationId: null })
    expect(service.taskDraft(id)).toBeNull()
  })

  it('opens no task where the source does not allow it', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    await begin(id)
    await expect(service.createTask(id, { title: 'Fix API', details: 'Repair and test.', agent: 'claude', repos: [{ path: '/api' }] })).rejects.toThrow('不允许新建任务')
    expect(createTask).not.toHaveBeenCalled()
  })

  it('lets a task go on while its source allows it, and cannot say while a refresh fails', async () => {
    await service.save('demo', 'default', { ...enabled, autoFix: { enabled: true } })
    await discover('D-1', 'D-2')
    const run = store.run(launched[0]!.id)!
    expect(service.fixAllowed(run)).toBe(true)
    snapshots.set('demo/default', { ...snapshot(), healthy: false })
    expect(service.fixAllowed(run)).toBeNull()
    snapshots.delete('demo/default')
    expect(service.fixAllowed(run)).toBeNull()
    const known = { provider: 'demo', instance: 'default', binding: run.binding, scope: run.scope, issues: [], handled: new Set<string>(), healthy: true, refreshedAt: clock }
    snapshots.set('demo/default', { ...known, binding: 'other-account', healthy: false })
    expect(service.fixAllowed(run)).toBe(false)
    snapshots.set('demo/default', known)
    await service.save('demo', 'default', { ...enabled, autoFix: { enabled: false } })
    expect(service.fixAllowed(run)).toBe(false)
  })

  it('baselines raw existing issues, discovers once, and never recreates a deleted conversation', async () => {
    await service.save('demo', 'default', enabled)
    expect(store.seen('demo-account', 'D-1')).toBe(true)
    expect(launched).toHaveLength(0)
    await discover('D-1', 'D-2')
    expect(launched).toHaveLength(1)
    const run = launched[0]!
    expect(run.config).toMatchObject({ agent: 'cursor', model: 'model', effort: 'high', note: enabled.note })
    await discover('D-1', 'D-2')
    expect(store.runs()).toHaveLength(1)
    conversations.delete(run.id)
    await service.tick()
    await discover('D-1', 'D-2')
    expect(launched).toHaveLength(1)
    expect(store.run(run.id)?.status).toBe('cancelled')
  })

  it('runs in the permission mode picked, on an agent with no read-only mode too', async () => {
    await service.save('demo', 'default', { ...enabled, agent: 'antigravity', permissionMode: 'bypass' })
    await discover('D-1', 'D-2')
    expect(launched[0]?.config).toMatchObject({ agent: 'antigravity', permissionMode: 'bypass' })
    expect(investigationPermission('claude', 'bypass')).toBe('bypass')
    expect(investigationPermission('claude', undefined)).toBe('plan')
  })

  it.each([
    ['answers everything for a run allowed everything', 'claude', 'bypass', 'bypass', { mode: 'bypass', permission: 'bypass' }],
    ['waits for the user in a mode picked that asks', 'claude', 'ask', 'ask', { permission: 'ask' }],
    ['waits for the user in the discussion mode when it was picked', 'claude', 'plan', 'plan', { permission: 'plan' }],
    ['only reads, answered for the user, in the discussion mode of none picked', 'claude', undefined, 'plan', { mode: 'acceptEdits', permission: 'plan', reads: 'only' }],
    ['only reads where the agent discusses in a mode that asks', 'kiro', undefined, 'ask', { mode: 'acceptEdits', permission: 'ask', reads: 'only' }],
    ['only reads in the read-only mode', 'codex', undefined, 'readOnly', { mode: 'acceptEdits', permission: 'readOnly', reads: 'only' }],
    ['waits for the user once moved to a mode that writes', 'claude', undefined, 'acceptEdits', { permission: 'acceptEdits' }]
  ] as const)('%s', (_, agent, picked, permission, expected) => {
    expect(investigationAnswering(agent, picked, permission)).toEqual(expected)
  })

  it('does not baseline a failed sync and ignores imported, dismissed and manually investigated discoveries', async () => {
    snapshots.set('demo/default', { ...snapshot(), healthy: false })
    await service.save('demo', 'default', enabled)
    service.accept(snapshot())
    expect(service.info('demo', 'default').summary.baselineReady).toBe(false)
    snapshots.set('demo/default', { ...snapshot(), healthy: true })
    await discover('D-1', 'D-2')
    expect(launched).toHaveLength(0)
    snapshots.set('demo/default', { ...snapshot(), handled: new Set(['D-3', 'D-4', 'D-5']) })
    await discover('D-1', 'D-2', 'D-3', 'D-4', 'D-5', 'D-6')
    expect(store.runs().filter((run) => run.status === 'skipped')).toHaveLength(3)
    expect(launched.map((run) => run.key)).toEqual(['D-6'])
  })

  it('holds one active slot, releases it for user input, and retains normal Agent capacity', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2', 'D-3', 'D-4')
    expect(launched).toHaveLength(1)
    const first = launched[0]!
    await begin(first.id)
    await service.tick()
    expect(launched).toHaveLength(1)
    edit(first.id, { chat: { turn: 'awaiting' } })
    capacity = false
    await service.tick()
    expect(store.run(first.id)?.status).toBe('waiting-user')
    expect(launched).toHaveLength(1)
    capacity = true
    await service.tick()
    expect(launched).toHaveLength(2)
    service.takeover(first.id)
    expect(store.run(first.id)?.status).toBe('handed-over')
    expect(service.owns(first.id)).toBe(false)
  })

  it('goes on after an approval, so the coordinator can still propose a task', async () => {
    const autoFix = { enabled: true }
    await service.save('demo', 'default', { ...enabled, autoFix })
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    await begin(id)
    const request = { requestId: 'r1', kind: 'approval' as const, tool: 'Bash', title: 'gh issue view 26', decisions: ['allow' as const, 'deny' as const], open: 1 }
    edit(id, { chat: { turn: 'awaiting', request } })
    await service.tick()
    expect(store.run(id)?.status).toBe('waiting-user')
    service.answered(id)
    expect(store.run(id)?.status).toBe('waiting-user')
    edit(id, { chat: { turn: 'running' } })
    service.answered(id)
    expect(store.run(id)).toMatchObject({ status: 'running', reason: null })
    const proposal: SourceTaskProposal = { title: 'Fix API', details: 'Repair and test.', agent: 'claude', repos: [{ path: '/api' }] }
    await expect(service.createTask(id, proposal)).resolves.toBeTruthy()
    idle.add(id); edit(id, { chat: { turn: 'idle' } })
    await service.tick()
    expect(store.run(id)?.status).toBe('completed')
  })

  it('takes the coordinator report before a pass has seen the answer, and finishes a denied request', async () => {
    const autoFix = { enabled: true }
    await service.save('demo', 'default', { ...enabled, autoFix })
    await discover('D-1', 'D-2', 'D-3')
    const [first] = launched
    await begin(first!.id)
    edit(first!.id, { chat: { turn: 'awaiting' } })
    await service.tick()
    edit(first!.id, { chat: { turn: 'running' } })
    await expect(service.createTask(first!.id, { title: 'Fix API', details: 'Repair and test.', agent: 'claude', repos: [{ path: '/api' }] })).resolves.toBeTruthy()
    expect(store.run(first!.id)?.status).toBe('running')
    // Denied: the agent ends its turn reporting it is blocked, which completes rather than hands over.
    edit(first!.id, { chat: { turn: 'awaiting' } })
    await service.tick()
    idle.add(first!.id); edit(first!.id, { chat: { turn: 'idle' } })
    await service.tick()
    expect(store.run(first!.id)?.status).toBe('completed')
  })

  it('resumes an answered run after a restart, but not one whose automation was turned off', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    await begin(id)
    edit(id, { chat: { turn: 'awaiting' } })
    await service.tick()
    edit(id, { chat: { turn: 'running' } })
    service.suspend(); makeService(); service.reconciled()
    await service.tick()
    expect(store.run(id)?.status).toBe('running')
    edit(id, { chat: { turn: 'awaiting' } })
    await service.tick()
    await service.save('demo', 'default', { ...enabled, enabled: false })
    edit(id, { chat: { turn: 'running' } })
    await service.tick()
    expect(store.run(id)?.status).toBe('waiting-user')
  })

  it('takes a mode picked for the source literally, and never leaves an analysis left to read waiting', async () => {
    await service.save('demo', 'default', { ...enabled, agent: 'claude', permissionMode: 'ask' })
    await discover('D-1', 'D-2')
    expect(service.unattended(launched[0]!.id)).toEqual({ permission: 'ask' })
    service.takeover(launched[0]!.id)
    await service.save('demo', 'default', { ...enabled, agent: 'claude' })
    await discover('D-1', 'D-2', 'D-3')
    await service.tick()
    const id = launched[1]!.id
    expect(service.unattended(id)).toEqual({ mode: 'acceptEdits', permission: 'plan', reads: 'only' })
    // The user moving the conversation to a mode that writes is no longer the analysis left to read.
    edit(id, { chatOptions: { permissionMode: 'acceptEdits', model: null, effort: null } })
    expect(service.unattended(id)).toEqual({ permission: 'acceptEdits' })
  })

  it('uses the configured approval mode and preserves legacy read-only sessions', async () => {
    const autoFix = { enabled: true }
    await service.save('demo', 'default', { ...enabled, autoFix })
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    // No mode picked: an analysis that only reads, answered for the user.
    const reads = { mode: 'acceptEdits', permission: 'readOnly', reads: 'only' }
    expect(service.unattended(id)).toEqual(reads)
    edit(id, { workspaceReadOnly: true })
    expect(service.unattended(id)).toMatchObject({ mode: 'acceptEdits', reads: 'only' })
    edit(id, { workspaceReadOnly: false })
    await begin(id)
    edit(id, { chat: { turn: 'awaiting' } })
    await service.tick()
    expect(store.run(id)?.status).toBe('waiting-user')
    expect(service.unattended(id)).toEqual(reads)
    service.takeover(id)
    expect(service.unattended(id)).toBeNull()
    await service.save('demo', 'default', { ...enabled, permissionMode: 'bypass', autoFix: { ...autoFix, enabled: false } })
    await discover('D-1', 'D-2', 'D-3')
    await service.tick()
    expect(service.unattended(launched[1]!.id)).toEqual({ mode: 'bypass', permission: 'bypass' })
  })

  describe('as a saved agent', () => {
    const saveAgent = (fields: Partial<AgentProfile> = {}) => {
      const profile = AgentProfile.parse({ id: crypto.randomUUID(), name: 'Triage', instructions: 'Triage issues', agent: 'claude', model: 'opus', capability: 'develop', archivedAt: null, createdAt: 1, updatedAt: 1, ...fields })
      profiles.set(profile.id, profile)
      return profile
    }

    it('runs the hub on the agent\'s own agent and model, keeping the note', async () => {
      const hub = saveAgent()
      await service.save('demo', 'default', { ...enabled, profileId: hub.id })
      const { config } = service.info('demo', 'default')
      expect(config).toMatchObject({ agent: 'claude', profileId: hub.id, note: enabled.note })
      expect(config.model).toBeUndefined()
      expect(config.effort).toBeUndefined()
      await discover('D-1', 'D-2')
      expect(launched[0]?.config).toMatchObject({ profileId: hub.id, agent: 'claude' })
    })

    it('keeps the agent for a client from before, unless it picks another agent, and lets null take it off', async () => {
      const hub = saveAgent()
      await service.save('demo', 'default', { ...enabled, profileId: hub.id })
      const { profileId: _, ...older } = service.info('demo', 'default').config
      await service.save('demo', 'default', { ...older, note: 'Changed by older client' })
      expect(service.info('demo', 'default').config).toMatchObject({ profileId: hub.id, note: 'Changed by older client' })
      await service.save('demo', 'default', { ...older, agent: 'codex' })
      expect(service.info('demo', 'default').config).toMatchObject({ agent: 'codex' })
      expect(service.info('demo', 'default').config.profileId).toBeUndefined()
      await service.save('demo', 'default', { ...enabled, profileId: hub.id })
      await service.save('demo', 'default', { ...enabled, profileId: null })
      expect(service.info('demo', 'default').config).toMatchObject({ agent: 'cursor' })
      expect(service.info('demo', 'default').config.profileId).toBeUndefined()
    })

    it('refuses to turn the hub on as an agent that is gone or cannot run unattended, saying why, but lets it be turned off', async () => {
      const archived = saveAgent({ archivedAt: 1 })
      await expect(service.save('demo', 'default', { ...enabled, profileId: archived.id })).rejects.toMatchObject({ reason: 'profile-archived', message: expect.stringContaining('已归档') })
      await expect(service.save('demo', 'default', { ...enabled, profileId: crypto.randomUUID() })).rejects.toMatchObject({ reason: 'profile-not-found' })
      const cursor = saveAgent({ agent: 'cursor' })
      await expect(service.save('demo', 'default', { ...enabled, profileId: cursor.id })).rejects.toMatchObject({ reason: 'agent-unattended-unsupported' })
      await service.save('demo', 'default', { ...enabled, enabled: false, profileId: archived.id })
      expect(service.info('demo', 'default').config).toMatchObject({ enabled: false, profileId: archived.id })
    })

    it('keeps no mode for an agent that only reads', async () => {
      const reader = saveAgent({ capability: 'readOnly' })
      await service.save('demo', 'default', { ...enabled, profileId: reader.id, permissionMode: 'bypass' })
      expect(service.info('demo', 'default').config.permissionMode).toBeUndefined()
    })

    it('fails a run whose agent went since, rather than trying it again as a bare agent', async () => {
      const hub = saveAgent()
      await service.save('demo', 'default', { ...enabled, profileId: hub.id })
      await discover('D-1', 'D-2')
      const id = launched[0]!.id
      service.failure(id, 'profile-archived', '中枢智能体已归档')
      expect(store.run(id)).toMatchObject({ status: 'failed', reason: 'profile-archived', retryAt: null })
    })

    it('gives the task to an agent the hub is offered, on its own agent, in a task or a draft, and refuses one it is not', async () => {
      const executor = saveAgent({ name: 'Fixer', agent: 'codex' })
      const stranger = saveAgent({ name: 'Stranger' })
      const hub = saveAgent({ callableProfiles: [executor.id] })
      await service.save('demo', 'default', { ...enabled, profileId: hub.id, autoFix: { enabled: true } })
      await discover('D-1', 'D-2')
      const id = launched[0]!.id
      await begin(id)
      const proposal: SourceTaskProposal = { title: 'Fix API', details: 'Repair and test.', agent: 'claude', model: 'sonnet', repos: [{ path: '/api' }] }
      await expect(service.createTask(id, { ...proposal, profileId: stranger.id })).rejects.toMatchObject({ reason: 'profile-not-offered' })
      expect(createTask).not.toHaveBeenCalled()
      await service.createTask(id, { ...proposal, profileId: executor.id })
      expect(createTask).toHaveBeenLastCalledWith({ title: 'Fix API', details: 'Repair and test.', agent: 'codex', profileId: executor.id, repos: [{ path: '/api' }] }, expect.objectContaining({ id }))
      // A draft, once the user took the analysis over, is given the same way.
      await service.save('demo', 'default', { ...enabled, profileId: hub.id })
      const source = { provider: 'demo', instance: 'default', name: 'Demo', key: 'D-2', url: issue('D-2').url }
      edit(id, { source })
      service.takeover(id)
      await expect(service.proposeTask(id, { ...proposal, profileId: stranger.id })).rejects.toMatchObject({ reason: 'profile-not-offered' })
      await service.proposeTask(id, { ...proposal, profileId: executor.id })
      expect(service.taskDraft(id)?.task).toMatchObject({ agent: 'codex', profileId: executor.id })
      expect(service.taskDraft(id)?.task.model).toBeUndefined()
    })

    it.each([
      ['answers for an agent allowed everything', { mode: 'bypass' }, undefined, { mode: 'bypass', permission: 'bypass' }],
      ['waits for the user where the agent is held to a mode that asks', { mode: 'ask' }, undefined, { permission: 'ask', waits: true }],
      ['goes by the mode picked for the source over the agent\'s', { mode: 'ask' }, 'bypass', { mode: 'bypass', permission: 'bypass' }],
      ['only reads, answered for the user as a bare hub is, for an agent held to no mode', undefined, undefined, { mode: 'acceptEdits', permission: 'plan', reads: 'only' }]
    ] as const)('%s', async (_, permissions, permissionMode, expected) => {
      const hub = saveAgent({ permissions })
      await service.save('demo', 'default', { ...enabled, profileId: hub.id, ...(permissionMode ? { permissionMode } : {}) })
      await discover('D-1', 'D-2')
      expect(service.unattended(launched[0]!.id)).toEqual(expected)
    })
  })

  it('goes on after a retried usage limit, and hands over once the user stops the agent', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    await begin(id)
    service.waiting(id, 'quota-exhausted')
    await service.tick()
    expect(store.run(id)?.status).toBe('waiting-user')
    service.answered(id)
    expect(store.run(id)?.status).toBe('running')
    service.takeover(id, 'user-stopped')
    expect(store.run(id)).toMatchObject({ status: 'handed-over', reason: 'user-stopped' })
    service.answered(id)
    expect(store.run(id)?.status).toBe('handed-over')
  })

  it('limits new conversations per local calendar day and waits for late images', async () => {
    await service.save('demo', 'default', { ...enabled, dailyLimit: 1 })
    await discover('D-1', 'D-2', 'D-3')
    const first = launched[0]!
    await begin(first.id)
    idle.add(first.id)
    service.images(first.id, true)
    await service.tick()
    expect(store.run(first.id)?.status).toBe('running')
    service.images(first.id, false)
    await service.tick()
    expect(store.run(first.id)?.status).toBe('completed')
    expect(launched).toHaveLength(1)
    expect(service.info('demo', 'default').summary).toMatchObject({ today: 1, queued: 1, reason: 'daily-limit' })
    clock = service.info('demo', 'default').summary.resetsAt
    await service.tick()
    expect(launched).toHaveLength(2)
  })

  it('persists the baseline and original instructions, recovering the same conversation after restart', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const run = launched[0]!
    await service.stop()
    store = new SourceInvestigationStore(path.join(dir, 'core.db'))
    edit(run.id, { preparing: { step: 'issue', error: 'interrupted', reason: 'investigation-interrupted' } })
    makeService(); service.reconciled(); await service.tick()
    expect(store.run(run.id)?.status).toBe('retry-wait')
    clock = store.run(run.id)?.retryAt ?? clock
    await service.tick()
    expect(retried).toHaveLength(1)
    expect(retried[0]?.id).toBe(run.id)
    expect(retried[0]?.config?.note).toBe(enabled.note)
    expect(launched).toHaveLength(1)
    expect(service.info('demo', 'default').summary.today).toBe(1)
  })

  it('backs off preparation failures and caps retries without creating another conversation', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    for (const delay of [60_000, 5 * 60_000, 15 * 60_000]) {
      const failedAt = clock
      service.failure(id, 'source-request-failed', 'network')
      expect(store.run(id)?.retryAt).toBe(failedAt + delay)
      clock = failedAt + delay
      await service.tick()
    }
    service.failure(id, 'source-request-failed', 'network')
    expect(store.run(id)).toMatchObject({ status: 'failed', canRetry: true, attempts: 4 })
    expect(launched).toHaveLength(1)
    expect(retried).toHaveLength(3)
    service.retry(id); await service.tick()
    expect(retried).toHaveLength(4)
    expect(service.info('demo', 'default').summary.today).toBe(1)
  })

  it('never resubmits an uncertain or already submitted opening instruction', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    edit(id, { preparing: null, sessionId: 'live', chat: { turn: 'idle' } })
    receipts.set(id, 'uncertain')
    await service.tick()
    expect(store.run(id)).toMatchObject({ status: 'failed', reason: 'delivery-uncertain', canRetry: false })
    expect(() => service.retry(id)).toThrow()
    await discover('D-1', 'D-2')
    expect(launched).toHaveLength(1)
  })

  it('rebaselines changed queries and re-enabled settings while retaining historical deduplication', async () => {
    await service.save('demo', 'default', enabled)
    capacity = false
    await discover('D-1', 'D-2')
    expect(store.runs()[0]?.status).toBe('queued')
    service.reset('demo', 'default')
    snapshots.set('demo/default', { ...snapshot(), scope: 'new-query' })
    await discover('D-1', 'D-2', 'D-3')
    expect(store.runs()).toHaveLength(1)
    expect(store.runs()[0]?.status).toBe('cancelled')
    await service.save('demo', 'default', { ...enabled, enabled: false })
    await discover('D-1', 'D-2', 'D-3', 'D-4')
    await service.save('demo', 'default', enabled)
    capacity = true
    await discover('D-1', 'D-2', 'D-3', 'D-4', 'D-5')
    expect(launched.map((run) => run.key)).toEqual(['D-5'])
  })

  it('separates identical issue keys belonging to different source accounts', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const first = launched[0]!
    await begin(first.id); idle.add(first.id); await service.tick()
    snapshots.set('demo/default', { ...snapshot(), binding: 'other-account', issues: [issue('D-1')] })
    service.accept(snapshot()); await service.tick()
    await discover('D-1', 'D-2')
    expect(launched).toHaveLength(2)
    expect(launched[0]?.binding).not.toBe(launched[1]?.binding)
  })

  it('rolls back discovery and queued work together when persistence fails', async () => {
    await service.save('demo', 'default', enabled)
    const spy = vi.spyOn(store, 'saveRun').mockImplementationOnce(() => { throw new Error('disk full') })
    await discover('D-1', 'D-2')
    expect(store.seen('demo-account', 'D-2')).toBe(false)
    expect(store.runs()).toHaveLength(0)
    expect(service.info('demo', 'default').summary.reason).toBe('storage-failed')
    spy.mockRestore()
    await discover('D-1', 'D-2')
    expect(launched).toHaveLength(1)
  })

  it('round-robins source instances and preserves cancelled keys', async () => {
    await service.save('demo', 'default', enabled)
    snapshots.set('other/default', { ...snapshot(), provider: 'other', binding: 'other' })
    await service.save('other', 'default', enabled)
    capacity = false
    await discover('D-1', 'D-2', 'D-3')
    const other = snapshots.get('other/default')!
    snapshots.set('other/default', { ...other, issues: [issue('D-1'), issue('D-2')] })
    service.accept(snapshots.get('other/default')!); await service.tick()
    const queued = store.runs('demo', 'default')[0]!
    service.cancel(queued.id)
    capacity = true; await service.tick()
    const first = launched[0]!
    await begin(first.id); idle.add(first.id); await service.tick()
    expect(launched.map((run) => run.provider)).toEqual(['demo', 'other'])
    await discover('D-1', 'D-2', 'D-3')
    expect(store.run(queued.id)?.status).toBe('cancelled')
  })

  it.each(['cancel', 'disable'])('does not resurrect queued work %s while asynchronous validation is running', async (action) => {
    await service.save('demo', 'default', enabled)
    capacity = false
    await discover('D-1', 'D-2')
    let release = () => {}
    validation = new Promise<void>((resolve) => { release = resolve })
    capacity = true
    const starting = service.tick()
    await Promise.resolve()
    if (action === 'cancel') service.cancel(store.runs()[0]!.id)
    else await service.save('demo', 'default', { ...enabled, enabled: false })
    release()
    await starting
    expect(launched).toHaveLength(0)
    expect(store.runs()[0]?.status).toBe('cancelled')
  })

  it('keeps a renamed key bound to its original run across retries and later syncs', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    service.canonical(id, 'D-20')
    service.canonical(id, 'D-20')
    expect(service.issue('demo', 'default', 'D-20')?.id).toBe(id)
    await discover('D-1', 'D-20')
    expect(store.runs()).toHaveLength(1)
  })

  it('removes deleted waiting conversations from history links without rediscovering them', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    await begin(id)
    edit(id, { chat: { turn: 'awaiting' } }); await service.tick()
    conversations.delete(id); service.deleted(id)
    await discover('D-1', 'D-2')
    expect(store.run(id)).toMatchObject({ status: 'cancelled', conversationId: null, reason: 'conversation-deleted' })
    expect(launched).toHaveLength(1)
  })

  it('recovers an attached process with no opening receipt while ignoring live preparation gaps', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    service.preparation(id, true)
    edit(id, { preparing: null, sessionId: 'attached', chat: { turn: 'idle' } })
    await service.tick()
    expect(retried).toHaveLength(0)
    service.preparation(id, false)
    await service.tick()
    expect(retried).toHaveLength(1)
    expect(launched).toHaveLength(1)
  })

  it('recovers interrupted late image downloads without resubmitting the initial instruction', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    await begin(id)
    service.images(id, true)
    idle.add(id)
    await service.stop()
    store = new SourceInvestigationStore(path.join(dir, 'core.db'))
    makeService(); service.reconciled(); await service.tick()
    expect(recoveredImages).toEqual([id])
    expect(launched).toHaveLength(1)
    expect(retried).toHaveLength(0)
    expect(store.run(id)).toMatchObject({ status: 'completed', imagesPending: false })
  })

  it('pauses the source after expired credentials instead of creating a failed conversation for every queued issue', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2', 'D-3')
    service.failure(launched[0]!.id, 'source-auth-failed', 'Sign in again')
    await service.tick()
    expect(launched).toHaveLength(1)
    expect(service.info('demo', 'default').summary.reason).toBe('source-auth-failed')
    await discover('D-1', 'D-2', 'D-3')
    expect(launched).toHaveLength(2)
  })

  describe('while the analysis runs', () => {
    const mine = (patch: Partial<SourceTransitions> = {}): SourceTransitions => ({ status: 'Open', statusCategory: 'todo', options: [], viewer: { id: 'me', name: 'Me' }, assignees: [{ id: 'me', name: 'Me' }], ...patch })
    async function running() {
      await service.save('demo', 'default', enabled)
      await discover('D-1', 'D-2')
      const id = launched[0]!.id
      await begin(id)
      return id
    }
    // Lets a read started by a pass settle, then runs the pass that acts on it.
    async function settle() { await new Promise((resolve) => setTimeout(resolve, 0)); await service.tick() }

    it('keeps the facts it started from once it runs, and none where the source cannot say', async () => {
      issueFacts = mine()
      const id = await running()
      await settle()
      expect(store.run(id)?.startFacts).toEqual({ statusCategory: 'todo', ownership: 'sole', assigneeIds: ['me'], at: clock })
      expect(events.list(id)).toMatchObject([{ kind: 'start-facts', detail: { stage: 'analysis', statusCategory: 'todo', ownership: 'sole' } }])
      issueFacts = mine({ assignees: [{ id: 'qa', name: 'QA' }] })
      clock += RECONCILE_INTERVAL_MS
      await service.tick(); await settle()
      expect(store.run(id)?.startFacts?.ownership).toBe('sole')
    })

    it('reads again for its start when the first read fails', async () => {
      issueFacts = new Error('offline')
      const id = await running()
      await settle()
      expect(store.run(id)?.startFacts).toBeUndefined()
      issueFacts = mine()
      await service.tick(); await settle()
      expect(store.run(id)?.startFacts).toBeUndefined()
      clock += RECONCILE_INTERVAL_MS
      await service.tick(); await settle()
      expect(store.run(id)?.startFacts).toMatchObject({ ownership: 'sole' })
    })

    // Started on the user's issue, then read again five minutes on as `now`.
    async function changed(now: SourceTransitions | Error, start = mine()) {
      issueFacts = start
      const id = await running()
      await settle()
      issueFacts = now
      clock += RECONCILE_INTERVAL_MS
      await service.tick(); await settle()
      return id
    }

    it('stops without taking it over once the issue is closed, and stays stopped', async () => {
      const id = await changed(mine({ status: 'Closed', statusCategory: 'done' }))
      const task = reserveTask(id)
      expect(store.run(id)).toMatchObject({ status: 'waiting-user', reason: 'issue-changed', message: '事项已被完成或关闭', stop: { cause: 'done', at: clock }, interrupted: true })
      expect(stoppedTurns).toEqual([id])
      expect(service.halted(id)).toBe(true)
      expect(events.list(id).map((event) => event.kind)).toEqual(['start-facts', 'reconcile-stopped'])
      // The turn it cut short ended: that is not the analysis being done, nor an answer going on.
      await service.tick()
      service.answered(id)
      expect(store.run(id)?.status).toBe('waiting-user')
      expect(tasks.get(task.id)?.status).toBe('pending')
      // Nor after a restart.
      makeService(); service.reconciled()
      await service.tick()
      expect(store.run(id)).toMatchObject({ status: 'waiting-user', reason: 'issue-changed', stop: { cause: 'done' } })
    })

    it('stops once the issue is reassigned, naming to whom', async () => {
      const id = await changed(mine({ assignees: [{ id: 'qa', name: 'QA' }] }))
      expect(store.run(id)).toMatchObject({ status: 'waiting-user', message: '事项已改派给 QA', stop: { cause: 'reassigned', assignee: 'QA' } })
    })

    it('goes on for an issue that was never the user\'s, and when the facts cannot be read', async () => {
      const id = await changed(mine({ assignees: [{ id: 'dev', name: 'Dev' }] }), mine({ assignees: [{ id: 'qa', name: 'QA' }] }))
      expect(store.run(id)?.status).toBe('running')
      issueFacts = new Error('rate limited')
      clock += RECONCILE_INTERVAL_MS
      await service.tick(); await settle()
      expect(store.run(id)?.status).toBe('running')
      expect(stoppedTurns).toEqual([])
    })

    it('goes on from the issue as it is now, sending the go-ahead once', async () => {
      const id = await changed(mine({ statusCategory: 'done' }))
      const at = store.run(id)!.stop!.at
      clock += 1000
      const run = await service.proceed(id)
      expect(run).toMatchObject({ status: 'running', reason: null, message: null })
      expect(run.stop).toBeUndefined()
      expect(store.run(id)?.startFacts).toMatchObject({ statusCategory: 'done', at: clock })
      expect(sends).toEqual([`source-continue:${id}:${at}`])
      expect(events.list(id).at(-1)).toMatchObject({ kind: 'user-continued', detail: { stage: 'analysis', ref: sends[0] } })
      await service.tick()
      await expect(service.proceed(id)).rejects.toMatchObject({ reason: 'invalid-params' })
      // The same change does not stop it again, and a restart does not repeat the go-ahead.
      clock += RECONCILE_INTERVAL_MS
      await service.tick(); await settle()
      expect(store.run(id)?.status).toBe('running')
      makeService(); service.reconciled()
      await service.tick(); await settle()
      expect(sends).toHaveLength(1)
      expect(store.run(id)?.status).toBe('running')
    })

    it('sends the go-ahead after a restart cut it off, rather than calling the analysis done', async () => {
      const id = await changed(mine({ statusCategory: 'done' }))
      const ref = `source-continue:${id}:${store.run(id)!.stop!.at}`
      const stopped = store.run(id)!
      store.saveRun({ ...stopped, status: 'running', reason: null, stop: undefined, continueRef: ref, startFacts: { ...stopped.startFacts!, statusCategory: 'done' } })
      makeService(); service.reconciled()
      await service.tick(); await settle()
      expect(sends).toEqual([ref])
      expect(store.run(id)?.status).toBe('running')
    })

    // An agent that obeys the cancel only by exiting, as one killed after its grace does.
    const exits = async (id: string) => { idle.add(id); edit(id, { sessionId: null, chat: { turn: 'idle' } }) }

    it('starts an agent its stop ended again, then sends the go-ahead', async () => {
      onStop = exits
      const id = await changed(mine({ statusCategory: 'done' }))
      expect(conversations.get(id)?.sessionId).toBeNull()
      const at = store.run(id)!.stop!.at
      await service.tick()
      expect(store.run(id)?.status).toBe('waiting-user')
      await service.proceed(id)
      expect(resumed).toEqual([id])
      expect(sends).toEqual([`source-continue:${id}:${at}`])
      expect(store.run(id)?.status).toBe('running')
      expect(continuedWith).toEqual([[id, expect.objectContaining({ statusCategory: 'done' })]])
    })

    it('waits for a stop still under way before going on, so the go-ahead is neither cut short nor held', async () => {
      let ended!: () => void
      onStop = (id) => new Promise<void>((resolve) => { ended = () => { void exits(id).then(resolve) } })
      const id = await changed(mine({ statusCategory: 'done' }))
      const going = service.proceed(id)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(sends).toEqual([])
      ended()
      await going
      expect(resumed).toEqual([id])
      expect(sends).toHaveLength(1)
      await service.tick()
      expect(store.run(id)?.status).toBe('running')
    })

    it('does not stop again the agent it starts to go on', async () => {
      onStop = exits
      const id = await changed(mine({ statusCategory: 'done' }))
      // Starting announces the conversation, which runs a pass while the stop still stands.
      onResume = async (resuming) => {
        edit(resuming, { sessionId: `session-${resuming}`, starting: true })
        await service.tick()
      }
      await service.proceed(id)
      expect(stoppedTurns).toEqual([id])
      expect(sends).toHaveLength(1)
      expect(store.run(id)?.status).toBe('running')
    })

    it('hands the run over when the user starts its stopped agent again', async () => {
      onStop = exits
      const id = await changed(mine({ statusCategory: 'done' }))
      service.userResuming(id)
      expect(store.run(id)).toMatchObject({ status: 'handed-over', reason: null })
      expect(service.halted(id)).toBe(false)
      edit(id, { sessionId: `session-${id}`, starting: true })
      await service.tick()
      expect(stoppedTurns).toEqual([id])
    })

    it('leaves a run that is not stopped to itself when its agent starts again', async () => {
      issueFacts = mine()
      const id = await running()
      await settle()
      service.userResuming(id)
      expect(store.run(id)?.status).toBe('running')
      expect(takenOverFixes).toEqual([])
      // A task chat whose task core stopped is the user's from there, as its analysis is.
      haltedFixes.add('task-chat')
      service.userResuming('task-chat')
      expect(takenOverFixes).toEqual(['task-chat'])
    })

    it('stays stopped, with a reason to try again, where the agent cannot be started again', async () => {
      onStop = exits
      const id = await changed(mine({ statusCategory: 'done' }))
      resumeFails = true
      await expect(service.proceed(id)).rejects.toMatchObject({ reason: 'agent-exited', message: expect.stringContaining('请稍后再点继续') })
      expect(store.run(id)).toMatchObject({ status: 'waiting-user', reason: 'issue-changed', stop: { cause: 'done' } })
      expect(sends).toEqual([])
    })

    it('does not tell an issue apart while its source is bound to another account', async () => {
      issueFacts = mine()
      const id = await running()
      await settle()
      snapshots.set('demo/default', { ...snapshot(), binding: 'other-account' })
      // Read as the other account, the issue is no longer the user's.
      issueFacts = mine({ viewer: { id: 'other', name: 'Other' } })
      clock += RECONCILE_INTERVAL_MS
      await service.tick(); await settle()
      expect(store.run(id)?.status).toBe('running')
      expect(stoppedTurns).toEqual([])
    })

    it('stops again a stopped analysis whose turn runs all the same', async () => {
      const id = await changed(mine({ statusCategory: 'done' }))
      expect(service.halted(id)).toBe(true)
      // Started again behind core's back, or never stopped before a restart.
      idle.delete(id); edit(id, { chat: { turn: 'running' } })
      store.saveRun({ ...store.run(id)!, interrupted: false })
      makeService(); service.reconciled()
      await service.tick()
      expect(stoppedTurns).toEqual([id, id])
      expect(store.run(id)).toMatchObject({ status: 'waiting-user', interrupted: true })
      await service.proceed(id)
      expect(sends).toHaveLength(1)
      expect(service.halted(id)).toBe(false)
    })

    it('stops all the same when its history cannot be written', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      const broken = new SourceRunEvents(path.join(dir, 'core.db'))
      broken.close()
      runEvents = () => broken
      service.suspend()
      makeService(); service.reconciled()
      await service.tick()
      const id = await changed(mine({ statusCategory: 'done' }))
      expect(store.run(id)).toMatchObject({ status: 'waiting-user', reason: 'issue-changed' })
      expect(stoppedTurns).toEqual([id])
      error.mockRestore()
    })
  })

  describe('asking on the issue', () => {
    const mine = (patch: Partial<SourceTransitions> = {}): SourceTransitions => ({ status: 'Open', statusCategory: 'todo', options: [], viewer: { id: 'me', name: 'Me' }, assignees: [{ id: 'me', name: 'Me' }], ...patch })
    const reply = (id: string, patch: Partial<StoredComment> = {}): StoredComment =>
      ({ id, author: 'PM', authorId: 'pm', createdAt: clock + 1000, updatedAt: null, url: `https://example.test/D-1#${id}`, markdown: 'Chrome 120', truncated: false, sequence: issueComments.length + 1, ...patch })
    // Lets what a pass started (posting, reading the issue) finish, and the passes it asks for run.
    async function settle() { for (let i = 0; i < 4; i++) { await new Promise((resolve) => setTimeout(resolve, 0)); await service.tick() } }
    async function running() {
      issueFacts = mine()
      await service.save('demo', 'default', enabled)
      await discover('D-1', 'D-2')
      const run = launched[0]!
      await begin(run.id)
      edit(run.id, { source: { provider: 'demo', instance: 'default', name: 'Demo', key: run.key, url: run.url } })
      await settle()
      return run.id
    }
    // The agent's turn ends with a report asking something.
    async function asks(id: string, question = 'Which browser shows it?', at = clock) {
      saved.set(id, { text: 'Need the browser to go on.', updatedAt: at, outcome: 'needs_input', question })
      reports.set(id, 'needs_input')
      idle.add(id); edit(id, { chat: { turn: 'idle' } })
      await service.tick(); await settle()
    }

    it('asks on the issue, waits without holding a slot, and keeps waiting across a restart', async () => {
      const id = await running()
      const task = reserveTask(id)
      await asks(id)
      expect(posted).toEqual(['Which browser shows it?'])
      expect(store.run(id)).toMatchObject({ status: 'waiting-user', reason: 'tracker-reply', message: '已在事项上提问，等 PM 回复', question: { state: 'asked', mentions: [{ id: 'pm', name: 'PM' }] } })
      // The next issue gets the slot; nothing marks this one done or its task ended.
      await discover('D-1', 'D-2', 'D-3')
      expect(launched.map((run) => run.key)).toEqual(['D-2', 'D-3'])
      expect(tasks.get(task.id)?.status).toBe('pending')
      expect(service.unattended(id)).not.toBeNull()
      service.answered(id)
      await service.tick()
      expect(store.run(id)?.status).toBe('waiting-user')
      makeService(); service.reconciled()
      await settle()
      expect(store.run(id)).toMatchObject({ status: 'waiting-user', reason: 'tracker-reply' })
      expect(posted).toHaveLength(1)
    })

    it('goes on once the reporter replies, delivering once, and ends as before when the agent asks nothing new', async () => {
      const id = await running()
      await asks(id)
      issueComments.push(reply('c-1', { authorId: 'passer', author: 'Passer-by' }), reply('c-2', { bot: true }), reply('c-3', { authorId: undefined }))
      await settle()
      expect(delivered).toEqual([])
      expect(store.run(id)).toMatchObject({ status: 'waiting-user', question: { unattributed: true } })
      expect(store.run(id)?.message).toContain('看不出是谁写的')
      issueComments.push(reply('c-4', { sequence: 4 }))
      await settle()
      expect(delivered).toHaveLength(1)
      expect(store.run(id)).toMatchObject({ status: 'running', reason: null, question: { state: 'answered', answeredBy: 'PM' } })
      expect(events.list(id).map((event) => event.kind)).toEqual(['start-facts', 'question-asked', 'question-answered'])
      makeService(); service.reconciled()
      await settle()
      expect(delivered).toHaveLength(1)
      // The turn the reply started ends with no new question: the analysis is done.
      idle.add(id); edit(id, { chat: { turn: 'idle' } })
      await settle()
      expect(store.run(id)).toMatchObject({ status: 'completed', reason: null })
      expect(posted).toHaveLength(1)
    })

    it('tries a reply it cannot hand over again with time between, then gives the analysis to the user', async () => {
      const id = await running()
      await asks(id)
      sending = 'cancelled'
      issueComments.push(reply('c-1'))
      await settle()
      expect(store.run(id)).toMatchObject({ status: 'waiting-user', reason: 'tracker-reply', message: '事项上有回复，还没能送达 Agent，稍后再试：消息从会话的队列里撤下了' })
      for (const wait of [60_000, 5 * 60_000, 15 * 60_000]) { clock += wait; await settle() }
      expect(delivered).toHaveLength(4)
      expect(store.run(id)).toMatchObject({ status: 'completed', reason: 'reply-undelivered', message: '事项上有回复但没能送达 Agent，请在「来源更新」里发送（消息从会话的队列里撤下了）', question: { state: 'undelivered' } })
      expect(events.list(id).at(-1)).toMatchObject({ kind: 'question-undelivered' })
    })

    it('hands nothing to the agent while the issue cannot be read before it wakes', async () => {
      const id = await running()
      await asks(id)
      issueFacts = new Error('rate limited')
      issueComments.push(reply('c-1'))
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      await settle()
      expect(delivered).toEqual([])
      expect(store.run(id)?.message).toContain('读不到事项')
      issueFacts = mine()
      clock += 60_000
      await settle()
      expect(delivered).toHaveLength(1)
      expect(store.run(id)?.status).toBe('running')
      error.mockRestore()
    })

    it('asks the rewritten report\'s question in place of the first, and drops its question where the report asks nothing', async () => {
      const id = await running()
      await asks(id)
      saved.set(id, { text: 'Need the version too.', updatedAt: clock + 5, outcome: 'needs_input', question: 'Which version?' })
      await settle()
      expect(posted).toEqual(['Which browser shows it?', 'Which version?'])
      expect(questionStore.forRun(id).map((question) => [question.text, question.state]).sort()).toEqual([['Which browser shows it?', 'cancelled'], ['Which version?', 'asked']])
      saved.set(id, { text: 'Found it.', updatedAt: clock + 6, outcome: 'answered' })
      await settle()
      expect(store.run(id)).toMatchObject({ status: 'completed', reason: 'question-not-asked' })
      expect(questionStore.open()).toEqual([])
    })

    it('ends as it always did where the source does not ask', async () => {
      askOptions = NO_WRITEBACK_OPTIONS
      const id = await running()
      await asks(id)
      expect(posted).toEqual([])
      expect(store.run(id)).toMatchObject({ status: 'completed', reason: null, message: null })
    })

    it('waits on the user where it could not ask, saying why', async () => {
      postState = 'skipped'
      const id = await running()
      await asks(id)
      expect(store.run(id)).toMatchObject({ status: 'completed', reason: 'question-not-asked', message: 'Agent 需要你补充信息：演练模式，没有在事项上提问' })
    })

    it('stops asking after three questions a cycle', async () => {
      const id = await running()
      for (let round = 1; round <= 4; round++) {
        await asks(id, `Question ${round}?`, clock + round)
        if (round === 4) break
        issueComments.push(reply(`c-${round}`, { createdAt: clock + round * 10_000, sequence: round }))
        clock += 1
        await settle()
        expect(store.run(id)?.status).toBe('running')
      }
      expect(posted).toEqual(['Question 1?', 'Question 2?', 'Question 3?'])
      expect(store.run(id)).toMatchObject({ status: 'completed', reason: 'question-not-asked', message: 'Agent 需要你补充信息：这一轮已经在事项上问过 3 次，不再提问' })
    })

    it('gives up after three days with no reply that takes it on', async () => {
      const id = await running()
      await asks(id)
      clock += REPLY_WINDOW_MS
      await settle()
      expect(store.run(id)).toMatchObject({ status: 'completed', reason: 'reply-expired', question: { state: 'expired' } })
      expect(events.list(id).at(-1)?.kind).toBe('question-expired')
    })

    it('drops the question once the user takes over, and delivers no reply after', async () => {
      const id = await running()
      await asks(id)
      service.takeover(id)
      issueComments.push(reply('c-1'))
      await settle()
      expect(delivered).toEqual([])
      expect(store.run(id)?.status).toBe('handed-over')
      expect(events.list(id).at(-1)).toMatchObject({ kind: 'question-cancelled', detail: { reason: 'user-took-over' } })
    })

    it('stops rather than wakes where the issue was closed while it waited', async () => {
      const id = await running()
      await asks(id)
      issueFacts = mine({ status: 'Closed', statusCategory: 'done' })
      issueComments.push(reply('c-1'))
      await settle()
      expect(delivered).toEqual([])
      expect(store.run(id)).toMatchObject({ status: 'waiting-user', reason: 'issue-changed', stop: { cause: 'done' }, interrupted: false, question: { state: 'held' } })
      expect(stoppedTurns).toEqual([])
      // The user saw the change and goes on: the reply that came goes to the agent, once.
      await service.proceed(id)
      expect(store.run(id)).toMatchObject({ status: 'waiting-user', reason: 'tracker-reply', message: '事项上的回复正在交给 Agent' })
      await settle()
      expect(delivered).toHaveLength(1)
      expect(sends).toEqual([])
      expect(store.run(id)).toMatchObject({ status: 'running', question: { state: 'answered' } })
      expect(events.list(id).map((event) => event.kind)).toEqual(['start-facts', 'question-asked', 'question-held', 'reconcile-stopped', 'user-continued', 'question-answered'])
    })

    it('starts the agent again where it exited while waiting, then delivers', async () => {
      const id = await running()
      await asks(id)
      edit(id, { sessionId: null })
      issueComments.push(reply('c-1'))
      await settle()
      expect(resumed).toEqual([id])
      expect(delivered).toHaveLength(1)
      expect(store.run(id)?.status).toBe('running')
    })

    it('waits on the user with what blocked the agent', async () => {
      const id = await running()
      saved.set(id, { text: 'Cannot reach the staging database.', updatedAt: clock, outcome: 'blocked', blocker: 'No access to staging' })
      idle.add(id); edit(id, { chat: { turn: 'idle' } })
      await settle()
      expect(posted).toEqual([])
      expect(store.run(id)).toMatchObject({ status: 'completed', reason: 'blocked', message: 'Agent 遇到阻碍：No access to staging' })
    })
  })
})
