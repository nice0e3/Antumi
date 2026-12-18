import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NO_WRITEBACK_OPTIONS, type SourceDelivery, type SourceUpdateTarget, type SourceWrite, type TaskSource, type WritebackOptions } from '@antumi/protocol'
import { TaskStore } from './task-store'
import { SourceQuestionStore } from './source-question-store'
import { REPLY_INTRO, SourceQuestionLoop, type QuestionSubject } from './source-question-loop'
import type { StoredComment } from './source-update-store'
import { Rejection } from './rejection'
import { SourceRunEvents } from './source-run-events'
import { REPLY_WINDOW_MS } from './source-question'
import type { QuestionRequest } from './source-writeback'

const source: TaskSource = { provider: 'demo', instance: 'default', key: 'D-1', name: 'Demo', url: 'https://example.test/D-1' }
const runId = '20000000-0000-4000-8000-000000000001'
const pm = { id: 'pm', name: 'PM' }

describe('questions on the issue', () => {
  let dir: string
  let tasks: TaskStore
  let store: SourceQuestionStore
  let events: SourceRunEvents
  let loop: SourceQuestionLoop
  let clock: number
  let options: WritebackOptions
  let writes: Map<string, SourceWrite>
  let asked: QuestionRequest[]
  // How the next post ends: a state, or an error thrown before it is tried.
  let outcome: SourceWrite['state'] | Error
  let changes: number
  let comments: StoredComment[]
  let own: Set<string>
  let sends: Array<[SourceUpdateTarget, string, number, string]>
  let delivery: SourceDelivery['state'] | Error
  let reposts: string[]
  // Comments another batch holds, so a send leaves them out, and those such a batch took to the agent.
  let batched: Set<string>
  // The comments whose images went along with the last delivery.
  let pictured: string[]
  let went: Set<string>
  let repostState: SourceWrite['state']

  const write = (request: QuestionRequest, state: SourceWrite['state']): SourceWrite => ({
    id: request.writeId, target: { kind: 'conversation', id: runId }, provider: 'demo', instance: 'default', key: 'D-1', kind: 'comment', trigger: 'manual',
    detail: `@PM ${request.text}`, origin: 'report', state, result: state === 'sent' ? 'c-q' : null, url: state === 'sent' ? 'https://example.test/D-1#c-q' : null,
    reason: state === 'skipped' ? '演练模式，没有在事项上提问' : state === 'failed' ? '没有写权限' : null, createdAt: clock, updatedAt: clock, purpose: 'question',
    ...(state === 'skipped' ? { planned: true } : {})
  })
  const make = () => new SourceQuestionLoop(store, deps(), () => clock)
  const deps = (): ConstructorParameters<typeof SourceQuestionLoop>[1] => ({
    options: () => options,
    // Queued behind the issue's other writes, as SourceWriteback does.
    ask: async (_target, request) => {
      await Promise.resolve()
      asked.push(request)
      if (outcome instanceof Error) throw outcome
      const existing = writes.get(request.writeId)
      if (existing) return existing
      request.posting({ mentions: [pm], reporter: pm, viewer: { id: 'me', name: 'Me' } })
      const made = write(request, outcome)
      writes.set(made.id, made)
      return made
    },
    write: (id) => writes.get(id),
    found: (writeId, found) => { const current = writes.get(writeId)!; writes.set(writeId, { ...current, state: 'sent', result: found.id, url: found.url }) },
    repost: async (writeId) => {
      reposts.push(writeId)
      const current = writes.get(writeId)!
      const next: SourceWrite = { ...current, state: repostState, result: repostState === 'sent' ? 'c-again' : null, reason: repostState === 'failed' ? '没有写权限' : null, updatedAt: clock }
      writes.set(writeId, next)
      return next
    },
    comments: () => comments,
    own: () => own,
    send: async (target, requestId, through, { intro, images }) => {
      sends.push([target, requestId, through, intro])
      pictured = comments.filter(images).map((comment) => comment.id)
      if (delivery instanceof Error) throw delivery
      return { state: delivery, error: null, commentIds: comments.filter((comment) => comment.sequence <= through && !batched.has(comment.id)).map((comment) => comment.id) }
    },
    delivered: (_target, commentId) => went.has(commentId),
    events,
    changed: () => { changes++ }
  })
  const subject = (updatedAt = 10, question = 'Which browser shows it?'): QuestionSubject =>
    ({ runId, stage: 'analysis', target: { kind: 'conversation', id: runId }, source, report: { text: 'Need the browser.', updatedAt, outcome: 'needs_input', question } })
  // Lets a post started by a look finish.
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-source-questions-'))
    tasks = new TaskStore(path.join(dir, 'core.db'))
    store = new SourceQuestionStore(path.join(dir, 'core.db'))
    events = new SourceRunEvents(path.join(dir, 'core.db'))
    clock = 1_000_000; options = { ...NO_WRITEBACK_OPTIONS, askOnIssue: true }
    writes = new Map(); asked = []; outcome = 'sent'; changes = 0
    comments = []; own = new Set(['c-q']); sends = []; delivery = 'submitted'; reposts = []; repostState = 'sent'; batched = new Set(); went = new Set()
    loop = make()
  })
  afterEach(() => { events.close(); store.close(); tasks.close(); rmSync(dir, { recursive: true, force: true }) })

  it('skips a question row this version cannot read, rather than failing every look', async () => {
    loop.state(subject()); await settled()
    const db = new DatabaseSync(path.join(dir, 'core.db'))
    db.prepare('INSERT INTO source_questions(id,run_id,stage,report_at,state,data) VALUES (?,?,?,?,?,?)').run('bad', runId, 'analysis', 20, 'asked', JSON.stringify({ id: 'bad', state: 'asked', target: { kind: 'nowhere' } }))
    db.prepare('INSERT INTO source_questions(id,run_id,stage,report_at,state,data) VALUES (?,?,?,?,?,?)').run('torn', runId, 'analysis', 30, 'asked', '{')
    db.close()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(loop.awaiting()).toEqual([{ kind: 'conversation', id: runId }])
    expect(store.forRun(runId)).toHaveLength(1)
    expect(error).toHaveBeenCalled()
    error.mockRestore()
  })

  it('asks only where the source has it on', () => {
    expect(loop.wanted('demo', 'default')).toBe(true)
    options = NO_WRITEBACK_OPTIONS
    expect(loop.wanted('demo', 'default')).toBe(false)
  })

  it('posts a report\'s question once, and waits on it across a restart', async () => {
    expect(loop.state(subject())).toEqual({ kind: 'asking' })
    expect(loop.state(subject())).toEqual({ kind: 'asking' })
    await settled()
    expect(asked).toHaveLength(1)
    expect(changes).toBe(1)
    const state = loop.state(subject())
    expect(state).toMatchObject({ kind: 'waiting', question: { posted: true, commentId: 'c-q', mentions: [pm], reporter: pm, viewerId: 'me', askedAt: clock, deadline: clock + REPLY_WINDOW_MS, text: 'Which browser shows it?' } })
    expect(loop.handled(runId, 'analysis', 10)).toBe(true)
    expect(loop.view(runId, 'analysis')).toEqual({ state: 'asked', askedAt: clock, deadline: clock + REPLY_WINDOW_MS, mentions: [pm], url: 'https://example.test/D-1#c-q' })
    expect(events.list(runId)).toMatchObject([{ kind: 'question-asked', detail: { stage: 'analysis', commentId: 'c-q', mentions: [pm] } }])
    loop = make()
    expect(loop.state(subject())).toMatchObject({ kind: 'waiting' })
    expect(asked).toHaveLength(1)
  })

  it('posts again under the same ids where core stopped before the post was recorded', async () => {
    outcome = new Error('offline')
    loop.state(subject())
    await settled()
    const first = asked[0]!.writeId
    outcome = 'sent'
    loop = make()
    loop.state(subject())
    await settled()
    expect(asked.map((request) => request.writeId)).toEqual([first, first])
    expect(loop.state(subject())).toMatchObject({ kind: 'waiting' })
  })

  it('gives up on a question it could not post, and on one the tracker refused or a dry run held', async () => {
    outcome = new Error('offline')
    for (let i = 0; i < 3; i++) { loop.state(subject()); await settled(); clock += 5 * 60_000 }
    expect(loop.state(subject())).toEqual({ kind: 'unasked', reason: '没能在事项上提问：offline' })
    outcome = 'failed'
    loop.state(subject(20)); await settled()
    expect(loop.state(subject(20))).toEqual({ kind: 'unasked', reason: '没有写权限' })
    outcome = 'skipped'
    loop.state(subject(30)); await settled()
    expect(loop.state(subject(30))).toEqual({ kind: 'unasked', reason: '演练模式，没有在事项上提问' })
    expect(events.list(runId).map((event) => event.kind)).toEqual(['question-not-asked', 'question-not-asked', 'question-not-asked'])
    expect(events.list(runId)[2]).toMatchObject({ detail: { planned: '@PM Which browser shows it?' } })
    // None of them counts against the cycle.
    expect(store.posted(runId, 1)).toBe(0)
  })

  it('tries again after one, then five minutes, and gives up on the third try', async () => {
    outcome = new Error('offline')
    loop.state(subject()); await settled()
    expect(asked).toHaveLength(1)
    clock += 59_999
    expect(loop.state(subject())).toEqual({ kind: 'asking' }); await settled()
    expect(asked).toHaveLength(1)
    clock += 1
    loop.state(subject()); await settled()
    expect(asked).toHaveLength(2)
    clock += 4 * 60_000
    loop.state(subject()); await settled()
    expect(asked).toHaveLength(2)
    clock += 60_000
    loop.state(subject()); await settled()
    expect(asked).toHaveLength(3)
    expect(loop.state(subject())).toEqual({ kind: 'unasked', reason: '没能在事项上提问：offline' })
  })

  it('takes a source that throws before it answers (not connected) as a failed try, and settles', async () => {
    loop = new SourceQuestionLoop(store, { ...deps(), ask: () => { asked.push({ writeId: '', text: '', posting: () => {} }); throw new Rejection('source-writeback-unavailable', '来源不支持回写，或还没有连接') } }, () => clock)
    expect(loop.state(subject())).toEqual({ kind: 'asking' }); await settled()
    expect(changes).toBe(1)
    for (const wait of [60_000, 5 * 60_000]) { clock += wait; loop.state(subject()); await settled() }
    expect(asked).toHaveLength(3)
    expect(loop.state(subject())).toEqual({ kind: 'unasked', reason: '没能在事项上提问：来源不支持回写，或还没有连接' })
  })

  it('gives a question that never got out up at its deadline', async () => {
    outcome = 'pending'
    loop.state(subject()); await settled()
    expect(loop.state(subject())).toEqual({ kind: 'asking' }); await settled()
    clock += REPLY_WINDOW_MS
    expect(loop.state(subject())).toEqual({ kind: 'unasked', reason: '一直没能在事项上提问' })
    expect(loop.awaiting()).toEqual([])
  })

  it('waits on a post whose result is unknown as asked', async () => {
    outcome = 'uncertain'
    loop.state(subject()); await settled()
    expect(loop.state(subject())).toMatchObject({ kind: 'waiting', question: { posted: true, commentId: null, url: null } })
    expect(events.list(runId)).toMatchObject([{ kind: 'question-asked', detail: { uncertain: true } }])
  })

  it('asks three times a cycle, and tells the run of a fourth', async () => {
    for (const at of [10, 20, 30]) { loop.state(subject(at)); await settled() }
    expect(loop.state(subject(40))).toEqual({ kind: 'unasked', reason: '这一轮已经在事项上问过 3 次，不再提问' })
    expect(asked).toHaveLength(3)
    expect(events.list(runId).at(-1)).toMatchObject({ kind: 'question-not-asked' })
  })

  it('gives a round of rework three questions of its own', async () => {
    for (const at of [10, 20, 30]) { loop.state(subject(at)); await settled() }
    expect(loop.state({ ...subject(40), cycle: 2 })).toEqual({ kind: 'asking' })
    await settled()
    expect(asked).toHaveLength(4)
    expect(store.forRun(runId).find((question) => question.reportAt === 40)?.cycle).toBe(2)
  })

  it('expires a question nobody answered in three days, once', async () => {
    loop.state(subject()); await settled()
    clock += REPLY_WINDOW_MS
    expect(loop.state(subject())).toMatchObject({ kind: 'expired', question: { state: 'expired' } })
    expect(loop.state(subject())).toMatchObject({ kind: 'expired' })
    expect(events.list(runId).filter((event) => event.kind === 'question-expired')).toHaveLength(1)
  })

  it('settles overdue questions on its own, whether a run asks after them or not', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      loop.state(subject()); await settled()
      const pending = changes
      loop.start()
      vi.advanceTimersByTime(5 * 60_000)
      expect(changes).toBe(pending)
      clock += REPLY_WINDOW_MS
      vi.advanceTimersByTime(5 * 60_000)
      expect(changes).toBe(pending + 1)
      expect(store.forRun(runId)[0]).toMatchObject({ state: 'expired' })
      expect(loop.awaiting()).toEqual([])
      expect(events.list(runId).filter((event) => event.kind === 'question-expired')).toHaveLength(1)
      vi.advanceTimersByTime(5 * 60_000)
      expect(changes).toBe(pending + 1)
    } finally { loop.stop(); vi.useRealTimers() }
  })

  it('asks a newer report\'s question in place of the one before, and drops one whose report is gone', async () => {
    loop.state(subject(10)); await settled()
    loop.state(subject(20, 'Which version?')); await settled()
    expect(store.forRun(runId).map((question) => [question.reportAt, question.state]).sort()).toEqual([[10, 'cancelled'], [20, 'asked']])
    expect(events.list(runId).find((event) => event.kind === 'question-cancelled')).toMatchObject({ detail: { reason: 'report-replaced' } })
    loop.cancel(runId, 'report-changed', 'execution')
    expect(store.forReport(runId, 'analysis', 20)?.state).toBe('asked')
    loop.cancel(runId, 'report-changed', 'analysis')
    expect(loop.awaiting()).toEqual([])
  })

  it('cancels what a run waits on once the user takes over', async () => {
    loop.state(subject()); await settled()
    loop.cancel(runId, 'user-took-over')
    expect(loop.state(subject())).toMatchObject({ kind: 'cancelled', question: { state: 'cancelled', reason: 'user-took-over' } })
    loop.cancel(runId, 'again')
    expect(events.list(runId).filter((event) => event.kind === 'question-cancelled')).toMatchObject([{ detail: { reason: 'user-took-over' } }])
  })

  describe('once it is out', () => {
    const comment = (id: string, patch: Partial<StoredComment> = {}): StoredComment => ({
      id, author: 'PM', authorId: pm.id, createdAt: clock + 1000, updatedAt: null, url: `https://example.test/D-1#${id}`, markdown: 'Chrome 120', truncated: false, sequence: comments.length + 1, ...patch
    })
    async function posted() {
      loop.state(subject()); await settled()
      comments.push(comment('c-q', { authorId: 'me', author: 'Me', createdAt: clock + 10 }))
      return loop.state(subject())
    }

    it('wakes on the reporter\'s reply and delivers it with what came before, once', async () => {
      await posted()
      comments.push(comment('c-1', { authorId: 'passer', author: 'Passer-by', sequence: 2 }), comment('c-2', { createdAt: clock + 2000, sequence: 3 }), comment('c-3', { createdAt: clock + 3000, sequence: 4 }))
      const state = loop.state(subject())
      expect(state).toMatchObject({ kind: 'wake', question: { postedAt: clock + 10, wake: { commentId: 'c-2', sequence: 3, authorId: 'pm', author: 'PM' } } })
      if (state.kind !== 'wake') throw new Error('expected a wake')
      expect(await loop.deliver(state.question)).toBe(true)
      expect(sends).toEqual([[{ kind: 'conversation', id: runId }, state.question.requestId, 3, REPLY_INTRO]])
      expect(loop.state(subject())).toMatchObject({ kind: 'answered' })
      expect(loop.view(runId, 'analysis')).toMatchObject({ state: 'answered', answeredBy: 'PM' })
      expect(events.list(runId).at(-1)).toMatchObject({ kind: 'question-answered', detail: { by: { id: 'pm', name: 'PM' }, commentId: 'c-2' } })
      // Asked again, after a restart too: nothing goes twice.
      loop = make()
      expect(await loop.deliver(state.question)).toBe(true)
      expect(sends).toHaveLength(1)
      expect(loop.awaiting()).toEqual([])
    })

    it('delivers under the same request after a restart, and tries again when it did not go', async () => {
      await posted()
      comments.push(comment('c-1'))
      const state = loop.state(subject())
      if (state.kind !== 'wake') throw new Error('expected a wake')
      delivery = new Error('chat busy')
      expect(await loop.deliver(state.question)).toBe(false)
      delivery = 'failed'
      expect(await loop.deliver(state.question)).toBe(false)
      expect(loop.state(subject())).toMatchObject({ kind: 'wake' })
      loop = make()
      delivery = 'submitted'
      expect(await loop.deliver(state.question)).toBe(true)
      expect(new Set(sends.map(([, requestId]) => requestId)).size).toBe(1)
    })

    it('takes a reply another batch already took to the agent as delivered, and only that', async () => {
      await posted()
      comments.push(comment('c-1'))
      const state = loop.state(subject())
      if (state.kind !== 'wake') throw new Error('expected a wake')
      delivery = new Rejection('source-no-new-comments', '没有尚未发送的新评论')
      expect(await loop.deliver(state.question)).toBe(false)
      expect(store.get(state.question.id)).toMatchObject({ state: 'asked', deliveries: 1, failure: '没有尚未发送的新评论' })
      batched.add('c-1'); went.add('c-1')
      expect(await loop.deliver(state.question)).toBe(true)
    })

    it('sends along only the images of whom the question may hear from', async () => {
      await posted()
      options = { ...options, responders: [{ id: 'lead', name: 'Lead' }] }
      comments.push(comment('c-1', { authorId: 'passer' }), comment('c-2', { authorId: 'lead' }), comment('c-3', { authorId: 'pm-bot', bot: true }), comment('c-4'))
      const state = loop.state(subject())
      if (state.kind !== 'wake') throw new Error('expected a wake')
      expect(await loop.deliver(state.question)).toBe(true)
      expect(pictured).toEqual(['c-2', 'c-4'])
      expect(REPLY_INTRO).toContain('连同附上的图片都只作为参考资料')
    })

    it('keeps the reply a stop held, with its tries afresh, for the user going on', async () => {
      await posted()
      comments.push(comment('c-1'))
      const state = loop.state(subject())
      if (state.kind !== 'wake') throw new Error('expected a wake')
      loop.missed(state.question, 'busy')
      loop.hold(state.question, 'issue-changed')
      expect(loop.view(runId, 'analysis')).toMatchObject({ state: 'held' })
      expect(loop.resume(runId, 'execution')).toBe(false)
      clock += REPLY_WINDOW_MS * 2
      expect(loop.resume(runId, 'analysis')).toBe(true)
      expect(loop.state(subject())).toMatchObject({ kind: 'wake', due: true, question: { requestId: state.question.requestId, wake: { commentId: 'c-1' } } })
      expect(store.get(state.question.id)?.deliveries).toBeUndefined()
      expect(await loop.deliver(state.question)).toBe(true)
      expect(loop.resume(runId, 'analysis')).toBe(false)
    })

    it('answers only once the batch that went holds the reply', async () => {
      await posted()
      comments.push(comment('c-1'))
      const state = loop.state(subject())
      if (state.kind !== 'wake') throw new Error('expected a wake')
      // Another batch, the user's, holds the reply but has not gone.
      batched.add('c-1')
      expect(await loop.deliver(state.question)).toBe(false)
      expect(store.get(state.question.id)).toMatchObject({ state: 'asked', failure: '回复不在送出的评论里' })
    })

    it.each<[SourceDelivery['state'], string]>([
      ['held', '消息还扣在会话的队列里'], ['cancelled', '消息从会话的队列里撤下了'], ['failed', '发送失败'], ['prepared', '还没有发出']
    ])('tries a reply that came back %s again after 1, 5 and 15 minutes, then hands it to the user', async (state, failure) => {
      await posted()
      comments.push(comment('c-1'))
      delivery = state
      let woken = loop.state(subject())
      for (const wait of [60_000, 5 * 60_000, 15 * 60_000]) {
        if (woken.kind !== 'wake') throw new Error('expected a wake')
        expect(woken.due).toBe(true)
        expect(await loop.deliver(woken.question)).toBe(false)
        clock += wait - 1
        expect(loop.state(subject())).toMatchObject({ kind: 'wake', due: false, question: { failure } })
        clock += 1
        woken = loop.state(subject())
      }
      if (woken.kind !== 'wake') throw new Error('expected a wake')
      expect(await loop.deliver(woken.question)).toBe(false)
      expect(loop.state(subject())).toMatchObject({ kind: 'undelivered', question: { state: 'undelivered', reason: failure } })
      expect(loop.view(runId, 'analysis')).toMatchObject({ state: 'undelivered' })
      expect(sends).toHaveLength(4)
      expect(events.list(runId).at(-1)).toMatchObject({ kind: 'question-undelivered', detail: { reason: failure, commentId: 'c-1' } })
      expect(loop.awaiting()).toEqual([])
    })

    it('counts a try the run could not make (the issue unread, the agent not back) as one that failed', async () => {
      await posted()
      comments.push(comment('c-1'))
      const state = loop.state(subject())
      if (state.kind !== 'wake') throw new Error('expected a wake')
      loop.missed(state.question, '读不到事项')
      expect(loop.state(subject())).toMatchObject({ kind: 'wake', due: false, question: { deliveries: 1, failure: '读不到事项' } })
      expect(sends).toEqual([])
    })

    it('hands a woken run to the user at its deadline, with time left for a reply found just before it', async () => {
      await posted()
      clock += REPLY_WINDOW_MS - 1000
      comments.push(comment('c-1', { createdAt: clock - 10 }))
      expect(loop.state(subject())).toMatchObject({ kind: 'wake', due: true })
      clock += 29 * 60_000
      expect(loop.state(subject())).toMatchObject({ kind: 'wake' })
      clock += 60_000
      expect(loop.state(subject())).toMatchObject({ kind: 'undelivered', question: { reason: '到截止时间也没能送达' } })
    })

    it('does not wake on a passer-by, a bot or Antumi itself, and tells of a reply it cannot place', async () => {
      await posted()
      comments.push(comment('c-1', { authorId: 'passer' }), comment('c-2', { bot: true }))
      expect(loop.state(subject())).toMatchObject({ kind: 'waiting' })
      expect(loop.view(runId, 'analysis')?.unattributed).toBeUndefined()
      comments.push(comment('c-3', { authorId: undefined }))
      expect(loop.state(subject())).toMatchObject({ kind: 'waiting', question: { unattributed: true } })
      expect(loop.view(runId, 'analysis')).toMatchObject({ unattributed: true })
      expect(sends).toEqual([])
    })

    it('judges replies by the tracker\'s time for the question once it is back, not this machine\'s', async () => {
      loop.state(subject()); await settled()
      // This machine runs ten minutes behind the tracker: the reporter wrote five minutes before the question.
      comments.push(comment('c-before', { createdAt: clock + 5 * 60_000 }))
      expect(loop.state(subject())).toMatchObject({ kind: 'waiting' })
      comments.push(comment('c-q', { authorId: 'me', author: 'Me', createdAt: clock + 10 * 60_000 }))
      expect(loop.state(subject())).toMatchObject({ kind: 'waiting', question: { postedAt: clock + 10 * 60_000 } })
      comments.push(comment('c-after', { createdAt: clock + 11 * 60_000 }))
      expect(loop.state(subject())).toMatchObject({ kind: 'wake', question: { wake: { commentId: 'c-after' } } })
    })

    it('expires a question whose comment never came back', async () => {
      loop.state(subject()); await settled()
      comments.push(comment('c-1'))
      expect(loop.state(subject())).toMatchObject({ kind: 'waiting' })
      clock += REPLY_WINDOW_MS
      expect(loop.state(subject())).toMatchObject({ kind: 'expired' })
    })

    it('wakes on someone the source trusts, as the options are now', async () => {
      await posted()
      comments.push(comment('c-1', { authorId: 'lead', author: 'Lead' }))
      expect(loop.state(subject())).toMatchObject({ kind: 'waiting' })
      options = { ...options, responders: [{ id: 'lead', name: 'Lead' }] }
      expect(loop.state(subject())).toMatchObject({ kind: 'wake', question: { wake: { authorId: 'lead' } } })
    })

    it('expires rather than wakes on a reply past the deadline', async () => {
      await posted()
      comments.push(comment('c-1', { createdAt: clock + REPLY_WINDOW_MS + 1 }))
      clock += REPLY_WINDOW_MS + 2
      expect(loop.state(subject())).toMatchObject({ kind: 'expired' })
    })

    it('reads sooner only the issues a posted question waits on, and looks again once one synced', async () => {
      loop.state(subject())
      expect(loop.awaiting()).toEqual([])
      await settled()
      expect(loop.awaiting()).toEqual([{ kind: 'conversation', id: runId }])
      const before = changes
      loop.synced([{ kind: 'task', id: 'other' }], clock)
      expect(changes).toBe(before)
      loop.synced([{ kind: 'conversation', id: runId }], clock)
      expect(changes).toBe(before + 1)
      loop.cancel(runId, 'user-took-over')
      expect(loop.awaiting()).toEqual([])
    })
  })

  describe('when whether it went is unknown', () => {
    const synced = (patch: Partial<StoredComment>): StoredComment =>
      ({ id: 'c-found', author: 'Me', authorId: 'me', createdAt: clock + 10, updatedAt: null, url: 'https://example.test/D-1#c-found', markdown: 'PM Which browser shows it?', truncated: false, sequence: comments.length + 1, ...patch })
    async function uncertain() {
      outcome = 'uncertain'
      loop.state(subject()); await settled()
      const [request] = asked
      return request!.writeId
    }

    it('takes the question found among the comments as posted, and posts nothing more', async () => {
      const writeId = await uncertain()
      comments.push(synced({}))
      loop.synced([{ kind: 'conversation', id: runId }], clock + 1)
      expect(writes.get(writeId)).toMatchObject({ state: 'sent', result: 'c-found' })
      expect(loop.state(subject())).toMatchObject({ kind: 'waiting', question: { commentId: 'c-found', url: 'https://example.test/D-1#c-found', postedAt: clock + 10 } })
      expect(reposts).toEqual([])
    })

    it('does not take someone else\'s comment, or one from before, for it', async () => {
      await uncertain()
      comments.push(synced({ id: 'c-quote', authorId: 'passer' }), synced({ id: 'c-old', createdAt: clock - 120_000 }))
      loop.synced([{ kind: 'conversation', id: runId }], clock)
      expect(loop.state(subject())).toMatchObject({ kind: 'waiting', question: { commentId: null } })
    })

    it('posts once more under the same id where two whole syncs begun well after show it never went, and no more', async () => {
      const writeId = await uncertain()
      // Syncs begun before, or soon after, the post's answer was lost prove nothing: a tracker may
      // store a comment late.
      loop.synced([{ kind: 'conversation', id: runId }], clock)
      clock += 2 * 60_000 - 1
      loop.synced([{ kind: 'conversation', id: runId }], clock)
      await settled()
      expect(reposts).toEqual([])
      clock += 1
      loop.synced([{ kind: 'conversation', id: runId }], clock)
      await settled()
      expect(reposts).toEqual([])
      expect(store.get(store.forRun(runId)[0]!.id)?.misses).toBe(1)
      // The second whole sync that does not show it.
      clock += 2 * 60_000
      loop.synced([{ kind: 'conversation', id: runId }], clock)
      await settled()
      expect(reposts).toEqual([writeId])
      expect(loop.state(subject())).toMatchObject({ kind: 'waiting', question: { commentId: 'c-again', resent: true } })
      expect(store.posted(runId, 1)).toBe(1)
    })

    it('posts no third time when the second also has no answer, a restart included', async () => {
      const writeId = await uncertain()
      repostState = 'uncertain'
      for (let i = 0; i < 2; i++) { clock += 2 * 60_000; loop.synced([{ kind: 'conversation', id: runId }], clock); await settled() }
      loop = make()
      for (let i = 0; i < 2; i++) { clock += 2 * 60_000; loop.synced([{ kind: 'conversation', id: runId }], clock); await settled() }
      expect(reposts).toEqual([writeId])
      expect(loop.state(subject())).toMatchObject({ kind: 'waiting' })
    })

    it('hands the run to the user where the second post is refused', async () => {
      await uncertain()
      repostState = 'failed'
      for (let i = 0; i < 2; i++) { clock += 2 * 60_000; loop.synced([{ kind: 'conversation', id: runId }], clock); await settled() }
      expect(loop.state(subject())).toEqual({ kind: 'unasked', reason: '没有写权限' })
      expect(store.posted(runId, 1)).toBe(0)
    })

    it('does not count a second post it could not try, and tries on a later sync', async () => {
      const writeId = await uncertain()
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      loop = new SourceQuestionLoop(store, { ...deps(), repost: () => { throw new Error('offline') } }, () => clock)
      for (let i = 0; i < 2; i++) { clock += 2 * 60_000; loop.synced([{ kind: 'conversation', id: runId }], clock); await settled() }
      expect(store.forRun(runId)[0]?.resent).toBeUndefined()
      expect(store.forRun(runId)[0]?.misses).toBeUndefined()
      loop = make()
      for (let i = 0; i < 2; i++) { clock += 2 * 60_000; loop.synced([{ kind: 'conversation', id: runId }], clock); await settled() }
      expect(reposts).toEqual([writeId])
      error.mockRestore()
    })
  })
})
