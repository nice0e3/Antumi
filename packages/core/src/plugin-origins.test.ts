import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ChatItem } from '@antumi/protocol'
import { applyLegacyMigrations } from './legacy-database'
import { ConversationStore } from './conversation-store'
import { PluginOrigins } from './plugin-origins'
import { MIGRATIONS, TaskStore } from './task-store'

const user = (ref: string): ChatItem => ({ kind: 'user', id: `u:${ref}`, stageId: 's1', revision: 1, at: 1, text: 'hi', images: [] })
const assistant: ChatItem = { kind: 'assistant', id: 'a1', stageId: 's1', revision: 1, at: 2, text: 'hello', streaming: false }

describe('plugin origins', () => {
  let dir: string
  let file: string
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-plugin-origins-'))
    file = path.join(dir, 'antumi.db')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('loads tasks and conversations from before unchanged, with no plugin', () => {
    const raw = new DatabaseSync(file)
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, -1))
    raw.prepare(`INSERT INTO tasks (id, title, details, status, created_at, updated_at) VALUES ('t1', 'Old', '', 'pending', 1, 1)`).run()
    raw.prepare(`INSERT INTO conversations (id, title, title_locked, agent, workspace_path, managed_workspace, created_at, updated_at)
      VALUES (?, 'Old', 0, 'claude', '/code/app', 0, 1, 1)`).run('00000000-0000-4000-8000-000000000001')
    raw.close()
    const tasks = new TaskStore(file)
    const conversations = new ConversationStore(file)
    try {
      const task = tasks.get('t1')
      expect(task).not.toBeNull()
      expect(task && 'plugin' in task).toBe(false)
      const conversation = conversations.get('00000000-0000-4000-8000-000000000001')
      expect(conversation && 'plugin' in conversation).toBe(false)
      // Made now by the user: no plugin either.
      expect('plugin' in tasks.create('Mine')).toBe(false)
    } finally { tasks.close(); conversations.close() }
  })

  it('keeps the plugin that created a task or opened a conversation', () => {
    const tasks = new TaskStore(file)
    const conversations = new ConversationStore(file)
    try {
      const task = tasks.create('From a plugin', { plugin: 'acme.board' })
      expect(tasks.get(task.id)?.plugin).toBe('acme.board')
      const id = randomUUID()
      conversations.create('claude', '/code/app', ['/code/app'], id)
      conversations.setPlugin(id, 'acme.board')
      expect(conversations.get(id)?.plugin).toBe('acme.board')
    } finally { tasks.close(); conversations.close() }
  })

  it('marks the messages a plugin sent and knows the turns they started', () => {
    new TaskStore(file).close()
    const origins = new PluginOrigins(file)
    try {
      const items = [user('mine'), assistant]
      // Nothing recorded yet: the items go out as they are.
      expect(origins.decorate('c1', items)).toBe(items)
      origins.recordMessage('acme.board', 'c1', 'r1')
      expect(origins.decorate('c1', [user('r1'), user('mine'), assistant])).toEqual([{ ...user('r1'), plugin: 'acme.board' }, user('mine'), assistant])
      expect(origins.decorate('c2', [user('r1')])).toEqual([user('r1')])
      expect(origins.turnPlugin('c1', 'turn:r1')).toBe('acme.board')
      expect(origins.turnPlugin('c1', 'turn:mine')).toBeNull()
      expect(origins.turnPlugin('c1', 'r1')).toBeNull()
      origins.forgetMessage('c1', 'r1')
      expect(origins.messagePlugin('c1', 'r1')).toBeNull()
      origins.recordMessage('acme.board', 'c1', 'r2')
      origins.forgetConversation('c1')
      expect(origins.messagePlugin('c1', 'r2')).toBeNull()
    } finally { origins.close() }
    // Read again after a restart.
    const again = new PluginOrigins(file)
    try {
      again.recordMessage('acme.board', 'c3', 'r3')
    } finally { again.close() }
    const reopened = new PluginOrigins(file)
    try { expect(reopened.turnPlugin('c3', 'turn:r3')).toBe('acme.board') } finally { reopened.close() }
  })
})
