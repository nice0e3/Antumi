import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Conversation } from '@antumi/protocol'
import { DelegationDeliveryService, type DelegationEntry, type DelegationResultSource } from './delegation-delivery-service'
import type { ConversationService } from './conversation-service'
import { TaskStore } from './task-store'
import { Rejection } from './rejection'

describe('durable delegation result delivery', () => {
  let root: string
  let tasks: TaskStore
  let delivery: DelegationDeliveryService
  let parent: Conversation
  let chats: Pick<ConversationService, 'get' | 'turnOver' | 'capacityAvailable' | 'resumeDelegation' | 'send' | 'delegationReceipt' | 'agentIdle' | 'awaitingMessage' | 'stop'>
  let now: number
  let entries: DelegationEntry[]
  let acknowledgeFails: boolean
  let accepted: Map<string, string>
  const result = (source: string): DelegationEntry => {
    const id = randomUUID()
    return { source, key: id, version: 1, body: { callId: id, name: source, state: 'review', result: 'done' } }
  }
  const source = (name: string): DelegationResultSource => ({
    name, parents: () => [parent.id], pending: () => entries.filter((entry) => entry.source === name),
    acknowledge: (given) => {
      if (acknowledgeFails) throw new Error('simulated crash after send')
      const ids = new Set(given.map((entry) => entry.key))
      entries = entries.filter((entry) => !ids.has(entry.key))
    }, active: () => false, writing: () => false
  })
  function openDelivery() {
    const service = new DelegationDeliveryService(path.join(root, 'antumi.db'), chats, undefined, () => now)
    service.register(source('agent'))
    service.register(source('squad'))
    return service
  }
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-delegation-delivery-'))
    tasks = new TaskStore(path.join(root, 'antumi.db'))
    parent = Conversation.parse({ id: randomUUID(), title: 'Parent', titleLocked: false, agent: 'claude', workspacePath: root,
      projectPaths: [root], managedWorkspace: false, sessionId: 'session', createdAt: 1, updatedAt: 1, chat: { turn: 'idle' } })
    entries = []; accepted = new Map(); acknowledgeFails = false; now = Date.now()
    chats = { get: () => parent, turnOver: () => true, capacityAvailable: () => true, resumeDelegation: async () => parent,
      send: vi.fn(async (_id, text, _images, _bypass, _interrupt, ref) => { if (ref && !accepted.has(ref)) accepted.set(ref, text); }),
      delegationReceipt: (_id, ref) => accepted.has(ref) ? 'submitted' : null, agentIdle: () => true, awaitingMessage: () => false, stop: vi.fn(async () => parent) }
    delivery = openDelivery()
  })
  afterEach(async () => { await delivery.close(); tasks.close(); rmSync(root, { recursive: true, force: true }) })
  it('sees pending results before the batch exists and clears them after delivery', async () => {
    entries = [result('agent')]
    expect(delivery.hasPending(parent.id)).toBe(true)
    delivery.tick()
    await expect.poll(() => delivery.hasPending(parent.id)).toBe(false)
    expect(accepted.size).toBe(1)
  })
  it('tells a caller what the user said sending a task back as a sentence, without the result field naming it', async () => {
    await delivery.close()
    delivery = openDelivery()
    delivery.register(source('task'))
    const id = randomUUID()
    const body = { kind: 'task', callId: id, name: 'Codex', title: '修登录', state: 'review', result: '改好了', userSentBack: '按钮改成蓝色' }
    entries = [{ source: 'task', key: id, version: 2, body }, result('task')]
    delivery.tick()
    await expect.poll(() => accepted.size).toBe(1)
    const text = [...accepted.values()][0]!
    expect(text).toContain(`任务「修登录」（callId ${id}）：用户验收时打回了它（不是你提的），说：「按钮改成蓝色」`)
    expect(text).not.toContain('userSentBack')
    expect(text).toContain('"result":"改好了"')
  })
  it('keeps the team note out of a plain agent or task result', async () => {
    await delivery.close()
    delivery = openDelivery()
    delivery.register(source('task'))
    entries = [result('agent'), result('task')]
    delivery.tick()
    await expect.poll(() => accepted.size).toBe(1)
    const text = [...accepted.values()][0]!
    expect(text).not.toContain('团队')
    expect(text).toContain('请评估结果并继续原任务。派出的任务交回后由用户验收')
  })
  it('batches agent and team results into one caller turn through the same source interface', async () => {
    entries = [result('agent'), result('squad')]
    delivery.tick()
    await expect.poll(() => accepted.size).toBe(1)
    expect([...accepted.values()][0]).toContain('squad')
    expect([...accepted.values()][0]).toContain('agent')
    expect([...accepted.values()][0]).toContain('团队任务仍待用户验收')
    expect(entries).toEqual([])
    delivery.tick(); await delivery.close()
    expect(accepted.size).toBe(1)
  })
  it('hands members\' questions over in a message of their own, before results, and once across a restart', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    delivery.register(source('agent-question'))
    const callId = randomUUID()
    const asked: DelegationEntry = { source: 'agent-question', key: callId, version: 2,
      body: { kind: 'agent-question', callId, name: 'Reviewer', questionId: randomUUID(), number: 2, question: '用哪个分支？', options: [] } }
    entries = [result('agent'), asked]
    acknowledgeFails = true
    delivery.tick()
    await expect.poll(() => error.mock.calls.length).toBe(1)
    expect([...accepted.keys()]).toEqual([`agent-question:${callId}#2`])
    expect(accepted.get(`agent-question:${callId}#2`)).toContain('antumi_agent_reply')
    // Restarted after it went: acknowledged by its receipt, not sent again; the result follows.
    await delivery.close()
    acknowledgeFails = false
    delivery = openDelivery()
    delivery.register(source('agent-question'))
    now += 2_000
    delivery.tick()
    await expect.poll(() => entries.length).toBe(1)
    expect(accepted.size).toBe(1)
    delivery.tick()
    await expect.poll(() => accepted.size).toBe(2)
    expect([...accepted.keys()][1]).toMatch(/^agent-result:/)
    expect(entries).toEqual([])
    error.mockRestore()
  })
  it('keeps results from a caller something else stopped until it is lifted', async () => {
    let held = true
    delivery.hold(() => held)
    entries = [result('agent')]
    delivery.tick()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(accepted.size).toBe(0)
    held = false
    delivery.tick()
    await expect.poll(() => accepted.size).toBe(1)
  })
  it('replays a frozen batch after restart before including newer results', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    entries = [result('squad')]; acknowledgeFails = true
    delivery.tick()
    await expect.poll(() => error.mock.calls.length).toBe(1)
    const firstRef = [...accepted.keys()][0]!
    const firstText = accepted.get(firstRef)
    await delivery.close()
    entries.push(result('agent')); acknowledgeFails = false
    delivery = openDelivery()
    now += 2_000
    delivery.tick()
    await expect.poll(() => entries.length).toBe(1)
    expect(accepted.size).toBe(1)
    expect(accepted.get(firstRef)).toBe(firstText)
    delivery.tick()
    await expect.poll(() => accepted.size).toBe(2)
    expect(entries).toEqual([])
    error.mockRestore()
  })
  it('holds results while the parent is busy, archived, or has a shared writer', async () => {
    entries = [result('squad')]
    parent.chat = { turn: 'running' }; chats.turnOver = () => false
    delivery.tick(); await new Promise((resolve) => setTimeout(resolve, 20))
    expect(accepted.size).toBe(0)
    parent.chat = { turn: 'idle' }; parent.archivedAt = Date.now()
    delivery.tick(); await new Promise((resolve) => setTimeout(resolve, 20))
    expect(accepted.size).toBe(0)
    parent.archivedAt = null
    delivery.register({ ...source('agent'), writing: () => true })
    delivery.tick(); await new Promise((resolve) => setTimeout(resolve, 20))
    expect(accepted.size).toBe(0)
    delivery.register(source('agent')); delivery.tick()
    await expect.poll(() => accepted.size).toBe(1)
  })
  it('lets an idle caller go while its members work, unless it was woken for a message not yet sent', async () => {
    delivery.register({ ...source('agent'), active: () => true })
    chats.awaitingMessage = () => true
    delivery.tick(); await new Promise((resolve) => setTimeout(resolve, 20))
    expect(chats.stop).not.toHaveBeenCalled()
    chats.awaitingMessage = () => false
    delivery.tick()
    await expect.poll(() => vi.mocked(chats.stop).mock.calls.length).toBe(1)
  })
  it('does not replay an unsent result read while the caller could not resume', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    parent.sessionId = null
    entries = [result('squad')]
    chats.resumeDelegation = async () => { throw new Error('temporarily unavailable') }
    delivery.tick()
    await expect.poll(() => error.mock.calls.length).toBe(1)
    entries = []
    now += 2_000
    chats.resumeDelegation = vi.fn(async () => parent)
    delivery.tick()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(chats.resumeDelegation).not.toHaveBeenCalled()
    expect(accepted.size).toBe(0)
    error.mockRestore()
  })
  it('accepts another outcome source without changing the delivery algorithm', async () => {
    entries = [result('another')]
    delivery.register(source('another')); delivery.tick()
    await expect.poll(() => accepted.size).toBe(1)
    expect(entries).toEqual([])
  })

  it('backs off failures that trigger their own tick, persists the pause and can retry', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      parent.sessionId = null
      entries = [result('squad')]
      const resume = vi.fn(async () => {
        delivery.tick()
        throw new Rejection('session-not-found')
      })
      chats.resumeDelegation = resume
      delivery.tick()
      await expect.poll(() => resume.mock.calls.length).toBe(1)
      await delivery.close()
      delivery = openDelivery()
      now += 1_999
      delivery.tick()
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(resume).toHaveBeenCalledTimes(1)
      for (const [index, delay] of [1, 10_000, 30_000].entries()) {
        now += delay
        delivery.tick()
        await expect.poll(() => resume.mock.calls.length).toBe(index + 2)
      }
      const status = delivery.status(parent.id)
      expect(status).toMatchObject({ state: 'paused', reason: 'session-not-found', callIds: [entries[0]!.key] })
      await delivery.close()
      delivery = openDelivery()
      expect(delivery.status(parent.id)).toEqual(status)
      if (!status) throw new Error('expected a paused batch')
      chats.resumeDelegation = async () => { parent.sessionId = 'restored'; return parent }
      await delivery.resolve(parent.id, status.batchId, 'retry')
      await expect.poll(() => accepted.size).toBe(1)
      expect(delivery.status(parent.id)).toBeNull()
    } finally { error.mockRestore() }
  })

  it('waits out a provider route that is still coming down without counting it', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      parent.sessionId = null
      entries = [result('squad')]
      const resume = vi.fn(async () => { throw new Rejection('provider-route-busy') })
      chats.resumeDelegation = resume
      delivery.tick()
      await expect.poll(() => resume.mock.calls.length).toBe(1)
      // Each pass retries two seconds later, uncounted, and the result waits on without pausing.
      for (let pass = 0; pass < 5; pass++) {
        now += 2_000
        delivery.tick()
        await expect.poll(() => resume.mock.calls.length).toBe(pass + 2)
      }
      expect(delivery.status(parent.id)).toBeNull()
      chats.resumeDelegation = async () => { parent.sessionId = 'restored'; return parent }
      now += 2_000
      delivery.tick()
      await expect.poll(() => accepted.size).toBe(1)
    } finally { error.mockRestore() }
  })

  it('preserves an uncertain batch without relaunching, then acknowledges a late receipt', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      entries = [result('agent'), result('squad')]
      let ref: string | undefined
      const send = vi.fn<ConversationService['send']>(async (_id, _text, _images, _queue, _steer, attempt) => {
        ref = attempt
        throw new Rejection('delivery-uncertain')
      })
      chats.send = send
      delivery.tick()
      await expect.poll(() => delivery.status(parent.id)?.state).toBe('uncertain')
      const status = delivery.status(parent.id)
      expect(status?.callIds).toEqual(entries.map((entry) => entry.key))
      if (!status || !ref) throw new Error('expected an uncertain batch')
      await expect(delivery.resolve(parent.id, status.batchId, 'retry')).rejects.toMatchObject({ reason: 'delegation-delivery-state-changed' })
      const resume = vi.fn(async () => parent)
      chats.resumeDelegation = resume
      parent.sessionId = null
      entries.shift()
      chats.delegationReceipt = (_id, current) => current === ref ? 'uncertain' : null
      await delivery.close()
      delivery = openDelivery()
      delivery.tick()
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(send).toHaveBeenCalledTimes(1)
      expect(resume).not.toHaveBeenCalled()
      expect(delivery.status(parent.id)).toEqual(status)
      chats.delegationReceipt = (_id, current) => current === ref ? 'submitted' : null
      delivery.tick()
      await expect.poll(() => entries.length).toBe(0)
      expect(delivery.status(parent.id)).toBeNull()
      expect(send).toHaveBeenCalledTimes(1)
      expect(resume).not.toHaveBeenCalled()
    } finally { error.mockRestore() }
  })

  it.each(['markHandled', 'alreadyRead'] as const)('unblocks an old in-flight batch with no receipt when %s', async (action) => {
    await delivery.close()
    const old = result('squad')
    const next = result('squad')
    entries = [old, next]
    const id = randomUUID()
    const ref = `agent-result:${old.key}#${old.version}`
    const db = new DatabaseSync(path.join(root, 'antumi.db'))
    try {
      db.prepare('INSERT INTO delegation_deliveries(id, parent_id, data) VALUES (?, ?, ?)')
        .run(id, parent.id, JSON.stringify({ id, parentId: parent.id, entries: [old], text: 'old batch' }))
    } finally { db.close() }
    parent.sessionId = null
    const resume = vi.fn(async () => { parent.sessionId = 'restored'; return parent })
    chats.resumeDelegation = resume
    chats.delegationReceipt = (_id, provided) => provided === ref ? 'uncertain' : null
    delivery = openDelivery()
    delivery.tick()
    await expect.poll(() => delivery.status(parent.id)).toMatchObject({ batchId: id, state: 'uncertain' })
    expect(resume).not.toHaveBeenCalled()
    expect(accepted.size).toBe(0)

    if (action === 'markHandled') {
      await expect(delivery.resolve(parent.id, randomUUID(), 'markHandled')).rejects.toMatchObject({ reason: 'delegation-delivery-state-changed' })
      await delivery.resolve(parent.id, id, 'markHandled')
    } else {
      entries = [next]
      delivery.tick()
    }
    await expect.poll(() => accepted.size).toBe(1)
    expect([...accepted.keys()]).toEqual([`agent-result:${next.key}#${next.version}`])
    expect(entries).toEqual([])
    expect(resume).toHaveBeenCalledTimes(1)
    expect(delivery.status(parent.id)).toBeNull()
  })

  it('wakes a deferred batch by its timer and delivers another parent without waiting for it', async () => {
    vi.useFakeTimers()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const other = { ...parent, id: randomUUID() }
      const first = { ...parent, sessionId: null }
      const messages = [result('squad'), result('squad')]
      const resume = vi.fn(async () => { throw new Rejection('session-not-found') })
      chats.get = (id) => id === first.id ? first : other
      chats.resumeDelegation = resume
      delivery.register({
        ...source('squad'), parents: () => [first.id, other.id],
        pending: (id) => messages.filter((entry, index) => id === [first.id, other.id][index]),
        acknowledge: () => {}
      })
      delivery.tick()
      await vi.advanceTimersByTimeAsync(1)
      expect(resume).toHaveBeenCalledTimes(1)
      expect(accepted.size).toBe(1)
      now += 2_000
      await vi.advanceTimersByTimeAsync(2_001)
      expect(resume).toHaveBeenCalledTimes(2)
    } finally {
      await vi.advanceTimersByTimeAsync(1)
      vi.useRealTimers()
      error.mockRestore()
    }
  })

  it('reports waiting writers without polling and delivers immediately once they release', async () => {
    const changed = vi.fn<(id: string) => void>()
    let blockers = [{ name: 'Developer', roots: [path.join(root, 'project-b')] }]
    await delivery.close()
    delivery = new DelegationDeliveryService(path.join(root, 'antumi.db'), chats, changed, () => now)
    delivery.register({ ...source('agent'), writingBlockers: () => blockers })
    const entry = result('agent')
    entries = [entry]

    delivery.tick()
    await expect.poll(() => delivery.waitingStatus(parent.id)).toEqual({
      callIds: [entry.key],
      reason: 'agent-call-writing',
      writers: [{ name: 'Developer', roots: [path.join(root, 'project-b')] }]
    })
    expect(accepted.size).toBe(0)
    expect(chats.send).not.toHaveBeenCalled()
    expect(changed).toHaveBeenCalledTimes(1)

    // Another tick with the same blockers does not broadcast redundantly or retry send.
    delivery.tick()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(changed).toHaveBeenCalledTimes(1)
    expect(chats.send).not.toHaveBeenCalled()

    // Once the overlapping writer finishes, the next tick clears waiting and delivers immediately.
    blockers = []
    delivery.tick()
    await expect.poll(() => accepted.size).toBe(1)
    expect(delivery.waitingStatus(parent.id)).toBeNull()
    expect(entries).toEqual([])
  })

  it('clears waiting status when pending results are read elsewhere before writers finish', async () => {
    const changed = vi.fn<(id: string) => void>()
    await delivery.close()
    delivery = new DelegationDeliveryService(path.join(root, 'antumi.db'), chats, changed, () => now)
    delivery.register({
      ...source('agent'),
      parents: () => entries.length ? [parent.id] : [],
      writingBlockers: () => [{ name: 'Developer', roots: [path.join(root, 'project-b')] }]
    })
    entries = [result('agent')]

    delivery.tick()
    await expect.poll(() => delivery.waitingStatus(parent.id)?.reason).toBe('agent-call-writing')

    // Simulates the parent reading status explicitly so no pending entries remain.
    entries = []
    delivery.tick()
    await expect.poll(() => delivery.waitingStatus(parent.id)).toBeNull()
  })
})
