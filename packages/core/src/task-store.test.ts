import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MIGRATIONS, TaskStore } from './task-store'
import { applyLegacyMigrations } from './legacy-database'
import { ProjectRegistry } from './project-registry'
import { ConversationStore } from './conversation-store'
import { AgentRunStore } from './agent-run-store'
import { AgentMemoryStore } from './agent-memory-store'
import { ChannelStore } from './channel-store'

function openLegacyConversation(db: DatabaseSync, taskId: string | null = null): string {
  const id = randomUUID()
  db.prepare(`INSERT INTO conversations (id, title, title_locked, agent, workspace_path, managed_workspace, created_at, updated_at, task_id)
    VALUES (?, 'Conversation', 0, 'claude', '/code/app', 0, 0, 0, ?)`).run(id, taskId)
  return id
}

describe('TaskStore migrations', () => {
  let dir: string
  let file: string

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-store-'))
    file = path.join(dir, 'antumi.db')
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('upgrades a version-1 database: the repo moves to its own table', () => {
    const raw = new DatabaseSync(file)
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, 1))
    const insert = raw.prepare(
      `INSERT INTO tasks (id, title, details, status, repo_path, worktree_path, branch, created_at, updated_at)
       VALUES (?, ?, '', ?, ?, ?, ?, 0, 0)`
    )
    insert.run('t1', 'pending', 'pending', null, null, null)
    insert.run('t2', 'pending', 'pending', '/code/app', null, null)
    insert.run('t3', 'done', 'done', '/code/app', '/wt/app/t3', 'antumi/t3')
    raw.close()

    const store = new TaskStore(file)
    const projects = new ProjectRegistry(file)
    expect(projects.recent()).toEqual(['/code/app'])
    projects.close()
    expect(store.list().map((task) => [task.id, task.status, task.repos])).toEqual(
      expect.arrayContaining([
        ['t1', 'pending', []],
        ['t2', 'pending', [{ path: '/code/app', worktreePath: null, branch: null, startRef: null, start: null }]],
        ['t3', 'done', [{ path: '/code/app', worktreePath: '/wt/app/t3', branch: 'antumi/t3', startRef: null, start: null }]]
      ])
    )
    store.close()
  })

  it('saves what another store writes with an update in the same transaction, or neither', () => {
    const store = new TaskStore(file)
    const task = store.create('Fix login')
    const note = (db: DatabaseSync) => { db.prepare("INSERT INTO source_intents(task_id,data) VALUES (?, '{}')").run(task.id) }
    store.update(task.id, { status: 'running' }, { write: note })
    expect(() => store.update(task.id, { status: 'review' }, { write: (db) => { note(db); throw new Error('disk full') } })).toThrow('disk full')
    expect(store.get(task.id)?.status).toBe('running')
    store.close()
    const raw = new DatabaseSync(file)
    expect(raw.prepare('SELECT task_id, next_at FROM source_intents').all()).toEqual([{ task_id: task.id, next_at: 0 }])
    raw.close()
  })

  it('stores repos in order and dependencies alongside', () => {
    const store = new TaskStore(file)
    const a = store.create('A')
    const b = store.create('B')
    const repos = ['/z', '/a'].map((repoPath) => ({ path: repoPath, worktreePath: null, branch: null, startRef: null, start: null }))
    store.update(b.id, { repos, dependsOn: [a.id] })
    expect(store.get(b.id)).toMatchObject({ repos, dependsOn: [a.id] })
    expect(store.dependents(a.id).map((task) => task.id)).toEqual([b.id])
    store.close()
  })

  it('persists channel origins and atomically rejects duplicate messages after reopening', () => {
    const source = {
      channelId: '11111111-1111-4111-8111-111111111111', requestId: '22222222-2222-4222-8222-222222222222',
      conversationId: '33333333-3333-4333-8333-333333333333', platform: 'feishu' as const,
      tenant: 'T1', asker: 'U1', place: 'C1', messageId: 'm1', text: 'Fix login', createdAt: 123
    }
    const original = new TaskStore(file)
    const task = original.create('Login', { details: 'Fix the error', channelSource: source })
    original.close()
    const reopened = new TaskStore(file)
    expect(reopened.channelTask(source)).toMatchObject({ id: task.id, channelSource: source, details: 'Fix the error' })
    expect(() => reopened.create('Duplicate', { channelSource: source })).toThrow()
    expect(reopened.list()).toHaveLength(1)
    expect(reopened.create('Unrelated').channelSource).toBeNull()
    reopened.close()
  })

  it('defaults auto-run off and persists the flag across restarts', () => {
    const store = new TaskStore(file)
    const task = store.create('Later')
    expect(task.autoRun).toBe(false)
    store.update(task.id, { autoRun: true })
    store.close()
    const reopened = new TaskStore(file)
    expect(reopened.get(task.id)?.autoRun).toBe(true)
    expect(reopened.update(task.id, { autoRun: false }).autoRun).toBe(false)
    reopened.close()
  })

  it.each(['auto-run', 'session-imports'])('upgrades the development version 50 with %s without losing records', (feature) => {
    const raw = new DatabaseSync(file)
    applyLegacyMigrations(raw, [...MIGRATIONS.slice(0, 49), MIGRATIONS[feature === 'auto-run' ? 49 : 50] ?? ''])
    raw.exec("INSERT INTO tasks (id, title, status, created_at, updated_at) VALUES ('task', 'Kept task', 'pending', 1, 1)")
    if (feature === 'auto-run') raw.exec("UPDATE tasks SET auto_run = 1 WHERE id = 'task'")
    raw.exec("INSERT INTO conversations (id, title, title_locked, agent, workspace_path, managed_workspace, created_at, updated_at) VALUES ('conversation', 'Imported conversation', 0, 'claude', '/code/app', 0, 1, 1)")
    if (feature === 'session-imports') {
      raw.exec("INSERT INTO session_imports (agent, provider_session_id, conversation_id, imported_through, source_modified_at) VALUES ('claude', 'external-session', 'conversation', 10, 20)")
    }
    raw.close()

    const store = new TaskStore(file)
    expect(store.get('task')).toMatchObject({ title: 'Kept task', autoRun: feature === 'auto-run' })
    store.close()

    const schema = new DatabaseSync(file)
    expect(schema.prepare('PRAGMA user_version').get()?.user_version).toBe(MIGRATIONS.length)
    expect(schema.prepare('SELECT title FROM conversations').get()?.title).toBe('Imported conversation')
    expect(schema.prepare('SELECT * FROM session_imports').all()).toEqual(feature === 'session-imports' ? [{
      agent: 'claude', provider_session_id: 'external-session', conversation_id: 'conversation', imported_through: 10, source_modified_at: 20
    }] : [])
    schema.close()

    const reopened = new TaskStore(file)
    expect(reopened.get('task')?.autoRun).toBe(feature === 'auto-run')
    reopened.close()
  })

  it('round-trips a source and treats an unreadable one as absent', () => {
    const store = new TaskStore(file)
    const task = store.create('A')
    const source = { provider: 'jira', instance: 'default', name: 'Jira', key: 'PROJ-1', url: 'https://acme.atlassian.net/browse/PROJ-1' }
    expect(store.update(task.id, { source }).source).toEqual(source)
    store.close()

    const raw = new DatabaseSync(file)
    raw.prepare('UPDATE tasks SET source = ? WHERE id = ?').run('{not json', task.id)
    raw.close()
    const reopened = new TaskStore(file)
    expect(reopened.get(task.id)?.source).toBeNull()
    reopened.close()
  })

  it('drops what the terminal view left: tasks run there with their runs, terminal stages, and conversations with no other', () => {
    const raw = new DatabaseSync(file)
    raw.exec('PRAGMA foreign_keys = ON')
    const dropTerminal = MIGRATIONS.findIndex((sql) => sql.includes('DROP COLUMN output_offset'))
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, dropTerminal))
    const task = raw.prepare("INSERT INTO tasks (id, title, status, agent, session_id, created_at, updated_at) VALUES (?, ?, ?, 'claude', ?, 0, 0)")
    task.run('terminal-done', 'Ran in a terminal', 'done', 'pty-1')
    task.run('refined', 'Only refined', 'pending', null)
    task.run('chat-task', 'Ran in its chat', 'review', null)
    task.run('waits', 'Waits on the terminal one', 'pending', null)
    raw.prepare("UPDATE tasks SET refine_session_id = 'pty-2', proposal = '{}' WHERE id = 'refined'").run()
    raw.prepare("INSERT INTO task_dependencies (task_id, depends_on) VALUES ('waits', 'terminal-done')").run()
    raw.prepare("INSERT INTO task_repos (task_id, position, path, worktree_path) VALUES ('terminal-done', 0, '/code/app', '/wt/app')").run()
    const runRow = raw.prepare("INSERT INTO agent_runs (id, task_id, kind, view, agent, started_at) VALUES (?, ?, 'run', ?, 'claude', 0)")
    runRow.run('terminal-run', 'terminal-done', 'terminal')
    runRow.run('chat-run', 'chat-task', 'chat')
    const conversation = raw.prepare("INSERT INTO conversations (id, title, title_locked, agent, workspace_path, managed_workspace, session_id, created_at, updated_at, task_id) VALUES (?, ?, 0, 'claude', '/code/app', 0, ?, 0, 0, ?)")
    conversation.run('11111111-1111-4111-8111-111111111111', 'Terminal only', null, null)
    conversation.run('22222222-2222-4222-8222-222222222222', 'Terminal, then chat', 'pty-3', null)
    conversation.run('33333333-3333-4333-8333-333333333333', 'The task chat', null, 'chat-task')
    const stage = raw.prepare("INSERT INTO conversation_stages (id, conversation_id, agent, session_id, started_at, mode) VALUES (?, ?, 'claude', ?, ?, ?)")
    stage.run('aaaaaaaa-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', null, 1, 'tui')
    stage.run('aaaaaaaa-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', null, 1, 'chat')
    stage.run('aaaaaaaa-0000-4000-8000-000000000003', '22222222-2222-4222-8222-222222222222', 'pty-3', 2, 'tui')
    stage.run('aaaaaaaa-0000-4000-8000-000000000004', '33333333-3333-4333-8333-333333333333', null, 1, 'chat')
    raw.prepare("INSERT INTO conversation_messages (conversation_id, stage_id, role, agent, text, event_key, complete, created_at) VALUES ('22222222-2222-4222-8222-222222222222', 'aaaaaaaa-0000-4000-8000-000000000003', 'user', 'claude', 'hi', 'u1', 1, 0)").run()
    raw.close()

    const store = new TaskStore(file)
    const conversations = new ConversationStore(file)
    const runs = new AgentRunStore(file)
    expect(store.list().map((each) => each.id).sort()).toEqual(['chat-task', 'refined', 'waits'])
    expect(store.get('waits')?.dependsOn).toEqual([])
    expect(runs.list().map((each) => each.id)).toEqual(['chat-run'])
    expect(conversations.list().map((each) => [each.title, each.sessionId]).sort()).toEqual([['Terminal, then chat', null], ['The task chat', null]])
    expect(conversations.stages('22222222-2222-4222-8222-222222222222').map((each) => each.id)).toEqual(['aaaaaaaa-0000-4000-8000-000000000002'])
    expect(conversations.messages('22222222-2222-4222-8222-222222222222')).toEqual([])
    const schema = new DatabaseSync(file)
    const columns = (table: string) => schema.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map((row) => String(row.name))
    expect(columns('tasks').filter((name) => ['session_id', 'refine_session_id', 'proposal', 'previous_details', 'last_exit'].includes(name))).toEqual([])
    expect(columns('conversations')).not.toContain('output_offset')
    expect(columns('conversation_stages')).not.toContain('mode')
    expect(columns('agent_runs').filter((name) => name === 'view' || name === 'exit_code')).toEqual([])
    schema.close()
    runs.close()
    conversations.close()
    store.close()
  })

  it('moves the usage-limit resumes still waiting over to scheduled runs, and drops the ones turned off', () => {
    const raw = new DatabaseSync(file)
    raw.exec('PRAGMA foreign_keys = ON')
    const fold = MIGRATIONS.findIndex((sql) => sql.includes('FROM conversation_usage_limits l'))
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, fold))
    raw.prepare(`INSERT INTO conversations (id, title, title_locked, agent, workspace_path, managed_workspace, created_at, updated_at)
      VALUES ('11111111-1111-4111-8111-111111111111', 'Payments', 0, 'claude', '/code/app', 0, 0, 0)`).run()
    raw.prepare(`INSERT INTO scheduled_runs (id, target, title, agent, position, status, created_at, updated_at)
      VALUES ('aaaaaaaa-0000-4000-8000-000000000001', '{"kind":"task","taskId":"t1"}', 'Night', 'claude', 3, 'waiting', 0, 0)`).run()
    const limit = raw.prepare(`INSERT INTO conversation_usage_limits (id, conversation_id, stage_id, item_id, agent, resets_at, continue_at, auto_continue, status, attempts, error, created_at, updated_at)
      VALUES (?, '11111111-1111-4111-8111-111111111111', ?, ?, 'claude', ?, ?, ?, ?, ?, ?, ?, ?)`)
    limit.run('bbbbbbbb-0000-4000-8000-000000000001', 'stage-1', 'limit:1', 1000, 1005, 1, 'waiting', 0, null, 10, 10)
    limit.run('bbbbbbbb-0000-4000-8000-000000000002', 'stage-2', 'limit:2', null, 2000, 1, 'retrying', 1, 'spawn failed', 20, 20)
    limit.run('bbbbbbbb-0000-4000-8000-000000000003', 'stage-3', 'limit:3', 3000, null, 0, 'waiting', 0, null, 30, 30)
    limit.run('bbbbbbbb-0000-4000-8000-000000000004', 'stage-4', 'limit:4', 4000, null, 1, 'continued', 0, null, 40, 40)
    raw.close()

    new TaskStore(file).close()
    const schema = new DatabaseSync(file)
    const runs = schema.prepare('SELECT id, target, title, agent, not_before AS notBefore, check_at AS checkAt, resets_at AS resetsAt, position, status, attempts, error FROM scheduled_runs ORDER BY position').all()
    expect(runs).toEqual([
      expect.objectContaining({ id: 'aaaaaaaa-0000-4000-8000-000000000001', position: 3 }),
      expect.objectContaining({
        id: 'bbbbbbbb-0000-4000-8000-000000000001', title: 'Payments', agent: 'claude', notBefore: 6000, checkAt: 1005, resetsAt: 1000, position: 4, status: 'waiting', attempts: 0, error: null,
        target: JSON.stringify({ kind: 'resume', conversationId: '11111111-1111-4111-8111-111111111111', stageId: 'stage-1', itemId: 'limit:1' })
      }),
      expect.objectContaining({ id: 'bbbbbbbb-0000-4000-8000-000000000002', notBefore: null, checkAt: 2000, position: 5, status: 'starting', attempts: 1, error: 'spawn failed' })
    ])
    expect(schema.prepare("SELECT name FROM sqlite_master WHERE name = 'conversation_usage_limits'").all()).toEqual([])
    schema.close()
  })

  it('keeps a task\'s plan, and finds the conversation that runs it through that conversation', () => {
    const store = new TaskStore(file)
    const conversations = new ConversationStore(file)
    const task = store.create('Chat me')
    expect(task).toMatchObject({ plan: null, conversationId: null })
    const plan = { markdown: '1. Do it', agent: 'claude' as const, approved: false, stageId: 's', requestId: 'r', createdAt: 5 }
    expect(store.update(task.id, { plan }).plan).toEqual(plan)
    const conversation = conversations.create('claude', '/code/app', ['/code/app'], undefined, {}, { id: task.id, title: task.title })
    expect(conversation).toMatchObject({ taskId: task.id, title: 'Chat me', titleLocked: true, planOnly: false })
    expect(store.get(task.id)?.conversationId).toBe(conversation.id)
    expect(conversations.byTask(task.id)?.id).toBe(conversation.id)
    const stage = conversations.startStage(conversation.id, 'claude', null, 0, undefined, true)
    expect(stage.planOnly).toBe(true)
    expect(conversations.get(conversation.id)?.planOnly).toBe(true)
    const moved = conversations.moveWorkspace(conversation.id, '/wt/app', ['/wt/app', '/wt/web'])
    expect(moved).toMatchObject({ workspacePath: '/wt/app', projectPaths: ['/wt/app', '/wt/web'], managedWorkspace: false })
    expect(store.update(task.id, { plan: null }).plan).toBeNull()
    conversations.close()
    store.close()
  })

  it('upgrades a version-7 database: Jira sources gain provider and instance, dismissals follow', () => {
    const raw = new DatabaseSync(file)
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, 7))
    raw
      .prepare(`INSERT INTO tasks (id, title, details, status, source, created_at, updated_at) VALUES (?, ?, ?, 'pending', ?, 0, 0)`)
      .run('t1', 'Bug', '旧的导入内容', JSON.stringify({ kind: 'jira', key: 'PROJ-1', url: 'https://acme.atlassian.net/browse/PROJ-1' }))
    raw.prepare('INSERT INTO dismissed_issues (kind, key, dismissed_at) VALUES (?, ?, ?)').run('jira', 'PROJ-2', 9)
    raw.close()

    const store = new TaskStore(file)
    expect(store.get('t1')).toMatchObject({
      details: '旧的导入内容',
      source: { provider: 'jira', instance: 'default', name: 'Jira', key: 'PROJ-1', url: 'https://acme.atlassian.net/browse/PROJ-1' },
      sourceSnapshot: null
    })
    expect(store.dismissedIssues('jira', 'default')).toEqual(new Set(['PROJ-2']))
    expect(store.dismissedIssues('jira', 'other')).toEqual(new Set())
    store.close()
  })

  it('retains the selected project when upgrading single-project conversations', () => {
    const raw = new DatabaseSync(file)
    // Found by content, so migrations added after it keep this test valid.
    const upgrade = MIGRATIONS.findIndex((sql) => sql.includes('ADD COLUMN project_paths'))
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, upgrade))
    raw.prepare(`INSERT INTO conversations
      (id, title, title_locked, agent, workspace_path, managed_workspace, created_at, updated_at)
      VALUES (?, '旧会话', 0, 'claude', ?, 0, 1, 1)`)
      .run('00000000-0000-4000-8000-000000000001', '/code/project')
    raw.prepare(`INSERT INTO conversations
      (id, title, title_locked, agent, workspace_path, managed_workspace, created_at, updated_at)
      VALUES (?, '无项目', 0, 'codex', ?, 1, 2, 2)`)
      .run('00000000-0000-4000-8000-000000000002', '/antumi/sessions/session/workspace')
    raw.close()
    const tasks = new TaskStore(file)
    const conversations = new ConversationStore(file)
    expect(conversations.get('00000000-0000-4000-8000-000000000001')?.projectPaths).toEqual(['/code/project'])
    expect(conversations.get('00000000-0000-4000-8000-000000000002')?.projectPaths).toEqual([])
    conversations.close()
    tasks.close()
  })

  it('reports missing tables and columns even when the database version is current', () => {
    const raw = new DatabaseSync(file)
    applyLegacyMigrations(raw, MIGRATIONS)
    const id = openLegacyConversation(raw)
    raw.exec('ALTER TABLE conversations DROP COLUMN project_group_path; DROP TABLE agent_groups')
    raw.close()

    expect(() => new TaskStore(file)).toThrow(/user_version=\d+.*missing .*column conversations\.project_group_path.*table agent_groups/)
    const checked = new DatabaseSync(file)
    expect(checked.prepare('SELECT title FROM conversations WHERE id = ?').get(id)?.title).toBe('Conversation')
    checked.close()
  })

  it('adds what a database another build wrote ahead of it is missing', () => {
    const raw = new DatabaseSync(file)
    const withoutCheckpoint = MIGRATIONS.findIndex((sql) => sql.includes('ADD COLUMN checkpoint'))
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, withoutCheckpoint))
    // What the build that wrote it added, and it has no migration here for.
    raw.exec('ALTER TABLE tasks ADD COLUMN handed_off TEXT')
    raw.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`)
    raw.close()

    const store = new TaskStore(file)
    const task = store.create('Orchestrate')
    expect(store.get(task.id)?.checkpoint).toBeNull()
    const checked = new DatabaseSync(file)
    expect(checked.prepare("SELECT name FROM pragma_table_info('tasks') WHERE name = 'handed_off'").get()).toBeDefined()
    // The version stays where the build that wrote it left it.
    expect(checked.prepare('PRAGMA user_version').get()?.user_version).toBe(MIGRATIONS.length + 1)
    checked.close()
    store.close()
  })

  it('rolls back pending migrations if the resulting schema is incomplete', () => {
    const raw = new DatabaseSync(file)
    const before = MIGRATIONS.findIndex((sql) => sql.includes('ADD COLUMN limit_retired'))
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, before))
    const id = openLegacyConversation(raw)
    raw.exec('ALTER TABLE conversations DROP COLUMN project_group_path')
    raw.close()

    expect(() => new TaskStore(file)).toThrow(/missing column conversations\.project_group_path/)
    const checked = new DatabaseSync(file)
    expect(checked.prepare('PRAGMA user_version').get()?.user_version).toBe(before)
    expect(checked.prepare('SELECT title FROM conversations WHERE id = ?').get(id)?.title).toBe('Conversation')
    expect(checked.prepare("SELECT name FROM pragma_table_info('scheduled_runs') WHERE name = 'limit_retired'").get()).toBeUndefined()
    checked.close()
  })

  it('rolls back schema changes if a required data backfill does not take effect', () => {
    const raw = new DatabaseSync(file)
    const before = MIGRATIONS.findIndex((sql) => sql.includes('ADD COLUMN project_paths'))
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, before))
    raw.exec(`INSERT INTO conversations (id, title, title_locked, agent, workspace_path, managed_workspace, created_at, updated_at)
      VALUES ('old', 'Conversation', 0, 'claude', '/code/app', 0, 1, 1);
      CREATE TRIGGER cancel_backfill BEFORE UPDATE ON conversations BEGIN SELECT RAISE(IGNORE); END;`)
    raw.close()

    expect(() => new TaskStore(file)).toThrow(/selected conversation projects were not backfilled/)
    const checked = new DatabaseSync(file)
    expect(checked.prepare('PRAGMA user_version').get()?.user_version).toBe(before)
    expect(checked.prepare("SELECT name FROM pragma_table_info('conversations') WHERE name = 'project_paths'").get()).toBeUndefined()
    checked.close()
  })

  it('adds an empty run record to a database from before runs were kept, leaving its tasks as they were', () => {
    const raw = new DatabaseSync(file)
    const upgrade = MIGRATIONS.findIndex((sql) => sql.includes('CREATE TABLE agent_runs'))
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, upgrade))
    raw.prepare("INSERT INTO tasks (id, title, details, status, agent, created_at, updated_at) VALUES ('t1', 'old', '', 'done', 'codex', 1, 1)").run()
    raw.close()
    const tasks = new TaskStore(file)
    const runs = new AgentRunStore(file)
    expect(tasks.get('t1')?.status).toBe('done')
    // Nothing is made up for work done before: which done tasks were accepted cannot be told apart.
    expect(runs.list()).toEqual([])
    runs.close()
    tasks.close()
  })

  it('gives the agents saved before memory was kept an empty one, on, and leaves them as they were', () => {
    const raw = new DatabaseSync(file)
    const upgrade = MIGRATIONS.findIndex((sql) => sql.includes('CREATE TABLE agent_memories'))
    expect(upgrade).toBeGreaterThan(0)
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, upgrade))
    const id = '11111111-1111-4111-8111-111111111111'
    const profile = JSON.stringify({ id, name: 'Reviewer', agent: 'claude', archivedAt: null, createdAt: 1, updatedAt: 1 })
    raw.prepare('INSERT INTO agent_profiles (id, data) VALUES (?, ?)').run(id, profile)
    raw.close()

    new TaskStore(file).close()
    const schema = new DatabaseSync(file)
    expect(Number(schema.prepare('PRAGMA user_version').get()?.user_version)).toBe(MIGRATIONS.length)
    expect(schema.prepare('SELECT data FROM agent_profiles').all().map((row) => row.data)).toEqual([profile])
    schema.close()
    const memories = new AgentMemoryStore(file)
    expect(memories.list(id)).toEqual([])
    expect(memories.settings(id)).toEqual({ enabled: true, epoch: 0, review: true })
    expect(memories.note('22222222-2222-4222-8222-222222222222')).toBeNull()
    memories.close()
  })

  it('reads the conversations that used the built-in browser before the mark was kept, and those they answer to, as ones outside content reached', () => {
    const raw = new DatabaseSync(file)
    const upgrade = MIGRATIONS.findIndex((sql) => sql.includes('INSERT OR IGNORE INTO conversation_outside_content'))
    expect(upgrade).toBeGreaterThan(MIGRATIONS.findIndex((sql) => sql.includes('CREATE TABLE conversation_outside_content')))
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, upgrade))
    const open = (taskId?: string) => openLegacyConversation(raw, taskId)
    // One that browsed by itself, and one that never did.
    const [browsed, never] = [open(), open()]
    // A delegation two deep whose innermost agent browsed.
    const [caller, child, grandchild] = [open(), open(), open()]
    const delegate = raw.prepare('UPDATE conversations SET parent_conversation_id = ? WHERE id = ?')
    delegate.run(caller, child)
    delegate.run(child, grandchild)
    // A team a conversation called, one of whose members browsed; another member did not.
    const teamCaller = open()
    const leader = open('team-task')
    const [member, quiet] = [open(), open()]
    const run = randomUUID()
    raw.prepare('UPDATE conversations SET squad_run_id = ? WHERE id IN (?, ?)').run(run, member, quiet)
    raw.prepare('INSERT INTO squad_runs (id, task_id, data) VALUES (?, ?, ?)').run(run, 'team-task', JSON.stringify({ leaderConversationId: leader }))
    raw.prepare("INSERT INTO squad_calls (id, parent_id, ref, task_id, data) VALUES (?, ?, 'ref', 'team-task', '{}')").run(randomUUID(), teamCaller)
    const visit = raw.prepare("INSERT INTO browser_history (url, opened_by, title, visited_at, visits) VALUES (?, ?, 'Page', ?, 1)")
    // Pages the user opened name nobody; one opened for a conversation since deleted names no one left.
    const gone = randomUUID()
    for (const [url, by, at] of [['https://a.example/', browsed, 30], ['https://b.example/', browsed, 20], ['https://a.example/', grandchild, 40], ['https://a.example/', member, 50], ['https://a.example/', '', 10], ['https://a.example/', gone, 10]] as const) visit.run(url, by, at)
    raw.close()

    new TaskStore(file).close()
    const memories = new AgentMemoryStore(file)
    const marked = [browsed, grandchild, child, caller, member, leader, teamCaller]
    for (const id of marked) expect(memories.outside(id), id).toBe(true)
    for (const id of [never, quiet, gone]) expect(memories.outside(id), id).toBe(false)
    memories.close()
    const schema = new DatabaseSync(file)
    expect(schema.prepare('SELECT conversation_id AS id, at FROM conversation_outside_content WHERE conversation_id IN (?, ?)').all(browsed, caller).sort((a, b) => Number(a.at) - Number(b.at)))
      .toEqual([{ id: browsed, at: 20 }, { id: caller, at: 40 }])
    expect(Number(schema.prepare('SELECT count(*) AS n FROM conversation_outside_content').get()?.n)).toBe(marked.length)
    schema.close()
  })

  it('keeps the mark of a conversation outside content reached since it was kept, over the same upgrade', () => {
    const raw = new DatabaseSync(file)
    const upgrade = MIGRATIONS.findIndex((sql) => sql.includes('INSERT OR IGNORE INTO conversation_outside_content'))
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, upgrade))
    const id = openLegacyConversation(raw)
    raw.prepare("INSERT INTO browser_history (url, opened_by, title, visited_at, visits) VALUES ('https://a.example/', ?, 'Page', 90, 1)").run(id)
    raw.prepare('INSERT INTO conversation_outside_content (conversation_id, at) VALUES (?, 70)').run(id)
    raw.close()

    new TaskStore(file).close()
    const schema = new DatabaseSync(file)
    expect(schema.prepare('SELECT conversation_id AS id, at FROM conversation_outside_content').all()).toEqual([{ id, at: 70 }])
    schema.close()
  })

  it('reads the entries kept before one could wait to replace another as replacing none', () => {
    const raw = new DatabaseSync(file)
    const upgrade = MIGRATIONS.findIndex((sql) => sql.includes('ADD COLUMN replaces'))
    expect(upgrade).toBeGreaterThan(MIGRATIONS.findIndex((sql) => sql.includes('CREATE TABLE agent_memories')))
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, upgrade))
    const profile = '11111111-1111-4111-8111-111111111111'
    raw.prepare("INSERT INTO agent_memories (id, profile_id, project, text, origin, status, source, created_at, updated_at) VALUES ('3fa91c02', ?, NULL, '用 npm', 'agent', 'pending', NULL, 1, 1)").run(profile)
    raw.close()

    new TaskStore(file).close()
    const memories = new AgentMemoryStore(file)
    expect(memories.list(profile)).toEqual([{ id: '3fa91c02', profileId: profile, project: null, text: '用 npm', origin: 'agent', status: 'pending', source: null, createdAt: 1, updatedAt: 1 }])
    expect(memories.update('3fa91c02', { replaces: 'abcd1234' }).replaces).toBe('abcd1234')
    memories.close()
  })

  it('gives runs and conversations their routine columns, empty on what was there before, and keeps one run per occurrence', () => {
    const raw = new DatabaseSync(file)
    const upgrade = MIGRATIONS.findIndex((sql) => sql.includes('CREATE TABLE routines'))
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, upgrade))
    raw.prepare(`INSERT INTO scheduled_runs (id, target, title, agent, position, status, created_at, updated_at)
      VALUES ('aaaaaaaa-0000-4000-8000-000000000001', '{"kind":"task","taskId":"t1"}', 'Night', 'claude', 1, 'waiting', 0, 0)`).run()
    raw.prepare(`INSERT INTO conversations (id, title, title_locked, agent, workspace_path, managed_workspace, created_at, updated_at)
      VALUES ('11111111-1111-4111-8111-111111111111', 'Payments', 0, 'claude', '/code/app', 0, 0, 0)`).run()
    raw.close()

    new TaskStore(file).close()
    const schema = new DatabaseSync(file)
    expect(Number(schema.prepare('PRAGMA user_version').get()?.user_version)).toBe(MIGRATIONS.length)
    expect(schema.prepare('SELECT routine_id AS routineId, due_at AS dueAt, finished_at AS finishedAt, outcome, seen_at AS seenAt FROM scheduled_runs').get())
      .toEqual({ routineId: null, dueAt: null, finishedAt: null, outcome: null, seenAt: null })
    const occurrence = schema.prepare(`INSERT OR IGNORE INTO scheduled_runs (id, target, title, agent, position, status, routine_id, due_at, created_at, updated_at)
      VALUES (?, '{"kind":"routine","routineId":"bbbbbbbb-0000-4000-8000-000000000001"}', 'Daily', 'claude', 2, 'waiting', 'bbbbbbbb-0000-4000-8000-000000000001', 1000, 0, 0)`)
    expect(occurrence.run('aaaaaaaa-0000-4000-8000-000000000002').changes).toBe(1)
    expect(occurrence.run('aaaaaaaa-0000-4000-8000-000000000003').changes).toBe(0)
    schema.close()

    const conversations = new ConversationStore(file)
    expect(conversations.get('11111111-1111-4111-8111-111111111111')?.routineId).toBeNull()
    const opened = conversations.create('codex', '/code/app', ['/code/app'], '22222222-2222-4222-8222-222222222222', {}, null, { id: 'bbbbbbbb-0000-4000-8000-000000000001', title: '日报 · 10月4日 09:00' })
    expect(opened).toMatchObject({ routineId: 'bbbbbbbb-0000-4000-8000-000000000001', title: '日报 · 10月4日 09:00', titleLocked: true })
    expect(conversations.clearRoutine('bbbbbbbb-0000-4000-8000-000000000001').map((each) => each.id)).toEqual(['22222222-2222-4222-8222-222222222222'])
    expect(conversations.get('22222222-2222-4222-8222-222222222222')?.routineId).toBeNull()
    conversations.close()
  })

  it('keeps existing routines in independent conversation mode on upgrade', () => {
    const raw = new DatabaseSync(file)
    const upgrade = MIGRATIONS.findIndex((sql) => sql.includes('ADD COLUMN conversation_mode'))
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, upgrade))
    raw.prepare("INSERT INTO routines (id, title, schedule, target, created_at, updated_at) VALUES ('routine', 'Daily', '{}', '{}', 1, 1)").run()
    raw.close()
    new TaskStore(file).close()

    const schema = new DatabaseSync(file)
    try {
      expect(schema.prepare('SELECT id, conversation_mode AS mode, conversation_id AS conversationId FROM routines').get())
        .toEqual({ id: 'routine', mode: 'new', conversationId: null })
    } finally { schema.close() }
  })

  it('makes each connection open where its agent had opened chat platforms, and locked everywhere else, leaving the agents as they were', () => {
    const raw = new DatabaseSync(file)
    const upgrade = MIGRATIONS.findIndex((sql) => sql.includes("json_set(data, '$.open'"))
    expect(upgrade).toBeGreaterThan(MIGRATIONS.findIndex((sql) => sql.includes('CREATE TABLE channels')))
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, upgrade))
    const agents = [
      ['open', { permissions: { channels: 'open', mode: 'bypass' } }],
      ['locked', { permissions: { channels: 'locked' } }],
      ['unset', { permissions: { memory: 'direct' } }],
      ['none', { permissions: null }],
      ['before', {}]
    ] as const
    const profiles = agents.map(([name, fields]) => {
      const data = JSON.stringify({ id: name, name, agent: 'claude', audience: 'channels', archivedAt: null, createdAt: 1, updatedAt: 1, ...fields })
      raw.prepare('INSERT INTO agent_profiles (id, data) VALUES (?, ?)').run(name, data)
      return data
    })
    const insert = raw.prepare('INSERT INTO channels (id, profile_id, platform, data, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)')
    const data = JSON.stringify({ enabled: true, projectPaths: [], allowedUsers: ['U1'], allowedPlaces: [], allowDirect: false, dailyPerUser: 20, dailyTotal: 200, maxConcurrent: 2, turnTimeoutSec: 300, tenant: null, tenantName: null, botUserId: null })
    // Two connections of the open agent: both open.
    for (const [id, profile] of [['c-open', 'open'], ['c-open-2', 'open'], ['c-locked', 'locked'], ['c-unset', 'unset'], ['c-none', 'none'], ['c-before', 'before'], ['c-gone', 'gone']] as const) insert.run(id, profile, 'slack', data)
    raw.close()

    new TaskStore(file).close()
    const store = new ChannelStore(file)
    expect(Object.fromEntries(store.channels().map((each) => [each.id, each.open]))).toEqual({
      'c-open': true, 'c-open-2': true, 'c-locked': false, 'c-unset': false, 'c-none': false, 'c-before': false, 'c-gone': false
    })
    store.close()
    const schema = new DatabaseSync(file)
    expect(schema.prepare('SELECT data FROM agent_profiles ORDER BY rowid').all().map((row) => row.data)).toEqual(profiles)
    schema.close()
  })

  it('keeps the issue a conversation looks into, and reads an unreadable one as none', () => {
    new TaskStore(file).close()
    const conversations = new ConversationStore(file)
    const id = '33333333-3333-4333-8333-333333333333'
    expect(conversations.create('claude', '/code/app', ['/code/app'], id).source).toBeNull()
    const issue = { provider: 'github', instance: 'default', name: 'GitHub', key: 'acme/app#12', url: 'https://github.com/acme/app/issues/12' }
    conversations.setSource(id, issue)
    expect(conversations.get(id)?.source).toEqual(issue)
    conversations.close()
    const raw = new DatabaseSync(file)
    raw.prepare('UPDATE conversations SET source = ? WHERE id = ?').run('{"provider":', id)
    raw.close()
    const reopened = new ConversationStore(file)
    expect(reopened.get(id)?.source).toBeNull()
    reopened.close()
  })
})
