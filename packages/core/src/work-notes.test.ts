import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { withoutMessageNotes, type HandedOutItem } from '@antumi/protocol'
import { AttachmentStore } from './attachment-store'
import { ConversationService } from './conversation-service'
import { ConversationStore } from './conversation-store'
import { fakeChatDaemon } from './fake-chat-agent'
import { ProjectRegistry } from './project-registry'
import { TaskStore } from './task-store'
import { WorkNotes } from './work-notes'

describe('the note a caller\'s message carries of what it handed out', () => {
  let root: string
  let db: string
  let tasks: TaskStore
  let conversationStore: ConversationStore
  let projects: ProjectRegistry
  let daemon: ReturnType<typeof fakeChatDaemon>
  let chats: ConversationService
  let notes: WorkNotes
  let items: HandedOutItem[]
  let id: string
  const sent = (sessionId: string) => daemon.written(sessionId).flatMap((frame) => {
    const message = typeof frame === 'object' && frame !== null && Reflect.get(frame, 'type') === 'user' ? Reflect.get(frame, 'message') : null
    return message ? [String(Reflect.get(message, 'content'))] : []
  })
  const item = (over: Partial<HandedOutItem> = {}): HandedOutItem => ({ kind: 'task', id: 'call-1', name: 'Claude Code', title: '修登录', state: 'running', waits: 'running', updatedAt: 1, ...over })
  const say = async (text: string) => {
    const sessionId = chats.get(id).sessionId!
    const before = sent(sessionId).length
    await chats.send(id, text)
    await expect.poll(() => sent(sessionId).length).toBe(before + 1)
    return sent(sessionId).at(-1)!
  }
  beforeEach(async () => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'antumi-work-notes-')))
    db = path.join(root, 'antumi.db')
    tasks = new TaskStore(db); projects = new ProjectRegistry(db); conversationStore = new ConversationStore(db)
    daemon = fakeChatDaemon()
    chats = new ConversationService(conversationStore, daemon, path.join(root, 'sessions'), () => {}, projects, new AttachmentStore(path.join(root, 'attachments')))
    daemon.deliver = (event) => {
      if (event.event === 'data') chats.handleData(event)
      else if (event.event === 'exit') chats.handleExit(event.sessionId, event.exitCode)
      else chats.handleStderr(event.sessionId, event.data)
    }
    items = []
    notes = new WorkNotes(db, () => items)
    chats.setWorkNotes(notes)
    chats.setDelegationAvailable(() => true)
    chats.setHandsOutTasks(true)
    const project = path.join(root, 'app'); mkdirSync(project)
    id = (await chats.create('claude', [project], false, { permissionMode: 'acceptEdits' })).id
  })
  afterEach(() => {
    notes.close(); projects.close(); conversationStore.close(); tasks.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('goes with a message when what it handed out stands otherwise than it was last told, and only then', async () => {
    expect(await say('你好')).toBe('你好')
    items = [item()]
    const first = await say('接着做')
    expect(first).toContain('在进行：\n- 任务「修登录」（交给 Claude Code，callId call-1）')
    expect(withoutMessageNotes(first)).toBe('接着做')
    expect(await say('还有呢')).toBe('还有呢')
    items = [item({ waits: 'owner' })]
    expect(await say('怎么样了')).toContain('在等用户处理')
    // Told before core stopped, it is not told again after.
    notes.close()
    notes = new WorkNotes(db, () => items)
    chats.setWorkNotes(notes)
    expect(await say('再看看')).toBe('再看看')
    items = []
    expect(await say('好了吗')).toContain('派出的活都已经结束')
  })

  it('tells a conversation that may hand work out how follow-ups and tasks go', () => {
    expect(JSON.stringify(daemon.spawns.at(-1))).toContain('antumi_task_dispatch')
    expect(JSON.stringify(daemon.spawns.at(-1))).toContain('antumi_work_list')
  })
})
