import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AgentMemoryStore } from './agent-memory-store'
import { TaskStore } from './task-store'

const PROFILE = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const CONVERSATION = '33333333-3333-4333-8333-333333333333'

describe('AgentMemoryStore', () => {
  let root: string
  let tasks: TaskStore
  let clock: number
  let store: AgentMemoryStore
  const entry = (text: string, profileId = PROFILE) => store.add({ profileId, project: null, text, origin: 'agent', status: 'active', source: null })

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-memory-store-'))
    const database = path.join(root, 'antumi.db')
    tasks = new TaskStore(database)
    clock = 1000
    store = new AgentMemoryStore(database, () => clock)
  })

  afterEach(() => {
    store.close()
    tasks.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('keeps each agent\'s entries apart, oldest first, under ids short enough to quote', () => {
    const first = entry('先跑测试')
    clock = 2000
    const second = store.add({ profileId: PROFILE, project: '/code/app', text: '用 pnpm', origin: 'caller', status: 'pending', source: { conversationId: CONVERSATION, callId: 'call-1' } })
    entry('别人的', OTHER)
    expect(first.id).toMatch(/^[0-9a-f]{8}$/)
    expect(store.list(PROFILE)).toEqual([
      { id: first.id, profileId: PROFILE, project: null, text: '先跑测试', origin: 'agent', status: 'active', source: null, createdAt: 1000, updatedAt: 1000 },
      { id: second.id, profileId: PROFILE, project: '/code/app', text: '用 pnpm', origin: 'caller', status: 'pending', source: { conversationId: CONVERSATION, callId: 'call-1' }, createdAt: 2000, updatedAt: 2000 }
    ])
    expect(store.list(OTHER).map((each) => each.text)).toEqual(['别人的'])
  })

  it('rewrites an entry in place, and says when one is gone', () => {
    const first = entry('先跑测试')
    clock = 3000
    expect(store.update(first.id, { text: '先跑 pnpm test', status: 'pending', origin: 'user' }))
      .toMatchObject({ id: first.id, text: '先跑 pnpm test', status: 'pending', origin: 'user', project: null, createdAt: 1000, updatedAt: 3000 })
    // A change within the same millisecond still reads as one.
    expect(store.update(first.id, { text: '先跑 pnpm test 和 lint' }).updatedAt).toBe(3001)
    store.remove(first.id)
    expect(store.find(first.id)).toBeNull()
    expect(() => store.get(first.id)).toThrow(expect.objectContaining({ reason: 'memory-not-found' }))
    expect(() => store.update(first.id, { text: 'x' })).toThrow(expect.objectContaining({ reason: 'memory-not-found' }))
  })

  it('keeps which entry a waiting one is to replace, and puts it in that entry\'s place in one step', () => {
    const kept = entry('用 pnpm')
    const waiting = store.add({ profileId: PROFILE, project: null, text: '用 npm', origin: 'agent', status: 'pending', source: null, replaces: kept.id })
    expect(waiting.replaces).toBe(kept.id)
    expect(store.get(kept.id)).not.toHaveProperty('replaces')
    // A change that says nothing of it leaves it.
    expect(store.update(waiting.id, { text: '用 yarn' }).replaces).toBe(kept.id)
    const accepted = store.update(waiting.id, { status: 'active', replaces: null }, kept.id)
    expect(accepted).toMatchObject({ id: waiting.id, status: 'active', text: '用 yarn' })
    expect(accepted).not.toHaveProperty('replaces')
    expect(store.list(PROFILE).map((each) => each.id)).toEqual([waiting.id])
    // Neither goes when the change cannot be made.
    const other = entry('先跑测试')
    expect(() => store.update('gone', { status: 'active' }, other.id)).toThrow(expect.objectContaining({ reason: 'memory-not-found' }))
    expect(store.find(other.id)).not.toBeNull()
  })

  it('is on, at epoch 0, for an agent nothing was ever set for, and keeps the switch and the epoch apart', () => {
    expect(store.settings(PROFILE)).toEqual({ enabled: true, epoch: 0, review: true })
    store.setEnabled(PROFILE, false)
    expect(store.settings(PROFILE)).toEqual({ enabled: false, epoch: 0, review: true })
    entry('先跑测试')
    entry('别人的', OTHER)
    expect(store.clear(PROFILE)).toEqual({ enabled: false, epoch: 1, review: true })
    expect(store.clear(PROFILE)).toEqual({ enabled: false, epoch: 2, review: true })
    store.setEnabled(PROFILE, true)
    expect(store.settings(PROFILE)).toEqual({ enabled: true, epoch: 2, review: true })
    expect(store.list(PROFILE)).toEqual([])
    // Clearing one agent's memory is no other's business.
    expect(store.list(OTHER)).toHaveLength(1)
    expect(store.clear(OTHER)).toEqual({ enabled: true, epoch: 1, review: true })
  })

  it('keeps the note a conversation was last given, one per conversation, until the conversation goes', () => {
    expect(store.note(CONVERSATION)).toBeNull()
    store.saveNote({ conversationId: CONVERSATION, providerSessionId: null, epoch: 0, builtAt: 1000, note: '<agent_memory>…' })
    store.saveNote({ conversationId: CONVERSATION, providerSessionId: 'session-2', epoch: 1, builtAt: 2000, note: '<agent_memory>new' })
    expect(store.note(CONVERSATION)).toEqual({ conversationId: CONVERSATION, providerSessionId: 'session-2', epoch: 1, builtAt: 2000, note: '<agent_memory>new', known: null })
    // With the entries its session knows, kept beside it.
    const known = [{ id: 'abc', line: '[abc] (通用) 结论先行' }]
    store.saveNote({ conversationId: CONVERSATION, providerSessionId: 'session-2', epoch: 1, builtAt: 3000, note: '<agent_memory>new', known })
    expect(store.note(CONVERSATION)?.known).toEqual(known)
    store.dropNote(CONVERSATION)
    expect(store.note(CONVERSATION)).toBeNull()
  })

  it('keeps the review\'s switch apart from the memory\'s, and the words a proposal was drawn from', () => {
    store.setReview(PROFILE, false)
    expect(store.settings(PROFILE)).toEqual({ enabled: true, epoch: 0, review: false })
    store.setEnabled(PROFILE, false)
    expect(store.settings(PROFILE)).toEqual({ enabled: false, epoch: 0, review: false })
    const proposal = store.add({ profileId: PROFILE, project: null, text: '测试用真库', origin: 'review', status: 'pending', source: null, quote: '以后都要连真库跑' })
    expect(store.get(proposal.id)).toMatchObject({ origin: 'review', quote: '以后都要连真库跑' })
    expect(store.update(proposal.id, { quote: null }).quote).toBeUndefined()
    expect(entry('先跑测试').quote).toBeUndefined()
  })

  it('keeps the newest of what the user deleted of the review\'s proposals, each once', () => {
    for (let index = 0; index < 55; index++) {
      clock += 1
      store.dismiss(PROFILE, `提议 ${index}`)
    }
    clock += 1
    store.dismiss(PROFILE, '提议 54')
    store.dismiss(OTHER, '别人的')
    const dismissed = store.dismissed(PROFILE)
    expect(dismissed).toHaveLength(50)
    expect(dismissed.slice(0, 2)).toEqual(['提议 54', '提议 53'])
    expect(dismissed).not.toContain('提议 4')
    expect(store.dismissed(OTHER)).toEqual(['别人的'])
  })

  it('keeps which conversations outside content reached, for whoever opens the database next, until the conversation goes', () => {
    expect(store.outside(CONVERSATION)).toBe(false)
    store.markOutside(CONVERSATION)
    store.markOutside(CONVERSATION)
    expect(store.outside(CONVERSATION)).toBe(true)
    expect(store.outside(OTHER)).toBe(false)
    // As core finds it after a restart.
    const reopened = new AgentMemoryStore(path.join(root, 'antumi.db'))
    expect(reopened.outside(CONVERSATION)).toBe(true)
    reopened.close()
    store.dropOutside(CONVERSATION)
    expect(store.outside(CONVERSATION)).toBe(false)
  })
})
