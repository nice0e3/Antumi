import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PluginManifest, PluginTask, type AgentKind, type Task } from '@antumi/protocol'
import { AttachmentStore } from './attachment-store'
import { ConversationService } from './conversation-service'
import { ConversationStore } from './conversation-store'
import { fakeChatDaemon } from './fake-chat-agent'
import { PluginHost } from './plugin-host'
import { PluginRateLimits } from './plugin-rate-limits'
import { pluginTask, pluginTaskMethods } from './plugin-tasks'
import { ProjectRegistry } from './project-registry'
import { TaskService } from './task-service'
import { taskUserActs } from './task-user-acts'
import { TaskStore } from './task-store'

const manifest = (scopes: string[]) => PluginManifest.parse({
  id: 'acme.board', version: '1.0.0', engines: { antumi: '>=0.1.0' }, entry: { runtime: 'node', main: 'main.mjs' },
  contributes: { sources: [], pages: [{ id: 'p', label: 'P', entry: 'page/index.html' }] }, access: { antumi: scopes.map((scope) => ({ scope })) }
})
const PLUGIN_TASK_KEYS = Object.keys(PluginTask.shape).filter((key) => key !== 'plugin').sort()

describe('plugin tasks', () => {
  let dir: string
  let store: TaskStore
  let service: TaskService
  let host: PluginHost
  let projects: ProjectRegistry
  let conversationsStore: ConversationStore
  let disabled: AgentKind[] = []
  const call = (method: string, params: unknown, scopes = ['tasks:read', 'tasks:write']) => host.call({ manifest: manifest(scopes), signal: AbortSignal.timeout(5000) }, method, params)

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-plugin-tasks-'))
    const database = path.join(dir, 'antumi.db')
    store = new TaskStore(database)
    conversationsStore = new ConversationStore(database)
    projects = new ProjectRegistry(database)
    const attachments = new AttachmentStore(dir)
    const conversations = new ConversationService(conversationsStore, fakeChatDaemon(), path.join(dir, 'sessions'), () => {}, projects, attachments)
    service = new TaskService(store, projects, path.join(dir, 'worktrees'), () => {}, attachments, conversations)
    host = new PluginHost()
    const acts = taskUserActs({ tasks: service, automatic: () => null })
    // As main.ts wires it.
    host.register(pluginTaskMethods({
      list: () => service.list(), find: (id) => service.find(id), profileName: () => null, recentProjects: () => projects.recent(),
      profileAgent: () => null, disabledAgents: () => disabled,
      create: (fields, plugin) => service.create(fields, undefined, undefined, plugin),
      start: (id) => acts.start(id, false),
      complete: (id) => acts.move(id, 'done'),
      limits: new PluginRateLimits()
    }))
  })
  afterEach(() => {
    store.close(); conversationsStore.close(); projects.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('maps a task to the plugin record alone, with nothing of its launch, snapshot, images or chat platform', () => {
    const task: Task = {
      id: 't1', title: 'Fix', slug: 'fix', details: 'Do it', status: 'review',
      repos: [{ path: '/code/app', worktreePath: '/wt/app/t1', branch: 'antumi/fix', startRef: null, start: { ref: 'main', commit: 'abc', note: null, at: 1 } }, { path: '/code/docs', worktreePath: null, branch: null, startRef: null, start: null, reference: true }],
      dependsOn: ['t0'], agent: 'claude', squadId: null, profileId: 'p1', derivedFrom: null, abandonReason: null, attempts: [],
      source: { provider: 'jira', instance: 'work', name: 'Jira', key: 'APP-1', url: 'https://jira.example.test/APP-1', title: 'Broken' },
      sourceSnapshot: { markdown: 'secret issue text', fetchedAt: 1, images: [] },
      channelSource: null, images: [{ id: 'img', name: 'shot.png', width: 1, height: 1 }], awaitingInput: true, conversationId: 'c1',
      plan: null, launch: { permissionMode: 'bypass', model: 'opus', modelProvider: 'my-key' }, createdAt: 1, updatedAt: 2
    } as const satisfies Task
    const mapped = pluginTask(task, (id) => (id === 'p1' ? 'Reviewer' : null))
    expect(mapped).toEqual({
      id: 't1', title: 'Fix', details: 'Do it', status: 'review', agent: 'claude', profileName: 'Reviewer',
      projects: [{ path: '/code/app', branch: 'antumi/fix', worktreePath: '/wt/app/t1', reference: false }, { path: '/code/docs', branch: null, worktreePath: null, reference: true }],
      dependsOn: ['t0'], source: { provider: 'jira', instance: 'work', key: 'APP-1', url: 'https://jira.example.test/APP-1', title: 'Broken' },
      conversationId: 'c1', awaitingInput: true, createdAt: 1, updatedAt: 2
    })
    expect(Object.keys(mapped).sort()).toEqual(PLUGIN_TASK_KEYS)
    expect(JSON.stringify(mapped)).not.toMatch(/bypass|opus|my-key|secret issue|shot\.png/)
    expect(pluginTask({ ...task, plugin: 'acme.board' }, () => null).plugin).toBe('acme.board')
  })

  it('lists in pages, filtered by status', async () => {
    for (const title of ['a', 'b', 'c', 'd', 'e']) service.create({ title })
    service.move(service.list().find((task) => task.title === 'c')!.id, 'done')
    const page = await call('tasks.list', { limit: 2, offset: 2 })
    expect(page).toMatchObject({ result: { total: 5, tasks: [expect.any(Object), expect.any(Object)] } })
    expect(await call('tasks.list', { status: ['done'] })).toMatchObject({ result: { total: 1, tasks: [{ title: 'c', status: 'done' }] } })
    await expect(call('tasks.list', { limit: 201 })).resolves.toMatchObject({ error: { code: 'invalid-params' } })
    await expect(call('tasks.get', { id: 'missing' })).resolves.toMatchObject({ error: { code: 'not-found' } })
  })

  it('creates tasks in recent projects only, keeping which plugin made them', async () => {
    projects.remember(['/code/app'])
    expect(await call('tasks.create', { title: 'Elsewhere', projects: ['/code/other'] })).toEqual({ result: { ok: false, reason: 'project-not-recent', message: expect.any(String) } })
    expect(await call('tasks.create', { title: 'Relative', projects: ['code/app'] })).toMatchObject({ result: { ok: false, reason: 'repo-path-not-absolute' } })
    const created = await call('tasks.create', { title: 'Here', projects: ['/code/app'], agent: 'claude' })
    expect(created).toMatchObject({ result: { ok: true, task: { title: 'Here', status: 'pending', agent: 'claude', plugin: 'acme.board', projects: [{ path: '/code/app' }] } } })
    expect(service.list().find((task) => task.title === 'Here')?.plugin).toBe('acme.board')
    // No mode, model or account can be given: they are not in the params.
    await expect(call('tasks.create', { title: 'Mode', launch: { permissionMode: 'bypass' } })).resolves.toMatchObject({ result: { ok: true } })
    expect(service.list().find((task) => task.title === 'Mode')?.launch).toEqual({})
    // Without tasks:write, nothing is made.
    await expect(call('tasks.create', { title: 'Denied' }, ['tasks:read'])).resolves.toMatchObject({ error: { code: 'access-denied' } })
    expect(service.list().some((task) => task.title === 'Denied')).toBe(false)
  })

  it('refuses a start or a completion where the user\'s own click would be refused, with its reason', async () => {
    const bare = service.create({ title: 'No project', agent: 'claude' })
    expect(await call('tasks.start', { id: bare.id })).toMatchObject({ result: { ok: false, reason: 'missing-repo' } })
    projects.remember(['/code/app'])
    const unassigned = service.create({ title: 'No agent', repos: ['/code/app'] })
    expect(await call('tasks.start', { id: unassigned.id })).toMatchObject({ result: { ok: false, reason: 'missing-agent' } })
    const blocked = service.create({ title: 'Blocked', repos: ['/code/app'], agent: 'claude', dependsOn: [bare.id] })
    expect(await call('tasks.complete', { id: blocked.id })).toMatchObject({ result: { ok: true, task: { status: 'done' } } })
    expect(await call('tasks.complete', { id: blocked.id })).toMatchObject({ result: { ok: false, reason: 'invalid-transition' } })
    expect(await call('tasks.start', { id: blocked.id })).toMatchObject({ result: { ok: false, reason: 'not-pending' } })
    await expect(call('tasks.start', { id: 'missing' })).resolves.toMatchObject({ error: { code: 'not-found' } })
  })

  it('answers a write with the task whole only where the plugin may read tasks', async () => {
    projects.remember(['/code/app'])
    const write = ['tasks:write']
    const users = service.create({ title: 'The user\'s', repos: ['/code/app'], agent: 'claude' })
    expect(await call('tasks.complete', { id: users.id }, write)).toEqual({ result: { ok: true, id: users.id, status: 'done' } })
    // How a write fails says nothing of a task it may not read: gone and refused answer alike.
    const refused = await call('tasks.complete', { id: users.id }, write)
    expect(refused).toEqual({ result: { ok: false, reason: 'task-unavailable', message: expect.any(String) } })
    expect(await call('tasks.start', { id: 'missing' }, write)).toEqual({ result: { ok: false, reason: 'task-unavailable', message: expect.any(String) } })
    // Its own task tells it why, still without the task whole.
    await call('tasks.create', { title: 'Mine', projects: ['/code/app'] }, write)
    const own = service.list().find((task) => task.title === 'Mine')!.id
    expect(await call('tasks.start', { id: own }, write)).toMatchObject({ result: { ok: false, reason: 'missing-agent' } })
    expect(await call('tasks.complete', { id: own }, write)).toEqual({ result: { ok: true, id: own, status: 'done' } })
    // With tasks:read, the task comes whole.
    const read = service.create({ title: 'Read', repos: ['/code/app'], agent: 'claude' })
    expect(await call('tasks.complete', { id: read.id })).toMatchObject({ result: { ok: true, id: read.id, status: 'done', task: { title: 'Read', status: 'done' } } })
  })

  it('gives no task to an agent the user turned off', async () => {
    disabled = ['codex']
    try {
      expect(await call('tasks.create', { title: 'Off', agent: 'codex' })).toEqual({ result: { ok: false, reason: 'agent-disabled', message: expect.any(String) } })
      expect(service.list().some((task) => task.title === 'Off')).toBe(false)
      expect(await call('tasks.create', { title: 'On', agent: 'claude' })).toMatchObject({ result: { ok: true } })
    } finally { disabled = [] }
  })

  it('holds a plugin to 60 new tasks an hour', async () => {
    for (let index = 0; index < 60; index++) await call('tasks.create', { title: `t${index}` })
    await expect(call('tasks.create', { title: 'one more' })).resolves.toMatchObject({ error: { code: 'rate-limited' } })
  })
})
