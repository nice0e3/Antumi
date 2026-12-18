import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  connectRpc,
  DEFAULT_DISCUSSION_REQUIREMENTS,
  type DiscussionPreset
} from '@antumi/protocol'
import { AttachmentStore } from './attachment-store'
import { ConversationService } from './conversation-service'
import { ConversationStore } from './conversation-store'
import { DiscussionPresetService } from './discussion-preset-service'
import { DiscussionPresetStore } from './discussion-preset-store'
import { DiscussionService } from './discussion-service'
import { fakeChatDaemon } from './fake-chat-agent'
import { applyLegacyMigrations } from './legacy-database'
import { ProjectRegistry } from './project-registry'
import { Rejection } from './rejection'
import { createRpcHandlers } from './rpc-handlers'
import { startRpcServer, type RpcHandlers, type RpcServer } from './rpc-server'
import { SourceService } from './source-service'
import { TaskService } from './task-service'
import { MIGRATIONS, TaskStore } from './task-store'
import { WorktreeService } from './worktree-service'

describe('DiscussionPresetStore & DiscussionPresetService', () => {
  let root: string
  let dbFile: string
  let now: number
  let tasks: TaskStore
  let conversationsStore: ConversationStore
  let projects: ProjectRegistry
  let conversations: ConversationService
  let discussions: DiscussionService
  let presetStore: DiscussionPresetStore
  let presets: DiscussionPresetService
  let emitted: DiscussionPreset[][]
  const servers: RpcServer[] = []

  function buildDiscussions(): void {
    const attachmentsDir = path.join(root, 'attachments')
    mkdirSync(attachmentsDir, { recursive: true })
    const attachments = new AttachmentStore(attachmentsDir)
    const daemon = fakeChatDaemon()
    conversationsStore = new ConversationStore(dbFile)
    projects = new ProjectRegistry(dbFile)
    conversations = new ConversationService(
      conversationsStore,
      daemon,
      path.join(root, 'sessions'),
      () => {},
      projects,
      attachments
    )
    discussions = new DiscussionService(dbFile, {
      conversations,
      attachments,
      events: { changed: () => {}, deleted: () => {}, posts: () => {} }
    })
  }

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-discussion-presets-'))
    dbFile = path.join(root, 'antumi.db')
    now = 1_700_000_000_000
    tasks = new TaskStore(dbFile)
    buildDiscussions()
    emitted = []
    presetStore = new DiscussionPresetStore(dbFile, () => ++now)
    presets = new DiscussionPresetService(
      presetStore,
      (id) => discussions.get(id),
      (list) => emitted.push(list)
    )
  })

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      await server.close()
    }
    presetStore.close()
    discussions.close()
    projects.close()
    conversationsStore.close()
    tasks.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('upgrades a legacy database with existing discussions and saves presets accurately from them', () => {
    // Close default DB and construct a pre-migration database from MIGRATIONS.slice(0, -1).
    presetStore.close()
    discussions.close()
    projects.close()
    conversationsStore.close()
    tasks.close()
    rmSync(dbFile, { force: true })

    const legacyDb = new DatabaseSync(dbFile)
    applyLegacyMigrations(legacyDb, MIGRATIONS.slice(0, -1))
    const discussionId = randomUUID()
    const memberAId = randomUUID()
    const memberBId = randomUUID()
    const formerId = randomUUID()
    const convAId = randomUUID()
    const convBId = randomUUID()
    const convFormerId = randomUUID()

    legacyDb.prepare(
      `INSERT INTO discussions (id, title, topic, format, requirements, project_paths, chair_id, max_rounds, anonymous, state, step, round, last_round, pinned_at, archived_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'done', 'summary', 3, 3, 1000, 2000, 100, 200)`
    ).run(
      discussionId,
      'Legacy PR Review',
      'Should we split the parser?',
      'review',
      null,
      JSON.stringify(['/legacy/repo']),
      memberBId,
      3,
      1
    )
    const insertMember = legacyDb.prepare(
      `INSERT INTO discussion_members (id, discussion_id, position, conversation_id, agent, model_provider, model, effort, name, role, removed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    insertMember.run(memberAId, discussionId, 0, convAId, 'claude', 'anthropic-alt', 'claude-sonnet', 'high', 'Reviewer A', 'Security audit', null)
    insertMember.run(memberBId, discussionId, 1, convBId, 'codex', null, 'gpt-5', 'medium', 'Reviewer A', 'Lead author', null)
    insertMember.run(formerId, discussionId, 2, convFormerId, 'cursor', null, null, null, 'Dropped C', 'Former reviewer', 150)
    legacyDb.prepare(
      `INSERT INTO discussion_posts (id, discussion_id, sequence, round, member_id, kind, text, mentions, topic, delivered, state, error, created_at, updated_at)
       VALUES (?, ?, 1, 1, ?, 'opening', 'Old reply', '[]', 0, '[]', 'done', NULL, 120, 120)`
    ).run(randomUUID(), discussionId, memberAId)
    legacyDb.close()

    // Reopen via TaskStore -> applies migration for discussion_presets without touching existing discussions.
    tasks = new TaskStore(dbFile)
    buildDiscussions()
    presetStore = new DiscussionPresetStore(dbFile, () => ++now)
    presets = new DiscussionPresetService(presetStore, (id) => discussions.get(id))

    const legacyDiscussion = discussions.get(discussionId)
    expect(legacyDiscussion.title).toBe('Legacy PR Review')
    expect(legacyDiscussion.members).toHaveLength(2)
    expect(legacyDiscussion.formerMembers).toHaveLength(1)

    const saved = presets.saveFromDiscussion(discussionId, '架构评审模板', '双模型并发评审')
    expect(saved).toMatchObject({
      name: '架构评审模板',
      description: '双模型并发评审',
      chair: 1,
      format: 'review',
      maxRounds: 3,
      anonymous: true,
      requirements: DEFAULT_DISCUSSION_REQUIREMENTS,
      members: [
        { agent: 'claude', modelProvider: 'anthropic-alt', model: 'claude-sonnet', effort: 'high', name: 'Reviewer A', role: 'Security audit' },
        { agent: 'codex', model: 'gpt-5', effort: 'medium', name: 'Reviewer A', role: 'Lead author' }
      ]
    })
    // Ensure instance-only fields are never stored on presets.
    expect('topic' in saved).toBe(false)
    expect('projectPaths' in saved).toBe(false)
    expect('formerMembers' in saved).toBe(false)
    expect('openingAttachments' in saved).toBe(false)

    const updated = presets.save({ ...saved, description: '更新评审说明' }, saved.id)
    expect(updated.updatedAt).toBeGreaterThan(saved.updatedAt)
    expect(updated).toEqual({ ...saved, description: '更新评审说明', updatedAt: updated.updatedAt })
    expect(presets.list()).toEqual([updated])
  })

  it('creates under a named id only when an import asks for it, and refuses one that was deleted', () => {
    const fields = {
      name: 'Carried over',
      members: [
        { agent: 'claude' as const, name: 'One', role: '' },
        { agent: 'codex' as const, name: 'Two', role: '' }
      ],
      chair: 0
    }
    const id = randomUUID()
    const created = presets.save(fields, id, { createWithId: true })
    expect(created.id).toBe(id)
    presets.delete(id)
    expect(() => presets.save(fields, id)).toThrowError(Rejection)
    const recreated = presets.save(fields, id, { createWithId: true })
    expect(recreated.id).toBe(id)
  })

  it('persists presets across restarts, sorts by updatedAt desc, and enforces validation & unique names', () => {
    const first = presets.save({
      name: 'Code Review',
      description: 'Daily PR check',
      members: [
        { agent: 'claude', name: 'Architect', role: 'System design' },
        { agent: 'codex', modelProvider: 'openai-proxy', model: 'o3', effort: 'high', name: 'Auditor', role: 'Edge cases' }
      ],
      chair: 0,
      format: 'roundtable',
      maxRounds: 2,
      anonymous: false,
      requirements: 'Focus on correctness'
    })
    const second = presets.save({
      name: 'Research Crew',
      members: [
        { agent: 'claude', name: 'Lead', role: 'Synthesize' },
        { agent: 'cursor', name: 'Explorer', role: 'Check files' }
      ],
      chair: 1,
      format: 'research',
      maxRounds: 1,
      anonymous: true,
      requirements: ''
    })
    expect(presets.list().map((p) => p.id)).toEqual([second.id, first.id])

    // Duplicate name (case-insensitive & trimmed) fails.
    expect(() => presets.save({
      name: '  code review  ',
      members: [
        { agent: 'claude', name: 'One', role: '' },
        { agent: 'codex', name: 'Two', role: '' }
      ],
      chair: 0
    })).toThrowError(Rejection)
    try {
      presets.save({
        name: 'code review',
        members: [{ agent: 'claude', name: 'One' }, { agent: 'codex', name: 'Two' }],
        chair: 0
      })
    } catch (error) {
      expect(error).toBeInstanceOf(Rejection)
      if (error instanceof Rejection) expect(error.reason).toBe('discussion-preset-name-taken')
    }

    // Invalid chair maps to a domain Rejection.
    expect(() => presets.save({
      name: 'Bad Chair',
      members: [{ agent: 'claude', name: 'A' }, { agent: 'codex', name: 'B' }],
      chair: 2
    })).toThrowError(/chair/)
    // Existing valid group chats with case-distinct names (Reviewer & reviewer) save cleanly.
    const cased = presets.save({
      name: 'Case Distinct Members',
      members: [{ agent: 'claude', name: 'Reviewer' }, { agent: 'codex', name: 'reviewer' }],
      chair: 1,
      anonymous: true
    })
    expect(cased.members.map((member) => member.name)).toEqual(['Reviewer', 'reviewer'])
    expect(cased.chair).toBe(1)
    expect(cased.anonymous).toBe(true)
    presets.delete(cased.id)

    // Updating the same preset keeps its own name allowed and bumps updatedAt ordering.
    const updatedFirst = presets.save({
      name: 'Code Review',
      description: 'Updated description',
      members: first.members,
      chair: 1,
      format: 'review',
      maxRounds: 4,
      anonymous: true,
      requirements: 'Updated rule'
    }, first.id)
    expect(updatedFirst.id).toBe(first.id)
    expect(updatedFirst.createdAt).toBe(first.createdAt)
    expect(updatedFirst.updatedAt).toBeGreaterThan(second.updatedAt)

    // Simulate process restart by reopening store.
    presetStore.close()
    presetStore = new DiscussionPresetStore(dbFile, () => ++now)
    presets = new DiscussionPresetService(presetStore, (id) => discussions.get(id))

    const readBack = presets.list()
    expect(readBack).toHaveLength(2)
    expect(readBack[0]).toEqual(updatedFirst)
    expect(readBack[1]).toEqual(second)

    presets.delete(second.id)
    expect(presets.list().map((p) => p.id)).toEqual([first.id])
    expect(() => presets.delete(second.id)).toThrowError(Rejection)
  })

  it('exposes discussion-presets feature flag and broadcasts updates over RPC', async () => {
    const worktreesRoot = path.join(root, 'worktrees')
    const attachments = new AttachmentStore(path.join(root, 'attachments'))
    const taskService = new TaskService(tasks, projects, worktreesRoot, () => {}, attachments, conversations)
    const worktrees = new WorktreeService(worktreesRoot, taskService, () => {})
    const sources = new SourceService([], undefined!, undefined!, undefined!, taskService, tasks, attachments, undefined!)
    const makeHandlers = (service?: DiscussionPresetService): RpcHandlers => createRpcHandlers(
      taskService,
      conversations,
      projects,
      undefined!,
      undefined!,
      undefined!,
      sources,
      { store: attachments, uploads: undefined! },
      undefined!,
      worktrees,
      undefined!,
      undefined!,
      undefined!,
      undefined!,
      undefined!,
      undefined!,
      undefined!,
      undefined!,
      undefined!,
      undefined!,
      undefined!,
      discussions,
      undefined!,
      () => {},
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      service
    )

    // Without service: feature flag absent & calls rejected.
    const disabledServer = await startRpcServer({ port: 0, token: 'disabled', handlers: makeHandlers(undefined) })
    servers.push(disabledServer)
    const disabledClient = await connectRpc(`ws://127.0.0.1:${disabledServer.port}/?token=disabled`)
    expect(disabledClient.features).not.toContain('discussion-presets')
    await expect(disabledClient.call('discussionPresets.list', {})).rejects.toMatchObject({ reason: 'discussion-presets-unavailable' })
    disabledClient.close()
    await disabledClient.closed

    // With service: feature flag present, CRUD + notification broadcast work.
    let activeServer: RpcServer | undefined
    const rpcPresets = new DiscussionPresetService(
      presetStore,
      (id) => discussions.get(id),
      (list) => activeServer?.broadcast('discussionPresets.changed', { presets: list })
    )
    activeServer = await startRpcServer({ port: 0, token: 'enabled', handlers: makeHandlers(rpcPresets) })
    servers.push(activeServer)
    const client = await connectRpc(`ws://127.0.0.1:${activeServer.port}/?token=enabled`)
    expect(client.features).toContain('discussion-presets')

    const broadcasts: DiscussionPreset[][] = []
    client.on('discussionPresets.changed', ({ presets: next }) => broadcasts.push(next))

    const created = await client.call('discussionPresets.save', {
      name: 'RPC Preset',
      description: 'Via websocket',
      members: [
        { agent: 'claude', name: 'Alpha', role: 'Design' },
        { agent: 'codex', name: 'Beta', role: 'Critique' }
      ],
      chair: 0,
      format: 'roundtable',
      maxRounds: 2,
      anonymous: false,
      requirements: DEFAULT_DISCUSSION_REQUIREMENTS
    })
    expect(await client.call('discussionPresets.list', {})).toEqual([created])
    await expect(new Promise<void>((resolve) => setTimeout(resolve, 20))).resolves.toBeUndefined()
    expect(broadcasts.at(-1)).toEqual([created])

    // saveFromDiscussion against a missing discussion propagates rejection cleanly over RPC.
    await expect(client.call('discussionPresets.saveFromDiscussion', {
      discussionId: randomUUID(),
      name: 'Missing Source'
    })).rejects.toMatchObject({ reason: 'discussion-not-found' })

    await client.call('discussionPresets.delete', { id: created.id })
    expect(await client.call('discussionPresets.list', {})).toEqual([])
    client.close()
    await client.closed
  })

  it('saves, edits, and reapplies a historical group chat containing Reviewer and reviewer without altering chair or anonymous settings', async () => {
    const db = new DatabaseSync(dbFile)
    const discussionId = randomUUID()
    const memberAId = randomUUID()
    const memberBId = randomUUID()
    db.prepare(
      `INSERT INTO discussions (id, title, topic, format, requirements, project_paths, chair_id, max_rounds, anonymous, state, step, round, last_round, pinned_at, archived_at, created_at, updated_at)
       VALUES (?, 'Case-Distinct Review', 'Review edge cases', 'review', ?, '[]', ?, 3, 1, 'done', 'summary', 3, 3, NULL, NULL, 100, 200)`
    ).run(discussionId, 'Keep case intact', memberBId)
    const insertMember = db.prepare(
      `INSERT INTO discussion_members (id, discussion_id, position, conversation_id, agent, model_provider, model, effort, name, role, removed_at)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, NULL)`
    )
    insertMember.run(memberAId, discussionId, 0, randomUUID(), 'claude', 'Reviewer', 'Primary reviewer')
    insertMember.run(memberBId, discussionId, 1, randomUUID(), 'codex', 'reviewer', 'Secondary reviewer')
    db.close()

    const saved = presets.saveFromDiscussion(discussionId, 'Case Sensitive Team')
    expect(saved.members.map((member) => member.name)).toEqual(['Reviewer', 'reviewer'])
    expect(saved.chair).toBe(1)
    expect(saved.anonymous).toBe(true)

    const updated = presets.save({
      name: saved.name,
      description: 'Updated note',
      members: saved.members,
      chair: saved.chair,
      format: saved.format,
      maxRounds: saved.maxRounds,
      anonymous: saved.anonymous,
      requirements: saved.requirements
    }, saved.id)
    expect(updated.members.map((member) => member.name)).toEqual(['Reviewer', 'reviewer'])
    expect(updated.chair).toBe(1)
    expect(updated.anonymous).toBe(true)
  })
})
