import { describe, expect, it } from 'vitest'
import { Conversation, type ConversationRequest } from '@antumi/protocol'
import { conversationSections, conversationStatus, elapsed, filterConversations, stateWord, turnStart } from './conversation-rows'

const approval: ConversationRequest = { requestId: 'r1', kind: 'approval', tool: 'Bash', title: 'npm test', decisions: ['allow', 'deny'], open: 1 }

const chat = (changes: Record<string, unknown> = {}) => Conversation.parse({
  id: crypto.randomUUID(), title: 'Chat', titleLocked: false, agent: 'codex',
  workspacePath: '/work/app', projectPaths: ['/work/app'], managedWorkspace: false,
  sessionId: 's1', createdAt: 1, updatedAt: 1, ...changes
})

const turn = (state: string) => ({ stageId: 's', id: 't', state })

describe('a conversation row', () => {
  it('reads its state from the turn, the request and how it last stopped', () => {
    const waiting = chat({ chat: { turn: 'awaiting', request: approval } })
    const asking = chat({ chat: { turn: 'idle', request: { ...approval, kind: 'question', tool: null, async: true } } })
    const running = chat({ chat: { turn: 'running', turnStartedAt: 100 } })
    const done = chat({ lastTurn: turn('completed') })
    const failed = chat({ lastTurn: turn('failed') })
    const crashed = chat({ sessionId: null, lastExit: { code: 1, at: 1 } })
    const idle = chat({ lastTurn: turn('interrupted') })
    expect([waiting, asking, running, done, failed, crashed, idle, chat()].map(conversationStatus))
      .toEqual(['waiting', 'waiting', 'running', 'done', 'failed', 'failed', 'idle', 'idle'])
    expect([waiting, asking, running, done, failed, idle].map(stateWord)).toEqual(['approval', 'question', 'working', 'done', 'failed', null])
  })

  it('times a running turn only when the core says when it began', () => {
    expect(turnStart(chat({ chat: { turn: 'running', turnStartedAt: 100 } }))).toBe(100)
    expect(turnStart(chat({ chat: { turn: 'running' } }))).toBeNull()
    expect(turnStart(chat({ chat: { turn: 'idle', turnStartedAt: 100 } }))).toBeNull()
    expect([0, 9_400, 192_000, 3_849_000].map(elapsed)).toEqual(['0:00', '0:09', '3:12', '1:04:09'])
  })

  it('sorts into waiting, pinned, running and the rest, latest first', () => {
    const pinnedOlder = chat({ pinnedAt: 5, updatedAt: 1 })
    const pinnedNewer = chat({ chat: { turn: 'awaiting', request: approval }, pinnedAt: 9, updatedAt: 2 })
    const waiting = chat({ chat: { turn: 'awaiting', request: approval }, updatedAt: 3 })
    const delegating = chat({ delegation: { open: 1, awaiting: 0, writing: false }, updatedAt: 4 })
    const older = chat({ updatedAt: 5 })
    const newer = chat({ lastTurn: turn('completed'), updatedAt: 6 })
    const sections = conversationSections([older, delegating, newer, waiting, pinnedOlder, pinnedNewer])
    // A pinned chat that waits is listed with what waits.
    expect(sections.waiting).toEqual([waiting, pinnedNewer])
    expect(sections.pinned).toEqual([pinnedOlder])
    expect(sections.running).toEqual([delegating])
    expect(sections.recent).toEqual([newer, older])
  })

  it('narrows to a project and a search by title, folder or chat text', () => {
    const app = chat({ title: 'Fix login', projectPaths: ['/work/app'] })
    const docs = chat({ title: 'Write guide', projectPaths: ['/work/docs'] })
    const hit = chat({ title: 'Other', projectPaths: ['/work/app'] })
    const all = [app, docs, hit]
    expect(filterConversations(all, { project: '/work/app', query: '', tasks: {} })).toEqual([app, hit])
    expect(filterConversations(all, { project: null, query: 'DOCS', tasks: {} })).toEqual([docs])
    expect(filterConversations(all, { project: null, query: 'login', hits: new Set([hit.id]), tasks: {} })).toEqual([app, hit])
    expect(filterConversations(all, { project: '/work/docs', query: 'login', tasks: {} })).toEqual([])
  })
})
