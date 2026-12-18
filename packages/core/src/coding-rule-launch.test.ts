import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AttachmentStore } from './attachment-store'
import { CodingRuleService } from './coding-rule-service'
import { CodingRuleStore } from './coding-rule-store'
import { ConversationService } from './conversation-service'
import { ConversationStore } from './conversation-store'
import { fakeChatDaemon } from './fake-chat-agent'
import { ProjectRegistry } from './project-registry'
import { TaskStore } from './task-store'

// A resumed session keeps the instructions it began with (Claude Code 2.1.310, tried: a system
// prompt appended on --resume or --fork-session is not taken), so what a stage is given and shown
// as given must be what its session was started with.
describe('the coding rules a conversation\'s agent is started with', () => {
  let root: string
  let project: string
  let tasks: TaskStore
  let conversations: ConversationStore
  let registry: ProjectRegistry
  let store: CodingRuleStore
  let rules: CodingRuleService
  let daemon: ReturnType<typeof fakeChatDaemon>
  let chats: ConversationService

  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  const told = () => {
    const { args } = daemon.spawns.at(-1)!
    return args.includes('--append-system-prompt') ? args[args.indexOf('--append-system-prompt') + 1] ?? '' : ''
  }
  const shown = async (id: string) => (await rules.conversationSnapshots(chats.get(id))).stages.map((stage) => stage.applied.map((rule) => rule.content))

  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'antumi-rule-launch-')))
    project = path.join(root, 'project'); mkdirSync(project)
    const db = path.join(root, 'antumi.db')
    tasks = new TaskStore(db); conversations = new ConversationStore(db); registry = new ProjectRegistry(db)
    store = new CodingRuleStore(db)
    rules = new CodingRuleService(store, { changed: () => {}, snapshotsChanged: () => {}, resolveProject: async (folder) => folder, discoverNative: async () => [] })
    daemon = fakeChatDaemon()
    chats = new ConversationService(conversations, daemon, path.join(root, 'sessions'), () => {}, registry, new AttachmentStore(path.join(root, 'attachments')), null)
    chats.setCodingRules(rules)
    daemon.deliver = (event) => {
      if (event.event === 'data') chats.handleData(event)
      else if (event.event === 'exit') chats.handleExit(event.sessionId, event.exitCode)
      else chats.handleStderr(event.sessionId, event.data)
    }
  })

  afterEach(() => {
    store.close(); registry.close(); conversations.close(); tasks.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('gives a session it goes on with the rules it began with, and a new session the rules as they are', async () => {
    rules.setEnabled(true)
    const rule = await rules.save({ name: 'Style', content: 'Version 1 rule text.' })
    const created = await chats.create('claude', [project])
    const first = told()
    expect(first).toContain('Version 1 rule text.')
    await chats.send(created.id, 'hello')
    await settle()
    await rules.save({ id: rule.id, name: 'Style', content: 'Version 2 rule text.' })
    await chats.stop(created.id)
    await chats.continue(created.id)
    expect(daemon.spawns.at(-1)!.args).toContain('--resume')
    expect(told()).toBe(first)
    expect(await shown(created.id)).toEqual([['Version 1 rule text.'], ['Version 1 rule text.']])

    const fresh = await chats.create('claude', [project])
    expect(told()).toContain('Version 2 rule text.')
    expect(await shown(fresh.id)).toEqual([['Version 2 rule text.']])
  })

  it('gives and shows none for a session that began before the rules were on', async () => {
    const created = await chats.create('claude', [project])
    await chats.send(created.id, 'hello')
    await settle()
    rules.setEnabled(true)
    await rules.save({ name: 'Style', content: 'Rule text.' })
    await chats.stop(created.id)
    await chats.continue(created.id)
    expect(daemon.spawns.at(-1)!.args).toContain('--resume')
    expect(told()).not.toContain('antumi_rules')
    expect(await shown(created.id)).toEqual([])
  })
})
