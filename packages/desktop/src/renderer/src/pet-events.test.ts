import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Task, type Conversation } from '@antumi/protocol'
import type { CompanionSnapshot } from './pet-companion-state'
import { DesktopPetTarget } from '../../shared/desktop-pet'
import { PetEventTracker, type PetEventOptions } from './pet-events'

const chat = (id: string, patch: Partial<Conversation> = {}): Conversation => ({ id, title: id, titleLocked: false, agent: 'claude', workspacePath: '/w', projectPaths: [], managedWorkspace: true, sessionId: 's', createdAt: 1, updatedAt: 1, lastExit: null, chat: { turn: 'idle' }, ...patch })
const snapshot = (conversations: Conversation[] = [], extra: Partial<CompanionSnapshot> = {}): CompanionSnapshot => ({ tasks: {}, conversations: Object.fromEntries(conversations.map((c) => [c.id, c])), unseen: {}, ...extra })
const request = { requestId: 'req', kind: 'approval' as const, tool: 'Bash', title: 'Build?', open: 1, decisions: ['allow' as const] }
const options: PetEventOptions = { dnd: false, notifyEvents: true, permissionBubbleActive: false, now: 100 }
let tracker: PetEventTracker
beforeEach(() => { tracker = new PetEventTracker() })

describe('pet event tracker', () => {
  it('seeds existing requests and live failures without flooding on connection', () => {
    const state = snapshot([chat('a', { chat: { turn: 'awaiting', request } })], { workFailure: { id: 'old', conversationId: 'a', kind: 'turn' } })
    expect(tracker.update(state, options)).toEqual([])
    expect(tracker.update({ ...state, conversations: { ...state.conversations } }, options)).toEqual([])
    tracker.reset()
    expect(tracker.update(state, options)).toEqual([])
  })
  it('emits permission once per request id and open count with a valid target', () => {
    tracker.update(snapshot([chat('a')]), options)
    const state = snapshot([chat('a', { chat: { turn: 'awaiting', request } })])
    const events = tracker.update(state, options)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ kind: 'permission', dedupeKey: 'request:a:req:1', createdAt: 100, conversationId: 'a', target: { kind: 'conversation', id: 'a' } })
    expect(DesktopPetTarget.safeParse(events[0]?.target).success).toBe(true)
    expect(events[0]?.title).toContain('a')
    expect(tracker.update(snapshot([chat('a', { chat: { turn: 'awaiting', request } })]), options)).toEqual([])
    expect(tracker.update(snapshot([chat('a', { chat: { turn: 'awaiting', request: { ...request, open: 2 } } })]), options)[0]?.dedupeKey).toBe('request:a:req:2')
  })
  it.each([{ dnd: true }, { notifyEvents: false }])('records suppressed events without replaying after %j', (patch) => {
    const idle = snapshot([chat('a')]); tracker.update(idle, options)
    const pending = snapshot([chat('a', { chat: { turn: 'awaiting', request } })])
    expect(tracker.update(pending, { ...options, ...patch })).toEqual([])
    expect(tracker.update(pending, options)).toEqual([])
    tracker.update(idle, options)
    expect(tracker.update(pending, options)).toEqual([])
  })
  it('suppresses interactive permission/question duplicates while retaining completions and failures', () => {
    tracker.update(snapshot([chat('a'), chat('b', { chat: { turn: 'running' } }), chat('c')]), options)
    const state = snapshot([chat('a', { chat: { turn: 'awaiting', request } }), chat('b'), chat('c', { sessionId: null, lastExit: { code: 2, at: 7 } })])
    expect(tracker.update(state, { ...options, permissionBubbleActive: true }).map((e) => e.kind)).toEqual(['completed', 'failed'])
    expect(tracker.update(state, options)).toEqual([])
    tracker.reset(); tracker.update(snapshot([chat('q')]), options)
    expect(tracker.update(snapshot([chat('q', { chat: { turn: 'awaiting', request: { ...request, kind: 'question' } } })]), { ...options, permissionBubbleActive: true })).toEqual([])
  })
  it('reports questions and finishedAsking transitions without duplicate events', () => {
    tracker.update(snapshot([chat('a', { chat: { turn: 'running' } })]), options)
    const asking = snapshot([chat('a', { chat: { turn: 'idle', request: { ...request, kind: 'question', async: true } } })])
    expect(tracker.update(asking, options).map((e) => e.kind)).toEqual(['awaiting_input'])
    expect(tracker.update(asking, options)).toEqual([])
    tracker.reset()
    const question = { ...request, kind: 'question' as const, async: true }
    tracker.update(snapshot([chat('a', { chat: { turn: 'running', request: question } })]), options)
    expect(tracker.update(snapshot([chat('a', { chat: { turn: 'idle', request: question } })]), options)[0]).toMatchObject({ kind: 'awaiting_input', dedupeKey: 'turn-ask:a:s:1' })
  })
  it('reports work failures and crashes once with real conversation targets and failure metadata', () => {
    tracker.update(snapshot([chat('a')]), options)
    const failure = { id: 'fail', conversationId: 'a', kind: 'turn' as const }
    const events = tracker.update(snapshot([chat('a', { sessionId: null, lastExit: { code: 9, at: 99 } })], { workFailure: failure }), options)
    expect(events.map((e) => e.dedupeKey)).toEqual(['crash:a:99', 'workFailure:fail'])
    expect(events[0]).toMatchObject({ failureKey: 'crash:a:99:9', failureKind: 'crash' })
    expect(events[1]).toMatchObject({ failureKey: 'work:fail', failureKind: 'turn' })
    for (const e of events) expect(e.target).toEqual({ kind: 'conversation', id: 'a' })
    expect(tracker.update(snapshot([chat('a', { sessionId: null, lastExit: { code: 9, at: 99 } })], { workFailure: { ...failure } }), options)).toEqual([])

    // Squad member failure routed to a running leader preserves member failureKind and work failureKey.
    const memberFailure = { id: 'work-7', conversationId: 'leader', kind: 'member' as const }
    tracker.update(snapshot([chat('leader', { chat: { turn: 'running' } })]), options)
    const memberEvents = tracker.update(snapshot([chat('leader', { chat: { turn: 'running' } })], { workFailure: memberFailure }), options)
    expect(memberEvents).toHaveLength(1)
    expect(memberEvents[0]).toMatchObject({
      kind: 'failed',
      dedupeKey: 'workFailure:work-7',
      conversationId: 'leader',
      failureKey: 'work:work-7',
      failureKind: 'member'
    })
  })
  it('reports squad delivery only when its task moves from running to review', () => {
    const task = Task.parse({ id: 'task', title: 'Delivery', details: '', status: 'running', repos: [], dependsOn: [], agent: 'claude', squadId: '00000001-0000-4000-8000-000000000000', createdAt: 1, updatedAt: 1 })
    tracker.update(snapshot([], { tasks: { task } }), options)
    const review = snapshot([], { tasks: { task: { ...task, status: 'review', updatedAt: 2 } } })
    expect(tracker.update(review, options)[0]).toMatchObject({ kind: 'completed', dedupeKey: 'task-review:task:2', target: { kind: 'task', id: 'task' } })
    expect(tracker.update(review, options)).toEqual([])
  })
  it('ignores archived and helper conversations and bounds remembered keys', () => {
    tracker.update(snapshot([]), options)
    for (let i = 0; i < 510; i++) tracker.update(snapshot([chat('a', { chat: { turn: 'awaiting', request: { ...request, requestId: String(i) } } })]), options)
    // The oldest key is pruned, so a genuinely repeated old request can be reported again.
    expect(tracker.update(snapshot([chat('a', { chat: { turn: 'awaiting', request: { ...request, requestId: '0' } } })]), options)).toHaveLength(1)
    expect(tracker.update(snapshot([chat('helper', { helperOf: 'a', chat: { turn: 'awaiting', request } }), chat('archived', { archivedAt: 1, chat: { turn: 'awaiting', request } })]), options)).toEqual([])
  })
  it('suppresses foreground viewed conversations without replaying and ignores abandoned task exits', () => {
    const runningTask = Task.parse({ id: 't', title: 'Task', details: '', status: 'running', repos: [], dependsOn: [], agent: 'claude', conversationId: 'tchat', createdAt: 1, updatedAt: 1 })
    tracker.update(snapshot([chat('active', { chat: { turn: 'running' } }), chat('tchat', { taskId: 't', chat: { turn: 'running' } })], { tasks: { t: runningTask } }), options)
    const next = snapshot([
      chat('active', { chat: { turn: 'idle' }, lastTurn: { stageId: 's', id: 'turn1', state: 'completed' } }),
      chat('tchat', { taskId: 't', sessionId: null, lastExit: { code: 137, at: 5 } })
    ], { tasks: { t: { ...runningTask, status: 'abandoned' } } })
    expect(tracker.update(next, { ...options, suppressConversationIds: new Set(['active']) })).toEqual([])
    // Switching away from 'active' later must not replay the already-seen completion.
    expect(tracker.update(next, options)).toEqual([])
  })
})

describe('pet sounds', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('plays quiet short chimes, reuses audio and resumes a suspended context', async () => {
    vi.resetModules()
    const frequencies: number[] = []
    const stops: number[] = []
    const gains: number[] = []
    const disconnect = vi.fn()
    const resume = vi.fn(async () => {})
    const Audio = vi.fn(function () {
      return { currentTime: 0, state: 'suspended', destination: {}, resume,
        createOscillator: () => ({ type: 'sine', frequency: { setValueAtTime: (value: number) => frequencies.push(value) }, connect: vi.fn(), disconnect, start: vi.fn(), stop: (at: number) => stops.push(at), onended: null }),
        createGain: () => ({ gain: { setValueAtTime: vi.fn(), linearRampToValueAtTime: (value: number) => gains.push(value), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn(), disconnect }) }
    })
    vi.stubGlobal('window', { webkitAudioContext: Audio })
    const { playPetSound } = await import('./pet-sound')
    for (const kind of ['completed', 'permission', 'awaiting_input', 'failed'] as const) playPetSound(kind)
    await Promise.resolve()
    expect(Audio).toHaveBeenCalledOnce()
    expect(resume).toHaveBeenCalledTimes(4)
    expect(frequencies).toEqual([523.25, 659.25, 440, 587.33, 440, 587.33, 329.63, 261.63])
    expect(Math.max(...stops)).toBeLessThan(0.35)
    expect(Math.max(...gains)).toBeLessThanOrEqual(0.08)
  })
  it('safely skips missing or unavailable audio', async () => {
    vi.resetModules()
    const { playPetSound } = await import('./pet-sound')
    vi.stubGlobal('window', undefined)
    expect(() => playPetSound('completed')).not.toThrow()
    vi.stubGlobal('window', {})
    expect(() => playPetSound('completed')).not.toThrow()
    vi.stubGlobal('window', { AudioContext: vi.fn(function () { throw new Error('unavailable') }) })
    expect(() => playPetSound('failed')).not.toThrow()
  })
})
