import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentProfile, agentMode, heldMode, nextOccurrence, scheduledRunMessage, type AgentKind, type AgentPermissions, type AgentUsage, type Conversation, type Routine, type RoutineFields, type RoutineProfileTarget, type UnattendedMode } from '@antumi/protocol'
import { LOOK_ONLY_NOTE, UNATTENDED_NOTE, UNATTENDED_WAITS_NOTE } from './agent-prompt'
import { UNATTENDED_DENIAL, UNATTENDED_QUESTION } from './unattended-answer'
import { AttachmentStore } from './attachment-store'
import { ConversationService } from './conversation-service'
import { ConversationStore } from './conversation-store'
import { fakeChatDaemon } from './fake-chat-agent'
import { ProjectRegistry } from './project-registry'
import { Rejection } from './rejection'
import { RoutineService, routineSummary } from './routine-service'
import { ScheduleService } from './schedule-service'
import { UsageLimitResumes } from './usage-limit-resume'
import { TaskStore } from './task-store'
import { withTestDatabase } from './test-database'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const pad = (value: number) => String(value).padStart(2, '0')
// The local clock time of a moment, as a schedule names it.
const hhmm = (ms: number) => `${pad(new Date(ms).getHours())}:${pad(new Date(ms).getMinutes())}`

describe('RoutineService', () => {
  let root: string
  let database: string
  let tasks: TaskStore
  let store: ConversationStore
  let projects: ProjectRegistry
  let daemon: ReturnType<typeof fakeChatDaemon>
  let conversations: ConversationService
  let schedules: ScheduleService
  let routines: RoutineService
  let limits: UsageLimitResumes
  let clock: number
  let usage: AgentUsage[]
  let mode: UnattendedMode
  let emitted: Routine[][]
  // The saved agents a routine may run, as the user has them now.
  let saved: Map<string, AgentProfile>
  // The conversation that handed out the task each conversation works on.
  let handedOut: Map<string, string>
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

  function serve(): void {
    conversations = new ConversationService(store, daemon, path.join(root, 'sessions'),
      (event) => {
        if (event.type === 'chatItems') {
          limits.observe(event.conversationId, event.items)
          routines.observe(event.conversationId, event.items)
        } else if (event.type === 'changed') {
          routines.conversationChanged(event.conversation)
        } else if (event.type === 'deleted') {
          schedules.conversationDeleted(event.id)
          routines.conversationDeleted(event.id)
        }
      },
      projects, attachments())
    const target = conversations
    daemon.deliver = (event) => {
      if (event.event === 'data') target.handleData(event)
      else if (event.event === 'exit') target.handleExit(event.sessionId, event.exitCode)
      else target.handleStderr(event.sessionId, event.data)
    }
    schedules = new ScheduleService(database, {
      tasks: { get: () => null, scheduleBlocker: () => null, start: async () => { throw new Error('no tasks here') }, resumeChat: async () => { throw new Error('no tasks here') } },
      conversations,
      usage: { list: () => usage, refresh: async () => usage },
      mode: () => mode,
      emit: () => {},
      limitChanged: (conversationId, limit) => limits.announce(conversationId, limit),
      routines: {
        pass: () => routines.pass(),
        get: (id) => routines.get(id),
        pickAgent: (routine) => routines.pickAgent(routine),
        runChanged: (run) => routines.runChanged(run)
      },
      profiles: { saved: (id) => saved.get(id) ?? null, heldMode: async (profile) => heldMode(profile, ['ask', 'acceptEdits', 'auto', 'bypass']), openHome }
    }, () => clock)
    limits = new UsageLimitResumes(schedules, conversations, { list: () => usage }, () => {}, () => clock)
    routines = new RoutineService(database, { schedules, conversations, usage: { list: () => usage }, profiles: { saved: (id) => saved.get(id) ?? null, home: true },
      handedOut: { by: (conversation) => handedOut.get(conversation.id) ?? null, ownerWaits: (id) => [...handedOut].some(([task, caller]) => caller === id && conversations.get(task).chat?.turn === 'awaiting') },
      emit: (list) => { emitted.push(list) } }, () => clock)
    conversations.setProfiles((id) => saved.get(id) ?? null)
  }

  // An agent's home conversation as AgentProfileService opens it: once, and not started.
  async function openHome(id: string): Promise<Conversation> {
    const profile = saved.get(id)
    if (!profile) throw new Error('no such agent')
    if (profile.homeConversationId) return conversations.get(profile.homeConversationId)
    const opened = await conversations.create(profile.agent, [], true, { permissionMode: agentMode(profile) ?? undefined, profile, deferStart: true })
    saved.set(id, { ...profile, homeConversationId: opened.id })
    return opened
  }

  function attachments(): AttachmentStore {
    const dir = path.join(root, 'attachments')
    mkdirSync(dir, { recursive: true })
    return new AttachmentStore(dir)
  }

  function exhausted(agent: AgentKind, resetsAt: number | null): AgentUsage {
    return { agent, status: 'ok', plan: null, error: null, updatedAt: clock, resetCredits: null,
      windows: [{ kind: 'session', model: null, usedPercent: 100, windowMinutes: 300, resetsAt }] }
  }

  function signedOut(agent: AgentKind): AgentUsage {
    return { agent, status: 'signed-out', plan: null, error: null, updatedAt: clock, resetCredits: null, windows: [] }
  }

  function roomy(agent: AgentKind, usedPercent: number): AgentUsage {
    return { agent, status: 'ok', plan: null, error: null, updatedAt: clock, resetCredits: null,
      windows: [{ kind: 'session', model: null, usedPercent, windowMinutes: 300, resetsAt: clock + HOUR }] }
  }

  function walletOnly(agent: AgentKind, balance: string | null): AgentUsage {
    return { agent, status: 'ok', plan: null, error: null, updatedAt: clock, resetCredits: null, windows: [],
      wallet: { balance, hasCredits: true, unlimited: false }, subscription: { status: 'none', remainingPercent: null, endsAt: null } }
  }

  // The first `turns` messages Claude Code gets run into the five-hour limit; later ones go through.
  function limitTurns(turns: number, resetsAt: number): void {
    const answer = daemon.reply
    let left = turns
    daemon.reply = (sessionId, text) => {
      if (left <= 0) return answer(sessionId, text)
      left -= 1
      daemon.emit(sessionId, { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: resetsAt / 1000 } })
      daemon.emit(sessionId, { type: 'result', subtype: 'success', is_error: true, result: "You've hit your session limit", duration_ms: 20 })
    }
  }

  // A routine due one minute from now, daily.
  function dailySoon(patch: Partial<Extract<RoutineFields['target'], { kind: 'new' }>> = {}): { routine: Routine; dueAt: number } {
    const dueAt = nextOccurrence({ kind: 'daily', time: hhmm(clock + 60_000) }, clock)!
    const routine = routines.create({ title: '日报', schedule: { kind: 'daily', time: hhmm(dueAt) }, target: { kind: 'new', agent: 'claude', projectPaths: [], text: '写今天的日报', ...patch } })
    return { routine, dueAt }
  }

  async function tick(): Promise<void> {
    await schedules.tick()
    await settle()
  }

  const runs = (id: string) => schedules.runsFor(id, null, 50)
  const rawRuns = () => withTestDatabase(database, (raw) => raw.prepare('SELECT id, status, due_at AS dueAt, finished_at AS finishedAt, outcome, seen_at AS seenAt, error FROM scheduled_runs ORDER BY created_at, rowid').all())
  const userTexts = (id: string) => conversations.chatPage(id).items.flatMap((item) => (item.kind === 'user' ? [item.text] : []))

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-routine-'))
    database = path.join(root, 'antumi.db')
    tasks = new TaskStore(database)
    store = new ConversationStore(database)
    projects = new ProjectRegistry(database)
    daemon = fakeChatDaemon()
    // Chat items carry the real time, which the usage-limit resume compares the clock with.
    clock = Date.now()
    usage = []
    mode = 'acceptEdits'
    emitted = []
    saved = new Map()
    handedOut = new Map()
    serve()
  })

  afterEach(async () => {
    await schedules.stop()
    routines.stop()
    projects.close()
    store.close()
    tasks.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('previews, persists, and runs a monthly Cron routine at the same time', async () => {
    clock = new Date(2026, 11, 2, 12).getTime()
    const schedule = { kind: 'cron', expression: '0 9 1 * *' } as const
    const dueAt = new Date(2027, 0, 1, 9).getTime()
    const times = Array.from({ length: 5 }, (_, month) => new Date(2027, month, 1, 9).getTime())
    expect(routines.previewCron(schedule.expression)).toEqual({ timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, checkedAt: clock, times })

    const routine = routines.create({ title: '月报', schedule, target: { kind: 'new', agent: 'claude', projectPaths: [], text: '写月报' } })
    expect(routine).toMatchObject({ schedule, nextRunAt: dueAt })
    expect(routineSummary(routine)).toMatchObject({ id: routine.id, schedule: { kind: 'manual' }, nextRunAt: dueAt })
    // A phone is told which saved agent a routine runs as, not what it is told to do.
    expect(routineSummary(routine)).toMatchObject({ profileId: null })
    expect(routineSummary({ ...routine, target: { kind: 'profile', profileId: '6f1f8a3e-58a2-4d0c-9a57-1f0a3a4f6b11', into: 'new', projectPaths: [], text: '看一圈' } })).toMatchObject({ profileId: '6f1f8a3e-58a2-4d0c-9a57-1f0a3a4f6b11' })
    expect(routineSummary(routine)).not.toHaveProperty('target')
    clock = dueAt
    await tick()
    expect(runs(routine.id)).toMatchObject([{ dueAt }])
    expect(routines.get(routine.id)?.nextRunAt).toBe(times[1])

    expect(routines.previewCron('0 9 31 FEB *').times).toEqual([])
    expect(() => routines.update(routine.id, { schedule: { kind: 'cron', expression: '0 9 31 FEB *' } })).toThrow('the schedule names no time')
    expect(routines.get(routine.id)?.schedule).toEqual(schedule)
    expect(routines.update(routine.id, { enabled: false }).schedule).toEqual(schedule)
  })

  it('queues a due routine for the selected Antigravity agent', async () => {
    const { routine, dueAt } = dailySoon({ agent: 'antigravity' })
    clock = dueAt
    await routines.pass()
    expect(runs(routine.id)).toMatchObject([{ agent: 'antigravity', dueAt }])
  })

  it('opens a conversation when the routine comes due, named for it, and settles the run when the turn ends', async () => {
    const { routine, dueAt } = dailySoon()
    expect(routine).toMatchObject({ enabled: true, nextRunAt: dueAt, unread: 0, lastRun: null })
    await tick()
    expect(runs(routine.id)).toEqual([])

    clock = dueAt
    await tick()
    const [run] = runs(routine.id)
    expect(run).toMatchObject({ status: 'started', dueAt, conversationId: run!.id, routineId: routine.id, outcome: 'completed', seenAt: null })
    expect(run!.finishedAt).not.toBeNull()
    const conversation = conversations.get(run!.id)
    expect(conversation).toMatchObject({ routineId: routine.id, titleLocked: true, agent: 'claude' })
    expect(conversation.title.startsWith('日报 · ')).toBe(true)
    expect(userTexts(run!.id)).toEqual([scheduledRunMessage(UNATTENDED_NOTE, '写今天的日报', '日报')])
    expect(routines.get(routine.id)).toMatchObject({ nextRunAt: dueAt + DAY, lastFiredAt: dueAt, unread: 1, lastRun: expect.objectContaining({ id: run!.id }) })
    expect(emitted.at(-1)?.[0]?.unread).toBe(1)

    routines.markSeen(run!.id)
    expect(routines.get(routine.id)?.unread).toBe(0)
  })

  it('resumes the same conversation after a restart and records both occurrences', async () => {
    const { routine, dueAt } = dailySoon()
    routines.update(routine.id, { conversationMode: 'reuse' })
    clock = dueAt
    await tick()
    const first = runs(routine.id)[0]!
    const sessionId = conversations.get(first.conversationId!).sessionId!
    await conversations.stop(first.conversationId!)
    await schedules.stop()
    routines.stop()
    serve()
    routines.start()
    schedules.start()
    routines.update(routine.id, { target: { ...routine.target, text: '比较昨天的日报' } })
    clock = dueAt + DAY
    await tick()

    const [second, earlier] = runs(routine.id)
    expect(second).toMatchObject({ status: 'started', outcome: 'completed', conversationId: first.conversationId })
    expect(second!.id).not.toBe(first.id)
    expect(earlier).toMatchObject({ id: first.id, status: 'started', outcome: 'completed', conversationId: first.conversationId, result: expect.stringContaining('写今天的日报') })
    expect(second!.result).toContain('比较昨天的日报')
    expect(routines.get(routine.id)?.unread).toBe(2)
    routines.markConversationSeen(first.conversationId!)
    expect(routines.get(routine.id)?.unread).toBe(0)
    expect(store.list().map((chat) => chat.id)).toEqual([first.conversationId])
    expect(conversations.get(first.conversationId!).sessionId).not.toBe(sessionId)
    expect(daemon.spawns.at(-1)?.args).toContain('--resume')
    expect(userTexts(first.conversationId!)).toEqual([
      scheduledRunMessage(UNATTENDED_NOTE, '写今天的日报', '日报'),
      scheduledRunMessage(UNATTENDED_NOTE, '比较昨天的日报', '日报')
    ])
  })

  it('does not send the next occurrence into a reusable conversation awaiting an answer', async () => {
    const { routine, dueAt } = dailySoon()
    routines.update(routine.id, { conversationMode: 'reuse' })
    daemon.reply = (id) => daemon.emit(id, {
      type: 'control_request', request_id: 'ask-1',
      request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: 'Which database?', header: 'DB', options: [{ label: 'SQLite' }, { label: 'Postgres' }] }] }, tool_use_id: 'toolu_ask-1' }
    })
    clock = dueAt
    await tick()
    const [first] = runs(routine.id)
    expect(first).toMatchObject({ outcome: 'awaiting' })
    clock = dueAt + DAY
    await tick()
    expect(runs(routine.id)[0]).toMatchObject({ status: 'cancelled', error: 'previous-running' })
    await expect(routines.runNow(routine.id)).rejects.toMatchObject({ reason: 'previous-running' })
    expect(userTexts(first!.conversationId!)).toHaveLength(1)
  })

  it('runs a paused routine once when the user starts it by hand, and leaves it paused', async () => {
    const { routine } = dailySoon()
    routines.update(routine.id, { enabled: false })
    const run = await routines.runNow(routine.id)
    expect(run).toMatchObject({ status: 'started', error: null })
    expect(run.conversationId).not.toBeNull()
    expect(routines.get(routine.id)?.enabled).toBe(false)
  })

  it('recovers a start whose second message was already sent to the shared chat', async () => {
    const { routine, dueAt } = dailySoon()
    routines.update(routine.id, { conversationMode: 'reuse' })
    clock = dueAt
    await tick()
    const first = runs(routine.id)[0]!
    clock += 60_000
    const second = await routines.runNow(routine.id)
    await settle()
    // Core stops after sending but before confirming this start, with the chat already attached.
    withTestDatabase(database, (raw) => raw.prepare("UPDATE scheduled_runs SET status = 'starting', settled_at = NULL WHERE id = ?").run(second.id))
    await schedules.stop()
    routines.stop()
    serve()
    schedules.start()
    await tick()

    expect(runs(routine.id)[0]).toMatchObject({ id: second.id, status: 'started', conversationId: first.conversationId, outcome: 'completed' })
    expect(userTexts(first.conversationId!)).toHaveLength(2)
  })

  it.each([false, true])('recovers the reply after restarting (agent still running: %s)', async (live) => {
    const { routine } = dailySoon()
    routines.update(routine.id, { conversationMode: 'reuse' })
    const first = await routines.runNow(routine.id)
    await settle()
    const conversationId = first.conversationId!
    if (!live) await conversations.stop(conversationId)
    withTestDatabase(database, (raw) => raw.prepare(`UPDATE scheduled_runs
      SET status = 'starting', settled_at = NULL, finished_at = NULL, outcome = NULL, result = NULL WHERE id = ?`).run(first.id))
    await schedules.stop()
    routines.stop()
    serve()
    schedules.start()
    const { sessions } = await daemon.request('list', {})
    await conversations.reconcile(sessions)
    await tick()

    expect(conversations.get(conversationId).chat?.turn ?? null).toBe(live ? 'idle' : null)
    expect(runs(routine.id)[0]).toMatchObject({
      id: first.id, status: 'started', outcome: 'completed', result: expect.stringContaining('写今天的日报')
    })
    expect(userTexts(conversationId)).toHaveLength(1)
  })

  it.each([false, true])('handles a project change before retry (message sent: %s)', async (sent) => {
    const { routine } = dailySoon()
    routines.update(routine.id, { conversationMode: 'reuse' })
    const runScheduled = conversations.runScheduled.bind(conversations)
    const send = vi.spyOn(conversations, 'runScheduled').mockImplementationOnce(async (...args) => {
      if (sent) await runScheduled(...args)
      throw new Rejection('chat-busy')
    })
    await expect(routines.runNow(routine.id)).rejects.toMatchObject({ reason: 'chat-busy' })
    send.mockRestore()
    const waiting = runs(routine.id)[0]!
    expect(waiting).toMatchObject({ status: 'waiting', conversationId: expect.any(String) })
    const project = path.join(root, 'replacement-project')
    mkdirSync(project)
    const updated = routines.update(routine.id, {
      schedule: { kind: 'manual' },
      target: { ...routine.target, projectPaths: [project] }
    })
    clock += 60_000
    await tick()

    const conversationId = sent ? waiting.conversationId! : updated.conversationId!
    expect(runs(routine.id)[0]).toMatchObject({ id: waiting.id, status: 'started', conversationId })
    expect(userTexts(conversationId)).toHaveLength(1)
    if (sent) expect(store.get(updated.conversationId!)).toBeNull()
    else {
      expect(userTexts(waiting.conversationId!)).toHaveLength(0)
      expect(conversations.get(conversationId).projectPaths).toEqual([realpathSync(project)])
    }
  })

  it('settles a quota resume as part of its own run even when two runs share a conversation', async () => {
    const { routine, dueAt } = dailySoon()
    routines.update(routine.id, { conversationMode: 'reuse' })
    clock = dueAt
    await tick()
    const first = runs(routine.id)[0]!
    clock = dueAt + 60_000
    const resetsAt = clock + HOUR
    limitTurns(1, resetsAt)
    const second = await routines.runNow(routine.id)
    await settle()
    expect(second).toMatchObject({ status: 'started', finishedAt: null, conversationId: first.conversationId })
    expect(schedules.openFor(first.conversationId!).map((each) => each.target.kind)).toEqual(['resume'])

    clock = resetsAt + 5_000
    await tick()
    const [done, before] = runs(routine.id)
    expect(done).toMatchObject({ id: second.id, outcome: 'completed', finishedAt: expect.any(Number) })
    expect(before).toEqual(first)
  })

  it('keeps history when the dedicated chat is deleted, and makes a new chat on the next run', async () => {
    const { routine, dueAt } = dailySoon()
    routines.update(routine.id, { conversationMode: 'reuse' })
    clock = dueAt
    await tick()
    const first = runs(routine.id)[0]!
    await conversations.delete(first.conversationId!)
    clock += 60_000
    const second = await routines.runNow(routine.id)
    expect(second.conversationId).not.toBe(first.conversationId)
    expect(runs(routine.id)[1]).toEqual(first)
    expect(store.list().map((chat) => chat.id)).toEqual([second.conversationId])
  })

  it('keeps an automatically chosen agent while reusing its conversation', async () => {
    const { routine, dueAt } = dailySoon({ agent: 'auto' })
    routines.update(routine.id, { conversationMode: 'reuse' })
    usage = [roomy('claude', 10)]
    clock = dueAt
    await tick()
    const first = runs(routine.id)[0]!
    expect(first.agent).toBe('claude')
    usage = [exhausted('claude', clock + 2 * DAY), roomy('codex', 10)]
    clock = dueAt + DAY
    await tick()
    expect(runs(routine.id)[0]).toMatchObject({ status: 'waiting', agent: 'claude', resetsAt: clock + DAY })
    expect(store.list().map((chat) => chat.id)).toEqual([first.conversationId])
  })

  it('opens a new dedicated chat when the project changes and independent chats when switched back', async () => {
    const { routine, dueAt } = dailySoon()
    routines.update(routine.id, { conversationMode: 'reuse' })
    clock = dueAt
    const first = await routines.runNow(routine.id)
    const project = path.join(root, 'new-project')
    mkdirSync(project)
    routines.update(routine.id, { target: { ...routine.target, projectPaths: [project] } })
    clock += 60_000
    const second = await routines.runNow(routine.id)
    expect(second.conversationId).not.toBe(first.conversationId)
    expect(conversations.get(second.conversationId!).projectPaths).toHaveLength(1)

    routines.update(routine.id, { conversationMode: 'new' })
    clock += 60_000
    const third = await routines.runNow(routine.id)
    expect(third.conversationId).toBe(third.id)
    expect(routines.get(routine.id)?.conversationId).toBeNull()
    expect(runs(routine.id).map((run) => run.conversationId)).toEqual([third.id, second.conversationId, first.conversationId])
  })

  it('makes up for one occurrence, the latest, after the computer slept through several', async () => {
    const { routine, dueAt } = dailySoon()
    clock = dueAt + 3 * DAY + HOUR
    await tick()
    expect(runs(routine.id).map((run) => run.dueAt)).toEqual([dueAt + 3 * DAY])
    expect(routines.get(routine.id)?.nextRunAt).toBe(dueAt + 4 * DAY)
    await tick()
    expect(runs(routine.id)).toHaveLength(1)
  })

  it('does not run an occurrence twice when the routine was not moved on after its run was made', async () => {
    const { routine, dueAt } = dailySoon()
    clock = dueAt
    await tick()
    // Core stopped between inserting the run and moving the routine on.
    withTestDatabase(database, (raw) => raw.prepare('UPDATE routines SET next_run_at = ? WHERE id = ?').run(dueAt, routine.id))
    await tick()
    expect(runs(routine.id)).toHaveLength(1)
    expect(routines.get(routine.id)?.nextRunAt).toBe(dueAt + DAY)
  })

  it('notes an occurrence it lets pass while the last run is still at work, and runs again once that ends', async () => {
    daemon.reply = () => {}
    const { routine, dueAt } = dailySoon()
    clock = dueAt
    await tick()
    const [first] = runs(routine.id)
    expect(first).toMatchObject({ status: 'started', finishedAt: null })

    clock = dueAt + DAY
    await tick()
    clock = dueAt + 2 * DAY
    await tick()
    expect(rawRuns().map((row) => [row.status, row.error])).toEqual([['started', null], ['cancelled', 'previous-running'], ['cancelled', 'previous-running']])
    expect(routines.get(routine.id)?.unread).toBe(0)

    const sessionId = conversations.get(first!.id).sessionId ?? ''
    daemon.emit(sessionId, { type: 'result', subtype: 'success', is_error: false, result: 'done', terminal_reason: 'completed', duration_ms: 5 })
    await settle()
    expect(runs(routine.id).find((run) => run.id === first!.id)).toMatchObject({ outcome: 'completed' })
    clock = dueAt + 3 * DAY
    await tick()
    expect(runs(routine.id).filter((run) => run.status === 'started')).toHaveLength(2)
  })

  it('does not settle a run whose turn hit the usage limit; the resume that carries it on does', async () => {
    const resetsAt = clock + HOUR
    limitTurns(1, resetsAt)
    const { routine, dueAt } = dailySoon()
    clock = dueAt
    await tick()
    const [run] = runs(routine.id)
    expect(run).toMatchObject({ status: 'started', finishedAt: null })
    expect(schedules.openFor(run!.id).map((each) => each.target.kind)).toEqual(['resume'])
    // The agent is idle, but a resume is coming: not lost.
    await tick()
    expect(runs(routine.id)[0]?.finishedAt).toBeNull()

    clock = resetsAt + 5_000
    await tick()
    expect(runs(routine.id)[0]).toMatchObject({ outcome: 'completed', seenAt: null })
    expect(routines.get(routine.id)?.unread).toBe(1)
  })

  it('settles a run that hits a rate limit instead of waiting for a quota resume', async () => {
    daemon.reply = () => {}
    const { routine, dueAt } = dailySoon()
    clock = dueAt
    await tick()
    const [run] = runs(routine.id)
    const id = run!.conversationId!
    const ref = conversations.activeTurnRef(id)
    expect(ref).toMatch(/^schedule:/)
    const stage = conversations.stages(id).at(-1)!
    const base = { stageId: stage.id, revision: 0, at: clock }
    const error = 'Quota exceeded: 429'
    const events = [
      { ...base, kind: 'turn', id: `turn:${ref}`, state: 'failed', error, durationMs: 1 },
      { ...base, kind: 'usageLimit', id: `limit:${ref}`, rateLimited: true, resetsAt: clock + HOUR,
        message: error, autoContinue: false, status: 'waiting', continueAt: null, continuedAt: null, error: null }
    ] as const
    limits.observe(id, events)
    routines.observe(id, events)
    expect(schedules.openFor(id)).toEqual([])
    expect(runs(routine.id)[0]).toMatchObject({ outcome: 'failed', finishedAt: clock, error })
  })

  it('answers what the agent asks in a run nobody watches, so it never waits on the user', async () => {
    daemon.reply = (id) => daemon.emit(id, {
      type: 'control_request', request_id: 'ask-1',
      request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm -rf build' }, tool_use_id: 'toolu_ask-1' }
    })
    const { routine, dueAt } = dailySoon()
    clock = dueAt
    await tick()
    const [run] = runs(routine.id)
    // Automatic, not allow-everything: the command is refused, with word to work around it.
    expect(run).toMatchObject({ status: 'started', outcome: null, finishedAt: null })
    expect(conversations.chatPage(run!.id).items.find((item) => item.kind === 'approval')).toMatchObject({ resolution: 'denied' })
    expect(JSON.stringify(daemon.written(conversations.get(run!.id).sessionId!))).toContain(UNATTENDED_DENIAL)
  })

  it('runs a careful routine in the agent\'s own mode for it: Claude\'s auto where the model takes it', async () => {
    const modeOf = () => daemon.spawns.map((spawn) => spawn.args).filter((args) => args.includes('stream-json')).map((args) => args[args.indexOf('--permission-mode') + 1]).at(-1)
    const catalog = (autoMode: boolean) => [
      { value: 'default', resolvedModel: 'claude-sonnet-5', displayName: 'Default' },
      { value: 'sonnet', resolvedModel: 'claude-sonnet-5', displayName: 'Sonnet', supportsAutoMode: autoMode }
    ]
    // The catalog a chat of Claude's last listed is what the routine's start goes by.
    daemon.models = catalog(true)
    await conversations.create('claude', [])
    await settle()
    const first = dailySoon()
    clock = first.dueAt
    await tick()
    expect(runs(first.routine.id)[0]).toMatchObject({ status: 'started' })
    expect(modeOf()).toBe('auto')

    daemon.models = catalog(false)
    await conversations.create('claude', [])
    await settle()
    clock = first.dueAt + DAY
    await tick()
    expect(modeOf()).toBe('acceptEdits')
  })

  it('holds what the agent asks the user for them a while, then has it assume and go on', async () => {
    conversations.questionWaitMs = 20
    daemon.reply = (id) => daemon.emit(id, {
      type: 'control_request', request_id: 'ask-1',
      request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: 'Which database?', header: 'DB', options: [{ label: 'Postgres' }, { label: 'SQLite' }] }] }, tool_use_id: 'toolu_ask-1' }
    })
    const { routine, dueAt } = dailySoon()
    clock = dueAt
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await schedules.tick()
      await vi.advanceTimersByTimeAsync(conversations.questionWaitMs - 1)
      const [run] = runs(routine.id)
      const question = () => conversations.chatPage(run!.id).items.find((item) => item.kind === 'question')
      // Waiting, and so shown as something to look at, as any question is.
      expect(question()).toMatchObject({ resolution: null })
      expect(runs(routine.id)[0]).toMatchObject({ outcome: 'awaiting' })
      await vi.advanceTimersByTimeAsync(1)
      expect(question()).toMatchObject({ resolution: 'cancelled' })
      expect(JSON.stringify(daemon.written(conversations.get(run!.id).sessionId!))).toContain(UNATTENDED_QUESTION)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a run unattended when the user answers the question it held for them', async () => {
    daemon.reply = (id) => daemon.emit(id, {
      type: 'control_request', request_id: 'ask-1',
      request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: 'Which database?', header: 'DB', options: [{ label: 'Postgres' }, { label: 'SQLite' }] }] }, tool_use_id: 'toolu_ask-1' }
    })
    const { routine, dueAt } = dailySoon()
    clock = dueAt
    await tick()
    const [run] = runs(routine.id)
    // As the client's answer arrives (conversations.respond).
    conversations.userAnswers(run!.id, 'ask-1')
    await conversations.respond(run!.id, 'ask-1', { decision: 'allow', answers: { 'Which database?': ['SQLite'] } })
    expect(conversations.chatPage(run!.id).items.find((item) => item.kind === 'question')).toMatchObject({ resolution: 'answered' })
    // Its next approval is still answered for the user.
    daemon.emit(conversations.get(run!.id).sessionId!, {
      type: 'control_request', request_id: 'ask-2',
      request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm -rf build' }, tool_use_id: 'toolu_ask-2' }
    })
    await vi.waitFor(() => expect(conversations.chatPage(run!.id).items.find((item) => item.kind === 'approval')).toMatchObject({ resolution: 'denied' }))
  })

  it('reads a settled run as waiting while a member it delegated to waits on the user, and settles it again after', async () => {
    const { routine, dueAt } = dailySoon()
    clock = dueAt
    await tick()
    const [run] = runs(routine.id)
    expect(run).toMatchObject({ outcome: 'completed' })
    await schedules.markSeen(run!.id)
    // A member, as AgentProfileService opens one, asks the user for an approval after the run's turn.
    const echo = daemon.reply
    daemon.reply = (id) => daemon.emit(id, { type: 'control_request', request_id: 'ask-m', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm -rf build' }, tool_use_id: 'toolu_ask-m' } })
    const profile = AgentProfile.parse({ id: crypto.randomUUID(), name: 'Cleaner', agent: 'claude', capability: 'develop', archivedAt: null, createdAt: 1, updatedAt: 1 })
    const member = await conversations.create('claude', [], false, { permissionMode: 'ask', profile, parentId: run!.id, callId: crypto.randomUUID() })
    await conversations.send(member.id, 'Clean the build')
    await vi.waitFor(() => expect(runs(routine.id)[0]).toMatchObject({ outcome: 'awaiting', seenAt: null }))
    expect(routines.get(routine.id)?.unread).toBe(1)
    daemon.reply = echo
    await conversations.respond(member.id, 'ask-m', { decision: 'allow' })
    await vi.waitFor(() => expect(runs(routine.id)[0]).toMatchObject({ outcome: 'completed' }))
  })

  it('reads a run as waiting while a task it handed out waits on the user', async () => {
    const { routine, dueAt } = dailySoon()
    clock = dueAt
    await tick()
    const [run] = runs(routine.id)
    expect(run).toMatchObject({ outcome: 'completed' })
    const echo = daemon.reply
    daemon.reply = (id) => daemon.emit(id, { type: 'control_request', request_id: 'ask-t', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm -rf build' }, tool_use_id: 'toolu_ask-t' } })
    // The task's conversation, as TaskCallService links it to the run that handed it out.
    const task = await conversations.create('claude', [], false, { permissionMode: 'ask' })
    handedOut.set(task.id, run!.id)
    await conversations.send(task.id, 'Clean the build')
    await vi.waitFor(() => expect(runs(routine.id)[0]).toMatchObject({ outcome: 'awaiting' }))
    daemon.reply = echo
    await conversations.respond(task.id, 'ask-t', { decision: 'allow' })
    await vi.waitFor(() => expect(runs(routine.id)[0]).toMatchObject({ outcome: 'completed' }))
  })

  it('settles a run as awaiting when the agent asks after the user took it over, and lets the next occurrence go ahead', async () => {
    // The user acting in the conversation: what its agent asks then waits for them.
    daemon.reply = (id) => {
      conversations.list().forEach((each) => conversations.attend(each.id))
      daemon.emit(id, {
        type: 'control_request', request_id: 'ask-1',
        request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm -rf build' }, tool_use_id: 'toolu_ask-1' }
      })
    }
    const { routine, dueAt } = dailySoon()
    clock = dueAt
    await tick()
    const [run] = runs(routine.id)
    expect(run).toMatchObject({ outcome: 'awaiting', seenAt: null })
    expect(run!.finishedAt).not.toBeNull()
    expect(routines.get(routine.id)?.unread).toBe(1)
    expect(schedules.hasBlockingRun(routine.id)).toBe(false)

    clock = dueAt + DAY
    await tick()
    expect(runs(routine.id).filter((each) => each.status === 'started')).toHaveLength(2)
  })

  it('settles a run whose agent was lost with the daemon as interrupted, from the next pass', async () => {
    daemon.reply = () => {}
    const { routine, dueAt } = dailySoon()
    clock = dueAt
    await tick()
    const [run] = runs(routine.id)
    expect(run?.finishedAt).toBeNull()
    // The daemon came back knowing no sessions: the agent is gone, and said nothing on its way.
    await conversations.reconcile([])
    expect(conversations.get(run!.id).chat).toBeNull()
    await tick()
    // Reconciliation now persists the interrupted turn instead of leaving an orphaned live.
    expect(runs(routine.id)[0]).toMatchObject({ outcome: 'interrupted', error: 'Agent 已退出' })
    expect(routines.get(routine.id)?.unread).toBe(1)
  })

  it('counts a run that could not start as something to look at, until all are marked seen', async () => {
    const { routine, dueAt } = dailySoon({ model: 'no-such-model' })
    clock = dueAt
    await tick()
    expect(runs(routine.id)[0]).toMatchObject({ status: 'failed', error: 'chat-option-invalid' })
    expect(routines.get(routine.id)?.unread).toBe(1)
    routines.markAllSeen(routine.id)
    expect(routines.get(routine.id)?.unread).toBe(0)
  })

  it('pauses itself after five runs in a row fail, says why, and counts again from when the user resumes it', async () => {
    const { routine, dueAt } = dailySoon({ model: 'no-such-model' })
    for (let day = 0; day < 4; day++) {
      clock = dueAt + day * DAY
      await tick()
    }
    expect(routines.get(routine.id)).toMatchObject({ enabled: true, pausedReason: null })
    clock = dueAt + 4 * DAY
    await tick()
    expect(runs(routine.id).map((run) => run.status)).toEqual(['failed', 'failed', 'failed', 'failed', 'failed'])
    expect(routines.get(routine.id)).toMatchObject({ enabled: false, nextRunAt: null, pausedReason: 'routine-failures' })
    await settle()
    expect(emitted.at(-1)?.[0]).toMatchObject({ enabled: false, pausedReason: 'routine-failures' })
    clock = dueAt + 5 * DAY
    await tick()
    expect(runs(routine.id)).toHaveLength(5)

    // Resumed by hand: the reason goes, and the failures before it no longer count.
    expect(routines.update(routine.id, { enabled: true })).toMatchObject({ enabled: true, pausedReason: null })
    clock = dueAt + 6 * DAY
    await tick()
    expect(routines.get(routine.id)).toMatchObject({ enabled: true, pausedReason: null })
  })

  it('starts the count of failures over at a run that succeeds, and lets skipped runs pass', async () => {
    const { routine, dueAt } = dailySoon({ model: 'no-such-model' })
    for (let day = 0; day < 4; day++) {
      clock = dueAt + day * DAY
      await tick()
    }
    routines.update(routine.id, { target: { kind: 'new', agent: 'claude', projectPaths: [], text: '写今天的日报' } })
    clock = dueAt + 4 * DAY
    await tick()
    expect(runs(routine.id)[0]).toMatchObject({ outcome: 'completed' })
    routines.update(routine.id, { target: { kind: 'new', agent: 'claude', projectPaths: [], text: '写今天的日报', model: 'no-such-model' } })
    for (let day = 5; day < 9; day++) {
      clock = dueAt + day * DAY
      await tick()
    }
    expect(routines.get(routine.id)).toMatchObject({ enabled: true, pausedReason: null })
    clock = dueAt + 9 * DAY
    await tick()
    expect(routines.get(routine.id)).toMatchObject({ enabled: false, pausedReason: 'routine-failures' })
  })

  it('clears why it paused itself once the user pauses it by hand too', async () => {
    const { routine, dueAt } = dailySoon({ model: 'no-such-model' })
    for (let day = 0; day < 5; day++) {
      clock = dueAt + day * DAY
      await tick()
    }
    expect(routines.get(routine.id)?.pausedReason).toBe('routine-failures')
    routines.update(routine.id, { enabled: true })
    expect(routines.update(routine.id, { enabled: false })).toMatchObject({ enabled: false, pausedReason: null })
  })

  it("picks the agent with room for an 'auto' routine, the one to reset first when both are used up", () => {
    const auto: Routine = { ...dailySoon().routine, target: { kind: 'new', agent: 'auto', projectPaths: [], text: 'x' } }
    expect(routines.pickAgent(auto)).toBe('claude')
    usage = [exhausted('claude', clock + HOUR), roomy('codex', 50)]
    expect(routines.pickAgent(auto)).toBe('codex')
    usage = [roomy('claude', 20), roomy('codex', 50)]
    expect(routines.pickAgent(auto)).toBe('claude')
    usage = [roomy('claude', 90), roomy('codex', 50)]
    expect(routines.pickAgent(auto)).toBe('codex')
    usage = [exhausted('codex', clock + HOUR), roomy('antigravity', 20)]
    expect(routines.pickAgent(auto)).toBe('antigravity')
    const unavailable = [signedOut('zcode'), signedOut('gemini'), signedOut('antigravity')]
    usage = [exhausted('claude', clock + 2 * HOUR), exhausted('codex', clock + HOUR), ...unavailable]
    expect(routines.pickAgent(auto)).toBe('codex')
    usage = [exhausted('claude', clock + HOUR), ...unavailable]
    expect(routines.pickAgent(auto)).toBe('codex')
    // One signed out cannot run it, ahead of one used up or not.
    usage = [signedOut('claude'), exhausted('codex', clock + HOUR), ...unavailable]
    expect(routines.pickAgent(auto)).toBe('codex')
  })

  it('never picks TRAE for an auto routine from its wallet, while naming it still works', () => {
    const auto: Routine = { ...dailySoon().routine, target: { kind: 'new', agent: 'auto', projectPaths: [], text: 'x' } }
    // A TRAE reading with no metered window is only a balance to show, not something to rank by.
    usage = [exhausted('claude', clock + 2 * HOUR), walletOnly('trae', '0')]
    expect(routines.pickAgent(auto)).toBe('codex')
    usage = [signedOut('claude'), signedOut('codex'), walletOnly('trae', null)]
    expect(routines.pickAgent(auto)).not.toBe('trae')
    expect(routines.pickAgent({ ...auto, target: { kind: 'new', agent: 'trae', projectPaths: [], text: 'x' } })).toBe('trae')
  })

  it("spends quota about to go unused first for an 'auto' routine", () => {
    const auto: Routine = { ...dailySoon().routine, target: { kind: 'new', agent: 'auto', projectPaths: [], text: 'x' } }
    const week = (agent: 'claude' | 'codex', usedPercent: number, resetsAt: number): AgentUsage => ({ agent, status: 'ok', plan: null, error: null, updatedAt: clock, resetCredits: null,
      windows: [{ kind: 'weekly', model: null, usedPercent, windowMinutes: 10_080, resetsAt }] })
    usage = [week('claude', 20, clock + 3 * DAY), week('codex', 40, clock + HOUR)]
    expect(routines.pickAgent(auto)).toBe('codex')
  })

  it('pauses, which drops the run still waiting, and deletes, which hands its conversations back', async () => {
    const { routine, dueAt } = dailySoon()
    clock = dueAt
    await tick()
    const [done] = runs(routine.id)
    usage = [exhausted('claude', clock + 2 * DAY)]
    clock = dueAt + DAY
    await tick()
    expect(runs(routine.id).map((run) => run.status)).toEqual(['waiting', 'started'])
    await expect(routines.runNow(routine.id)).rejects.toMatchObject({ reason: 'previous-running' })

    const paused = routines.update(routine.id, { enabled: false })
    expect(paused).toMatchObject({ enabled: false, nextRunAt: null })
    expect(runs(routine.id).map((run) => [run.status, run.error])).toEqual([['cancelled', 'routine-paused'], ['started', null]])
    clock = dueAt + 2 * DAY
    await tick()
    expect(runs(routine.id)).toHaveLength(2)

    const resumed = routines.update(routine.id, { enabled: true, schedule: { kind: 'hourly', every: 1 } })
    expect(resumed.nextRunAt).toBe(nextOccurrence({ kind: 'hourly', every: 1 }, clock))

    routines.delete(routine.id)
    expect(routines.list()).toEqual([])
    expect(rawRuns()).toEqual([])
    expect(conversations.get(done!.id).routineId).toBeNull()
    expect(() => routines.update(routine.id, { title: 'x' })).toThrow(Rejection)
  })

  it('starts a run by hand at once, and refuses a routine with nothing to say or no time', async () => {
    const { routine } = dailySoon()
    const run = await routines.runNow(routine.id)
    await settle()
    expect(run.status).toBe('started')
    expect(runs(routine.id)[0]).toMatchObject({ id: run.id, outcome: 'completed' })
    expect(() => routines.create({ title: 'x', schedule: { kind: 'manual' }, target: { kind: 'new', agent: 'claude', projectPaths: [], text: '' } })).toThrow(expect.objectContaining({ reason: 'routine-no-prompt' }))
    expect(() => routines.create({ title: 'x', schedule: { kind: 'weekly', days: [], time: '09:00' }, target: { kind: 'new', agent: 'claude', projectPaths: [], text: 'go' } })).toThrow(expect.objectContaining({ reason: 'routine-invalid-schedule' }))
    const manual = routines.create({ title: 'by hand', schedule: { kind: 'manual' }, target: { kind: 'new', agent: 'auto', projectPaths: [], text: 'go', model: 'ignored' } })
    expect(manual).toMatchObject({ nextRunAt: null, target: expect.not.objectContaining({ model: 'ignored' }) })
  })

  it('reads what is to come off the schedule again when it starts, leaving what is overdue to make up for', async () => {
    const { routine, dueAt } = dailySoon()
    withTestDatabase(database, (raw) => raw.prepare('UPDATE routines SET next_run_at = ? WHERE id = ?').run(dueAt + 12 * HOUR, routine.id))
    routines.start()
    expect(routines.get(routine.id)?.nextRunAt).toBe(dueAt)
    withTestDatabase(database, (raw) => raw.prepare('UPDATE routines SET next_run_at = ? WHERE id = ?').run(dueAt - 2 * DAY, routine.id))
    routines.start()
    expect(routines.get(routine.id)?.nextRunAt).toBe(dueAt - 2 * DAY)
  })
  describe('a routine that runs a saved agent', () => {
    const ask = { type: 'control_request', request_id: 'ask-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm -rf build' }, tool_use_id: 'toolu_ask-1' } }
    const modeOf = () => daemon.spawns.map((spawn) => spawn.args).filter((args) => args.includes('stream-json')).map((args) => args[args.indexOf('--permission-mode') + 1]).at(-1)

    function agent(fields: { name?: string; capability?: 'readOnly' | 'develop'; permissions?: AgentPermissions; archivedAt?: number; audience?: 'user' | 'channels' } = {}): AgentProfile {
      const profile = AgentProfile.parse({
        id: crypto.randomUUID(), name: fields.name ?? '值班', agent: 'claude', capability: fields.capability ?? 'develop', instructions: '先看失败的检查',
        permissions: fields.permissions ?? null, delegationMode: fields.permissions?.mode ?? null, audience: fields.audience ?? 'user', archivedAt: fields.archivedAt ?? null, createdAt: 0, updatedAt: 0
      })
      saved.set(profile.id, profile)
      return profile
    }

    // A routine of the agent's, due one minute from now, daily.
    function dailyFor(profile: AgentProfile, readOnly?: true): { routine: Routine; dueAt: number } {
      const dueAt = nextOccurrence({ kind: 'daily', time: hhmm(clock + 60_000) }, clock)!
      const routine = routines.create({ title: '巡视', schedule: { kind: 'daily', time: hhmm(dueAt) }, target: { kind: 'profile', profileId: profile.id, into: 'new', projectPaths: [], text: '看一圈', ...(readOnly ? { readOnly } : {}) } })
      return { routine, dueAt }
    }

    it('keeps the patrol mark through edits that leave it out, and drops it once the routine runs a bare agent', () => {
      const profile = agent()
      const target: RoutineProfileTarget = { kind: 'profile', profileId: profile.id, into: 'new', readOnly: true, projectPaths: [], text: '看一圈' }
      const patrol = routines.create({ title: '值班 · 巡视', schedule: { kind: 'weekdays', time: '10:00' }, target, patrol: true })
      expect(patrol).toMatchObject({ patrol: true, enabled: true })
      expect(routines.update(patrol.id, { title: '早上看一圈', enabled: false })).toMatchObject({ patrol: true, title: '早上看一圈', enabled: false })
      expect(routines.update(patrol.id, { target: { ...target, readOnly: false } })).toMatchObject({ patrol: true })
      expect(routines.update(patrol.id, { target: { kind: 'new', agent: 'claude', projectPaths: [], text: '看一圈' } }).patrol).toBeUndefined()
      expect(routines.create({ title: 'x', schedule: { kind: 'manual' }, target: { kind: 'new', agent: 'claude', projectPaths: [], text: 'go' }, patrol: true }).patrol).toBeUndefined()
      expect(dailyFor(profile).routine.patrol).toBeUndefined()
    })

    it('opens the conversation as the agent, allowed everything where the user holds it to no mode, and answers what it asks', async () => {
      daemon.reply = (id) => daemon.emit(id, ask)
      const profile = agent()
      const { routine, dueAt } = dailyFor(profile)
      clock = dueAt
      await tick()
      const [run] = runs(routine.id)
      expect(run).toMatchObject({ status: 'started', agent: 'claude', conversationId: run!.id })
      expect(conversations.get(run!.id)).toMatchObject({ routineId: routine.id, profile: { id: profile.id }, chatOptions: { permissionMode: 'bypass' } })
      expect(conversations.allowsBypass(run!.id)).toBe(true)
      expect(conversations.isUnattended(run!.id)).toBe(true)
      expect(userTexts(run!.id)).toEqual([scheduledRunMessage(UNATTENDED_NOTE, '看一圈', '巡视')])
      // Its instructions go with the start, as in any conversation of the agent's.
      expect(JSON.stringify(daemon.spawns.at(-1)!.args)).toContain('先看失败的检查')
      expect(conversations.chatPage(run!.id).items.find((item) => item.kind === 'approval')).toMatchObject({ resolution: 'allowed' })
      // The same for an agent held to allowing everything.
      const allowed = dailyFor(agent({ name: '放行', permissions: { mode: 'bypass' } }))
      clock = allowed.dueAt + DAY
      await tick()
      expect(conversations.get(runs(allowed.routine.id)[0]!.id).chatOptions).toMatchObject({ permissionMode: 'bypass' })
    })

    it('runs an agent held to a mode that asks in that mode, waits for the user where it asks, and lets occurrences pass meanwhile', async () => {
      daemon.reply = (id) => daemon.emit(id, ask)
      const { routine, dueAt } = dailyFor(agent({ permissions: { mode: 'acceptEdits' } }))
      clock = dueAt
      await tick()
      const [run] = runs(routine.id)
      expect(modeOf()).toBe('acceptEdits')
      expect(conversations.allowsBypass(run!.id)).toBe(false)
      expect(userTexts(run!.id)).toEqual([scheduledRunMessage(UNATTENDED_WAITS_NOTE, '看一圈', '巡视')])
      // Nothing is answered for them: the request stays open and the run is theirs to look at.
      const approval = conversations.chatPage(run!.id).items.find((item) => item.kind === 'approval')
      if (approval?.kind !== 'approval') throw new Error('the agent asked nothing')
      expect(approval).toMatchObject({ resolution: null })
      expect(runs(routine.id)[0]).toMatchObject({ status: 'started', outcome: 'awaiting' })
      // Nobody watches it all the same: what it saves to memory would wait.
      expect(conversations.isUnattended(run!.id)).toBe(true)

      // The next occurrence finds it still waiting and passes, and so does a run asked for by hand.
      clock = dueAt + DAY
      await tick()
      expect(rawRuns().map((each) => [each.status, each.error])).toEqual([['started', null], ['cancelled', 'previous-awaiting']])
      await expect(routines.runNow(routine.id)).rejects.toMatchObject({ reason: 'previous-awaiting' })

      // The user allows it; the turn ends and the run is settled as any is.
      daemon.reply = (id) => daemon.emit(id, { type: 'result', subtype: 'success', is_error: false, result: '看完了', duration_ms: 20 })
      await conversations.respond(run!.id, approval.requestId, { decision: 'allow' })
      daemon.emit(conversations.get(run!.id).sessionId!, { type: 'result', subtype: 'success', is_error: false, result: '看完了', duration_ms: 20 })
      await vi.waitFor(() => expect(runs(routine.id).find((each) => each.id === run!.id)).toMatchObject({ outcome: 'completed' }))
      clock = dueAt + 2 * DAY
      await tick()
      expect(runs(routine.id)[0]).toMatchObject({ status: 'started', dueAt: dueAt + 2 * DAY })
    })

    it('tells a run of an agent that only reads, or one the routine asks to, to only look, in the mode it would run in anyway', async () => {
      daemon.reply = (id) => daemon.emit(id, ask)
      for (const [profile, readOnly] of [[agent({ name: '只读', capability: 'readOnly' }), undefined], [agent({ name: '这次只读', permissions: { mode: 'bypass' } }), true]] as const) {
        const { routine, dueAt } = dailyFor(profile, readOnly)
        clock = dueAt
        await tick()
        const [run] = runs(routine.id)
        expect(conversations.get(run!.id), profile.name).toMatchObject({ profile: { id: profile.id }, chatOptions: { permissionMode: 'bypass' } })
        expect(conversations.get(run!.id).readOnlyByInstruction ?? false, profile.name).toBe(profile.capability === 'readOnly')
        expect(conversations.allowsBypass(run!.id)).toBe(true)
        expect(userTexts(run!.id), profile.name).toEqual([scheduledRunMessage(UNATTENDED_NOTE + LOOK_ONLY_NOTE, '看一圈', '巡视')])
        expect(conversations.chatPage(run!.id).items.find((item) => item.kind === 'approval'), profile.name).toMatchObject({ resolution: 'allowed' })
        daemon.emit(conversations.get(run!.id).sessionId!, { type: 'result', subtype: 'success', is_error: false, result: '看完了', duration_ms: 20 })
        await settle()
      }
    })

    it('takes only an agent a routine can run, and a run into the home that only looks', () => {
      const create = (profileId: string, into: 'new' | 'home' = 'new', readOnly?: true) => () => routines.create({ title: '巡视', schedule: { kind: 'manual' }, target: { kind: 'profile', profileId, into, projectPaths: [], text: '看一圈', ...(readOnly ? { readOnly } : {}) } })
      expect(create(crypto.randomUUID())).toThrow(expect.objectContaining({ reason: 'profile-not-found' }))
      expect(create(agent({ name: '归档', archivedAt: 1 }).id)).toThrow(expect.objectContaining({ reason: 'profile-archived' }))
      expect(create(agent({ name: '平台', audience: 'channels' }).id)).toThrow(expect.objectContaining({ reason: 'profile-for-channels' }))
      expect(create(agent({ name: '常驻会话只读' }).id, 'home', true)()).toMatchObject({ target: { kind: 'profile', into: 'home', readOnly: true } })
      expect(create(agent({ name: '常驻会话' }).id, 'home')()).toMatchObject({ target: { kind: 'profile', into: 'home' } })
      expect(create(agent({ name: '可以' }).id)()).toMatchObject({ target: { kind: 'profile', into: 'new' } })
    })

    describe('into the agent\'s home conversation', () => {
      const done = { type: 'result', subtype: 'success', is_error: false, result: '看完了', duration_ms: 20 }

      function homeFor(profile: AgentProfile, title = '晨报'): { routine: Routine; dueAt: number } {
        const dueAt = nextOccurrence({ kind: 'daily', time: hhmm(clock + 60_000) }, clock)!
        const routine = routines.create({ title, schedule: { kind: 'daily', time: hhmm(dueAt) }, target: { kind: 'profile', profileId: profile.id, into: 'home', projectPaths: [], text: '看一圈' } })
        return { routine, dueAt }
      }

      it('tells a run into the home to only look where the routine says so, in that run\'s message alone', async () => {
        const profile = agent()
        const dueAt = nextOccurrence({ kind: 'daily', time: hhmm(clock + 60_000) }, clock)!
        routines.create({ title: '只看', schedule: { kind: 'daily', time: hhmm(dueAt) }, target: { kind: 'profile', profileId: profile.id, into: 'home', readOnly: true, projectPaths: [], text: '看一圈' } })
        clock = dueAt
        await tick()
        const home = saved.get(profile.id)!.homeConversationId!
        expect(userTexts(home)).toEqual([scheduledRunMessage(UNATTENDED_NOTE + LOOK_ONLY_NOTE, '看一圈', '只看')])
        expect(conversations.get(home).workspaceReadOnly ?? false).toBe(false)
      })

      it('opens the home where the agent has none, sends every run there, and settles each when its turn ends', async () => {
        const profile = agent()
        const { routine, dueAt } = homeFor(profile)
        clock = dueAt
        await tick()
        const home = saved.get(profile.id)!.homeConversationId!
        const [run] = runs(routine.id)
        expect(run).toMatchObject({ status: 'started', conversationId: home, outcome: 'completed' })
        expect(run!.id).not.toBe(home)
        // The agent's own conversation, and no run's: it is not listed under the routine.
        expect(conversations.get(home)).toMatchObject({ profile: { id: profile.id }, chatOptions: { permissionMode: 'bypass' } })
        expect(conversations.get(home).routineId ?? null).toBeNull()
        expect(conversations.isUnattended(home)).toBe(true)
        expect(userTexts(home)).toEqual([scheduledRunMessage(UNATTENDED_NOTE, '看一圈', '晨报')])

        clock = dueAt + DAY
        await tick()
        expect(runs(routine.id).map((each) => [each.conversationId, each.outcome])).toEqual([[home, 'completed'], [home, 'completed']])
        expect(userTexts(home)).toHaveLength(2)
        expect(store.list().filter((each) => each.profile?.id === profile.id)).toHaveLength(1)
        // Opening the home is looking at every run that ended there.
        expect(schedules.unreadCount(routine.id)).toBe(2)
        routines.markSeen(run!.id)
        expect(schedules.unreadCount(routine.id)).toBe(0)
      })

      it('has a run wait behind the turn the agent is at there, and settles it by its own turn alone', async () => {
        const profile = agent()
        const home = await openHome(profile.id)
        daemon.reply = () => {}
        await conversations.continue(home.id, true)
        // A run queues behind a turn only in the mode it runs in; one it cannot see it waits out.
        await conversations.setOption(home.id, 'permissionMode', 'bypass')
        await conversations.send(home.id, '先聊着', [])
        const session = conversations.get(home.id).sessionId!
        const { routine, dueAt } = homeFor(profile)
        clock = dueAt
        await tick()
        expect(runs(routine.id)[0]).toMatchObject({ status: 'started', conversationId: home.id, finishedAt: null })
        // The user's turn ends, which is not the run's.
        daemon.emit(session, done)
        await settle()
        expect(runs(routine.id)[0]).toMatchObject({ finishedAt: null })
        daemon.emit(session, done)
        await vi.waitFor(() => expect(runs(routine.id)[0]).toMatchObject({ outcome: 'completed' }))
        expect(userTexts(home.id)).toEqual(['先聊着', scheduledRunMessage(UNATTENDED_NOTE, '看一圈', '晨报')])
      })

      it('waits for the user there in the mode they hold the agent to, the run theirs to look at', async () => {
        daemon.reply = (id) => daemon.emit(id, ask)
        const profile = agent({ permissions: { mode: 'acceptEdits' } })
        const { routine, dueAt } = homeFor(profile)
        clock = dueAt
        await tick()
        const home = saved.get(profile.id)!.homeConversationId!
        expect(modeOf()).toBe('acceptEdits')
        expect(userTexts(home)).toEqual([scheduledRunMessage(UNATTENDED_WAITS_NOTE, '看一圈', '晨报')])
        expect(conversations.chatPage(home).items.find((item) => item.kind === 'approval')).toMatchObject({ resolution: null })
        expect(runs(routine.id)[0]).toMatchObject({ status: 'started', conversationId: home, outcome: 'awaiting' })
        clock = dueAt + DAY
        await tick()
        expect(rawRuns().map((each) => [each.status, each.error])).toEqual([['started', null], ['cancelled', 'previous-awaiting']])
      })

      it('settles a run cut short when its agent is stopped there', async () => {
        daemon.reply = () => {}
        const profile = agent()
        const { routine, dueAt } = homeFor(profile)
        clock = dueAt
        await tick()
        const home = saved.get(profile.id)!.homeConversationId!
        expect(runs(routine.id)[0]).toMatchObject({ status: 'started', finishedAt: null })
        await conversations.stop(home)
        expect(runs(routine.id)[0]).toMatchObject({ outcome: 'interrupted' })
      })
    })

    it('pauses the routines of an agent that is archived, and one whose agent is gone when it comes due', async () => {
      const profile = agent()
      const { routine, dueAt } = dailyFor(profile)
      const other = dailySoon()
      expect(routines.pauseFor(profile.id)).toBe(1)
      expect(routines.get(routine.id)).toMatchObject({ enabled: false, nextRunAt: null, pausedReason: 'profile-archived' })
      expect(routines.get(other.routine.id)).toMatchObject({ enabled: true })
      expect(routines.pauseFor(profile.id)).toBe(0)

      // Enabled again and its agent archived behind its back: the run is not made, and says why.
      expect(routines.update(routine.id, { enabled: true })).toMatchObject({ pausedReason: null })
      saved.set(profile.id, { ...profile, archivedAt: 1 })
      clock = dueAt
      await tick()
      expect(rawRuns().filter((each) => each.error !== null).map((each) => [each.status, each.error])).toEqual([['cancelled', 'profile-archived']])
      expect(routines.get(routine.id)).toMatchObject({ enabled: false, nextRunAt: null, pausedReason: 'profile-archived' })
      await expect(routines.runNow(routine.id)).rejects.toMatchObject({ reason: 'profile-archived' })
    })
  })
})
