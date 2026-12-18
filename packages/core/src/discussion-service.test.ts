import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentProfile, DEFAULT_DISCUSSION_REQUIREMENTS, type Discussion, type DiscussionCreate, type DiscussionPost, type ModelProviderInput } from '@antumi/protocol'
import { DatabaseSync } from 'node:sqlite'
import { AttachmentStore } from './attachment-store'
import { AttachmentSweeper, SWEEP_GRACE_MS } from './attachment-sweep'
import { pngBytes } from './image-fixtures'
import { ConversationService } from './conversation-service'
import { ConversationStore } from './conversation-store'
import { DiscussionService } from './discussion-service'
import { fakeChatDaemon } from './fake-chat-agent'
import { ProjectRegistry } from './project-registry'
import { Rejection } from './rejection'
import { TaskStore } from './task-store'
import { CredentialStore } from './credential-store'
import { ModelProviderStore } from './model-providers'
import { trae } from './agents/trae/trae-adapter'

const TOPIC = 'Should the cache live in core?'

describe('DiscussionService', () => {
  let root: string
  let tasks: TaskStore
  let store: ConversationStore
  let projects: ProjectRegistry
  let daemon: ReturnType<typeof fakeChatDaemon>
  let conversations: ConversationService
  let discussions: DiscussionService
  let attachments: AttachmentStore
  let sweeper: AttachmentSweeper
  // What each member's agent says to a prompt; by default it echoes it, as the fake does.
  let answer: (member: string, prompt: string) => string | null
  // What orders a free chat's members each pass.
  let random: () => number
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-discussion-'))
    const database = path.join(root, 'antumi.db')
    tasks = new TaskStore(database)
    store = new ConversationStore(database)
    projects = new ProjectRegistry(database)
    daemon = fakeChatDaemon()
    serve()
    answer = (member, prompt) => `${member}: ${prompt.length}`
    random = Math.random
    // A session's member is the one whose conversation it runs, named by its title's tail.
    daemon.reply = (sessionId, prompt) => {
      const conversation = conversations.listAll().find((each) => each.sessionId === sessionId)
      const member = conversation?.title.split(' · ').at(-1) ?? '?'
      const said = answer(member, prompt)
      if (said === null) {
        daemon.emit(sessionId, { type: 'result', subtype: 'success', is_error: true, result: 'boom', duration_ms: 5 })
        return
      }
      daemon.emit(sessionId, { type: 'assistant', uuid: `uuid-${said.length}-${Math.random()}`, message: { id: `msg-${Math.random()}`, content: [{ type: 'text', text: said }] }, parent_tool_use_id: null })
      daemon.emit(sessionId, { type: 'result', subtype: 'success', is_error: false, result: said, terminal_reason: 'completed', duration_ms: 5 })
    }
  })

  // Core as it starts: its conversations and discussions read from the database, no agent open yet.
  function serve(): void {
    const attachmentsDir = path.join(root, 'attachments')
    mkdirSync(attachmentsDir, { recursive: true })
    attachments = new AttachmentStore(attachmentsDir)
    sweeper = new AttachmentSweeper({
      attachments: attachmentsDir, sessions: path.join(root, 'sessions'), database: path.join(root, 'antumi.db'),
      conversations: () => conversations.listAll().map((conversation) => conversation.id)
    })
    conversations = new ConversationService(store, daemon, path.join(root, 'sessions'), (event) => {
      if (event.type === 'chatItems') discussions.observe(event.conversationId, event.items)
      else if (event.type === 'changed') discussions.conversationChanged(event.conversation)
    }, projects, attachments)
    daemon.deliver = (event) => {
      if (event.event === 'data') conversations.handleData(event)
      else if (event.event === 'exit') conversations.handleExit(event.sessionId, event.exitCode)
      else conversations.handleStderr(event.sessionId, event.data)
    }
    discussions = new DiscussionService(path.join(root, 'antumi.db'), { conversations, attachments, sweeper, events: { changed: () => {}, deleted: () => {}, posts: () => {} }, random: () => random() })
  }

  afterEach(() => {
    discussions.close()
    projects.close()
    store.close()
    tasks.close()
    rmSync(root, { recursive: true, force: true })
  })

  const fields = (overrides: Partial<DiscussionCreate> = {}): DiscussionCreate => ({
    topic: TOPIC,
    projectPaths: [],
    members: [
      { agent: 'claude', name: 'Ann', role: 'argue for it' },
      { agent: 'claude', name: 'Bob' },
      { agent: 'claude', name: 'Cid' }
    ],
    chair: 2,
    maxRounds: 2,
    ...overrides
  })

  async function until(check: () => boolean): Promise<void> {
    for (let i = 0; i < 500 && !check(); i++) await settle()
    expect(check()).toBe(true)
  }
  const state = (id: string) => discussions.get(id).state
  const by = (discussion: Discussion, name: string) => discussion.members.find((member) => member.name === name)!
  // What a member's agent was sent, in order.
  const prompts = (discussion: Discussion, name: string) => {
    const conversation = conversations.get(by(discussion, name).conversationId)
    const session = conversation.sessionId ?? ''
    return daemon.written(session).flatMap((frame) => {
      const message = typeof frame === 'object' && frame !== null && Reflect.get(frame, 'type') === 'user' ? Reflect.get(frame, 'message') : null
      return message ? [String(Reflect.get(message, 'content'))] : []
    })
  }
  const userItems = (discussion: Discussion, name: string) =>
    conversations.chatPage(by(discussion, name).conversationId).items.filter((item) => item.kind === 'user')
  const textFile = async (name: string, content: string) => ({ id: await attachments.putDiscussionText(Buffer.from(content)), name })
  const kinds = (posts: DiscussionPost[]) => posts.map((post) => `${post.round}:${post.kind}:${post.state}`)

  async function addProvider(smallModelImages?: boolean, agents: ModelProviderInput['agents'] = ['claude']): Promise<string> {
    const credentials = new CredentialStore(path.join(root, 'credentials.json'))
    await credentials.load()
    const providers = new ModelProviderStore(path.join(root, 'model-providers.json'), credentials)
    await providers.load()
    conversations.setModelProviders(providers)
    const input: ModelProviderInput = {
      id: null, name: 'Gateway', preset: 'custom', agents, apiKey: 'sk-test',
      anthropic: { baseUrl: 'http://127.0.0.1:4000', auth: 'auth_token', env: {} }, openai: null,
      models: [
        { id: 'gw-big', label: 'GW Big', contextWindow: null, maxOutput: null, efforts: [] },
        { id: 'gw-small', label: 'GW Small', contextWindow: null, maxOutput: null, efforts: [], images: smallModelImages }
      ],
      defaultModel: 'gw-big', smallModel: 'gw-small'
    }
    return (await providers.save(input)).id
  }

  it('runs independent openings, rebuttals that see only the others, then the chair sums up', async () => {
    const discussion = await discussions.create(fields())
    await until(() => state(discussion.id) === 'done')
    const posts = discussions.posts(discussion.id)
    expect(kinds(posts)).toEqual([
      '1:opening:done', '1:opening:done', '1:opening:done',
      '2:rebuttal:done', '2:rebuttal:done', '2:rebuttal:done',
      '2:summary:done'
    ])
    expect(posts.at(-1)?.memberId).toBe(by(discussion, 'Cid').id)

    const ann = prompts(discussion, 'Ann')
    expect(ann).toHaveLength(2)
    expect(ann[0]).toContain(TOPIC)
    expect(ann[0]).toContain('argue for it')
    expect(ann[0]).not.toContain('Bob: ')
    // The second round shows the others' openings, fenced and named, and not its own.
    expect(ann[1]).toContain('<discussion-post speaker="Bob" round="1">')
    expect(ann[1]).toContain('<discussion-post speaker="Cid" round="1">')
    expect(ann[1]).not.toContain('speaker="Ann"')
    // The chair is shown only what came since it last spoke: the round-2 rebuttals.
    const cid = prompts(discussion, 'Cid')
    expect(cid).toHaveLength(3)
    expect(cid[2]).toContain('## 总结')
    expect(cid[2]).toContain('speaker="Ann" round="2"')
    expect(cid[2]).not.toContain('round="1"')
  })

  it('labels group replies with the model and effort used after switching in a member chat', async () => {
    if (!trae.launch) throw new Error('missing TRAE launch')
    using _launch = vi.spyOn(trae.launch, 'prepare').mockResolvedValue({})
    const models = ['first', 'second'].map((id) => ({ id, label: id, description: null, isDefault: id === 'first', efforts: ['low', 'high'] }))
    using _catalog = vi.spyOn(conversations, 'chatCatalog').mockResolvedValue({ models })
    const model = { id: 'model', category: 'model', currentValue: 'first', values: ['first', 'second'] }
    const effort = { id: 'effort', category: 'thought_level', currentValue: 'low', values: ['low', 'high'] }
    const options = [{ id: 'mode', category: 'mode', currentValue: 'default', values: ['default'] }, model, effort]
    const settings = () => ({ model: model.currentValue, effort: effort.currentValue })
    const configOptions = () => options.map(({ id, category, currentValue, values }) => ({
      id, name: id, category, currentValue, type: 'select', options: values.map((value) => ({ value, name: value }))
    }))
    const used: ReturnType<typeof settings>[] = []
    const request = daemon.request
    using _request = vi.spyOn(daemon, 'request').mockImplementation(async (method, params) => {
      const pending = request(method, params)
      const write = method === 'write' ? daemon.writes.at(-1) : undefined
      const result = await pending
      if (!write?.frame || typeof write.frame !== 'object') return result
      const { sessionId, frame } = write
      const id = Reflect.get(frame, 'id')
      const reply = (result: object) => daemon.emit(sessionId, { jsonrpc: '2.0', id, result })
      switch (Reflect.get(frame, 'method')) {
        case 'initialize':
          reply({ protocolVersion: 1, authMethods: [] })
          break
        case 'session/new':
          reply({ sessionId: 'thread', configOptions: configOptions() })
          break
        case 'session/set_config_option': {
          const { configId, value } = Reflect.get(frame, 'params')
          options.find((option) => option.id === configId)!.currentValue = value
          reply({ configOptions: configOptions() })
          break
        }
        case 'session/prompt':
          used.push(settings())
          daemon.emit(sessionId, { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'thread', update: {
            sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'My answer' }
          } } })
          reply({ stopReason: 'end_turn' })
          break
      }
      return result
    })
    // Core misses the opening's completion. Its log still holds the turn when the member changes settings.
    const observe = discussions.observe.bind(discussions)
    vi.spyOn(discussions, 'observe').mockImplementation((id, items) => {
      if (conversations.get(id).agent !== 'trae') observe(id, items)
    })
    const discussion = await discussions.create(fields({
      members: [{ agent: 'trae', name: 'Ann', permissionMode: 'acceptEdits', model: 'first', effort: 'low' }, { agent: 'claude', name: 'Bob' }],
      chair: 1, maxRounds: 1
    }))
    const ann = by(discussion, 'Ann')
    await until(() => used.length === 1 && conversations.get(ann.conversationId).chat?.turn === 'idle')
    await conversations.setOption(ann.conversationId, 'model', 'second')
    await conversations.setOption(ann.conversationId, 'effort', 'high')
    discussions.close()
    serve()
    await conversations.reconcile((await daemon.request('list', {})).sessions)
    await discussions.reconcile()
    await until(() => state(discussion.id) === 'done')
    await discussions.control(discussion.id, 'nextRound')
    await until(() => state(discussion.id) === 'done')

    expect(used).toEqual([{ model: 'first', effort: 'low' }, { model: 'second', effort: 'high' }])
    expect(discussions.posts(discussion.id).filter((post) => post.memberId === ann.id)).toMatchObject([
      { kind: 'opening', modelSettings: { model: 'first', effort: 'low' } },
      { kind: 'rebuttal', modelSettings: { model: 'second', effort: 'high' } }
    ])
  })

  it('sends opening, broadcast and new-topic attachments through the member chats', async () => {
    const opening = await attachments.put(pngBytes(5, 4))
    const notes = await textFile('开场.md', '# 你好')
    const discussion = await discussions.create(fields({ topic: '', images: [opening.id], files: [notes] }))
    await until(() => state(discussion.id) === 'done')
    expect(discussion.openingAttachments).toMatchObject({ files: [notes], images: [{ id: opening.id }] })
    expect(discussions.posts(discussion.id).some((post) => post.kind === 'user')).toBe(false)
    const openingId = discussion.openingAttachments!.postId
    expect(Buffer.from(await discussions.readText(discussion.id, openingId, notes.id, 0, 128)).toString()).toBe('# 你好')
    for (const member of discussion.members) {
      const [first] = userItems(discussion, member.name)
      expect(first).toMatchObject({ images: [{ id: opening.id, width: 5, height: 4 }], text: expect.stringContaining(notes.name) })
      const session = conversations.get(member.conversationId).sessionId ?? ''
      expect(daemon.written(session).some((frame) => JSON.stringify(frame).includes('"type":"image"'))).toBe(true)
      const dir = attachments.pastedTextDir(member.conversationId)
      const [copy] = readdirSync(dir)
      expect(readFileSync(path.join(dir, copy!), 'utf8')).toBe('# 你好')
      expect(statSync(path.join(dir, copy!)).mode & 0o222).toBe(0)
    }

    const general = await attachments.put(pngBytes(6, 4))
    const followUp = await discussions.post(discussion.id, '', [], { images: [general.id] })
    expect(followUp.images).toMatchObject([{ id: general.id }])
    await until(() => state(discussion.id) === 'done')
    const next = await textFile('下个议题.txt', 'new evidence')
    const moved = await discussions.newTopic(discussion.id, 'Second topic', { files: [next] })
    await until(() => state(discussion.id) === 'done')
    expect(discussions.posts(discussion.id)).toContainEqual(expect.objectContaining({ id: moved.id, topic: true, files: [next] }))
    for (const member of discussion.members) {
      expect(userItems(discussion, member.name)).toEqual(expect.arrayContaining([
        expect.objectContaining({ images: expect.arrayContaining([expect.objectContaining({ id: general.id })]) }),
        expect.objectContaining({ text: expect.stringContaining(next.name) })
      ]))
    }
    await expect(discussions.readText(discussion.id, moved.id, notes.id, 0, 128)).rejects.toMatchObject({ reason: 'attachment-not-found' })
  })

  it('keeps @ attachments with their recipients even when others continue the discussion', async () => {
    const picture = await attachments.put(pngBytes(7, 4))
    const notes = await textFile('仅给 Ann.txt', 'private attachment')
    const discussion = await discussions.create(fields())
    await until(() => state(discussion.id) === 'done')
    expect(discussion.openingAttachments).toBeUndefined()
    expect(discussions.posts(discussion.id)[0]).not.toHaveProperty('files')
    const ann = by(discussion, 'Ann')
    await discussions.post(discussion.id, '@Ann 请看附件', [ann.id], { images: [picture.id], files: [notes] })
    await until(() => discussions.posts(discussion.id).some((post) => post.kind === 'reply' && post.state === 'done'))
    const added = await discussions.addMember(discussion.id, { agent: 'claude', name: 'Dana' })
    await discussions.post(discussion.id, 'Continue')
    await until(() => state(discussion.id) === 'done')
    const annMessages = userItems(added, 'Ann')
    expect(annMessages.filter((item) => item.images.some(({ id }) => id === picture.id))).toEqual([
      expect.objectContaining({ text: expect.stringContaining(notes.name) })
    ])
    for (const name of ['Bob', 'Cid', 'Dana']) {
      for (const item of userItems(added, name)) {
        expect(item.images).toEqual([])
        expect(item.text).not.toContain(notes.name)
      }
      expect(existsSync(attachments.pastedTextDir(by(added, name).conversationId))).toBe(false)
    }
  })

  it('retains text and files when the member model cannot take images', async () => {
    const provider = await addProvider(false)
    const picture = await attachments.put(pngBytes(8, 4))
    const notes = await textFile('notes.txt', 'read me')
    const discussion = await discussions.create(fields({
      images: [picture.id], files: [notes],
      members: [{ agent: 'claude', name: 'Ann', modelProvider: provider, model: 'gw-small' }, { agent: 'claude', name: 'Bob' }],
      chair: 1
    }))
    await until(() => state(discussion.id) === 'done')
    expect(userItems(discussion, 'Ann')[0]).toMatchObject({ images: [], text: expect.stringContaining('不支持图片输入') })
    expect(userItems(discussion, 'Ann')[0]?.text).toContain(notes.name)
    expect(userItems(discussion, 'Ann')[0]?.text).toContain(TOPIC)
    expect(userItems(discussion, 'Bob')[0]?.images).toMatchObject([{ id: picture.id }])
    expect(discussions.posts(discussion.id).filter((post) => post.kind === 'notice')).toEqual([
      expect.objectContaining({ text: expect.stringContaining('Ann：当前智能体或模型不支持图片输入') })
    ])
  })

  it('retries with the usable content if a model rejects images after dispatch', async () => {
    const picture = await attachments.put(pngBytes(11, 4))
    const notes = await textFile('fallback.md', 'keep this')
    const reply = daemon.reply
    daemon.reply = (sessionId, prompt) => {
      const sent = daemon.written(sessionId).findLast((frame) =>
        typeof frame === 'object' && frame !== null && Reflect.get(frame, 'type') === 'user')
      if (conversations.listAll().find((each) => each.sessionId === sessionId)?.title.endsWith('Ann')
        && JSON.stringify(sent)?.includes('"type":"image"')) {
        daemon.emit(sessionId, { type: 'result', subtype: 'success', is_error: true, result: 'This model does not support image input' })
        return
      }
      reply(sessionId, prompt)
    }
    const discussion = await discussions.create(fields({ images: [picture.id], files: [notes] }))
    await until(() => state(discussion.id) === 'done')
    const [original, retry] = userItems(discussion, 'Ann')
    expect(original?.images).toMatchObject([{ id: picture.id }])
    expect(retry).toMatchObject({ images: [], text: expect.stringContaining(notes.name) })
    expect(retry?.text).toContain('不支持图片输入')
    expect(discussions.posts(discussion.id).filter((post) => post.memberId === by(discussion, 'Ann').id && post.kind === 'opening')).toEqual([
      expect.objectContaining({ state: 'done' })
    ])
  })

  it.each([true, false])('recovers a named attachment after restart (pending reply staged: %s)', async (staged) => {
    const picture = await attachments.put(pngBytes(9, 4))
    const notes = await textFile('restart.md', 'saved before restart')
    const discussion = await discussions.create(fields())
    await until(() => state(discussion.id) === 'done')
    const ann = by(discussion, 'Ann')
    const send = vi.spyOn(conversations, 'send').mockImplementation(() => new Promise(() => {}))
    const said = await discussions.post(discussion.id, '@Ann', [ann.id], { images: [picture.id], files: [notes] })
    await until(() => send.mock.calls.length === 1)
    if (!staged) {
      const db = new DatabaseSync(path.join(root, 'antumi.db'))
      try { db.prepare('DELETE FROM discussion_posts WHERE reply_to = ?').run(said.id) } finally { db.close() }
    }
    discussions.close()
    serve()
    await conversations.reconcile((await daemon.request('list', {})).sessions)
    await discussions.reconcile()
    await until(() => discussions.posts(discussion.id).some((post) => post.kind === 'reply' && post.state === 'done'))
    expect(userItems(discussion, 'Ann').filter((item) => item.images.some(({ id }) => id === picture.id))).toEqual([
      expect.objectContaining({ text: expect.stringContaining(notes.name) })
    ])
    expect(userItems(discussion, 'Bob').every((item) => item.images.length === 0)).toBe(true)
  })

  it('recovers opening attachments when core restarts before the members are created', async () => {
    const picture = await attachments.put(pngBytes(12, 4))
    const notes = await textFile('opening-after-restart.md', '# saved opening')
    const create = vi.spyOn(conversations, 'create').mockImplementation(() => new Promise(() => {}))
    void discussions.create(fields({ images: [picture.id], files: [notes] }))
    await until(() => create.mock.calls.length === 1)
    const discussion = discussions.list()[0]!
    expect(discussion.openingAttachments?.files).toEqual([notes])
    discussions.close()
    serve()
    await discussions.reconcile()
    await until(() => state(discussion.id) === 'done')
    for (const member of discussion.members) {
      expect(userItems(discussion, member.name)[0]).toMatchObject({
        images: [{ id: picture.id, width: 12, height: 4 }], text: expect.stringContaining(notes.name)
      })
    }
  })

  it('reclaims old orphan uploads and protects attachments used by another discussion', async () => {
    const picture = await attachments.put(pngBytes(10, 4))
    const shared = await textFile('shared.md', '# Shared')
    const orphan = await textFile('orphan.txt', 'no reference')
    const first = await discussions.create(fields({ images: [picture.id], files: [shared] }))
    await until(() => state(first.id) === 'done')
    const second = await discussions.create(fields({ images: [picture.id], files: [shared] }))
    await until(() => state(second.id) === 'done')
    const old = new Date(Date.now() - SWEEP_GRACE_MS - 60_000)
    const stored = (id: string) => path.join(root, 'attachments', id)
    for (const { id } of [picture, shared, orphan]) utimesSync(stored(id), old, old)
    await discussions.delete(first.id)
    expect(await sweeper.sweep(SWEEP_GRACE_MS)).toMatchObject({ files: 1 })
    expect(existsSync(stored(orphan.id))).toBe(false)
    expect(existsSync(stored(picture.id))).toBe(true)
    expect(existsSync(stored(shared.id))).toBe(true)
    expect(existsSync(attachments.pastedTextDir(first.members[0]!.conversationId))).toBe(false)
    await discussions.delete(second.id)
    await sweeper.sweep(SWEEP_GRACE_MS)
    expect(existsSync(stored(picture.id))).toBe(false)
    expect(existsSync(stored(shared.id))).toBe(false)
  })

  it('starts each member in bypass, read-only by its rules alone, and keeps their conversations out of the list and search', async () => {
    const discussion = await discussions.create(fields())
    await until(() => state(discussion.id) === 'done')
    for (const member of discussion.members) {
      const conversation = conversations.get(member.conversationId)
      expect(conversation.discussionId).toBe(discussion.id)
      expect(conversation.chatOptions?.permissionMode).toBe('bypass')
      expect(conversations.allowsBypass(member.conversationId)).toBe(true)
      expect(prompts(discussion, member.name)[0]).toContain('不要修改、创建或删除任何文件')
    }
    expect(daemon.spawns).toHaveLength(3)
    for (const spawn of daemon.spawns) expect(spawn.args).toEqual(expect.arrayContaining(['--permission-mode', 'bypassPermissions']))
    expect(conversations.list(true)).toEqual([])
    expect(conversations.search('Should the cache')).toEqual([])
  })

  it('gives a member joining on an agent with bypass that mode, and one without its careful unattended mode or else its read-only mode', async () => {
    const discussion = await discussions.create(fields({ members: [{ agent: 'claude', name: 'Ann' }, { agent: 'claude', name: 'Bob' }], chair: 1 }))
    await until(() => state(discussion.id) === 'done')
    const joined = [['codex', 'Cy', 'bypass', true], ['kiro', 'Kim', 'acceptEdits', false], ['hermes', 'Hal', 'auto', false]] as const
    for (const [agent, name] of joined) await discussions.addMember(discussion.id, { agent, name })
    const members = discussions.get(discussion.id).members
    for (const [, name, mode, bypass] of joined) {
      const member = members.find((each) => each.name === name)!
      expect(conversations.get(member.conversationId).chatOptions?.permissionMode).toBe(mode)
      expect(conversations.allowsBypass(member.conversationId)).toBe(bypass)
    }
  })

  it('keeps a member on its read-only mode where its agent has no mode a careful unattended run can work in', async () => {
    const discussion = await discussions.create(fields({ members: [{ agent: 'claude', name: 'Ann' }, { agent: 'claude', name: 'Bob' }], chair: 1 }))
    await until(() => state(discussion.id) === 'done')
    // As for Cursor, which has neither bypass nor a careful unattended mode.
    vi.spyOn(conversations, 'unattendedStartMode').mockRejectedValue(new Rejection('chat-option-invalid'))
    const joined = await discussions.addMember(discussion.id, { agent: 'claude', name: 'Cy' })
    const member = joined.members.find((each) => each.name === 'Cy')!
    expect(conversations.get(member.conversationId).chatOptions?.permissionMode).toBe('plan')
    expect(conversations.allowsBypass(member.conversationId)).toBe(false)
  })

  it('starts each member in the mode picked for it, stores it, and allows bypass only to the one picked so', async () => {
    const discussion = await discussions.create(fields({ members: [
      { agent: 'claude', name: 'Ann', permissionMode: 'acceptEdits' },
      { agent: 'claude', name: 'Bob', permissionMode: 'bypass' },
      { agent: 'claude', name: 'Cid' }
    ] }))
    await until(() => state(discussion.id) === 'done')
    const picked = { Ann: ['acceptEdits', false], Bob: ['bypass', true], Cid: ['bypass', true] } as const
    for (const member of discussions.get(discussion.id).members) {
      const [mode, bypass] = picked[member.name as keyof typeof picked]
      expect(member.permissionMode).toBe(mode)
      expect(conversations.get(member.conversationId).chatOptions?.permissionMode).toBe(mode)
      expect(conversations.allowsBypass(member.conversationId)).toBe(bypass)
      expect(prompts(discussion, member.name)[0]).toContain('不要修改、创建或删除任何文件')
    }
    const joined = await discussions.addMember(discussion.id, { agent: 'claude', name: 'Dee', permissionMode: 'plan' })
    const dee = joined.members.find((each) => each.name === 'Dee')!
    expect(dee.permissionMode).toBe('plan')
    expect(conversations.get(dee.conversationId).chatOptions?.permissionMode).toBe('plan')
    expect(conversations.allowsBypass(dee.conversationId)).toBe(false)
  })

  it('uses DSH workspace-write for new members and legacy bypass selections', async () => {
    const provider = await addProvider(undefined, ['dsh'])
    const discussion = await discussions.create(fields())
    await until(() => state(discussion.id) === 'done')
    await expect(discussions.addMember(discussion.id, {
      agent: 'dsh', name: 'Unrestricted', modelProvider: provider, permissionMode: 'danger-full-access'
    })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    for (const [name, permissionMode] of [['Default', undefined], ['Imported', 'bypass']] as const) {
      const joined = await discussions.addMember(discussion.id, { agent: 'dsh', name, modelProvider: provider, permissionMode })
      const member = by(joined, name)
      expect(member.permissionMode).toBe('workspace-write')
      expect(conversations.get(member.conversationId).chatOptions?.permissionMode).toBe('workspace-write')
      expect(conversations.allowsBypass(member.conversationId)).toBe(false)
    }
  })

  it('keeps each CodeBuddy-family member’s native permission choice', async () => {
    const discussion = await discussions.create(fields())
    await until(() => state(discussion.id) === 'done')
    for (const [agent, permissionMode] of [['codebuddy', 'dontAsk'], ['workbuddy', 'fullAccess']] as const) {
      const joined = await discussions.addMember(discussion.id, { agent, name: agent, permissionMode })
      const member = by(joined, agent)
      expect(member.permissionMode).toBe(permissionMode)
      expect(conversations.get(member.conversationId).chatOptions?.permissionMode).toBe(permissionMode)
    }
  })

  it('refuses a mode the member\'s agent does not offer, making nothing', async () => {
    await expect(discussions.create(fields({ members: [{ agent: 'claude', name: 'Ann', permissionMode: 'readOnly' }, { agent: 'claude', name: 'Bob' }], chair: 1 })))
      .rejects.toMatchObject({ reason: 'chat-option-invalid' })
    expect(discussions.list()).toEqual([])
    const discussion = await discussions.create(fields({ members: [{ agent: 'claude', name: 'Ann' }, { agent: 'claude', name: 'Bob' }], chair: 1 }))
    await until(() => state(discussion.id) === 'done')
    await expect(discussions.addMember(discussion.id, { agent: 'kiro', name: 'Kim', permissionMode: 'bypass' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    expect(discussions.get(discussion.id).members.map((member) => member.name)).toEqual(['Ann', 'Bob'])
  })

  it('remakes a missing member conversation after a restart in its stored mode, or the least asking for one made before modes were stored', async () => {
    const create = vi.spyOn(conversations, 'create').mockImplementation(() => new Promise(() => {}))
    void discussions.create(fields({ members: [
      { agent: 'claude', name: 'Ann', permissionMode: 'acceptEdits' },
      { agent: 'claude', name: 'Bob', permissionMode: 'plan' },
      { agent: 'claude', name: 'Cid', permissionMode: 'ask' }
    ] }))
    await until(() => create.mock.calls.length === 1)
    const discussion = discussions.list()[0]!
    // Cid as a member from before: no mode stored.
    const db = new DatabaseSync(path.join(root, 'antumi.db'))
    try { db.prepare('UPDATE discussion_members SET permission_mode = NULL WHERE id = ?').run(by(discussion, 'Cid').id) } finally { db.close() }
    discussions.close()
    serve()
    await discussions.reconcile()
    await until(() => state(discussion.id) === 'done')
    const modes = Object.fromEntries(discussion.members.map((member) => [member.name, conversations.get(member.conversationId).chatOptions?.permissionMode]))
    expect(modes).toEqual({ Ann: 'acceptEdits', Bob: 'plan', Cid: 'bypass' })
    expect(conversations.allowsBypass(by(discussion, 'Cid').conversationId)).toBe(true)
    expect(discussions.get(discussion.id).members.map((member) => member.permissionMode)).toEqual(['acceptEdits', 'plan', null])
  })

  it.each(['请用表格比较方案，不限制字数。', ''])('persists requirements (%j) and sends them to every member and the chair', async (requirements) => {
    const discussion = await discussions.create(fields({ requirements }))
    await until(() => state(discussion.id) === 'done')
    expect(discussions.get(discussion.id).requirements).toBe(requirements)
    for (const member of discussion.members) {
      expect(conversations.get(member.conversationId).chatOptions?.permissionMode).toBe('bypass')
      for (const prompt of prompts(discussion, member.name)) {
        expect(prompt).toContain('这是只读讨论')
        expect(prompt).not.toContain('600 字')
        expect(prompt).not.toContain('不要写标题或署名')
        if (requirements) expect(prompt).toContain(requirements)
        else expect(prompt).not.toContain('## 用户的讨论要求')
      }
    }
    discussions.close()
    serve()
    expect(discussions.get(discussion.id).requirements).toBe(requirements)
    expect(discussions.list().find((group) => group.id === discussion.id)?.requirements).toBe(requirements)
  })

  it('uses defaults for older clients and legacy rows, keeping an explicit empty value distinct', async () => {
    const discussion = await discussions.create(fields({ requirements: '' }))
    await until(() => state(discussion.id) === 'done')
    expect(discussions.get(discussion.id).requirements).toBe('')
    const db = new DatabaseSync(path.join(root, 'antumi.db'))
    try { db.prepare('UPDATE discussions SET requirements = NULL WHERE id = ?').run(discussion.id) } finally { db.close() }
    expect(discussions.get(discussion.id).requirements).toBe(DEFAULT_DISCUSSION_REQUIREMENTS)
    const omitted = await discussions.create(fields())
    await until(() => state(omitted.id) === 'done')
    expect(discussions.get(omitted.id).requirements).toBe(DEFAULT_DISCUSSION_REQUIREMENTS)
  })

  it('sums up early once every member holds its position', async () => {
    answer = (member, prompt) => prompt.includes('## 第 2 轮') ? `${member} agrees.\n\n**立场：维持**` : `${member} thinks so.`
    const discussion = await discussions.create(fields({ maxRounds: 4 }))
    await until(() => state(discussion.id) === 'done')
    expect(kinds(discussions.posts(discussion.id)).at(-1)).toBe('2:summary:done')
  })

  it('goes on without a member whose turn failed, and pauses when nobody answered', async () => {
    answer = (member, prompt) => member === 'Bob' ? null : `${member}: ${prompt.length}`
    const discussion = await discussions.create(fields())
    await until(() => state(discussion.id) === 'done')
    const posts = discussions.posts(discussion.id)
    expect(posts.filter((post) => post.state === 'failed').map((post) => post.memberId)).toEqual([by(discussion, 'Bob').id, by(discussion, 'Bob').id])
    expect(posts.at(-1)?.kind).toBe('summary')

    answer = () => null
    const silent = await discussions.create(fields())
    await until(() => state(silent.id) === 'paused')
    expect(kinds(discussions.posts(silent.id)).at(-1)).toBe('1:notice:done')
  })

  it('asks only the members a post names, and leaves a finished discussion finished', async () => {
    const discussion = await discussions.create(fields())
    await until(() => state(discussion.id) === 'done')
    const bob = by(discussion, 'Bob')
    await discussions.post(discussion.id, 'Bob, why?', [bob.id])
    await until(() => discussions.posts(discussion.id).at(-1)?.kind === 'reply' && discussions.posts(discussion.id).at(-1)?.state === 'done')
    const posts = discussions.posts(discussion.id)
    expect(kinds(posts.slice(-2))).toEqual(['2:user:done', '2:reply:done'])
    expect(posts.at(-1)?.memberId).toBe(bob.id)
    expect(prompts(discussion, 'Bob').at(-1)).toContain('Bob, why?')
    expect(prompts(discussion, 'Ann')).toHaveLength(2)
    expect(state(discussion.id)).toBe('done')
  })

  it('takes a plain post into another round, which every member is shown', async () => {
    const discussion = await discussions.create(fields())
    await until(() => state(discussion.id) === 'done')
    await discussions.post(discussion.id, 'Consider memory use too.')
    await until(() => state(discussion.id) === 'done' && discussions.posts(discussion.id).at(-1)?.round === 3)
    expect(kinds(discussions.posts(discussion.id)).slice(-5)).toEqual(['2:user:done', '3:rebuttal:done', '3:rebuttal:done', '3:rebuttal:done', '3:summary:done'])
    expect(prompts(discussion, 'Ann')[2]).toContain('用户说：\nConsider memory use too.')
  })

  it('moves on to a new topic once nothing is out, answered alone with the old as background, and renames a group named after the old', async () => {
    const discussion = await discussions.create(fields())
    await expect(discussions.newTopic(discussion.id, 'Which queue?')).rejects.toMatchObject({ reason: 'discussion-busy' })
    await until(() => state(discussion.id) === 'done')
    const said = await discussions.newTopic(discussion.id, 'Which queue?\nKafka or SQS.')
    expect(said).toMatchObject({ kind: 'user', topic: true, round: 3 })
    await until(() => state(discussion.id) === 'done' && discussions.posts(discussion.id).at(-1)?.round === 4)
    expect(kinds(discussions.posts(discussion.id)).slice(-8)).toEqual([
      '3:user:done', '3:opening:done', '3:opening:done', '3:opening:done', '4:rebuttal:done', '4:rebuttal:done', '4:rebuttal:done', '4:summary:done'
    ])
    expect(discussions.get(discussion.id)).toMatchObject({ topicStart: 2, lastRound: 4, title: 'Which queue?' })
    const opening = prompts(discussion, 'Ann')[2]!
    expect(opening).toContain('## 新议题')
    expect(opening).toContain('Kafka or SQS.')
    expect(opening).toContain('speaker="Cid" round="2"')
    expect(opening).not.toContain('round="3"')
    expect(prompts(discussion, 'Cid').at(-1)).toContain('只总结新议题')

    await discussions.rename(discussion.id, 'Infra')
    await discussions.newTopic(discussion.id, 'Which database?')
    await until(() => state(discussion.id) === 'done' && discussions.posts(discussion.id).at(-1)?.round === 6)
    expect(discussions.get(discussion.id).title).toBe('Infra')
  })

  it('archives a group chat once nothing is out, read-only until taken out again', async () => {
    const discussion = await discussions.create(fields())
    await expect(discussions.setArchived(discussion.id, true)).rejects.toMatchObject({ reason: 'discussion-busy' })
    await until(() => state(discussion.id) === 'done')

    const archived = await discussions.setArchived(discussion.id, true)
    expect(archived.archivedAt).toEqual(expect.any(Number))
    expect(archived.members.map((member) => conversations.get(member.conversationId).sessionId)).toEqual([null, null, null])
    await expect(discussions.post(discussion.id, 'more?')).rejects.toMatchObject({ reason: 'discussion-archived' })
    await expect(discussions.newTopic(discussion.id, 'Another')).rejects.toMatchObject({ reason: 'discussion-archived' })
    await expect(discussions.control(discussion.id, 'nextRound')).rejects.toMatchObject({ reason: 'discussion-archived' })

    expect((await discussions.setArchived(discussion.id, false)).archivedAt).toBeNull()
    await discussions.post(discussion.id, 'One more round.')
    await until(() => state(discussion.id) === 'done' && discussions.posts(discussion.id).at(-1)?.round === 3)
  })

  it('answers a post before the member it names has started, which then answers', async () => {
    const discussion = await discussions.create(fields())
    await until(() => state(discussion.id) === 'done')
    const bob = by(discussion, 'Bob')
    // Bob's agent has gone, and the one the post starts will not finish starting.
    await conversations.stop(bob.conversationId)
    daemon.answerInit = false
    const spawned = daemon.spawns.length
    const said = await discussions.post(discussion.id, 'Bob, why?', [bob.id])
    expect(said).toMatchObject({ kind: 'user', text: 'Bob, why?' })
    await until(() => daemon.spawns.length > spawned)
    expect(discussions.posts(discussion.id).at(-1)).toMatchObject({ kind: 'reply', state: 'pending', memberId: bob.id })
  })

  it('keeps what an agent said when it could not start, beside the reason', async () => {
    daemon.answerInit = false
    const discussion = await discussions.create(fields({ members: [{ agent: 'claude', name: 'Ann' }, { agent: 'claude', name: 'Bob' }], chair: 1 }))
    await until(() => daemon.spawns.length >= 1)
    daemon.deliver({ event: 'stderr', sessionId: 'pipe-1', data: 'error: unknown option --add-dir\n' })
    daemon.exit('pipe-1', 1)
    await until(() => discussions.posts(discussion.id).some((post) => post.state === 'failed'))
    expect(discussions.posts(discussion.id).find((post) => post.state === 'failed')?.error).toBe('chat-start-failed\nerror: unknown option --add-dir')
  })

  it('pauses after the round out, resumes into the next, and concludes on request', async () => {
    const discussion = await discussions.create(fields({ maxRounds: 3 }))
    await discussions.control(discussion.id, 'pause')
    await until(() => state(discussion.id) === 'paused')
    expect(kinds(discussions.posts(discussion.id))).toEqual(['1:opening:done', '1:opening:done', '1:opening:done'])
    await expect(discussions.control(discussion.id, 'pause')).rejects.toThrow(Rejection)

    await discussions.control(discussion.id, 'resume')
    await discussions.control(discussion.id, 'conclude')
    await until(() => state(discussion.id) === 'done')
    expect(kinds(discussions.posts(discussion.id)).slice(-2)).toEqual(['2:rebuttal:done', '2:summary:done'])
  })

  it('adds a member midway, who catches up on what was said in its first turn and takes part from then on', async () => {
    const discussion = await discussions.create(fields())
    await until(() => state(discussion.id) === 'done')
    await expect(discussions.addMember(discussion.id, { agent: 'claude', name: 'ann' })).rejects.toMatchObject({ reason: 'discussion-member-name-taken' })
    const joined = await discussions.addMember(discussion.id, { agent: 'claude', name: 'Dee', role: 'play devil' })
    expect(joined.members.map((member) => member.name)).toEqual(['Ann', 'Bob', 'Cid', 'Dee'])
    expect(discussions.posts(discussion.id).at(-1)).toMatchObject({ kind: 'notice', text: 'Dee 加入了讨论，下一轮开始发言。' })
    await discussions.control(discussion.id, 'nextRound')
    await until(() => state(discussion.id) === 'done')
    const [first] = prompts(joined, 'Dee')
    expect(first).toContain(TOPIC)
    expect(first).toContain('play devil')
    expect(first).toContain('speaker="Ann" round="1"')
    expect(first).toContain('speaker="Bob" round="2"')
    expect(kinds(discussions.posts(discussion.id)).slice(-5)).toEqual(['3:rebuttal:done', '3:rebuttal:done', '3:rebuttal:done', '3:rebuttal:done', '3:summary:done'])
    await discussions.addMember(discussion.id, { agent: 'claude', name: 'Eve' })
    await expect(discussions.addMember(discussion.id, { agent: 'claude', name: 'Fay' })).rejects.toMatchObject({ reason: 'discussion-member-full' })
  })

  it('keeps each member on its selected model provider when it starts or joins', async () => {
    const modelProvider = await addProvider()
    const discussion = await discussions.create(fields({
      members: [
        { agent: 'claude', modelProvider, model: 'gw-small', name: 'Ann' },
        { agent: 'claude', name: 'Bob' }
      ],
      chair: 1,
      maxRounds: 1
    }))
    expect(by(discussion, 'Ann')).toMatchObject({ modelProvider, model: 'gw-small' })
    expect(conversations.get(by(discussion, 'Ann').conversationId)).toMatchObject({ modelProvider })
    expect(conversations.get(by(discussion, 'Bob').conversationId).modelProvider).toBeNull()
    await until(() => state(discussion.id) === 'done')

    const joined = await discussions.addMember(discussion.id, { agent: 'claude', modelProvider, model: 'gw-big', name: 'Dee' })
    expect(by(joined, 'Dee')).toMatchObject({ modelProvider, model: 'gw-big' })
    expect(conversations.get(by(joined, 'Dee').conversationId)).toMatchObject({ modelProvider })
  })

  it('takes a member out, keeping its letter for the others and its name on what it said', async () => {
    const discussion = await discussions.create(fields({ anonymous: true }))
    await until(() => state(discussion.id) === 'done')
    await expect(discussions.removeMember(discussion.id, by(discussion, 'Cid').id)).rejects.toMatchObject({ reason: 'discussion-member-chair' })
    const left = await discussions.removeMember(discussion.id, by(discussion, 'Bob').id)
    expect(left.members.map((member) => member.name)).toEqual(['Ann', 'Cid'])
    expect(left.formerMembers.map((member) => member.name)).toEqual(['Bob'])
    expect(() => conversations.get(by(discussion, 'Bob').conversationId)).toThrow()
    await expect(discussions.removeMember(discussion.id, by(discussion, 'Ann').id)).rejects.toMatchObject({ reason: 'discussion-member-too-few' })
    await discussions.control(discussion.id, 'nextRound')
    await until(() => state(discussion.id) === 'done')
    // Cid was 成员 C before Bob left, and stays so rather than becoming 成员 B.
    expect(prompts(discussion, 'Ann').at(-1)).toContain('speaker="成员 C" round="2"')
    // What Bob said before leaving still reaches Ann under his letter.
    expect(prompts(discussion, 'Ann').at(-1)).toContain('speaker="成员 B" round="2"')
  })

  it('changes the projects after the first for every member, and leaves the first and a group without projects as they are', async () => {
    // Core keeps a project by its real path, which a temp folder's is not on macOS.
    const [app, docs] = ['app', 'docs'].map((name) => {
      const dir = path.join(realpathSync(root), name)
      mkdirSync(dir)
      return dir
    })
    const discussion = await discussions.create(fields({ projectPaths: [app!] }))
    await until(() => state(discussion.id) === 'done')
    const changed = await discussions.setProjects(discussion.id, [app!, docs!])
    expect(changed.projectPaths).toEqual([app, docs])
    for (const member of changed.members) expect(conversations.get(member.conversationId).projectPaths).toEqual([app, docs])
    await expect(discussions.setProjects(discussion.id, [docs!])).rejects.toMatchObject({ reason: 'primary-fixed' })
    await discussions.control(discussion.id, 'nextRound')
    await until(() => state(discussion.id) === 'done')
    expect(prompts(discussion, 'Ann').at(-1)).toContain(`相关项目：${app}、${docs}`)
    const bare = await discussions.create(fields())
    await until(() => state(bare.id) === 'done')
    await expect(discussions.setProjects(bare.id, [app!])).rejects.toMatchObject({ reason: 'discussion-no-projects' })
  })

  it('names members by code when anonymous', async () => {
    const discussion = await discussions.create(fields({ anonymous: true }))
    await until(() => state(discussion.id) === 'done')
    const ann = prompts(discussion, 'Ann')
    expect(ann[0]).toContain('成员 A')
    expect(ann[0]).not.toContain('Bob')
    expect(ann[1]).toContain('speaker="成员 B"')
  })

  it('turns down a plan a member puts up, so it answers in words', async () => {
    const planned = new Set<string>()
    const reply = daemon.reply
    daemon.reply = (sessionId, prompt) => {
      if (planned.has(sessionId) || !prompt.includes('## 第 1 轮') || conversations.listAll().find((each) => each.sessionId === sessionId)?.title.endsWith('Bob') !== true) {
        reply(sessionId, prompt)
        return
      }
      planned.add(sessionId)
      daemon.emit(sessionId, { type: 'assistant', message: { id: 'msg-plan', content: [{ type: 'tool_use', id: 'toolu-plan', name: 'ExitPlanMode', input: { plan: '# Plan' } }] }, parent_tool_use_id: null })
      daemon.emit(sessionId, { type: 'control_request', request_id: 'req-plan', request: { subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: '# Plan' }, tool_use_id: 'toolu-plan' } })
    }
    const discussion = await discussions.create(fields())
    const bob = by(discussion, 'Bob')
    const session = () => conversations.get(bob.conversationId).sessionId ?? ''
    const denied = () => daemon.written(session()).some((frame) => JSON.stringify(frame).includes('"behavior":"deny"') && JSON.stringify(frame).includes('只读讨论'))
    await until(denied)
    reply(session(), 'Bob answers in words.')
    await until(() => state(discussion.id) === 'done')
    expect(discussions.posts(discussion.id).find((post) => post.memberId === bob.id)?.state).toBe('done')
  })

  it('settles a post whose agent was lost while core was away, and goes on', async () => {
    const reply = daemon.reply
    let hung = false
    daemon.reply = (sessionId, prompt) => {
      if (!hung && conversations.listAll().find((each) => each.sessionId === sessionId)?.title.endsWith('Bob')) {
        hung = true
        return
      }
      reply(sessionId, prompt)
    }
    const discussion = await discussions.create(fields())
    const bob = by(discussion, 'Bob')
    await until(() => discussions.posts(discussion.id).filter((post) => post.state === 'done').length === 2)
    daemon.sessions.delete(conversations.get(bob.conversationId).sessionId ?? '')
    discussions.close()
    serve()
    await conversations.reconcile((await daemon.request('list', {})).sessions)
    await discussions.reconcile()
    await until(() => state(discussion.id) === 'done')
    const opening = discussions.posts(discussion.id).find((post) => post.memberId === bob.id)
    expect(opening).toMatchObject({ kind: 'opening', state: 'failed', error: 'agent-lost' })
    // Shown the rules again with its next round, as its first answer may never have reached it.
    expect(prompts(discussion, 'Bob').at(-1)).toContain('## 规则')
  })

  it('keeps each member on its agent', async () => {
    const discussion = await discussions.create(fields())
    await until(() => state(discussion.id) === 'done')
    await expect(conversations.handoff(by(discussion, 'Ann').conversationId, 'codex', '', true)).rejects.toThrow('a group chat member keeps its agent')
  })

  it('deletes the discussion with its members’ conversations', async () => {
    const discussion = await discussions.create(fields())
    await until(() => state(discussion.id) === 'done')
    await discussions.delete(discussion.id)
    expect(discussions.list()).toEqual([])
    expect(conversations.listAll()).toEqual([])
  })

  describe('a free chat', () => {
    // Ann, Bob, Cid with Cid in the chair. A random of 0 orders them Bob, Cid, Ann; one near 1 keeps them as they are.
    const free = (overrides: Partial<DiscussionCreate> = {}) => fields({ format: 'free', ...overrides })
    const speakers = (discussion: Discussion, posts: DiscussionPost[]) =>
      posts.map((post) => (post.memberId ? discussion.members.find((member) => member.id === post.memberId)?.name : post.kind))
    const quiet = (id: string) => state(id) === 'paused' && discussions.posts(id).every((post) => post.state !== 'pending')
    // Replies wait while held, to be let go one by one.
    let held: (() => void)[]
    let holding: boolean
    beforeEach(() => {
      held = []
      holding = false
      const reply = daemon.reply
      daemon.reply = (sessionId, prompt) => {
        if (holding) held.push(() => reply(sessionId, prompt))
        else reply(sessionId, prompt)
      }
    })

    it('has every member answer the opening one after another in a random order, pinned and with no summary', async () => {
      random = () => 0
      const out: number[] = []
      const echo = answer
      answer = (member, prompt) => {
        out.push(discussions.posts(discussions.list()[0]!.id).filter((post) => post.state === 'pending').length)
        return echo(member, prompt)
      }
      const discussion = await discussions.create(free())
      expect(discussion.pinnedAt).toEqual(expect.any(Number))
      await until(() => quiet(discussion.id) && discussions.posts(discussion.id).length === 3)
      const posts = discussions.posts(discussion.id)
      expect(kinds(posts)).toEqual(['1:rebuttal:done', '1:rebuttal:done', '1:rebuttal:done'])
      expect(speakers(discussion, posts)).toEqual(['Bob', 'Cid', 'Ann'])
      expect(out).toEqual([1, 1, 1])
      // Each sees what those before it said.
      expect(prompts(discussion, 'Bob')[0]).toContain('还没有其他人发言')
      expect(prompts(discussion, 'Bob')[0]).toContain(TOPIC)
      expect(prompts(discussion, 'Cid')[0]).toContain('speaker="Bob"')
      expect(prompts(discussion, 'Ann')[0]).toContain('speaker="Cid"')

      // The next post goes round in an order of its own.
      random = () => 0.99
      await discussions.post(discussion.id, 'What about memory?')
      await until(() => quiet(discussion.id) && discussions.posts(discussion.id).length === 7)
      expect(speakers(discussion, discussions.posts(discussion.id).slice(3))).toEqual(['user', 'Ann', 'Bob', 'Cid'])
      expect(prompts(discussion, 'Ann')[1]).toContain('用户说：\nWhat about memory?')
      expect(prompts(discussion, 'Ann')[1]).not.toContain('## 用户的开场消息')
      expect(discussions.get(discussion.id)).toMatchObject({ state: 'paused', step: 'round', round: 2 })
    })

    it('lets the member answering finish when the user says more, skips the rest of the pass, and goes round anew', async () => {
      random = () => 0
      holding = true
      const discussion = await discussions.create(free())
      await until(() => held.length === 1)
      random = () => 0.99
      await discussions.post(discussion.id, 'New point')
      holding = false
      held.shift()!()
      await until(() => quiet(discussion.id) && discussions.posts(discussion.id).length === 5)
      const posts = discussions.posts(discussion.id)
      expect(speakers(discussion, posts)).toEqual(['Bob', 'user', 'Ann', 'Bob', 'Cid'])
      expect(kinds(posts)).toEqual(['1:rebuttal:done', '2:user:done', '2:rebuttal:done', '2:rebuttal:done', '2:rebuttal:done'])
      // Ann sees the new post and the answer that was let finish; Cid was never asked the opening.
      expect(prompts(discussion, 'Ann')[0]).toContain('New point')
      expect(prompts(discussion, 'Ann')[0]).toContain('speaker="Bob"')
      expect(prompts(discussion, 'Cid')).toHaveLength(1)
    })

    it('asks only the members a post names, unchanged', async () => {
      random = () => 0
      const discussion = await discussions.create(free())
      await until(() => quiet(discussion.id) && discussions.posts(discussion.id).length === 3)
      const bob = by(discussion, 'Bob')
      await discussions.post(discussion.id, 'Bob, why?', [bob.id])
      await until(() => quiet(discussion.id) && discussions.posts(discussion.id).length === 5)
      expect(kinds(discussions.posts(discussion.id)).slice(-2)).toEqual(['1:user:done', '1:reply:done'])
      expect(prompts(discussion, 'Bob').at(-1)).toContain('## 用户点名问你')
      expect(prompts(discussion, 'Ann')).toHaveLength(1)
    })

    it('marks an answer that is only the skip marker as skipped, and shows it to no one', async () => {
      random = () => 0
      const echo = answer
      answer = (member, prompt) => (member === 'Cid' ? '**[跳过]**' : echo(member, prompt))
      const discussion = await discussions.create(free())
      await until(() => quiet(discussion.id) && discussions.posts(discussion.id).length === 3)
      const [bob, cid, ann] = discussions.posts(discussion.id)
      expect(bob).toMatchObject({ skipped: false })
      expect(cid).toMatchObject({ skipped: true, state: 'done' })
      expect(ann).toMatchObject({ skipped: false })
      expect(prompts(discussion, 'Ann')[0]).not.toContain('speaker="Cid"')
      // A skip still introduced the member: its next turn is not given the group again.
      await discussions.post(discussion.id, 'More?')
      await until(() => quiet(discussion.id) && discussions.posts(discussion.id).length === 7)
      expect(prompts(discussion, 'Cid')[1]).not.toContain('## 用户的开场消息')
    })

    it('has the first to answer a post answer it, never skip', async () => {
      random = () => 0
      const echo = answer
      answer = (member, prompt) => (member === 'Bob' ? '[跳过]' : echo(member, prompt))
      const discussion = await discussions.create(free())
      await until(() => quiet(discussion.id) && discussions.posts(discussion.id).length === 3)
      expect(prompts(discussion, 'Bob')[0]).not.toContain('只回复「[跳过]」')
      expect(prompts(discussion, 'Bob')[0]).toContain('你是第一个回应这条消息的成员')
      expect(prompts(discussion, 'Cid')[0]).toContain('只回复「[跳过]」')
      // One that skips anyway is shown as what it said.
      expect(discussions.posts(discussion.id)[0]).toMatchObject({ skipped: false, text: '[跳过]' })
    })

    it('has no summary, chair or pause; stop drops the rest of a pass', async () => {
      random = () => 0
      holding = true
      const discussion = await discussions.create(free())
      await until(() => held.length === 1)
      await expect(discussions.control(discussion.id, 'pause')).rejects.toMatchObject({ reason: 'discussion-format' })
      await expect(discussions.control(discussion.id, 'conclude')).rejects.toMatchObject({ reason: 'discussion-format' })
      await discussions.control(discussion.id, 'stop')
      holding = false
      held.shift()!()
      await until(() => quiet(discussion.id))
      expect(speakers(discussion, discussions.posts(discussion.id))).toEqual(['Bob'])
      expect(prompts(discussion, 'Bob')[0]).not.toContain('，主持人')
    })

    it('drops the rest of a pass a restart cut short, and takes posts after', async () => {
      random = () => 0
      holding = true
      const discussion = await discussions.create(free())
      await until(() => held.length === 1)
      discussions.close()
      serve()
      await conversations.reconcile((await daemon.request('list', {})).sessions)
      await discussions.reconcile()
      holding = false
      held.shift()!()
      await until(() => quiet(discussion.id))
      expect(speakers(discussion, discussions.posts(discussion.id))).toEqual(['Bob'])
      await discussions.post(discussion.id, 'Still there?')
      await until(() => quiet(discussion.id) && discussions.posts(discussion.id).length === 5)
    })

    it('takes members in and out between answers, whatever chairId it keeps', async () => {
      random = () => 0
      const discussion = await discussions.create(free())
      await until(() => quiet(discussion.id) && discussions.posts(discussion.id).length === 3)
      await discussions.addMember(discussion.id, { agent: 'claude', name: 'Dee' })
      expect(discussions.posts(discussion.id).at(-1)).toMatchObject({ kind: 'notice', text: 'Dee 加入了群聊。' })
      await discussions.removeMember(discussion.id, by(discussion, 'Cid').id)
      await expect(discussions.newTopic(discussion.id, 'Other')).rejects.toMatchObject({ reason: 'discussion-format' })
      expect(discussions.get(discussion.id).members.map((member) => member.name)).toEqual(['Ann', 'Bob', 'Dee'])
    })
  })

  describe('a review', () => {
    // Ann writes, Bob and Cid review; each says what its prompt asked for.
    const review = (overrides: Partial<DiscussionCreate> = {}) => fields({ format: 'review', chair: 0, maxRounds: 2, ...overrides })
    const stages = (posts: DiscussionPost[]) => posts.filter((post) => post.kind !== 'notice').map((post) => `${post.round}:${post.stage}:${post.state}${post.verdict ? `:${post.verdict}` : ''}`)

    it('drafts, has each reviewer judge alone, and ends on the draft every reviewer passed', async () => {
      answer = (member, prompt) => prompt.includes('评审第') ? `${member} reviewed.\n结论：通过` : `${member} draft v${prompt.includes('修订第') ? 2 : 1}`
      const discussion = await discussions.create(review())
      expect(discussion.format).toBe('review')
      await until(() => state(discussion.id) === 'done')
      const posts = discussions.posts(discussion.id)
      expect(stages(posts)).toEqual(['1:draft:done', '2:review:done:pass', '2:review:done:pass', '2:final:done:pass'])
      expect(posts.at(-1)).toMatchObject({ kind: 'summary', memberId: by(discussion, 'Ann').id, text: 'Ann draft v1', version: 1 })
      // A reviewer sees the draft, never the other review.
      const bob = prompts(discussion, 'Bob')
      expect(bob).toHaveLength(1)
      expect(bob[0]).toContain('Ann draft v1')
      expect(bob[0]).not.toContain('Cid reviewed')
    })

    it('has the author revise on the reviews until they pass, or the revisions run out', async () => {
      answer = (member, prompt) => {
        if (!prompt.includes('评审第')) return `${member} draft ${prompt.includes('修订第 2 版') ? 'v2' : prompt.includes('修订第 3 版') ? 'v3' : 'v1'}`
        return member === 'Cid' && prompt.includes('评审第 1 版') ? 'Cid: TTL is wrong\n结论：需修改' : `${member}: fine\n结论：通过`
      }
      const discussion = await discussions.create(review())
      await until(() => state(discussion.id) === 'done')
      const posts = discussions.posts(discussion.id)
      expect(stages(posts)).toEqual(['1:draft:done', '2:review:done:pass', '2:review:done:change', '3:revise:done', '4:review:done:pass', '4:review:done:pass', '4:final:done:pass'])
      const ann = prompts(discussion, 'Ann')
      expect(ann[1]).toContain('TTL is wrong')
      expect(ann[1]).toContain('修订第 2 版')
      // A later review sees the new draft and, as before, no other review.
      expect(prompts(discussion, 'Bob')[1]).toContain('Ann draft v2')
      expect(prompts(discussion, 'Bob')[1]).not.toContain('TTL is wrong')

      answer = (member, prompt) => prompt.includes('评审第') ? `${member}: no\n结论：需修改` : `${member} draft`
      const stubborn = await discussions.create(review({ maxRounds: 1 }))
      await until(() => state(stubborn.id) === 'done')
      expect(stages(discussions.posts(stubborn.id)).at(-1)).toBe('4:final:done:change')
    })

    it('pauses on a review that failed and, going on, asks again only who failed', async () => {
      let failing = true
      answer = (member, prompt) => {
        if (member === 'Cid' && failing) return null
        return prompt.includes('评审第') ? `${member}\n结论：通过` : `${member} draft`
      }
      const discussion = await discussions.create(review())
      await until(() => state(discussion.id) === 'paused')
      expect(discussions.posts(discussion.id).at(-1)?.text).toContain('Cid 没有完成第 1 版的评审')
      failing = false
      await discussions.control(discussion.id, 'resume')
      await until(() => state(discussion.id) === 'done')
      expect(prompts(discussion, 'Bob')).toHaveLength(1)
      expect(stages(discussions.posts(discussion.id))).toEqual(['1:draft:done', '2:review:done:pass', '2:review:failed', '2:review:done:pass', '2:final:done:pass'])
    })

    it('takes the latest draft as final when concluded, and does not call it passed', async () => {
      answer = (member, prompt) => prompt.includes('评审第') ? `${member}: no\n结论：需修改` : `${member} draft`
      const discussion = await discussions.create(review({ maxRounds: 3 }))
      await until(() => discussions.posts(discussion.id).some((post) => post.stage === 'revise' && post.state === 'done'))
      await discussions.control(discussion.id, 'conclude')
      await until(() => state(discussion.id) === 'done')
      expect(discussions.posts(discussion.id).at(-1)).toMatchObject({ stage: 'final', verdict: 'change', version: 2 })
      // One more pass, asked for after: the reviews of the final draft follow.
      await discussions.control(discussion.id, 'nextRound')
      await until(() => state(discussion.id) === 'done' && discussions.posts(discussion.id).filter((post) => post.stage === 'final').length === 2)
    })

    it('keeps its members, its topic, and names until nothing is out', async () => {
      answer = (member, prompt) => prompt.includes('评审第') ? `${member}\n结论：通过` : `${member} draft`
      const discussion = await discussions.create(review())
      await expect(discussions.post(discussion.id, 'you?', [by(discussion, 'Bob').id])).rejects.toMatchObject({ reason: 'discussion-busy' })
      await until(() => state(discussion.id) === 'done')
      await expect(discussions.newTopic(discussion.id, 'another')).rejects.toMatchObject({ reason: 'discussion-format' })
      await expect(discussions.addMember(discussion.id, { agent: 'claude', name: 'Dan' })).rejects.toMatchObject({ reason: 'discussion-member-format' })
      await expect(discussions.removeMember(discussion.id, by(discussion, 'Bob').id)).rejects.toMatchObject({ reason: 'discussion-member-format' })
      await discussions.post(discussion.id, 'why?', [by(discussion, 'Bob').id])
      await until(() => discussions.posts(discussion.id).some((post) => post.kind === 'reply' && post.state === 'done'))
    })
  })

  describe('research', () => {
    // Cid splits and reports; Ann and Bob each look into a part.
    const research = (overrides: Partial<DiscussionCreate> = {}) => fields({ format: 'research', chair: 2, ...overrides })
    const stages = (posts: DiscussionPost[]) => posts.filter((post) => post.kind !== 'notice').map((post) => `${post.round}:${post.stage}:${post.state}`)
    const split = '这样拆。\n\n分工：\n- Ann：查缓存放哪\n- Bob：查失效策略'

    it('splits the topic, has each member look into its own part alone, then the chair reports', async () => {
      answer = (member, prompt) => prompt.includes('## 拆题') ? split : prompt.includes('## 汇总') ? 'the report' : `${member} found things`
      const discussion = await discussions.create(research())
      await until(() => state(discussion.id) === 'done')
      const posts = discussions.posts(discussion.id)
      expect(stages(posts)).toEqual(['1:split:done', '2:research:done', '2:research:done', '3:final:done'])
      expect(posts.at(-1)).toMatchObject({ kind: 'summary', memberId: by(discussion, 'Cid').id, text: 'the report' })
      const ann = prompts(discussion, 'Ann')
      expect(ann[0]).toContain('查缓存放哪')
      expect(ann[0]).not.toContain('查失效策略')
      expect(prompts(discussion, 'Bob')[0]).not.toContain('Ann found things')
      expect(prompts(discussion, 'Cid').at(-1)).toContain('Ann found things')
      expect(prompts(discussion, 'Cid').at(-1)).toContain('Bob found things')
    })

    it('pauses on a split that leaves a member out, and asks the chair again going on', async () => {
      let splits = 0
      answer = (member, prompt) => prompt.includes('## 拆题') ? (++splits === 1 ? '分工：\n- Ann：全部' : split) : prompt.includes('## 汇总') ? 'report' : `${member} found`
      const discussion = await discussions.create(research())
      await until(() => state(discussion.id) === 'paused')
      expect(discussions.posts(discussion.id).at(-1)?.text).toContain('没有给 Bob 分配')
      await discussions.control(discussion.id, 'resume')
      await until(() => state(discussion.id) === 'done')
      expect(splits).toBe(2)
      await expect(discussions.control(discussion.id, 'nextRound')).rejects.toMatchObject({ reason: 'discussion-format' })
    })

    it('lists the members by letter for the split and takes the parts given by letter, anonymous or not', async () => {
      answer = (member, prompt) => prompt.includes('## 拆题') ? '分工：\n- A：查缓存放哪\n- 成员 B：查失效策略' : prompt.includes('## 汇总') ? 'report' : `${member} found`
      for (const anonymous of [false, true]) {
        const discussion = await discussions.create(research({ anonymous }))
        await until(() => state(discussion.id) === 'done')
        expect(prompts(discussion, 'Cid')[0]).toContain(anonymous ? '- A：成员 A' : '- A：Ann')
        expect(prompts(discussion, 'Cid')[0]).toContain('不要启动子代理')
        expect(prompts(discussion, 'Ann')[0]).toContain('查缓存放哪')
        expect(prompts(discussion, 'Bob')[0]).toContain('查失效策略')
      }
    })

    it('goes on from a split after the chair answered a mention in its round', async () => {
      let splits = 0
      answer = (member, prompt) => prompt.includes('## 拆题') ? (++splits, split) : prompt.includes('## 汇总') ? 'report' : prompt.includes('why?') ? 'because' : `${member} found`
      const discussion = await discussions.create(research())
      await discussions.control(discussion.id, 'pause')
      await until(() => state(discussion.id) === 'paused')
      await discussions.post(discussion.id, 'Cid, why?', [by(discussion, 'Cid').id])
      await until(() => discussions.posts(discussion.id).some((post) => post.kind === 'reply' && post.state === 'done'))
      await discussions.control(discussion.id, 'resume')
      await until(() => state(discussion.id) === 'done')
      expect(splits).toBe(1)
      expect(prompts(discussion, 'Ann')[0]).toContain('查缓存放哪')
    })

    it('reports on the findings in once concluded, without one still failing', async () => {
      answer = (member, prompt) => prompt.includes('## 拆题') ? split : prompt.includes('## 汇总') ? 'report' : member === 'Bob' ? null : `${member} found`
      const discussion = await discussions.create(research())
      await until(() => state(discussion.id) === 'paused')
      await discussions.control(discussion.id, 'conclude')
      await until(() => state(discussion.id) === 'done')
      expect(stages(discussions.posts(discussion.id)).at(-1)).toBe('3:final:done')
    })
  })

  describe('a member that is a saved agent', () => {
    const saved = new Map<string, AgentProfile>()
    let held: 'acceptEdits' | null
    const profile = (name: string, fields: Record<string, unknown> = {}) => {
      const made = AgentProfile.parse({ id: randomUUID(), name, agent: 'claude', instructions: `${name} reviews code.`, archivedAt: null, createdAt: 0, updatedAt: 0, ...fields })
      saved.set(made.id, made)
      return made
    }
    beforeEach(() => {
      saved.clear()
      held = null
      discussions.setProfiles({ saved: (id) => saved.get(id) ?? null, heldMode: async () => held })
    })

    it('joins as the agent is now, whatever the member said, and its conversation runs as it', async () => {
      const reviewer = profile('Reviewer')
      held = 'acceptEdits'
      const discussion = await discussions.create(fields({ members: [
        { profileId: reviewer.id, agent: 'codex', name: 'Someone', model: 'other', effort: 'xhigh', role: 'look for risks' },
        { agent: 'claude', name: 'Bob' }
      ], chair: 1 }))
      const member = by(discussion, 'Reviewer')
      expect(member).toMatchObject({ profileId: reviewer.id, agent: 'claude', model: null, effort: null, role: 'look for risks', permissionMode: 'acceptEdits' })
      expect(by(discussion, 'Bob').profileId).toBeNull()
      expect(conversations.get(member.conversationId).profile).toMatchObject({ id: reviewer.id, name: 'Reviewer' })
      expect(conversations.get(by(discussion, 'Bob').conversationId).profile ?? null).toBeNull()
      await until(() => prompts(discussions.get(discussion.id), 'Reviewer').length > 0 && prompts(discussions.get(discussion.id), 'Bob').length > 0)
      expect(prompts(discussions.get(discussion.id), 'Reviewer')[0]).toContain('你的工作指令里要求修改文件')
      expect(prompts(discussions.get(discussion.id), 'Bob')[0]).not.toContain('你的工作指令里要求修改文件')
      await until(() => state(discussion.id) === 'done')
    })

    it('keeps the mode the member picked over the one the user holds the agent to', async () => {
      const reviewer = profile('Reviewer')
      held = 'acceptEdits'
      const discussion = await discussions.create(fields({ members: [{ profileId: reviewer.id, agent: 'claude', name: 'x', permissionMode: 'plan' }, { agent: 'claude', name: 'Bob' }], chair: 1 }))
      expect(by(discussion, 'Reviewer').permissionMode).toBe('plan')
      await until(() => state(discussion.id) === 'done')
    })

    it('refuses an agent gone, archived, for chat platforms alone, or picked twice', async () => {
      const archived = profile('Old', { archivedAt: 1 })
      const channels = profile('Bot', { audience: 'channels' })
      const reviewer = profile('Reviewer')
      const two = (first: string, second?: string) => fields({ members: [{ profileId: first, agent: 'claude', name: 'a' }, second ? { profileId: second, agent: 'claude', name: 'b' } : { agent: 'claude', name: 'Bob' }], chair: 0 })
      await expect(discussions.create(two(randomUUID()))).rejects.toMatchObject({ reason: 'discussion-member-profile-not-found' })
      await expect(discussions.create(two(archived.id))).rejects.toMatchObject({ reason: 'discussion-member-profile-archived' })
      await expect(discussions.create(two(channels.id))).rejects.toMatchObject({ reason: 'discussion-member-profile-for-channels' })
      await expect(discussions.create(two(reviewer.id, reviewer.id))).rejects.toMatchObject({ reason: 'discussion-member-profile-taken' })
      expect(discussions.list()).toEqual([])
    })

    it('takes one in midway, once', async () => {
      const reviewer = profile('Reviewer')
      const discussion = await discussions.create(fields())
      const joined = await discussions.addMember(discussion.id, { profileId: reviewer.id, agent: 'claude', name: 'x' })
      const member = by(joined, 'Reviewer')
      expect(member.profileId).toBe(reviewer.id)
      expect(conversations.get(member.conversationId).profile?.id).toBe(reviewer.id)
      await expect(discussions.addMember(discussion.id, { profileId: reviewer.id, agent: 'claude', name: 'y' })).rejects.toMatchObject({ reason: 'discussion-member-profile-taken' })
      await until(() => state(discussion.id) === 'done')
    })
  })
})
