import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentProfile, Conversation, isHome, type ChatItem, type WechatRemoteStatus } from '@antumi/protocol'
import { CredentialStore } from './credential-store'
import { applyLegacyMigrations } from './legacy-database'
import { MIGRATIONS, TaskStore } from './task-store'
import { type IlinkCommand, type IlinkMessage, type IlinkResult } from './wechat-ilink'
import { WechatRemoteService, type WechatOwnerActions } from './wechat-remote'
import { WechatRemoteStore } from './wechat-remote-store'

const FIRST = '11111111-1111-4111-8111-111111111111'
const SECOND = '22222222-2222-4222-8222-222222222222'
const AGENT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OTHER_AGENT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const STAGE = 'stage'
const OWNER = 'owner'
const TEXT = 'source text'
const confirmation = { type: 'scan', value: { status: 'confirmed', bot_token: 'private-token', ilink_bot_id: 'bot', ilink_user_id: OWNER, baseurl: 'https://ilinkai.weixin.qq.com' } } as const
type Approval = Extract<ChatItem, { kind: 'approval' }>
type Question = Extract<ChatItem, { kind: 'question' }>
type Call = { command: IlinkCommand; answer(result: IlinkResult): void }

describe('WeChat remote control', () => {
  let folder: string
  let taskStore: TaskStore
  let store: WechatRemoteStore
  let credentials: CredentialStore
  let service: WechatRemoteService
  let conversations: Conversation[]
  let pending: Approval | Question | null
  let tool: Extract<ChatItem, { kind: 'tool' }> | null
  let calls: Call[]
  let failure: IlinkResult | null
  let closeWorker: () => void
  let actions: { [Name in keyof WechatOwnerActions]: ReturnType<typeof vi.fn<WechatOwnerActions[Name]>> }
  let now: number
  let profiles: AgentProfile[]
  let gate: Promise<void> | null

  // As AgentProfileService.openHome: the home it has, or a new one not started yet.
  const openHome = async (id: string) => {
    if (gate) await gate
    const profile = profiles.find((each) => each.id === id)
    if (!profile) throw Error('profile missing')
    const current = conversations.find((each) => each.id === profile.homeConversationId)
    if (current && isHome(current, profile)) return current
    const home = Conversation.parse({
      id: randomUUID(), title: profile.name, titleLocked: false, agent: 'claude', workspacePath: folder, projectPaths: [folder],
      managedWorkspace: false, sessionId: null, createdAt: 0, updatedAt: 0, profile,
      chatOptions: { permissionMode: 'bypass', model: null, effort: null }
    })
    conversations.push(home)
    profile.homeConversationId = home.id
    return home
  }
  const homeOf = (id: string) => conversations.find((each) => each.id === profiles.find((profile) => profile.id === id)?.homeConversationId)!

  const setup = () => {
    const service = new WechatRemoteService(store, {
      credentials,
      get: (id) => {
        const conversation = conversations.find((choice) => choice.id === id)
        if (!conversation) throw Error('conversation missing')
        return conversation
      },
      items: () => [tool, pending].filter((item) => item !== null),
      pendingRequest: (id, stage, request) => id === FIRST && stage === pending?.stageId && request === pending?.requestId ? pending : null,
      replyOf: (_id, ref) => ref.startsWith('wechat-') ? 'private-token final text' : `reply to ${ref}`,
      sentRef: () => false,
      changed: () => {},
      profile: (id) => profiles.find((each) => each.id === id) ?? null,
      openHome,
      now: () => now,
      launch: (onExit) => {
        const outstanding = new Set<Call>()
        closeWorker = onExit
        return {
          call: (command) => new Promise((resolve) => {
            const call: Call = { command, answer: (result) => { outstanding.delete(call); resolve(result) } }
            outstanding.add(call)
            calls.push(call)
            if (command.type === 'qr') call.answer({ type: 'qr', value: { qrcode: 'ticket', qrcode_img_content: 'qr' } })
            if (command.type === 'send') { call.answer(failure ?? { type: 'send' }); failure = null }
          }),
          stop: () => { for (const call of outstanding) call.answer({ type: 'error', code: 'network' }) }
        }
      }
    })
    service.setActions(actions)
    service.start()
    return service
  }

  beforeEach(async () => {
    folder = mkdtempSync(join(tmpdir(), 'antumi-wechat-test-'))
    writeFileSync(join(folder, 'src.txt'), 'content')
    const database = join(folder, 'antumi.db')
    taskStore = new TaskStore(database)
    store = new WechatRemoteStore(database)
    credentials = new CredentialStore(join(folder, 'credentials.json'))
    now = 1_000_000
    conversations = [FIRST, SECOND].map((id) => Conversation.parse({
      id, title: id, titleLocked: false, agent: 'claude', workspacePath: folder, projectPaths: [folder],
      managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0, chat: { turn: 'idle' }
    }))
    profiles = [AGENT, OTHER_AGENT].map((id, index) => AgentProfile.parse({
      id, name: index ? 'Reviewer' : '开发员', agent: 'claude', capability: 'develop', archivedAt: null, createdAt: 1, updatedAt: 1
    }))
    gate = null
    pending = null
    tool = null
    calls = []
    failure = null
    actions = {
      send: vi.fn<WechatOwnerActions['send']>().mockImplementation(async (_id, _text, _ref, check) => check()),
      interrupt: vi.fn<WechatOwnerActions['interrupt']>(),
      resume: vi.fn<WechatOwnerActions['resume']>().mockImplementation(async (id, check) => {
        check()
        conversations.find((each) => each.id === id)!.sessionId = 'started'
      }),
      respond: vi.fn<WechatOwnerActions['respond']>()
    }
    service = setup()
  })

  afterEach(() => {
    service.stop()
    store.close()
    taskStore.close()
    rmSync(folder, { force: true, recursive: true })
  })

  const next = async (type: IlinkCommand['type'], since = 0) => {
    let call: Call | undefined
    await vi.waitFor(() => {
      call = calls.slice(since).find((call) => call.command.type === type)
      expect(call).toBeDefined()
    }, { timeout: 3500 })
    return call!
  }

  const pair = async () => {
    const started = await service.beginPairing()
    const scan = await next('scan')
    scan.answer(confirmation)
    await vi.waitFor(() => expect(service.status().state).toBe('confirm'))
    expect(JSON.stringify(service.status())).not.toContain('private-token')
    expect(calls.some((call) => call.command.type === 'poll')).toBe(false)
    return service.confirmPairing(started.pairing!.id, FIRST)
  }

  const packet = (messageId: string, text: string, overrides: Partial<IlinkMessage> = {}): IlinkMessage => ({
    message_id: messageId, from_user_id: OWNER, create_time_ms: ++now, message_type: 1,
    message_state: 2, item_list: [{ type: 1, text_item: { text } }], context_token: 'context', ...overrides
  })

  const publish = async (messages: IlinkMessage[], cursor: string, since = 0) => {
    const poll = await next('poll', since)
    poll.answer({ type: 'poll', value: { cursor, messages } })
    await next('poll', calls.indexOf(poll) + 1)
    return calls.indexOf(poll) + 1
  }

  const sent = () => calls.flatMap((call) => call.command.type === 'send' ? [call.command.text] : [])
  const turn = (ref: string, state: 'completed' | 'failed' = 'completed'): ChatItem => ({
    kind: 'turn', id: `turn:${ref}`, stageId: STAGE, at: ++now, revision: 0, state, error: null, durationMs: 1
  })

  const approval = (overrides: Partial<Approval> = {}): Approval => ({
    kind: 'approval', id: 'a:request', requestId: 'request', stageId: STAGE, at: ++now, revision: 1,
    title: join(folder, 'src.txt'), tool: 'Edit', toolItemId: null, detail: 'private-token', resolution: null,
    decisions: ['allow', 'deny'], choices: [{ id: 'once', decision: 'allow', grants: [] }, { id: 'no', decision: 'deny', grants: [] }],
    ...overrides
  })

  it('keeps pairing temporary and handles a PIN before desktop consent', async () => {
    const status = await service.beginPairing()
    const scan = await next('scan')
    scan.answer({ type: 'scan', value: { status: 'confirmed_but_need_verifycode' } })
    await vi.waitFor(() => expect(service.status().state).toBe('pin'))
    await service.submitPin(status.pairing!.id, '123456')
    const checked = await next('scan', calls.indexOf(scan) + 1)
    expect(checked.command).toMatchObject({ type: 'scan', pin: '123456' })
    checked.answer(confirmation)
    await vi.waitFor(() => expect(service.status().state).toBe('confirm'))
    expect(credentials.instances('wechat-remote')).toEqual([])
    await service.cancelPairing(status.pairing!.id)
    expect(service.status().state).toBe('off')
    expect(calls.some((call) => call.command.type === 'poll')).toBe(false)
  })

  it('rejects a QR redirect outside Tencent and supports bounded refresh', async () => {
    await service.beginPairing()
    const scan = await next('scan')
    scan.answer({ type: 'scan', value: { status: 'expired' } })
    const refreshed = await next('scan', calls.indexOf(scan) + 1)
    refreshed.answer({ type: 'scan', value: { status: 'scaned_but_redirect', redirect_host: 'example.org' } })
    await vi.waitFor(() => expect(service.status()).toMatchObject({ state: 'error', error: 'protocol' }))
  })

  it('checks the owner, deduplicates input and routes final text by its exact turn ref', async () => {
    await pair()
    const valid = packet('3', TEXT)
    const cursor = await publish([
      packet('1', 'not the owner', { from_user_id: 'stranger' }),
      packet('2', 'group', { group_id: 'group' }),
      valid, valid
    ], 'cursor-1')
    expect(actions.send).toHaveBeenCalledExactlyOnceWith(FIRST, TEXT, expect.stringMatching(/^wechat-/), expect.any(Function))
    const ref = String(actions.send.mock.calls[0]?.[2])
    service.observe(FIRST, [turn('ordinary-desktop-ref'), turn(ref)])
    await vi.waitFor(() => expect(sent()).toEqual(['Antumi 中的对话已完成。', '[已隐藏] final text']))
    const current = await next('poll', cursor)
    expect(current.command).toMatchObject({ cursor: 'cursor-1' })
    expect(store.binding()?.cursor).toBe('cursor-1')
  })

  it('invalidates the old inputs and replies when changing the selected conversation', async () => {
    await pair()
    await publish([packet('5', '/status')], 'cursor-5')
    const stale = packet('6', TEXT)
    now += 10
    const since = calls.length
    await service.bindConversation(SECOND)
    const poll = await next('poll', since)
    expect(poll.command).toMatchObject({ cursor: 'cursor-5' })
    await publish([stale, packet('7', 'new conversation')], 'cursor-7', since)
    expect(actions.send).toHaveBeenCalledExactlyOnceWith(SECOND, 'new conversation', expect.any(String), expect.any(Function))
    conversations[1]!.archivedAt = now
    service.conversationChanged(SECOND)
    expect(service.status()).toMatchObject({ paired: true, enabled: false, conversationId: null })
    await service.remove()
    expect(credentials.instances('wechat-remote')).toEqual([])
  })

  it('cancels queued desktop notifications when muted and still answers WeChat turns', async () => {
    await pair()
    const queued = turn('desktop-before-mute')
    service.observe(FIRST, [queued])
    expect(store.nextReply(now)?.notification).toBe('completed')

    await service.setNotification('completed', false)
    expect(store.nextReply(now)).toBeNull()
    expect(store.binding()?.notifications).toEqual({ completed: false, failed: true, requests: true })
    await service.setNotification('completed', true)
    await service.setNotification('completed', false)
    const since = await publish([packet('51', TEXT)], 'cursor-51')
    expect(sent()).not.toContain('Antumi 中的对话已完成。')
    const wechatRef = actions.send.mock.calls[0]![2]
    service.observe(FIRST, [turn('desktop-after-mute'), turn('desktop-failure', 'failed'), turn(wechatRef)])
    await vi.waitFor(() => expect(sent()).toEqual(['对话运行失败，请在 Antumi 中查看。', '[已隐藏] final text']))
    await service.setNotification('failed', false)
    await publish([packet('52', '/status')], 'cursor-52', since)
    service.observe(FIRST, [turn('other-desktop-failure', 'failed')])
    expect(sent().filter((text) => text === '对话运行失败，请在 Antumi 中查看。')).toHaveLength(1)
  })

  it('shows safe progress and an actionable request on demand even with request notices muted', async () => {
    await pair()
    const conversation = conversations[0]!
    conversation.chat = { turn: 'running', doing: { tool: 'commandExecution', title: 'pnpm test --secret never-send' } }
    let since = await publish([packet('61', '/status')], 'cursor-61')
    await vi.waitFor(() => expect(sent()).toContain('正在运行测试。'))
    expect(sent().join(' ')).not.toContain('never-send')

    await service.setNotification('requests', false)
    conversation.chat = { turn: 'awaiting' }
    pending = approval()
    service.observe(FIRST, [pending])
    expect(store.nextReply(now)).toBeNull()
    expect(sent().some((text) => text.includes('/approve'))).toBe(false)
    since = await publish([packet('62', '/status')], 'cursor-62', since)
    const instructions = await vi.waitFor(() => {
      const text = sent().find((text) => text.includes('/approve'))
      expect(text).toBeDefined()
      return text!
    })
    expect(sent()).toContain('对话等待确认。')
    const code = instructions.match(/\/deny ([a-f0-9]{8})/)![1]
    await publish([packet('63', `/deny ${code}`)], 'cursor-63', since)
    expect(actions.respond).toHaveBeenCalledExactlyOnceWith(FIRST, 'request', { decision: 'deny', choice: 'no' })
  })

  it('only lists, switches to and resumes conversations authorized on the desktop', async () => {
    await pair()
    const third = '33333333-3333-4333-8333-333333333333'
    conversations.push({ ...conversations[0]!, id: third, title: 'Not authorized' })
    conversations[1]!.sessionId = null
    let since = await publish([packet('23', '/sessions'), packet('24', '/use ' + SECOND)], 'cursor-24')
    await vi.waitFor(() => expect(sent().join(' ')).toContain('该对话未授权'))
    expect(sent().join(' ')).not.toContain(SECOND)
    await service.setConversationAccess(SECOND, true)
    expect(store.binding()?.allowed).toEqual([FIRST, SECOND])

    since = await publish([packet('25', '/sessions')], 'cursor-25', since)
    await vi.waitFor(() => expect(sent().join(' ')).toContain('/use ' + SECOND))
    expect(sent().join(' ')).not.toContain(third)
    since = await publish([packet('26', '/use ' + SECOND)], 'cursor-26', since)
    await vi.waitFor(() => expect(sent().some((text) => text.includes('已切换到'))).toBe(true))
    expect(service.status()).toMatchObject({ conversationId: SECOND, authorizedConversationIds: [FIRST, SECOND] })

    conversations[1]!.chatOptions = { permissionMode: 'bypass', model: null, effort: null }
    since = await publish([packet('27', '/resume')], 'cursor-27', since)
    expect(actions.resume).not.toHaveBeenCalled()
    conversations[1]!.chatOptions.permissionMode = 'ask'
    await publish([packet('28', '/resume')], 'cursor-28', since)
    expect(actions.resume).toHaveBeenCalledExactlyOnceWith(SECOND, expect.any(Function))
    await service.setConversationAccess(SECOND, false)
    expect(service.status()).toMatchObject({ conversationId: FIRST, authorizedConversationIds: [FIRST] })
  })

  it('shows choice questions and sends each valid selection only once', async () => {
    await pair()
    const since = await publish([packet('31', '/status')], 'cursor-31')
    pending = {
      kind: 'question', id: 'q:pick', requestId: 'pick', stageId: STAGE, at: ++now, revision: 1, answers: null, resolution: null,
      questions: [{ id: 'choice', header: '', question: 'Which checks should run?', multiSelect: true,
        options: [{ label: 'Lint', description: null }, { label: 'Tests', description: null }] }]
    }
    service.observe(FIRST, [pending])
    const body = await vi.waitFor(() => {
      const text = sent().find((text) => text.includes('Which checks should run?'))
      expect(text).toBeDefined()
      return text!
    })
    expect(body).toContain('1. Lint\n2. Tests')
    const code = body.match(/\/answer ([a-f0-9]{8}) 1/)![1]
    await publish([packet('32', `/answer ${code} 4`), packet('33', `/answer ${code} 1,2`), packet('34', `/answer ${code} 2`)], 'cursor-34', since)
    expect(actions.respond).toHaveBeenCalledExactlyOnceWith(FIRST, 'pick', { decision: 'allow', answers: { choice: ['Lint', 'Tests'] } })
  })

  it('only approves a Codex file change when its preview still matches', async () => {
    await pair()
    const since = await publish([packet('41', '/status')], 'cursor-41')
    tool = {
      kind: 'tool', id: 't:change', stageId: STAGE, at: ++now, revision: 1, name: 'fileChange',
      title: 'Untrusted display title', input: null, output: null, status: 'running',
      diffs: [{ path: join(folder, 'src.txt'), change: 'update', patch: 'patch preview' }]
    }
    pending = approval({ tool: 'fileChange', toolItemId: tool.id })
    service.observe(FIRST, [pending])
    const body = await vi.waitFor(() => {
      const text = sent().find((text) => text.includes('/approve'))
      expect(text).toBeDefined()
      return text!
    })
    expect(body).toContain('编辑文件\nsrc.txt')
    expect(body).not.toContain('patch preview')
    const code = body.match(/\/approve ([a-f0-9]{8})/)![1]
    tool = { ...tool, revision: 2, diffs: [{ ...tool.diffs[0]!, patch: 'different patch' }] }
    const afterStale = await publish([packet('42', `/approve ${code}`)], 'cursor-42', since)
    expect(actions.respond).not.toHaveBeenCalled()

    const room = sent().length
    pending = approval({ id: 'a:next-edit', requestId: 'next-edit', tool: 'fileChange', toolItemId: tool.id })
    service.observe(FIRST, [pending])
    const message = await vi.waitFor(() => {
      const current = sent().slice(room).find((text) => text.includes('/deny'))
      expect(current).toBeDefined()
      return current!
    })
    const freshCode = message.match(/\/deny ([a-f0-9]{8})/)![1]
    await publish([packet('43', `/deny ${freshCode}`)], 'cursor-43', afterStale)
    expect(actions.respond).toHaveBeenCalledExactlyOnceWith(FIRST, 'next-edit', { decision: 'deny', choice: 'no' })
  })

  it('accepts only a current, one-use approval with no persistent grants', async () => {
    await pair()
    const cursor = await publish([packet('8', '/help')], 'cursor-8')
    await vi.waitFor(() => expect(sent().some((text) => text.includes('发送 /status 查看当前动作和待确认请求。') && text.includes('只回复提醒中的一条命令'))).toBe(true))
    pending = approval()
    service.observe(FIRST, [pending])
    const instructions = await vi.waitFor(() => {
      const text = sent().find((text) => text.startsWith('待确认操作'))
      expect(text).toBeDefined()
      return text!
    })
    const code = instructions.match(/\/approve ([a-f0-9]{8})/)![1]
    expect(instructions).toContain('审批码有效 5 分钟')
    expect(instructions.split('\n')).toEqual(expect.arrayContaining([`/approve ${code}`, `/deny ${code}`]))
    await publish([packet('9', `/approve ${code}`), packet('10', `/approve ${code}`)], 'cursor-10', cursor)
    expect(actions.respond).toHaveBeenCalledExactlyOnceWith(FIRST, 'request', { decision: 'allow', choice: 'once' })
    expect(sent().join(' ')).not.toContain('private-token')
    pending = approval({ id: 'a:other', requestId: 'other', tool: 'Bash', title: 'private shell text' })
    service.observe(FIRST, [pending])
    await vi.waitFor(() => expect(sent()).toContain('对话有操作等待确认，请在 Antumi 中查看。'))
    expect(sent().join(' ')).not.toContain('private shell text')
  })

  it('rejects an approval after desktop resolution and after expiry', async () => {
    await pair()
    let cursor = await publish([packet('16', '/status')], 'cursor-16')
    pending = approval()
    service.observe(FIRST, [pending])
    await vi.waitFor(() => expect(sent().some((text) => text.includes('/approve'))).toBe(true))
    const code = sent().join(' ').match(/\/approve ([a-f0-9]{8})/)![1]
    pending = { ...pending, resolution: 'allowed', revision: 2 }
    cursor = await publish([packet('17', `/approve ${code}`)], 'cursor-17', cursor)
    pending = approval({ id: 'a:later', requestId: 'later' })
    service.observe(FIRST, [pending])
    await vi.waitFor(() => expect(sent().filter((text) => text.includes('/approve'))).toHaveLength(2))
    const later = sent().filter((text) => text.includes('/approve')).at(-1)?.match(/\/approve ([a-f0-9]{8})/)?.[1]
    now += 5 * 60_000 + 1
    await publish([packet('18', `/deny ${later}`)], 'cursor-18', cursor)
    expect(actions.respond).not.toHaveBeenCalled()
  })

  it('continues sending desktop notices after an ambiguous delivery without replaying it', async () => {
    await pair()
    failure = { type: 'error', code: 'network' }
    const index = await publish([packet('11', '/status')], 'cursor-11')
    expect(service.status().state).toBe('ready')
    expect(sent()).toHaveLength(1)

    service.observe(FIRST, [turn('desktop-after-timeout')])
    await vi.waitFor(() => expect(sent()).toEqual(['对话空闲，可以发送消息。', 'Antumi 中的对话已完成。']))

    await publish([packet('11', '/status')], 'cursor-12', index)
    const last = calls.length
    closeWorker()
    const reopened = await next('poll', last)
    expect(reopened.command).toMatchObject({ cursor: 'cursor-12' })
    expect(sent()).toHaveLength(2)
  }, 5000)

  it('recovers the committed batch and skips control commands that were already acting', async () => {
    await pair()
    service.stop()
    const version = store.binding()!.version
    store.receive(version, 'committed', [{ id: 'control', text: '/stop', received: now }, { id: 'queued', text: TEXT, received: now }])
    store.inputState('control', 'acting')
    const last = calls.length
    service = setup()
    const resume = await next('poll', last)
    expect(resume.command).toMatchObject({ cursor: 'committed' })
    await publish([packet('13', '/status')], 'new-cursor', last)
    expect(actions.interrupt).not.toHaveBeenCalled()
    expect(actions.send).toHaveBeenCalledExactlyOnceWith(FIRST, TEXT, 'queued', expect.any(Function))
  })

  it('requires a new scan when the service marks the existing session invalid', async () => {
    await pair()
    const poll = await next('poll')
    poll.answer({ type: 'error', code: 'auth' })
    await vi.waitFor(() => expect(service.status()).toMatchObject({ state: 'reauth', enabled: false }))
    expect(store.binding()).toMatchObject({ reauth: true, enabled: false })
    await expect(service.setEnabled(true)).rejects.toThrow()
    const status: WechatRemoteStatus = await service.beginPairing()
    expect(status.state).toBe('pairing')
  })
  it('authorizes agents within the limit conversations share and binds to the agent home', async () => {
    await pair()
    const extra = Array.from({ length: 10 }, () => randomUUID())
    for (const id of extra) conversations.push({ ...conversations[0]!, id })
    for (const id of extra) await service.setConversationAccess(id, true)
    await service.setAgentAccess(AGENT, true)
    expect(service.status()).toMatchObject({ authorizedAgentIds: [AGENT], agentId: null, conversationId: FIRST })
    expect(store.binding()).toMatchObject({ agents: [AGENT], agent: null })
    await expect(service.setAgentAccess(OTHER_AGENT, true)).rejects.toThrow('wechat-too-many-conversations')
    await expect(service.setConversationAccess(SECOND, true)).rejects.toThrow('wechat-too-many-conversations')

    await service.bindAgent(AGENT, true)
    const home = homeOf(AGENT)
    expect(service.status()).toMatchObject({ authorizedAgentIds: [AGENT], agentId: AGENT, conversationId: home.id })
    // Its home authorized as a conversation as well takes no second place.
    await service.setConversationAccess(home.id, true)
    expect(service.status().authorizedConversationIds).toContain(home.id)
    profiles[1]!.archivedAt = now
    await expect(service.setAgentAccess(OTHER_AGENT, true)).rejects.toThrow('wechat-agent-unavailable')
  })

  it('lists agents first and switches to one with /use', async () => {
    await pair()
    await service.setConversationAccess(SECOND, true)
    await service.setAgentAccess(AGENT, true)
    const since = await publish([packet('81', '/sessions')], 'cursor-81')
    const list = await vi.waitFor(() => {
      const text = sent().find((each) => each.startsWith('桌面已授权的智能体和对话'))
      expect(text).toBeDefined()
      return text!
    })
    expect(list.indexOf(`「开发员」常驻会话（未启动）\n/use ${AGENT}`)).toBeGreaterThan(0)
    expect(list.indexOf(`/use ${AGENT}`)).toBeLessThan(list.indexOf(`/use ${FIRST}`))
    expect(list).toContain(`${FIRST}（当前）`)
    await publish([packet('82', '/use ' + AGENT)], 'cursor-82', since)
    await vi.waitFor(() => expect(sent()).toContain('已切换到「开发员」的常驻会话。发送消息即可启动。'))
    expect(service.status()).toMatchObject({ agentId: AGENT, conversationId: homeOf(AGENT).id })
  })

  it('starts a never-started home on a message, while a bypass conversation still needs the desktop to resume', async () => {
    await pair()
    conversations[1]!.sessionId = null
    conversations[1]!.chatOptions = { permissionMode: 'bypass', model: null, effort: null }
    await service.setConversationAccess(SECOND, true)
    const bound = calls.length
    await service.bindAgent(AGENT, true)
    const home = homeOf(AGENT)
    let since = await publish([packet('91', '/status')], 'cursor-91', bound)
    await vi.waitFor(() => expect(sent()).toContain('常驻会话未启动，发送消息即可启动。'))
    since = await publish([packet('92', TEXT)], 'cursor-92', since)
    await vi.waitFor(() => expect(actions.send).toHaveBeenCalledExactlyOnceWith(home.id, TEXT, expect.stringMatching(/^wechat-/), expect.any(Function)))
    expect(actions.resume).toHaveBeenCalledExactlyOnceWith(home.id, expect.any(Function), AGENT)
    expect(home.sessionId).toBe('started')

    since = await publish([packet('93', '/use ' + SECOND)], 'cursor-93', since)
    await vi.waitFor(() => expect(service.status()).toMatchObject({ agentId: null, conversationId: SECOND }))
    await publish([packet('94', '/resume')], 'cursor-94', since)
    await vi.waitFor(() => expect(sent()).toContain('此对话需要在 Antumi 中恢复。'))
    expect(actions.resume).toHaveBeenCalledOnce()
  })

  it('follows the agent to its new home, and a message sent meanwhile reaches the new one', async () => {
    await pair()
    const bound = calls.length
    await service.bindAgent(AGENT)
    const first = homeOf(AGENT)
    first.sessionId = 'old'
    const since = await publish([packet('101', '/status')], 'cursor-101', bound)
    await vi.waitFor(() => expect(sent()).toContain('对话空闲，可以发送消息。'))
    let release = () => {}
    gate = new Promise((resolve) => { release = resolve })
    first.archivedAt = now
    service.conversationChanged(first.id)
    const poll = await next('poll', since)
    poll.answer({ type: 'poll', value: { cursor: 'cursor-102', messages: [packet('102', TEXT)] } })
    await vi.waitFor(() => expect(store.inbox('queued')).toHaveLength(1))
    expect(actions.send).not.toHaveBeenCalled()
    gate = null
    release()
    await vi.waitFor(() => expect(actions.send).toHaveBeenCalledExactlyOnceWith(homeOf(AGENT).id, TEXT, expect.any(String), expect.any(Function)))
    expect(homeOf(AGENT).id).not.toBe(first.id)
    expect(actions.resume).toHaveBeenCalledExactlyOnceWith(homeOf(AGENT).id, expect.any(Function), AGENT)
    await vi.waitFor(() => expect(sent()).toContain('「开发员」的常驻会话已换新。'))
    expect(service.status()).toMatchObject({ enabled: true, agentId: AGENT, conversationId: homeOf(AGENT).id, authorizedAgentIds: [AGENT] })
  })

  it('posts the reply of a routine run or returned work in an agent home, and a summary for a desktop turn', async () => {
    await pair()
    const bound = calls.length
    await service.bindAgent(AGENT)
    const home = homeOf(AGENT)
    home.sessionId = 'session'
    await publish([packet('111', '/status')], 'cursor-111', bound)
    await vi.waitFor(() => expect(sent()).toContain('对话空闲，可以发送消息。'))
    const before = sent().length
    service.observe(home.id, [turn('schedule:run'), turn('desktop-ref'), turn('agent-result:call'), turn('agent-question:call#1', 'failed')])
    await vi.waitFor(() => expect(sent().slice(before)).toEqual(['reply to schedule:run', 'Antumi 中的对话已完成。', 'reply to agent-result:call', '对话运行失败，请在 Antumi 中查看。']))
    await service.setNotification('completed', false)
    service.observe(home.id, [turn('schedule:muted')])
    expect(store.nextReply(now)).toBeNull()
  })

  it('revokes an agent archived or gone, falling back to a conversation', async () => {
    await pair()
    await service.setAgentAccess(OTHER_AGENT, true)
    await service.bindAgent(AGENT, true)
    expect(service.status()).toMatchObject({ agentId: AGENT, authorizedAgentIds: [OTHER_AGENT, AGENT] })
    profiles[0]!.archivedAt = now
    service.agentChanged(profiles[0]!)
    expect(service.status()).toMatchObject({ agentId: null, conversationId: FIRST, authorizedAgentIds: [OTHER_AGENT] })
    service.stop()
    profiles = profiles.filter((profile) => profile.id !== OTHER_AGENT)
    service = setup()
    expect(service.status()).toMatchObject({ authorizedAgentIds: [], conversationId: FIRST })
  })

  it('reads a binding saved before agents as one with none', () => {
    service.stop()
    store.close()
    taskStore.close()
    const database = join(folder, 'legacy.db')
    const legacy = new DatabaseSync(database)
    applyLegacyMigrations(legacy, MIGRATIONS.slice(0, -1))
    legacy.prepare("INSERT INTO wechat_remote_binding (singleton, credential, version, conversation, enabled, since, cursor, reauth, allowed, notifications) VALUES (1, 'c', 'v', ?, 1, 0, '', 0, ?, '{}')")
      .run(FIRST, JSON.stringify([FIRST]))
    legacy.close()
    taskStore = new TaskStore(database)
    store = new WechatRemoteStore(database)
    service = setup()
    expect(store.binding()).toMatchObject({ allowed: [FIRST], agents: [], agent: null, conversation: FIRST })
    expect(service.status()).toMatchObject({ authorizedAgentIds: [], agentId: null })
  })
})
