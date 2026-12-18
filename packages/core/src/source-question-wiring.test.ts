import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_WRITEBACK, NO_WRITEBACK_OPTIONS, resolveLane, type SourceComment, type SourceCommentOptions, type SourceCommentPage, type SourceDelivery, type SourceSnapshot, type SourceTransitions, type SourceUpdateTarget, type SourceUser, type TaskSource, type WritebackOptions } from '@antumi/protocol'
import { TaskStore } from './task-store'
import { SourceWriteback } from './source-writeback'
import { SourceWritebackStore } from './source-writeback-store'
import { SourceUpdates, type SourceDeliveryReceipt } from './source-updates'
import { SourceUpdateStore } from './source-update-store'
import { SourceQuestionStore } from './source-question-store'
import { REPLY_INTRO, SourceQuestionLoop, type QuestionSubject } from './source-question-loop'
import { SourceRunEvents } from './source-run-events'
import { REPLY_WINDOW_MS } from './source-question'

// The question loop with the real SourceWriteback.ask and SourceUpdates.send behind it, joined as
// main.ts joins them; only the tracker (a plugin's writer and comments) and the chat are stand-ins.

const source: TaskSource = { provider: 'demo', instance: 'default', key: 'D-1', name: 'Demo', url: 'https://example.test/D-1' }
const target: SourceUpdateTarget = { kind: 'conversation', id: 'chat-1' }
const runId = '30000000-0000-4000-8000-000000000001'
const me: SourceUser = { id: 'me', name: 'Me' }
const pm: SourceUser = { id: 'pm', name: 'PM' }

describe('asking on the issue, wired as core runs it', () => {
  let dir: string
  let tasks: TaskStore
  let writebackStore: SourceWritebackStore
  let updateStore: SourceUpdateStore
  let questionStore: SourceQuestionStore
  let events: SourceRunEvents
  let writeback: SourceWriteback
  let updates: SourceUpdates
  let loop: SourceQuestionLoop
  let clock: number
  let options: WritebackOptions
  // The tracker: whether the plugin is there, what it says of the issue, and its comments.
  let connected: boolean
  let facts: SourceTransitions
  let tracker: SourceComment[]
  // The chat: what it was sent, and how a message comes back.
  let chat: SourceDelivery[]
  let receipt: SourceDeliveryReceipt['state']
  let receipts: Map<string, SourceDeliveryReceipt>
  let released: string[]
  let sendBlocker: string | null
  let changes: number

  // Posts to the tracker; lost: stored all the same, Markdown escaped, but the answer never comes back.
  let lost: boolean
  const writer = {
    comments: true, mentions: false,
    transitions: async () => facts,
    transition: async () => ({ status: facts.status, statusCategory: facts.statusCategory }),
    comment: async (markdown: string) => {
      const id = lost ? 'c-late' : `c-${tracker.length + 1}`
      tracker.push({ id, author: me.name, authorId: me.id, createdAt: lost ? clock + 90_000 : clock, updatedAt: null, url: `https://example.test/D-1#${id}`, markdown: lost ? markdown.replace(/\?/g, '\\?') : markdown, truncated: false })
      if (lost) throw new Error('socket hang up')
      return { id, url: `https://example.test/D-1#${id}` }
    }
  }
  const snapshot = (): SourceSnapshot => ({ markdown: 'A defect', images: [], fetchedAt: clock, commentState: { comments: [], checkpoint: { createdAt: 0, ids: [] } } })
  const subject = (updatedAt = 10): QuestionSubject =>
    ({ runId, stage: 'analysis', target, source, report: { text: 'Need the browser.', updatedAt, outcome: 'needs_input', question: 'Which browser shows it? cc @alice' } })
  // Lets posting and sending run, and an issue sync come back.
  const settled = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0)) }
  const sync = async () => { clock += 2 * 60_000; await updates.poll(true); await settled() }
  const reply = (id: string, authorId = pm.id) => tracker.push({ id, author: authorId.toUpperCase(), authorId, createdAt: clock, updatedAt: null, url: `https://example.test/D-1#${id}`, markdown: 'Chrome 120', truncated: false })

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-question-wiring-'))
    const db = path.join(dir, 'core.db')
    tasks = new TaskStore(db)
    writebackStore = new SourceWritebackStore(db)
    updateStore = new SourceUpdateStore(db)
    questionStore = new SourceQuestionStore(db)
    events = new SourceRunEvents(db)
    clock = 1_000_000; options = { ...NO_WRITEBACK_OPTIONS, askOnIssue: true }; connected = true
    facts = { status: 'Open', statusCategory: 'todo', options: [], viewer: me, assignees: [me], reporter: pm }
    tracker = []; chat = []; receipt = 'submitted'; receipts = new Map(); released = []; sendBlocker = null; changes = 0; lost = false

    writeback = new SourceWriteback(writebackStore, {
      writer: () => (connected ? writer : null),
      writebackFor: (_id: string, _instance: string, issue: Pick<SourceTransitions, 'type' | 'scope'>) => ({ ...resolveLane(EMPTY_WRITEBACK, [], [], issue), options }),
      writebackWanted: () => true
    }, { owner: (ref) => ({ target: ref, source, conversationId: ref.id }), lastReply: () => null, changed: () => {} }, () => clock)

    updates = new SourceUpdates(updateStore, { updateConnection: () => (connected ? {
      binding: 'account', supported: true,
      fetch: async () => snapshot(),
      image: async (ref: { id: string; name: string }) => ({ id: `stored-${ref.id}`, name: ref.name, width: 1, height: 1 }),
      comments: async ({ checkpoint }: SourceCommentOptions): Promise<SourceCommentPage> => {
        const comments = tracker.filter((comment) => comment.createdAt > checkpoint.createdAt || (comment.createdAt === checkpoint.createdAt && !checkpoint.ids.includes(comment.id)))
        const createdAt = Math.max(checkpoint.createdAt, ...tracker.map((comment) => comment.createdAt))
        return { comments, continuation: null, checkpoint: { createdAt, ids: tracker.filter((comment) => comment.createdAt === createdAt).map((comment) => comment.id) } }
      }
    } : null) }, {
      owners: () => [{ target, source, snapshot: null, active: true, conversationId: target.id, sendBlocker }],
      snapshot: () => {},
      send: async (_owner, delivery) => {
        chat.push(delivery)
        receipts.set(delivery.ref, { state: receipt })
        return { state: receipt }
      },
      release: async (delivery) => { released.push(delivery.ref); receipts.set(delivery.ref, { state: 'submitted' }); return { state: 'submitted' } },
      receipt: (delivery) => receipts.get(delivery.ref) ?? null,
      changed: () => {}
    }, () => clock)
    updates.initial(target, source, snapshot())

    loop = new SourceQuestionLoop(questionStore, {
      options: () => options,
      ask: (to, request) => writeback.ask(to, request),
      write: (id) => writeback.write(id),
      found: (writeId, comment) => { writeback.questionFound(writeId, comment) },
      repost: (writeId) => writeback.repostQuestion(writeId),
      comments: (to) => updates.comments(to),
      own: (from) => writeback.ownComments(from),
      send: (to, requestId, through, sending) => updates.send(to, requestId, through, sending),
      delivered: (to, commentId) => updates.delivered(to, commentId),
      events,
      changed: () => { changes++ }
    }, () => clock)
    updates.setOwnComments((from) => writeback.ownComments(from))
    updates.setQuestions(loop)
  })
  afterEach(async () => {
    loop.stop(); await updates.close(); writeback.close()
    events.close(); questionStore.close(); updateStore.close(); writebackStore.close(); tasks.close()
    rmSync(dir, { recursive: true, force: true })
  })

  // Asks, and has the question's comment back from the tracker.
  async function asked() {
    expect(loop.state(subject())).toEqual({ kind: 'asking' })
    await settled()
    await sync()
    return loop.state(subject())
  }

  it('asks by name with no live mention, wakes on the reporter\'s reply and hands it to the agent, once', async () => {
    expect(await asked()).toMatchObject({ kind: 'waiting', question: { commentId: 'c-1', postedAt: 1_000_000 } })
    expect(tracker[0]?.markdown).toBe('致 PM：Which browser shows it? cc @​alice')
    // Read every two minutes while it waits; Antumi's own comment is nothing new.
    expect(loop.awaiting()).toEqual([target])
    expect(updates.summary(target).pending).toBe(0)
    reply('c-2', 'passer')
    reply('c-3')
    await sync()
    const woken = loop.state(subject())
    expect(woken).toMatchObject({ kind: 'wake', due: true, question: { wake: { commentId: 'c-3' } } })
    if (woken.kind !== 'wake') throw new Error('expected a wake')
    expect(await loop.deliver(woken.question)).toBe(true)
    expect(chat).toHaveLength(1)
    expect(chat[0]).toMatchObject({ requestId: woken.question.requestId, commentIds: ['c-2', 'c-3'] })
    expect(chat[0]?.text.startsWith(REPLY_INTRO)).toBe(true)
    expect(loop.state(subject())).toMatchObject({ kind: 'answered' })
    expect(await loop.deliver(woken.question)).toBe(true)
    expect(chat).toHaveLength(1)
    expect(loop.awaiting()).toEqual([])
  })

  it('tries again, then gives up, on a source that is not connected, rather than asking for good', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    connected = false
    expect(loop.state(subject())).toEqual({ kind: 'asking' })
    await settled()
    expect(changes).toBe(1)
    for (const wait of [60_000, 5 * 60_000]) { clock += wait; loop.state(subject()); await settled() }
    expect(loop.state(subject())).toEqual({ kind: 'unasked', reason: '没能在事项上提问：来源不支持回写，或还没有连接' })
    expect(tracker).toEqual([])
    error.mockRestore()
  })

  it('lets a reply held in the queue go, under the same request', async () => {
    await asked()
    reply('c-2')
    await sync()
    receipt = 'held'
    const woken = loop.state(subject())
    if (woken.kind !== 'wake') throw new Error('expected a wake')
    expect(await loop.deliver(woken.question)).toBe(false)
    expect(loop.state(subject())).toMatchObject({ kind: 'wake', due: false, question: { failure: '消息还扣在会话的队列里' } })
    clock += 60_000
    expect(await loop.deliver(woken.question)).toBe(true)
    expect(released).toEqual([chat[0]?.ref])
    expect(chat).toHaveLength(1)
  })

  it('hands a reply it cannot send to the user after its tries, saying why', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await asked()
    reply('c-2')
    await sync()
    sendBlocker = '请先通过原有入口继续任务'
    for (const wait of [60_000, 5 * 60_000, 15 * 60_000, 0]) {
      const woken = loop.state(subject())
      if (woken.kind !== 'wake') throw new Error('expected a wake')
      expect(await loop.deliver(woken.question)).toBe(false)
      clock += wait
    }
    expect(loop.state(subject())).toMatchObject({ kind: 'undelivered', question: { reason: '请先通过原有入口继续任务' } })
    expect(chat).toEqual([])
    expect(events.list(runId).at(-1)).toMatchObject({ kind: 'question-undelivered' })
    error.mockRestore()
  })

  it('finds a question whose post had no answer once the tracker has it, and posts nothing more', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    lost = true
    loop.state(subject()); await settled()
    expect(loop.state(subject())).toMatchObject({ kind: 'waiting', question: { posted: true, commentId: null } })
    await sync(); await sync()
    expect(loop.state(subject())).toMatchObject({ kind: 'waiting', question: { commentId: 'c-late' } })
    expect(writeback.write(questionStore.forRun(runId)[0]?.writeId ?? '')).toMatchObject({ state: 'sent', result: 'c-late' })
    expect(tracker).toHaveLength(1)
    clock += REPLY_WINDOW_MS
    loop.sweep()
    expect(loop.awaiting()).toEqual([])
    error.mockRestore()
  })
})
