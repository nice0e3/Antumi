import { mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentGroup, AgentProfile } from '@antumi/protocol'
import { AgentProfileService } from './agent-profile-service'
import { AgentProfileStore } from './agent-profile-store'
import { AttachmentStore } from './attachment-store'
import { ConversationService } from './conversation-service'
import { ConversationStore } from './conversation-store'
import { fakeChatDaemon } from './fake-chat-agent'
import { applyLegacyMigrations } from './legacy-database'
import { ProjectRegistry } from './project-registry'
import { MIGRATIONS, TaskStore } from './task-store'

describe('agent groups', () => {
  let root: string
  let db: string
  let tasks: TaskStore
  let conversations: ConversationStore
  let projects: ProjectRegistry
  let store: AgentProfileStore
  let profiles: AgentProfileService
  let changed: AgentProfile[]
  let announced: AgentGroup[][]
  const open = () => {
    tasks = new TaskStore(db); conversations = new ConversationStore(db); projects = new ProjectRegistry(db)
    const chats = new ConversationService(conversations, fakeChatDaemon(), path.join(root, 'sessions'), () => {}, projects, new AttachmentStore(path.join(root, 'attachments')))
    store = new AgentProfileStore(db)
    profiles = new AgentProfileService(store, chats, { profile: (profile) => changed.push(profile), call: () => {}, groups: (groups) => announced.push(groups) })
  }
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-agent-groups-'))
    db = path.join(root, 'antumi.db')
    changed = []; announced = []
    open()
  })
  afterEach(() => {
    store.close(); projects.close(); conversations.close(); tasks.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('creates, renames and lists groups by name, refusing a name taken in any case', () => {
    const review = profiles.saveGroup('  Review ')
    profiles.saveGroup('前端')
    expect(review.name).toBe('Review')
    expect(profiles.groups().map((group) => group.name)).toEqual(['前端', 'Review'])
    expect(() => profiles.saveGroup('review')).toThrow('已有同名分组')
    const renamed = profiles.saveGroup('Audit', review.id)
    expect(renamed).toMatchObject({ id: review.id, name: 'Audit', createdAt: review.createdAt })
    expect(profiles.saveGroup('AUDIT', review.id).name).toBe('AUDIT')
    expect(announced.at(-1)?.map((group) => group.name)).toEqual(['前端', 'AUDIT'])
    expect(() => profiles.saveGroup('Other', crypto.randomUUID())).toThrow('分组不存在')
  })

  it('puts a new profile in the group it was created in, and keeps it there through edits and archiving', () => {
    const group = profiles.saveGroup('Review')
    const reviewer = profiles.save({ name: 'Reviewer', agent: 'claude' }, undefined, group.id)
    expect(reviewer.groupId).toBe(group.id)
    // The editor saves fields only; a group it sends for an existing profile is ignored.
    const edited = profiles.save({ name: 'Senior reviewer', agent: 'claude', instructions: 'Be strict.' }, reviewer.id, null)
    expect(edited).toMatchObject({ name: 'Senior reviewer', groupId: group.id })
    expect(profiles.archive(reviewer.id, true).groupId).toBe(group.id)
    expect(profiles.save({ name: 'Plain', agent: 'claude' }).groupId).toBeNull()
    expect(() => profiles.save({ name: 'Lost', agent: 'claude' }, undefined, crypto.randomUUID())).toThrow('分组不存在')
  })

  it('keeps the group when an import creates a profile under the id it brought', () => {
    const group = profiles.saveGroup('Imported')
    const id = crypto.randomUUID()
    const created = profiles.save({ name: 'Imported agent', agent: 'claude' }, id, group.id, { createWithId: true })
    expect(created).toMatchObject({ id, groupId: group.id })
    expect(store.find(id)?.groupId).toBe(group.id)
  })

  it('moves several profiles at once, announcing only those that moved', () => {
    const group = profiles.saveGroup('Review')
    const a = profiles.save({ name: 'A', agent: 'claude' })
    const b = profiles.save({ name: 'B', agent: 'claude' }, undefined, group.id)
    profiles.archive(a.id, true)
    changed = []
    const moved = profiles.setGroup([a.id, b.id, a.id], group.id)
    expect(moved.map((profile) => [profile.id, profile.groupId])).toEqual([[a.id, group.id], [b.id, group.id], [a.id, group.id]])
    expect(changed.map((profile) => profile.id)).toEqual([a.id])
    profiles.setGroup([a.id, b.id], null)
    expect(store.list().map((profile) => profile.groupId)).toEqual([null, null])
    expect(() => profiles.setGroup([a.id], crypto.randomUUID())).toThrow('分组不存在')
    expect(() => profiles.setGroup([crypto.randomUUID()], null)).toThrow('智能体不存在')
  })

  it('deletes a group, leaving its profiles ungrouped and the others alone', () => {
    const review = profiles.saveGroup('Review')
    const ops = profiles.saveGroup('Ops')
    const a = profiles.save({ name: 'A', agent: 'claude' }, undefined, review.id)
    const b = profiles.save({ name: 'B', agent: 'claude' }, undefined, ops.id)
    changed = []
    profiles.deleteGroup(review.id)
    expect(profiles.groups().map((group) => group.id)).toEqual([ops.id])
    expect(store.get(a.id).groupId).toBeNull()
    expect(store.get(b.id).groupId).toBe(ops.id)
    expect(changed.map((profile) => profile.id)).toEqual([a.id])
    expect(announced.at(-1)?.map((group) => group.id)).toEqual([ops.id])
    expect(() => profiles.deleteGroup(review.id)).toThrow('分组不存在')
  })

  it('upgrades a database saved before groups, its profiles kept and ungrouped', () => {
    store.close(); projects.close(); conversations.close(); tasks.close()
    rmSync(db, { force: true })
    const legacy = new DatabaseSync(db)
    applyLegacyMigrations(legacy, MIGRATIONS.slice(0, -1))
    const id = '00000000-0000-4000-8000-000000000001'
    legacy.prepare('INSERT INTO agent_profiles (id, data) VALUES (?, ?)').run(id, JSON.stringify({ id, name: 'Legacy', agent: 'claude', instructions: 'Old rules.', archivedAt: null, createdAt: 1, updatedAt: 2 }))
    legacy.close()
    open()
    const [saved] = store.list()
    expect(saved).toMatchObject({ id, name: 'Legacy', instructions: 'Old rules.', createdAt: 1, updatedAt: 2 })
    expect(saved?.groupId ?? null).toBeNull()
    expect(profiles.groups()).toEqual([])
    const group = profiles.saveGroup('Old ones')
    expect(profiles.setGroup([id], group.id)[0]?.groupId).toBe(group.id)
  })
})
