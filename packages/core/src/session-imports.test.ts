import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Transcript, TranscriptSummary } from './agent-transcripts'
import { AttachmentStore } from './attachment-store'
import { ConversationService, type ConversationEvent } from './conversation-service'
import { ConversationStore } from './conversation-store'
import { fakeChatDaemon } from './fake-chat-agent'
import { ProjectRegistry } from './project-registry'
import { SessionImports, scratchRoots } from './session-imports'
import { TaskStore } from './task-store'

const SESSION = '0b6c1f9e-6a7d-4d0e-9f43-2a51c3e1b001'

// A turn of the session as its transcript gives it: the prompt, the reply, the turn closing.
function turn(ref: string, at: number, prompt: string, reply: string): Transcript {
  return {
    entries: [
      { at, item: { id: `u:${ref}`, kind: 'user', text: prompt, images: [] } },
      { at: at + 1, item: { id: `c:${ref}:0`, kind: 'assistant', text: reply, streaming: false } },
      { at: at + 1, item: { id: `turn:${ref}`, kind: 'turn', state: 'completed', error: null, durationMs: 1, usage: null, providerRef: `${ref}-reply` } }
    ],
    messages: [{ at, role: 'user', text: prompt, ref }, { at: at + 1, role: 'assistant', text: reply, ref }]
  }
}
const joined = (...parts: Transcript[]): Transcript => ({ entries: parts.flatMap((part) => part.entries), messages: parts.flatMap((part) => part.messages) })

describe('SessionImports', () => {
  let root: string
  let project: string
  let tasks: TaskStore
  let store: ConversationStore
  let projects: ProjectRegistry
  let daemon: ReturnType<typeof fakeChatDaemon>
  let service: ConversationService
  let events: ConversationEvent[]
  let summaries: TranscriptSummary[]
  let transcripts: Map<string, Transcript>
  let imports: SessionImports
  let now: number

  const summary = (sessionId: string, extra: Partial<TranscriptSummary> = {}): TranscriptSummary =>
    ({ sessionId, cwd: project, title: 'Fix the build', named: false, firstPrompt: 'Fix the build', startedAt: 1, modifiedAt: 1_000, file: sessionId, ...extra })
  const git = (...args: string[]) => execFileSync('git', ['-C', project, '-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], { stdio: 'pipe' })

  function addWorktrees(...names: string[]): string[] {
    git('init', '-q')
    mkdirSync(path.join(project, 'src'))
    writeFileSync(path.join(project, 'src', 'app.txt'), 'app')
    git('add', '.')
    git('commit', '-qm', 'Initial')
    return names.map((name) => {
      const worktree = path.join(root, name)
      git('worktree', 'add', '-qb', name, worktree)
      return worktree
    })
  }

  beforeEach(() => {
    now = 1_000
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-session-imports-'))
    project = path.join(root, 'app')
    mkdirSync(project)
    mkdirSync(path.join(root, 'attachments'))
    const database = path.join(root, 'antumi.db')
    tasks = new TaskStore(database)
    store = new ConversationStore(database)
    projects = new ProjectRegistry(database)
    daemon = fakeChatDaemon()
    events = []
    service = new ConversationService(store, daemon, path.join(root, 'sessions'), (event) => events.push(event), projects, new AttachmentStore(path.join(root, 'attachments')))
    daemon.deliver = (event) => {
      if (event.event === 'data') service.handleData(event)
      else if (event.event === 'exit') service.handleExit(event.sessionId, event.exitCode)
      else service.handleStderr(event.sessionId, event.data)
    }
    summaries = [summary(SESSION)]
    transcripts = new Map([[SESSION, turn('u1', 100, 'Fix the build', 'Fixed.')]])
    const origin = { agent: 'claude' as const, transcripts: { scan: async () => summaries, read: async (file: string) => transcripts.get(file)! } }
    imports = new SessionImports(store, service, path.join(root, 'home'), [origin], [], undefined, () => now)
    service.setImportHooks({ before: (id, agent, nativeId) => imports.beforeResume(id, agent, nativeId), after: (id) => imports.afterResume(id) })
  })

  afterEach(() => {
    projects.close()
    store.close()
    tasks.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('lists sessions active in the last 30 days, including older conversations recently used', async () => {
    const day = 24 * 60 * 60 * 1000
    now = Date.UTC(2026, 10, 1)
    summaries = [
      summary('recent', { startedAt: now - 100 * day, modifiedAt: now - day }),
      summary('boundary', { modifiedAt: now - 30 * day }),
      summary('too-old', { modifiedAt: now - 30 * day - 1 })
    ]
    expect((await imports.list()).map((session) => session.sessionId)).toEqual(['recent', 'boundary'])
    now += 1
    expect((await imports.list()).map((session) => session.sessionId)).toEqual(['recent'])
  })

  it('keeps imported history when the external session falls outside the listing window', async () => {
    const [conversation] = await imports.import([{ agent: 'claude', sessionId: SESSION }])
    now += 31 * 24 * 60 * 60 * 1000
    expect(await imports.list()).toEqual([])
    expect(service.messages(conversation!.id).map((message) => message.text)).toEqual(['Fix the build', 'Fixed.'])
    expect(store.sessionImports()).toHaveLength(1)
  })

  it('rescans before import so a session archived after listing cannot be imported', async () => {
    expect(await imports.list()).toHaveLength(1)
    summaries = []
    await expect(imports.import([{ agent: 'claude', sessionId: SESSION }])).rejects.toMatchObject({ reason: 'session-not-found' })
    expect(store.sessionImports()).toEqual([])
  })

  it('keeps an imported Antumi conversation when its external session is later archived', async () => {
    const [conversation] = await imports.import([{ agent: 'claude', sessionId: SESSION }])
    summaries = []
    expect(await imports.list()).toEqual([])
    expect(service.get(conversation!.id).id).toBe(conversation!.id)
    expect(store.sessionImports()).toHaveLength(1)
  })

  it('imports a session as a conversation that resumes it in its own folder', async () => {
    expect(await imports.list()).toEqual([expect.objectContaining({ agent: 'claude', sessionId: SESSION, status: 'new', conversationId: null, problem: null })])
    const [imported] = await imports.import([{ agent: 'claude', sessionId: SESSION }])
    expect(imported).toMatchObject({ agent: 'claude', title: 'Fix the build', titleLocked: false, workspacePath: realpathSync(project), sessionId: null })
    expect(imported?.projectGroupPath).toBeUndefined()
    const [stage] = service.stages(imported!.id)
    expect(stage).toMatchObject({ providerSessionId: SESSION, endedAt: expect.any(Number) })
    expect(service.stageChatItems(imported!.id, stage!.id).filter((item) => item.kind !== 'state').map((item) => [item.kind, item.id])).toEqual([['user', 'u:u1'], ['assistant', 'c:u1:0'], ['turn', 'turn:u1']])
    expect(service.messages(imported!.id).map(({ role, text }) => [role, text])).toEqual([['user', 'Fix the build'], ['assistant', 'Fixed.']])
    expect(await imports.list()).toEqual([expect.objectContaining({ status: 'imported', conversationId: imported!.id })])

    await service.continue(imported!.id)
    expect(daemon.spawns.at(-1)).toMatchObject({ command: 'claude', cwd: realpathSync(project) })
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--resume', SESSION]))
  })

  it('groups the original checkout and its linked worktrees while keeping each imported session in its own directory', async () => {
    const [first, second] = addWorktrees('ww-one', 'ww-two')
    const cwd = path.join(first!, 'src')
    summaries = [summary(SESSION, { cwd }), summary('second', { cwd: second }), summary('main')]
    transcripts.set('second', transcripts.get(SESSION)!)
    transcripts.set('main', transcripts.get(SESSION)!)
    const projectGroupPath = realpathSync(project)
    const listed = await imports.list()
    expect(listed.map((session) => [session.cwd, session.projectGroupPath])).toEqual([
      [cwd, projectGroupPath], [second, projectGroupPath], [project, projectGroupPath]
    ])

    const imported = await imports.import(listed.map(({ agent, sessionId }) => ({ agent, sessionId })))
    expect(imported.map((conversation) => [conversation.workspacePath, conversation.projectPaths, conversation.projectGroupPath])).toEqual(
      [cwd, second!, project].map((folder) => [realpathSync(folder), [realpathSync(folder)], projectGroupPath])
    )
    expect(projects.recent()).toEqual([projectGroupPath])
    await service.continue(imported[0]!.id)
    expect(daemon.spawns.at(-1)).toMatchObject({ cwd: realpathSync(cwd) })
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--resume', SESSION]))
  })

  it('backfills older imports without the source transcript or any change to their workspace, stages or activity time', async () => {
    const [worktree] = addWorktrees('ww-legacy')
    const cwd = realpathSync(worktree!)
    const created = await service.create('claude', [cwd], undefined, { deferStart: true })
    store.setProjectGroup(created.id, null)
    const original = service.importStage(created.id, 'claude', SESSION, transcripts.get(SESSION)!)
    store.recordSessionImport({ agent: 'claude', sessionId: SESSION, conversationId: original.id, importedThrough: 101, sourceModifiedAt: 1_000 })
    const stages = service.stages(original.id)
    summaries = []
    events.length = 0

    await service.backfillProjectGroups()
    await service.backfillProjectGroups()

    const projectGroupPath = realpathSync(project)
    expect(service.get(original.id)).toEqual({ ...original, projectGroupPath })
    expect(service.stages(original.id)).toEqual(stages)
    expect(service.messages(original.id).map(({ text }) => text)).toEqual(['Fix the build', 'Fixed.'])
    expect(events).toEqual([{ type: 'changed', conversation: expect.objectContaining({ id: original.id, projectGroupPath }) }])

    // Keep its project visible even after the linked checkout disappears.
    rmSync(cwd, { recursive: true, force: true })
    summaries = [summary(SESSION, { cwd })]
    expect(await imports.list()).toMatchObject([{ conversationId: original.id, projectGroupPath, problem: 'missing-cwd' }])
  })

  it.each([
    { account: 'work-1', nativeSessionId: SESSION },
    { account: null, nativeSessionId: null }
  ])('preserves Antigravity history attribution on initial and incremental imports: %s', async ({ account, nativeSessionId }) => {
    const origin = { agent: 'antigravity' as const, transcripts: { scan: async () => summaries, read: async (file: string) => transcripts.get(file)! } }
    imports = new SessionImports(store, service, path.join(root, 'home'), [origin], [], undefined, () => now)
    const metadata = { backend: 'agy-cli', account, nativeSessionId }
    summaries = [summary(SESSION, metadata)]
    const [imported] = await imports.import([{ agent: 'antigravity', sessionId: SESSION }])
    expect(service.stages(imported!.id)).toMatchObject([{ providerSessionId: nativeSessionId, backend: 'agy-cli', account }])
    // A later external turn after an intervening local stage is imported as a new stage.
    const local = store.startStage(imported!.id, 'antigravity', null, 0)
    store.endStage(local.id, 0)
    const later = Date.now() + 60_000
    transcripts.set(SESSION, joined(turn('u1', 100, 'Fix the build', 'Fixed.'), turn('u2', later, 'Next fix', 'Done.')))
    summaries = [summary(SESSION, { ...metadata, modifiedAt: later + 1 })]
    await imports.import([{ agent: 'antigravity', sessionId: SESSION }])
    expect(service.stages(imported!.id)).toHaveLength(3)
    expect(service.stages(imported!.id).at(-1)).toMatchObject({ providerSessionId: nativeSessionId, backend: 'agy-cli', account })
  })

  it('brings in what the terminal added since, not what ran here', async () => {
    const [imported] = await imports.import([{ agent: 'claude', sessionId: SESSION }])
    await service.continue(imported!.id)
    const ran = service.stages(imported!.id).at(-1)!
    await service.stop(imported!.id)
    const later = Date.now() + 60_000
    transcripts.set(SESSION, joined(turn('u1', 100, 'Fix the build', 'Fixed.'), turn('here', ran.startedAt, 'Asked in Antumi', 'Answered here'), turn('u2', later, 'Asked in the terminal', 'Answered there')))
    summaries = [summary(SESSION, { modifiedAt: later + 1 })]
    expect(await imports.list()).toEqual([expect.objectContaining({ status: 'updated', conversationId: imported!.id })])

    await imports.import([{ agent: 'claude', sessionId: SESSION }])
    const stages = service.stages(imported!.id)
    expect(stages).toHaveLength(3)
    expect(stages.at(-1)).toMatchObject({ providerSessionId: SESSION })
    expect(service.stageChatItems(imported!.id, stages.at(-1)!.id).flatMap((item) => (item.kind === 'user' ? [item.text] : []))).toEqual(['Asked in the terminal'])
    expect(await imports.list()).toEqual([expect.objectContaining({ status: 'imported' })])
    // Nothing new: importing again changes nothing.
    await imports.import([{ agent: 'claude', sessionId: SESSION }])
    expect(service.stages(imported!.id)).toHaveLength(3)
  })

  it("leaves out Antumi's own sessions and those in its folders", async () => {
    const own = await service.create('claude', [project])
    const ownSession = service.stages(own.id)[0]!.providerSessionId!
    const home = path.join(root, 'home', 'worktrees', 'x')
    const dottedInside = path.join(root, 'home', '..cache')
    const dottedOutside = path.join(root, '..outside')
    mkdirSync(home, { recursive: true })
    mkdirSync(dottedInside, { recursive: true })
    mkdirSync(dottedOutside, { recursive: true })
    const outsideId = '2f1d1c56-3b1c-4d9f-9b4a-7d3b1e5a0e21'
    summaries = [
      summary(SESSION),
      summary(ownSession),
      summary('1e0c0b45-2a0b-4c8e-8a39-6c2a0d4f9d10', { cwd: home }),
      summary('3a2e2d67-4c2d-4eaf-ac5b-8e4c2f6b1f32', { cwd: dottedInside }),
      summary(outsideId, { cwd: dottedOutside })
    ]
    expect((await imports.list()).map((session) => session.sessionId)).toEqual([SESSION, outsideId])
  })

  it('refuses a session whose folder is gone, or one it does not list', async () => {
    summaries = [summary(SESSION, { cwd: path.join(root, 'gone') })]
    expect(await imports.list()).toEqual([expect.objectContaining({ problem: 'missing-cwd' })])
    await expect(imports.import([{ agent: 'claude', sessionId: SESSION }])).rejects.toMatchObject({ reason: 'invalid-workspace' })
    await expect(imports.import([{ agent: 'claude', sessionId: '../../etc/passwd' }])).rejects.toMatchObject({ reason: 'invalid-params' })
    await expect(imports.import([{ agent: 'codex', sessionId: SESSION }])).rejects.toMatchObject({ reason: 'session-not-found' })
  })

  it('accepts opaque scanned ids and separates a desktop import from native resume', async () => {
    const external = `desktop:${SESSION}`
    summaries = [summary(external, { nativeSessionId: null, source: 'desktop' })]
    transcripts.set(external, turn('desktop-user', 100, 'Continue the desktop work', 'Prior answer'))
    const [imported] = await imports.import([{ agent: 'claude', sessionId: external }])
    expect(service.stages(imported!.id)[0]?.providerSessionId).toBeNull()
    expect((await imports.list())[0]).toMatchObject({ continuation: 'handoff', source: 'desktop' })
    await service.continue(imported!.id)
    expect(daemon.spawns.at(-1)?.args).not.toContain('--resume')
    const handoffs = path.join(root, 'sessions', imported!.id, 'handoffs')
    expect(readFileSync(path.join(handoffs, readdirSync(handoffs)[0]!), 'utf8')).toContain('Continue the desktop work')
  })

  it('adds messages with identical timestamps once, including after a restart', async () => {
    const [imported] = await imports.import([{ agent: 'claude', sessionId: SESSION }])
    transcripts.set(SESSION, joined(turn('u1', 100, 'Fix the build', 'Fixed.'), turn('u2', 100, 'Same timestamp', 'Later reply')))
    summaries[0]!.modifiedAt = 2000
    await imports.import([{ agent: 'claude', sessionId: SESSION }])
    imports = new SessionImports(store, service, path.join(root, 'home'), [{ agent: 'claude', transcripts: { scan: async () => summaries, read: async () => transcripts.get(SESSION)! } }], [], undefined, () => now)
    await imports.import([{ agent: 'claude', sessionId: SESSION }])
    expect(service.messages(imported!.id).map((message) => message.text)).toEqual(['Fix the build', 'Fixed.', 'Same timestamp', 'Later reply'])
    expect(service.stages(imported!.id)).toHaveLength(2)
  })

  it('updates a partial reply and tool result in their original stage without duplicates', async () => {
    const partial = turn('u1', 100, 'Fix the build', 'Draft')
    partial.entries.splice(1, 0, { at: 100, item: { id: 'tool:read', kind: 'tool', name: 'Read', title: 'app.ts', input: null, output: null, status: 'interrupted', diffs: [] } })
    transcripts.set(SESSION, partial)
    const [imported] = await imports.import([{ agent: 'claude', sessionId: SESSION }])
    const stage = service.stages(imported!.id)[0]!
    service.stageChatItems(imported!.id, stage.id)
    const complete = turn('u1', 100, 'Fix the build', 'Final reply')
    complete.entries.splice(1, 0, { at: 100, item: { id: 'tool:read', kind: 'tool', name: 'Read', title: 'app.ts', input: null, output: 'file contents', status: 'done', diffs: [] } })
    transcripts.set(SESSION, complete)
    await imports.import([{ agent: 'claude', sessionId: SESSION }])
    await imports.import([{ agent: 'claude', sessionId: SESSION }])
    expect(service.stages(imported!.id)).toHaveLength(1)
    expect(service.messages(imported!.id).map((message) => message.text)).toEqual(['Fix the build', 'Final reply'])
    const items = service.stageChatItems(imported!.id, stage.id)
    expect(items.find((item) => item.kind === 'tool')).toMatchObject({ status: 'done', output: 'file contents', revision: 2 })
    expect(items.filter((item) => item.kind === 'assistant')).toHaveLength(1)
    expect(events.filter((event) => event.type === 'importedItems').at(-1)?.items).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'assistant', text: 'Final reply', revision: 2 })]))
    expect(events.some((event) => event.type === 'chatItems')).toBe(false)
  })

  it('excludes native-resume writes even when the provider has no per-turn clock', async () => {
    summaries[0]!.clockless = true
    const [imported] = await imports.import([{ agent: 'claude', sessionId: SESSION }])
    await service.continue(imported!.id)
    transcripts.set(SESSION, joined(turn('u1', 100, 'Fix the build', 'Fixed.'), turn('native', 100, 'Asked here', 'Answered here')))
    summaries[0]!.modifiedAt = 2000
    await service.stop(imported!.id)
    await imports.list()
    transcripts.set(SESSION, joined(transcripts.get(SESSION)!, turn('terminal', 100, 'Asked outside', 'Answered outside')))
    summaries[0]!.modifiedAt = 3000
    await imports.import([{ agent: 'claude', sessionId: SESSION }])
    expect(service.messages(imported!.id).map((message) => message.text)).toEqual(['Fix the build', 'Fixed.', 'Asked outside', 'Answered outside'])
  })

  it('rejects importing into a running conversation and reports independent scan failures', async () => {
    const [imported] = await imports.import([{ agent: 'claude', sessionId: SESSION }])
    await service.continue(imported!.id)
    await expect(imports.import([{ agent: 'claude', sessionId: SESSION }])).rejects.toMatchObject({ reason: 'conversation-running' })
    const broken = new SessionImports(store, service, path.join(root, 'home'), [
      { agent: 'claude', transcripts: { scan: async () => summaries, read: async () => transcripts.get(SESSION)! } },
      { agent: 'cursor', transcripts: { scan: async () => { throw new Error('locked') }, read: async () => ({ entries: [], messages: [] }) } }
    ], [], undefined, () => now)
    expect(await broken.list()).toHaveLength(1)
    expect(broken.diagnostics()).toEqual([expect.objectContaining({ agent: 'cursor' })])
  })


  it('seeds pre-upgrade imports from saved stages without duplicating history', async () => {
    const [imported] = await imports.import([{ agent: 'claude', sessionId: SESSION }])
    const legacy = new DatabaseSync(path.join(root, 'antumi.db'))
    legacy.exec('DELETE FROM session_import_items')
    legacy.close()
    await imports.import([{ agent: 'claude', sessionId: SESSION }])
    expect(service.stages(imported!.id)).toHaveLength(1)
    expect(service.messages(imported!.id).map((message) => message.text)).toEqual(['Fix the build', 'Fixed.'])
    expect(store.importedItems('claude', SESSION).length).toBeGreaterThan(0)
  })


  it('deduplicates aliases of the same source session before presenting selection', async () => {
    summaries.push(summary(SESSION, { title: 'Newer copy', modifiedAt: 2000 }))
    expect(await imports.list()).toEqual([expect.objectContaining({ title: 'Newer copy' })])
  })


  it('inserts a newly completed reply before its existing turn marker, also after replay', async () => {
    const initial = turn('u1', 100, 'Fix the build', '')
    initial.entries = initial.entries.filter((entry) => entry.item.kind !== 'assistant')
    initial.messages = initial.messages.filter((message) => message.role === 'user')
    transcripts.set(SESSION, initial)
    const [imported] = await imports.import([{ agent: 'claude', sessionId: SESSION }])
    const stage = service.stages(imported!.id)[0]!
    transcripts.set(SESSION, turn('u1', 100, 'Fix the build', 'The completed reply'))
    await imports.import([{ agent: 'claude', sessionId: SESSION }])
    const read = () => service.stageChatItems(imported!.id, stage.id).filter((item) => item.kind !== 'state').map((item) => item.kind)
    expect(read()).toEqual(['user', 'assistant', 'turn'])
    expect(read()).toEqual(['user', 'assistant', 'turn'])
    expect(service.stages(imported!.id)).toHaveLength(1)
    expect(events.filter((event) => event.type === 'importedItems').at(-1)).toMatchObject({ replaceStage: stage.id })
  })

})

describe('scratch folders', () => {
  // HarmonyOS PC sets TMPDIR to the user's home: treating it as scratch hides every project there.
  it('does not call a temp folder scratch when the home sits inside it', () => {
    expect(scratchRoots('/storage/Users/currentUser', '/storage/Users/currentUser', '/storage/Users/currentUser/.antumi'))
      .toEqual(['/tmp', '/private/tmp'])
  })

  it('keeps an ordinary temp folder apart from the home', () => {
    expect(scratchRoots('/var/folders/x/T', '/Users/me', '/Users/me/.antumi'))
      .toEqual(['/var/folders/x/T', '/tmp', '/private/tmp'])
  })

  it('lists a root once even when the temp folder is that root', () => {
    expect(scratchRoots('/tmp', '/Users/me', '/Users/me/.antumi')).toEqual(['/tmp', '/private/tmp'])
  })
})
