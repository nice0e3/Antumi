import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import { WECHAT_MAX_CONVERSATIONS, WechatRemoteNotifications, canBindWechatAgent, canBindWechatConversation, isAntumiRequest, isCommandTool, isHome, isTerminalRunTool, isHostApproval, isPlanApproval, type AgentProfile, type ChatItem, type Conversation, type WechatRemoteNotification, type WechatRemoteStatus } from '@antumi/protocol'
import type { ChatAnswer } from './chat-driver'
import { redact, withoutMachinePaths } from './channel-output'
import type { CredentialStore } from './credential-store'
import { Rejection } from './rejection'
import { IlinkAccount, officialIlinkOrigin, type IlinkMessage, type IlinkResult } from './wechat-ilink'
import { launchIlink, type IlinkWorker, type LaunchIlink } from './wechat-ilink-worker'
import type { WechatBinding, WechatInput, WechatRemoteStore } from './wechat-remote-store'

const CREDENTIAL = 'wechat-remote'
const FRESH = 10 * 60_000
const APPROVAL_LIFE = 5 * 60_000
const CONTEXT_LIFE = 30 * 60_000
const HELP = [
  '直接发文字给绑定的对话。智能体的常驻会话未启动时，发消息即可启动。',
  '发送 /status 查看当前动作和待确认请求。',
  '发送 /sessions 查看已授权的智能体和对话，用 /use 加列表中的编号切换，发送 /resume 恢复当前已停止的对话。',
  '发送 /stop 打断正在运行的轮次。',
  '收到问题或审批码时，只回复提醒中的一条命令，带上对应的编号或验证码。其他请求请在桌面处理。'
].join('\n')
const FILE_TOOLS = new Map([['Read', '读取文件'], ['Edit', '编辑文件'], ['Write', '写入文件']])
// Turns no one started at the desktop: a scheduled or routine run's, and those work coming back
// began (a handed-out member's, task's or team's result, a member's question), by their message's ref.
const UNATTENDED_REFS = ['schedule:', 'agent-result:', 'agent-question:']

// home: an agent's home conversation, which a message starts.
function statusLine(conversation: Conversation, home = false): string {
  if (conversation.starting) return '对话正在启动。'
  if (!conversation.sessionId) return home ? '常驻会话未启动，发送消息即可启动。' : '对话已停止。发送 /resume 恢复。'
  if (conversation.chat?.turn === 'awaiting') return '对话等待确认。'
  if (conversation.chat?.turn !== 'running' || conversation.chat.betweenTurns) return '对话空闲，可以发送消息。'
  const action = conversation.chat.doing
  if (!action?.tool) return '对话正在生成回复。'
  const { tool, title } = action
  if (isCommandTool(tool) || isTerminalRunTool(tool)) {
    const test = /^(?:(?:pnpm|npm|yarn) (?:run )?test|bun test|cargo test|go test|pytest)(?:\s|$)/.test(title.trimStart())
    return test ? '正在运行测试。' : '正在执行命令。'
  }
  const file = FILE_TOOLS.get(tool)
  if (file) return `正在${file}。`
  if (tool === 'fileChange' || tool === 'MultiEdit') return '正在修改文件。'
  if (tool === 'Grep' || tool === 'Glob' || tool === 'search') return '正在搜索。'
  return '正在使用工具。'
}

type Approval = Extract<ChatItem, { kind: 'approval' }>
type Question = Extract<ChatItem, { kind: 'question' }>
type RemoteRequest = Approval | Question
type ReplyContext = { token: string; at: number }
type Turn = Extract<ChatItem, { kind: 'turn' }>
type Pairing = { id: string; qr: string | null; pin?: string; account?: IlinkAccount; timer: NodeJS.Timeout }
type Running = { binding: WechatBinding; account: IlinkAccount; worker: IlinkWorker; context?: ReplyContext; contextAfter: number; busy: boolean }
type RequestCode = { code: string; item: RemoteRequest; fingerprint: string }

export type WechatOwnerActions = {
  send(id: string, text: string, ref: string, check: () => void): Promise<unknown>
  interrupt(id: string, check: () => void): Promise<unknown>
  // agentId: the conversation is that agent's home, which starts under the agent's own permissions.
  resume(id: string, check: () => void, agentId?: string): Promise<unknown>
  respond(id: string, requestId: string, answer: ChatAnswer): Promise<unknown>
}
type Options = {
  credentials: Pick<CredentialStore, 'get' | 'set' | 'delete' | 'instances'>
  get(id: string): Conversation
  items(id: string): ChatItem[]
  pendingRequest(id: string, stageId: string, requestId: string): RemoteRequest | null
  replyOf(id: string, ref: string): string
  sentRef(id: string, ref: string, since: number): boolean
  changed(status: WechatRemoteStatus): void
  // A saved agent as saved, archived or not; null for one that is gone.
  profile(id: string): AgentProfile | null
  // Its home conversation, opened now where it has none (AgentProfileService.openHome).
  openHome(id: string): Promise<Conversation>
  launch?: LaunchIlink
  now?: () => number
}

function inboxRef(bot: string, messageId: string): string {
  return 'wechat-' + createHash('sha256').update(JSON.stringify([bot, messageId.replace(/^0+(?=\d)/, '')])).digest('hex')
}

function safeFilePath(file: string, conversation: Conversation): { shown: string; target: string } | null {
  if (!file || file.length > 300) return null
  const roots = conversation.projectPaths.length ? conversation.projectPaths : [conversation.workspacePath]
  try {
    const target = realpathSync(resolve(conversation.workspacePath, file))
    for (const root of roots) {
      const path = relative(realpathSync(root), target)
      if (!path || path === '..' || path.startsWith('..' + sep) || isAbsolute(path)) continue
      if (!/^[\p{L}\p{N}._ /\\-]+$/u.test(path) || redact(path).redacted) return null
      return { shown: path, target }
    }
  } catch { /* A destination we cannot confirm needs review on the desktop. */ }
  return null
}

function oneTimeChoice(item: Approval, decision: 'allow' | 'deny') {
  const choices = item.choices?.filter((choice) => choice.decision === decision && choice.grants.length === 0)
  return choices?.length === 1 ? choices[0] : undefined
}

export class WechatRemoteService {
  private binding: WechatBinding | null = null
  private phase: WechatRemoteStatus['state'] = 'off'
  private error: WechatRemoteStatus['error'] = null
  private worker: IlinkWorker | null = null
  private pairing: Pairing | null = null
  private running: Running | null = null
  private controls: WechatOwnerActions | null = null
  private reconnect: NodeJS.Timeout | undefined
  private tick: NodeJS.Timeout | undefined
  private failures = 0
  private closed = false
  private settings = Promise.resolve<unknown>(undefined)
  private readonly requests = new Map<string, RequestCode>()
  private readonly now: () => number
  private readonly launch: LaunchIlink

  constructor(private readonly store: WechatRemoteStore, private readonly options: Options) {
    this.now = options.now ?? Date.now
    this.launch = options.launch ?? launchIlink
  }

  setActions(actions: WechatOwnerActions): void { this.controls = actions }

  start(): void {
    this.binding = this.store.binding()
    this.store.recover()
    for (const id of this.options.credentials.instances(CREDENTIAL)) {
      if (id !== this.binding?.credential) void this.options.credentials.delete(CREDENTIAL, id).catch(() => this.log('credential-cleanup'))
    }
    for (const id of this.binding?.allowed ?? []) if (!this.conversation(id)) this.conversationChanged(id, false)
    for (const id of this.binding?.agents ?? []) {
      const binding = this.binding
      if (binding && !this.agent(id)) this.revokeAgent(binding, id, false)
    }
    this.activate()
    this.followLater()
  }

  stop(): void {
    this.closed = true
    this.clearPairing()
    this.disconnect()
  }

  status(): WechatRemoteStatus {
    return {
      state: this.phase, error: this.error, paired: this.binding !== null, enabled: this.binding?.enabled ?? false,
      conversationId: this.binding?.conversation ?? null, authorizedConversationIds: this.binding?.allowed ?? [],
      authorizedAgentIds: this.binding?.agents ?? [], agentId: this.binding?.agent ?? null,
      notifications: this.binding?.notifications ?? WechatRemoteNotifications.parse({}),
      pairing: this.pairing ? { id: this.pairing.id, qr: this.pairing.qr } : null
    }
  }

  beginPairing(): Promise<WechatRemoteStatus> {
    return this.configure(() => {
      if (this.binding && !this.binding.reauth && this.phase !== 'reauth') throw new Rejection('wechat-already-paired')
      this.clearPairing()
      this.disconnect()
      const id = randomUUID()
      this.pairing = { id, qr: null, timer: setTimeout(() => {
        if (this.pairing?.id === id) this.pairingFailed('expired')
      }, FRESH) }
      this.setPhase('pairing')
      const pairing = this.pairing
      this.task(this.pair(pairing), 'pairing', () => this.pairing === pairing)
    })
  }

  submitPin(id: string, pin: string): Promise<WechatRemoteStatus> {
    return this.configure(() => {
      const pairing = this.currentPairing(id)
      if (this.phase !== 'pin' || pairing.pin) throw new Rejection('wechat-pin-not-requested')
      pairing.pin = pin
      this.setPhase('pairing')
    })
  }

  cancelPairing(id: string): Promise<WechatRemoteStatus> {
    return this.configure(() => {
      this.currentPairing(id)
      this.clearPairing()
      this.disconnect()
      this.activate()
    })
  }

  confirmPairing(id: string, conversationId: string): Promise<WechatRemoteStatus> {
    return this.configure(async () => {
      const pairing = this.currentPairing(id)
      const account = pairing.account
      if (!account) throw new Rejection('wechat-scan-required')
      this.requireConversation(conversationId)
      const credential = randomUUID()
      await this.options.credentials.set(CREDENTIAL, credential, { kind: CREDENTIAL, payload: account, account: null, updatedAt: this.now() })
      const previous = this.binding?.credential
      try {
        this.currentPairing(id)
        this.requireConversation(conversationId)
        this.replace({ credential, version: randomUUID(), conversation: conversationId, allowed: [conversationId], agents: [], agent: null, enabled: true, since: this.now(), cursor: '', reauth: false, notifications: this.binding?.notifications ?? WechatRemoteNotifications.parse({}) })
      } catch (error) {
        await this.options.credentials.delete(CREDENTIAL, credential)
        throw error
      }
      this.clearPairing()
      this.activate()
      if (previous) await this.options.credentials.delete(CREDENTIAL, previous).catch(() => this.log('credential-cleanup'))
    })
  }

  bindConversation(conversationId: string, retainAllowed = false): Promise<WechatRemoteStatus> {
    return this.configure(() => {
      this.requireConversation(conversationId)
      const binding = this.requireBinding()
      const allowed = retainAllowed ? this.addAccess(binding, conversationId) : [conversationId]
      const agents = retainAllowed ? binding.agents : []
      if (binding.conversation === conversationId && !binding.agent) {
        this.updateAccess(binding, allowed, agents)
        return
      }
      this.replace({ ...binding, allowed, agents, agent: null, conversation: conversationId, version: randomUUID(), since: this.now() })
      this.activate()
    })
  }

  // WeChat talks to the agent's home conversation, whichever that is: opened now where it has none.
  bindAgent(profileId: string, retainAllowed = false): Promise<WechatRemoteStatus> {
    return this.configure(async () => {
      this.requireAgent(profileId)
      this.requireBinding()
      const home = await this.options.openHome(profileId)
      const binding = this.requireBinding()
      this.requireAgent(profileId)
      this.requireConversation(home.id)
      const agents = retainAllowed ? this.addAgent(binding, profileId) : [profileId]
      const allowed = retainAllowed ? binding.allowed : []
      if (binding.agent === profileId && binding.conversation === home.id) {
        this.updateAccess(binding, allowed, agents)
        return
      }
      this.replace({ ...binding, allowed, agents, agent: profileId, conversation: home.id, version: randomUUID(), since: this.now() })
      this.activate()
    })
  }

  setAgentAccess(profileId: string, allowed: boolean): Promise<WechatRemoteStatus> {
    return this.configure(() => {
      const binding = this.requireBinding()
      if (allowed) {
        this.requireAgent(profileId)
        this.updateAccess(binding, binding.allowed, this.addAgent(binding, profileId))
      } else this.revokeAgent(binding, profileId, true)
    })
  }

  setConversationAccess(conversationId: string, allowed: boolean): Promise<WechatRemoteStatus> {
    return this.configure(() => {
      const binding = this.requireBinding()
      if (allowed) {
        this.requireConversation(conversationId)
        this.updateAccess(binding, this.addAccess(binding, conversationId))
      } else this.revokeAccess(binding, conversationId, true)
    })
  }

  private addAccess(binding: WechatBinding, id: string): string[] {
    if (binding.allowed.includes(id)) return binding.allowed
    const allowed = [...binding.allowed, id]
    this.checkRoom(allowed, binding.agents)
    return allowed
  }

  private addAgent(binding: WechatBinding, id: string): string[] {
    if (binding.agents.includes(id)) return binding.agents
    const agents = [...binding.agents, id]
    this.checkRoom(binding.allowed, agents)
    return agents
  }

  // Agents and conversations share the limit; an agent's home authorized on its own too counts once.
  private checkRoom(allowed: readonly string[], agents: readonly string[]): void {
    const homes = new Set(agents.flatMap((id) => this.options.profile(id)?.homeConversationId ?? []))
    if (agents.length + allowed.filter((id) => !homes.has(id)).length > WECHAT_MAX_CONVERSATIONS) throw new Rejection('wechat-too-many-conversations')
  }

  private updateAccess(binding: WechatBinding, allowed: string[], agents = binding.agents): void {
    this.store.setAllowed(binding.version, allowed, agents)
    binding.allowed = allowed
    binding.agents = agents
    this.options.changed(this.status())
  }

  private revokeAccess(binding: WechatBinding, id: string, activate: boolean): void {
    this.settleAccess(binding, binding.allowed.filter((each) => each !== id && this.conversation(each)), binding.agents, activate)
  }

  private revokeAgent(binding: WechatBinding, id: string, activate: boolean): void {
    this.settleAccess(binding, binding.allowed, binding.agents.filter((each) => each !== id && this.agent(each)), activate)
  }

  // Keeps the target while it is still authorized; otherwise moves to the first conversation, or
  // the first agent with a home, still authorized.
  private settleAccess(binding: WechatBinding, allowed: string[], agents: string[], activate: boolean): void {
    const kept = binding.agent ? agents.includes(binding.agent) : Boolean(binding.conversation && allowed.includes(binding.conversation))
    if (kept) return this.updateAccess(binding, allowed, agents)
    const home = allowed.length ? undefined : agents.flatMap((id) => {
      const conversation = this.currentHome(id)
      return conversation ? [{ conversation: conversation.id, agent: id }] : []
    })[0]
    const target = home ?? { conversation: allowed[0] ?? null, agent: null }
    this.replace({ ...binding, allowed, agents, ...target, enabled: Boolean(target.conversation) && binding.enabled, version: randomUUID(), since: this.now() })
    if (activate) this.activate()
  }

  private requireBinding(): WechatBinding {
    if (!this.binding || this.pairing) throw new Rejection('wechat-pairing-required')
    return this.binding
  }

  setNotification(kind: WechatRemoteNotification, enabled: boolean): Promise<WechatRemoteStatus> {
    return this.configure(() => {
      const binding = this.requireBinding()
      const notifications = { ...binding.notifications, [kind]: enabled }
      this.store.setNotification(binding.version, notifications, kind)
      binding.notifications = notifications
      this.options.changed(this.status())
    })
  }

  setEnabled(enabled: boolean): Promise<WechatRemoteStatus> {
    return this.configure(async () => {
      if (!this.binding || this.pairing) throw new Rejection('wechat-pairing-required')
      // An agent's home replaced while WeChat was off is the one it turns on with.
      if (enabled) await this.followHome()
      if (!this.binding) throw new Rejection('wechat-pairing-required')
      if (enabled && (this.binding.reauth || !this.binding.conversation || !this.conversation(this.binding.conversation))) throw new Rejection('wechat-binding-unavailable')
      if (this.binding.enabled === enabled) return
      this.replace({ ...this.binding, enabled, version: randomUUID(), since: this.now() })
      this.activate()
    })
  }

  remove(): Promise<WechatRemoteStatus> {
    return this.configure(async () => {
      const previous = this.binding?.credential
      this.clearPairing()
      this.replace(null)
      this.setPhase('off')
      if (previous) await this.options.credentials.delete(CREDENTIAL, previous)
    })
  }

  conversationChanged(id: string, activate = true): void {
    const binding = this.binding
    if (this.closed || !binding) return
    if (binding.agent && binding.conversation === id) this.followLater()
    if (!binding.allowed.includes(id) || this.conversation(id)) return
    this.revokeAccess(binding, id, activate)
  }

  // A saved agent saved, archived or given another home: one no longer fit goes as a deleted
  // conversation does; the bound one is followed to its home.
  agentChanged(profile: AgentProfile): void {
    const binding = this.binding
    if (this.closed || !binding?.agents.includes(profile.id)) return
    if (!canBindWechatAgent(profile)) return this.revokeAgent(binding, profile.id, true)
    if (binding.agent === profile.id) this.followLater()
  }

  // Moves WeChat on to the bound agent's home when that is another conversation now: reset, or
  // opened anew for the agent's edit.
  private followLater(): void {
    const binding = this.binding
    if (this.closed || !binding?.agent) return
    const profile = this.agent(binding.agent)
    if (profile && binding.conversation && this.currentHome(binding.agent, profile)?.id === binding.conversation) return
    void this.configure(() => this.followHome()).catch(() => this.log('home follow'))
  }

  // Run in configure. Keeps the binding, so what WeChat sent meanwhile goes to the new home.
  private async followHome(): Promise<void> {
    const binding = this.binding
    const agentId = binding?.agent
    if (!binding || !agentId || this.pairing) return
    if (!this.agent(agentId)) return this.revokeAgent(binding, agentId, true)
    if (binding.conversation && this.currentHome(agentId)?.id === binding.conversation) return
    const home = await this.options.openHome(agentId)
    const profile = this.agent(agentId)
    // Changed meanwhile: whatever changed it decided where WeChat goes.
    if (this.binding !== binding || binding.agent !== agentId || home.id === binding.conversation || !profile || !this.conversation(home.id)) return
    this.store.retarget(binding.version, home.id)
    binding.conversation = home.id
    for (const key of [...this.requests.keys()]) this.expireRequest(key)
    this.post(`home:${home.id}`, `「${this.agentName(profile)}」的常驻会话已换新。`)
    this.options.changed(this.status())
    const run = this.running
    if (run && this.isCurrent(run)) this.task(this.deliver(run), 'delivery', () => this.isCurrent(run))
  }

  observe(id: string, items: readonly ChatItem[]): void {
    const run = this.running
    if (!run || !this.isCurrent(run) || run.binding.conversation !== id || !this.conversation(id)) return
    for (const item of items) {
      if (item.kind === 'turn' && item.at >= run.binding.since && !item.resumed) this.turn(run, item)
      if (item.kind === 'approval' || item.kind === 'question') {
        if (item.resolution === null && item.at >= run.binding.since) this.request(run, item)
        else if (item.resolution !== null) this.expireRequest(this.requestKey(item))
      }
    }
    this.task(this.deliver(run), 'delivery', () => this.isCurrent(run))
  }

  private async pair(pairing: Pairing): Promise<void> {
    const worker = this.openWorker()
    let origin = 'ilinkai.weixin.qq.com'
    let rounds = 0
    let result = await worker.call({ type: 'qr' })
    while (this.pairing === pairing && !this.closed) {
      if (result.type !== 'qr') return this.pairingFailed(this.pairingError(result))
      const ticket = result.value.qrcode
      pairing.qr = result.value.qrcode_img_content
      origin = 'ilinkai.weixin.qq.com'
      this.setPhase('pairing')
      let failures = 0
      while (this.pairing === pairing && !this.closed) {
        if (this.phase === 'pin' && !pairing.pin) { await this.delay(250); continue }
        const pin = pairing.pin
        pairing.pin = undefined
        const polled = await worker.call({ type: 'scan', origin, ticket, ...(pin ? { pin } : {}) })
        if (this.pairing !== pairing) return
        if (polled.type !== 'scan') {
          if (polled.type === 'error' && polled.code === 'network' && ++failures < 4) {
            if (pin) this.setPhase('pin')
            await this.delay(1500)
            continue
          }
          return this.pairingFailed(this.pairingError(polled))
        }
        failures = 0
        const scan = polled.value
        if (scan.status === 'confirmed') {
          const account = IlinkAccount.safeParse({ origin: scan.baseurl ?? origin, bot: scan.ilink_bot_id, owner: scan.ilink_user_id, token: scan.bot_token })
          if (!account.success) return this.pairingFailed('protocol')
          try { account.data.origin = officialIlinkOrigin(account.data.origin) } catch { return this.pairingFailed('protocol') }
          pairing.account = account.data
          pairing.qr = null
          this.disconnect()
          this.setPhase('confirm')
          return
        }
        if (scan.status === 'expired' || scan.status === 'verify_code_blocked') break
        if (scan.status.includes('need_verifycode')) {
          pairing.qr = null
          this.setPhase('pin')
          continue
        }
        if (scan.status === 'binded_redirect') return this.pairingFailed('already-bound')
        if (scan.status === 'scaned_but_redirect' && scan.redirect_host) {
          try { origin = officialIlinkOrigin(scan.redirect_host) } catch { return this.pairingFailed('protocol') }
        } else if (scan.status !== 'wait' && scan.status !== 'scaned') return this.pairingFailed('protocol')
        await this.delay(350)
      }
      if (this.pairing !== pairing) return
      if (++rounds >= 3) return this.pairingFailed('expired')
      result = await worker.call({ type: 'qr' })
    }
  }

  private pairingError(result: IlinkResult): WechatRemoteStatus['error'] {
    return result.type === 'error' && result.code !== 'auth' ? result.code : 'protocol'
  }

  private pairingFailed(error: WechatRemoteStatus['error']): void {
    this.clearPairing()
    this.disconnect()
    this.setPhase('error', error)
  }

  private activate(context?: ReplyContext): void {
    const binding = this.binding
    if (this.closed || this.pairing) return
    if (binding?.reauth) return this.setPhase('reauth')
    if (!binding?.enabled || !binding.conversation) return this.setPhase('off')
    const account = IlinkAccount.safeParse(this.options.credentials.get(CREDENTIAL, binding.credential)?.payload)
    if (!account.success) return this.requireReauth()
    this.setPhase('connecting')
    let worker: IlinkWorker
    try { worker = this.openWorker() } catch { this.retryWorker(); return }
    const run: Running = { binding, account: account.data, worker, context, contextAfter: this.now() - 1, busy: false }
    this.running = run
    if (this.context(run)) this.setPhase('ready')
    this.tick = setInterval(() => {
      if (!this.isCurrent(run)) return
      try {
        this.store.sweep(this.now())
        for (const [key, request] of this.requests) if (request.item.at + APPROVAL_LIFE <= this.now()) this.expireRequest(key)
      } catch { this.log('storage') }
      if (this.phase === 'ready' && !this.context(run)) this.setPhase('waiting')
      this.task(this.deliver(run), 'delivery', () => this.isCurrent(run))
    }, 4000)
    this.task(this.poll(run), 'poll', () => this.isCurrent(run))
  }

  private async poll(run: Running): Promise<void> {
    const id = run.binding.conversation
    if (!id) return
    for (const input of this.store.inbox('acting')) {
      const wasSent = input.text && !input.text.startsWith('/') && this.options.sentRef(id, input.id, input.received)
      this.store.inputState(input.id, wasSent ? 'waiting' : 'handled')
    }
    if (this.store.inbox('waiting').length) {
      for (const item of this.options.items(id)) if (item.kind === 'turn' && item.id.startsWith('turn:wechat-') && item.at >= run.binding.since && this.store.isWaiting(item.id.slice(5))) this.turn(run, item)
    }
    let timeout = 40_000
    let cursor = run.binding.cursor
    while (this.isCurrent(run)) {
      const result = await run.worker.call({ type: 'poll', account: run.account, cursor, timeout })
      if (!this.isCurrent(run)) return
      if (result.type !== 'poll') {
        if (result.type === 'error' && result.code === 'auth') return this.requireReauth()
        this.contextLost(run)
        if (result.type === 'error' && result.code === 'limited') {
          this.setPhase('error', 'limited')
          await this.delay(30_000)
        } else {
          this.setPhase('connecting')
          await this.delay(Math.min(30_000, 1000 * 2 ** Math.min(++this.failures, 5)))
        }
        continue
      }
      this.failures = 0
      const now = this.now()
      const messages = result.value.messages.filter((item) => this.ownerMessage(run, item, now))
      const inputs = messages.flatMap((item) => {
        const text = item.item_list?.filter((part) => part.type === 1).map((part) => part.text_item?.text ?? '').join('\n').trim()
        if (!text || !item.message_id || item.create_time_ms === undefined) return []
        return [{ id: inboxRef(run.account.bot, item.message_id), text: text.slice(0, 6001), received: item.create_time_ms }]
      })
      this.store.receive(run.binding.version, result.value.cursor, inputs)
      if (result.value.cursor) run.binding.cursor = cursor = result.value.cursor
      if (result.value.timeout) timeout = Math.max(5000, Math.min(result.value.timeout + 5000, 65_000))
      for (const item of messages) {
        if (item.context_token && item.create_time_ms !== undefined && item.create_time_ms > Math.max(run.contextAfter, run.context?.at ?? 0)) {
          run.context = { token: item.context_token, at: item.create_time_ms }
        }
      }
      if (run.context && !this.context(run)) this.contextLost(run)
      this.setPhase(this.context(run) ? 'ready' : 'waiting')
      for (const input of this.store.inbox('queued')) {
        if (!this.isCurrent(run)) return
        if (!this.context(run)) break
        await this.action(run, input)
      }
      this.task(this.deliver(run), 'delivery', () => this.isCurrent(run))
      if (!result.value.messages.length) await this.delay(250)
    }
  }

  private ownerMessage(run: Running, item: IlinkMessage, now: number): boolean {
    return item.message_type === 1 && item.from_user_id === run.account.owner && !item.group_id && !item.delete_time_ms &&
      (item.message_state === undefined || item.message_state === 2) &&
      Boolean(item.message_id) && item.create_time_ms !== undefined &&
      item.create_time_ms >= Math.max(run.binding.since, now - FRESH) && item.create_time_ms <= now + 60_000
  }

  private async action(run: Running, input: { id: string; text: string | null; received: number }): Promise<void> {
    const text = input.text ?? ''
    if (!text || input.received < this.now() - FRESH) return this.store.inputState(input.id, 'handled')
    // One sent while the agent's home was being replaced goes to the new one.
    if (run.binding.agent) await this.configure(() => this.followHome()).catch(() => this.log('home follow'))
    const id = run.binding.conversation
    if (!this.isCurrent(run) || !id) return
    const agentId = run.binding.agent
    this.store.inputState(input.id, 'acting')
    let waiting = false
    const notice = (message: string) => { if (this.isCurrent(run)) this.post(`input:${input.id}`, message) }
    const actions = this.controls
    const check = () => {
      if (!this.isTarget(run, id, agentId) || this.requireConversation(id).sessionId === null) throw new Rejection('wechat-binding-unavailable')
    }
    try {
      if (!actions) throw new Rejection('wechat-unavailable')
      const conversation = this.requireConversation(id)
      const activity = conversation.chat?.turn ?? 'idle'
      if (text === '/sessions') notice(this.sessionList(run))
      else if (text.startsWith('/use ')) await this.switchSession(run, text.slice(5).trim(), input.id, notice)
      else if (text === '/resume') await this.resumeSession(run, conversation, notice, agentId)
      else if (text === '/status') {
        notice(statusLine(conversation, Boolean(agentId)))
        const pending = this.latestRequest(conversation)
        if (pending) this.request(run, pending, input.id)
      }
      else if (text === '/stop') {
        if (activity !== 'running' || conversation.chat?.betweenTurns) notice('当前没有运行中的轮次。')
        else {
          await actions.interrupt(id, () => {
            check()
            const current = this.options.get(id)
            if (current.sessionId !== conversation.sessionId || current.chat?.turn !== 'running' || current.chat.betweenTurns) throw new Rejection('chat-idle')
          })
          notice('已请求打断当前轮次。')
        }
      } else if (text.startsWith('/')) {
        const match = /^\/(approve|deny) ([a-f0-9]{8})$/i.exec(text)
        const response = /^\/answer ([a-f0-9]{8}) ([1-6](?:,[1-6]){0,5})$/i.exec(text)
        if (match) await this.answerApproval(run, conversation, match[2]!.toLowerCase(), match[1]!.toLowerCase() === 'approve' ? 'allow' : 'deny', notice)
        else if (response) await this.answerQuestion(run, conversation, response[1]!.toLowerCase(), response[2]!, notice)
        else if (text === '/answer' || text.startsWith('/answer ')) notice('请发送 /answer 回答码 选项编号。多选用英文逗号分隔。')
        else notice(HELP)
      } else if (!conversation.sessionId && !agentId) notice('对话已停止。发送 /resume 恢复。')
      else if (activity !== 'idle' && !conversation.chat?.betweenTurns || conversation.starting) notice('对话正在处理上一轮，请稍后再发。')
      else if (text.length > 6000) notice('消息过长，请分段发送。')
      else {
        // An agent's home not running starts as its first message on the desktop starts it.
        const target = conversation.sessionId || !agentId ? conversation : await this.startHome(run, id, agentId)
        await actions.send(id, text, input.id, () => {
          check()
          const current = this.options.get(id)
          if (current.sessionId !== target.sessionId || current.starting || ((current.chat?.turn ?? 'idle') !== 'idle' && !current.chat?.betweenTurns)) throw new Rejection('chat-busy')
        })
        waiting = true
      }
    } catch (error) {
      if (error instanceof Rejection && error.reason === 'chat-busy') notice('对话正在处理上一轮，请稍后再发。')
      else if (error instanceof Rejection && error.reason === 'wechat-resume-permission') notice('此对话需要在 Antumi 中恢复。')
      else notice('操作未完成，请在 Antumi 中查看状态。')
    } finally {
      if (this.isCurrent(run)) this.store.inputState(input.id, waiting ? 'waiting' : 'handled')
    }
  }

  private latestRequest(conversation: Conversation): RemoteRequest | null {
    if (!conversation.sessionId || conversation.chat?.turn !== 'awaiting') return null
    for (const item of this.options.items(conversation.id).toReversed()) {
      if ((item.kind === 'approval' || item.kind === 'question') && item.resolution === null) {
        const pending = this.options.pendingRequest(conversation.id, item.stageId, item.requestId)
        if (pending) return pending
      }
    }
    return null
  }

  private sessionList(run: Running): string {
    // An agent's home stands for it, not as a conversation of its own as well.
    const homes = new Set<string>()
    const agents = run.binding.agents.flatMap((agentId) => {
      const profile = this.agent(agentId)
      if (!profile) return []
      const home = this.currentHome(agentId, profile)
      if (home) homes.add(home.id)
      const state = agentId === run.binding.agent ? '当前' : home?.sessionId ? '已启动' : '未启动'
      return [`「${this.agentName(profile)}」常驻会话（${state}）\n/use ${agentId}`]
    })
    const entries = run.binding.allowed.flatMap((id) => {
      const conversation = this.conversation(id)
      if (!conversation || homes.has(id)) return []
      const title = this.clean(run, id, conversation.title).replace(/\s+/g, ' ').slice(0, 70) || '未命名对话'
      const state = id === run.binding.conversation && !run.binding.agent ? '当前' : conversation.sessionId ? '已启动' : '已停止'
      return [`${title}（${state}）\n/use ${id}`]
    })
    return ['桌面已授权的智能体和对话。回复对应的 /use 命令切换。', ...agents, ...entries].join('\n\n')
  }

  private async switchSession(run: Running, selection: string, inputId: string, notice: (text: string) => void): Promise<void> {
    await this.configure(async () => {
      if (!this.isCurrent(run)) return
      const agentId = run.binding.agents.find((each) => each === selection.toLowerCase())
      if (agentId) return this.switchAgent(run, agentId, inputId, notice)
      const id = run.binding.allowed.find((each) => each === selection.toLowerCase())
      const conversation = id && this.conversation(id)
      if (!id || !conversation) return notice('该对话未授权或不可用。发送 /sessions 查看列表。')
      if (id === run.binding.conversation && !run.binding.agent) return notice('已在该对话中。')
      const context = run.context
      const title = this.clean(run, id, conversation.title).replace(/\s+/g, ' ').slice(0, 70) || '未命名对话'
      this.replace({ ...run.binding, conversation: id, agent: null, version: randomUUID(), since: this.now() })
      this.post(`switch:${inputId}`, `已切换到「${title}」。${conversation.sessionId ? '' : '发送 /resume 恢复。'}`)
      this.activate(context)
      const next = this.running
      if (next) this.task(this.deliver(next), 'delivery', () => this.isCurrent(next))
    })
  }

  // Run in configure.
  private async switchAgent(run: Running, agentId: string, inputId: string, notice: (text: string) => void): Promise<void> {
    if (!this.agent(agentId)) return notice('该智能体未授权或不可用。发送 /sessions 查看列表。')
    if (run.binding.agent === agentId) {
      await this.followHome()
      return notice('已在该智能体的常驻会话中。')
    }
    const home = await this.options.openHome(agentId)
    const profile = this.agent(agentId)
    if (!this.isCurrent(run) || !run.binding.agents.includes(agentId) || !profile || !this.conversation(home.id)) return notice('该智能体未授权或不可用。发送 /sessions 查看列表。')
    const context = run.context
    this.replace({ ...run.binding, conversation: home.id, agent: agentId, version: randomUUID(), since: this.now() })
    this.post(`switch:${inputId}`, `已切换到「${this.agentName(profile)}」的常驻会话。${home.sessionId ? '' : '发送消息即可启动。'}`)
    this.activate(context)
    const next = this.running
    if (next) this.task(this.deliver(next), 'delivery', () => this.isCurrent(next))
  }

  // Starts the agent's home under the agent's own permissions, which the user gave WeChat with the agent.
  private async startHome(run: Running, id: string, agentId: string): Promise<Conversation> {
    if (!this.controls) throw new Rejection('wechat-unavailable')
    await this.controls.resume(id, () => {
      if (!this.isTarget(run, id, agentId)) throw new Rejection('wechat-binding-unavailable')
    }, agentId)
    return this.requireConversation(id)
  }

  private async resumeSession(run: Running, conversation: Conversation, notice: (text: string) => void, agentId: string | null): Promise<void> {
    if (!this.isCurrent(run) || !this.controls) return
    const current = this.requireConversation(conversation.id)
    if (current.sessionId) return notice('对话已启动。')
    if (agentId) {
      await this.startHome(run, current.id, agentId)
      return notice('常驻会话已启动，可以发送消息。')
    }
    if (['bypass', 'fullAccess', 'danger-full-access'].includes(current.chatOptions?.permissionMode ?? '')) return notice('此对话需要在 Antumi 中恢复。')
    await this.controls.resume(current.id, () => {
      if (!this.isCurrent(run)) throw new Rejection('wechat-binding-unavailable')
      this.requireConversation(current.id)
    })
    notice('对话已恢复，可以发送消息。')
  }

  private turn(run: Running, item: Turn): void {
    const id = run.binding.conversation
    if (!id) return
    const ref = item.id.startsWith('turn:') ? item.id.slice(5) : ''
    const ours = ref.startsWith('wechat-') && this.store.isWaiting(ref)
    // In an agent's home, what it said with nobody at the desktop to start it goes out in full.
    const unattended = !ours && Boolean(run.binding.agent) && UNATTENDED_REFS.some((prefix) => ref.startsWith(prefix))
    const text = (ours || unattended) && item.state === 'completed' ? this.options.replyOf(id, ref) : ''
    const summary = item.state === 'failed' ? '对话运行失败，请在 Antumi 中查看。' : item.state === 'interrupted' ? '本轮已打断。' : ours ? '本轮已完成。' : 'Antumi 中的对话已完成。'
    const notification: WechatRemoteNotification | undefined = ours ? undefined : item.state === 'failed' ? 'failed' : 'completed'
    this.post(`turn:${item.stageId}:${item.id}`, text ? this.clean(run, id, text) : summary, { ref: ours ? ref : undefined, notification })
  }

  private request(run: Running, item: RemoteRequest, statusRef?: string): void {
    const id = run.binding.conversation
    const conversation = id && this.conversation(id)
    if (!id || !conversation) return
    const key = this.requestKey(item)
    const notification: WechatRemoteNotification | undefined = statusRef ? undefined : 'requests'
    const previous = this.requests.get(key)
    if (notification && (!run.binding.notifications[notification] || previous)) return
    const messageId = statusRef ? `status-request:${statusRef}:${key}` : `request:${key}`
    const summary = item.kind === 'approval' ? this.approvalSummary(item, conversation) : this.questionSummary(run, id, item)
    if (!summary || item.at + APPROVAL_LIFE <= this.now()) {
      const fallback = item.kind === 'approval' ? '对话有操作等待确认，请在 Antumi 中查看。' : '对话有问题等待回答，请在 Antumi 中查看。'
      this.post(messageId, fallback, { notification })
      return
    }
    const unchanged = previous?.item.revision === item.revision && previous.fingerprint === summary.fingerprint
    if (previous && !unchanged) this.expireRequest(key)
    const code = unchanged ? previous.code : randomBytes(4).toString('hex')
    this.requests.set(key, { code, item, fingerprint: summary.fingerprint })
    const duration = `有效 ${APPROVAL_LIFE / 60_000} 分钟。请只发送命令行。完整内容可在桌面查看。`
    const text = item.kind === 'approval'
      ? [`待确认操作\n${summary.text}`, `审批码${duration}`, `同意本次操作\n/approve ${code}`, `拒绝本次操作\n/deny ${code}`].join('\n\n')
      : [`Agent 有问题\n${summary.text}`, `回答码${duration}`, `回复时将选项编号替换到命令末尾。\n/answer ${code} 1`].join('\n\n')
    this.post(messageId, text, { expires: item.at + APPROVAL_LIFE, approval: code, notification })
  }

  private approvalSummary(item: Approval, conversation: Conversation): { text: string; fingerprint: string } | null {
    if (isAntumiRequest(item.requestId) || isHostApproval(item) || isPlanApproval(item) || item.runModes?.length ||
        !oneTimeChoice(item, 'allow') || !oneTimeChoice(item, 'deny')) return null
    if (item.tool === 'fileChange') {
      const tool = this.options.items(conversation.id).find((candidate) =>
        candidate.kind === 'tool' && candidate.stageId === item.stageId && candidate.id === item.toolItemId && candidate.name === 'fileChange')
      if (tool?.kind !== 'tool' || tool.diffs.length !== 1) return null
      const diff = tool.diffs[0]
      if (!diff || diff.change !== 'update' || !diff.patch) return null
      const path = safeFilePath(diff.path, conversation)
      if (!path) return null
      return { text: `编辑文件\n${path.shown}`, fingerprint: createHash('sha256').update(JSON.stringify([path.target, tool.revision, diff.patch])).digest('hex') }
    }
    const operation = FILE_TOOLS.get(item.tool)
    const path = operation && safeFilePath(item.title, conversation)
    return path ? { text: `${operation}\n${path.shown}`, fingerprint: path.target } : null
  }

  private questionSummary(run: Running, id: string, item: Question): { text: string; fingerprint: string } | null {
    const question = item.questions[0]
    if (!question || item.questions.length !== 1 || question.options.length < 2 || question.options.length > 6 || isAntumiRequest(item.requestId)) return null
    const description = this.clean(run, id, question.question).replace(/\s+/g, ' ').trim()
    const labels = question.options.map((option) => this.clean(run, id, option.label).replace(/\s+/g, ' ').trim())
    if (!description || description.length > 160 || labels.some((label) => !label || label.length > 45) || new Set(labels).size !== labels.length) return null
    const lines = [description, ...labels.map((label, index) => `${index + 1}. ${label}`)]
    if (question.multiSelect) lines.push('可以多选，用英文逗号隔开编号。')
    const text = lines.join('\n')
    return Array.from(text).length <= 320 ? { text, fingerprint: createHash('sha256').update(JSON.stringify(question)).digest('hex') } : null
  }

  private pending(conversationId: string, code: string): { key: string; request: RequestCode; item: RemoteRequest } | null {
    const entry = [...this.requests].find(([, request]) => request.code === code)
    if (!entry || entry[1].item.at + APPROVAL_LIFE <= this.now()) return null
    const [key, request] = entry
    const item = this.options.pendingRequest(conversationId, request.item.stageId, request.item.requestId)
    if (!item || item.kind !== request.item.kind || item.resolution !== null || item.revision !== request.item.revision) return null
    return { key, request, item }
  }

  private async answerApproval(run: Running, conversation: Conversation, code: string, decision: 'allow' | 'deny', notice: (text: string) => void): Promise<void> {
    const pending = this.pending(conversation.id, code)
    if (!this.controls || !this.isCurrent(run) || pending?.item.kind !== 'approval' ||
        this.approvalSummary(pending.item, conversation)?.fingerprint !== pending.request.fingerprint) return notice('审批码已失效，请在 Antumi 中查看。')
    const choice = oneTimeChoice(pending.item, decision)
    if (!choice) return notice('此操作需要在 Antumi 中确认。')
    this.expireRequest(pending.key)
    await this.controls.respond(conversation.id, pending.item.requestId, { decision, choice: choice.id })
    notice(decision === 'allow' ? '已同意本次操作。' : '已拒绝本次操作。')
  }

  private async answerQuestion(run: Running, conversation: Conversation, code: string, response: string, notice: (text: string) => void): Promise<void> {
    const pending = this.pending(conversation.id, code)
    if (!this.controls || !this.isCurrent(run) || pending?.item.kind !== 'question' ||
        this.questionSummary(run, conversation.id, pending.item)?.fingerprint !== pending.request.fingerprint) return notice('回答码已失效，请在 Antumi 中查看。')
    const question = pending.item.questions[0]
    if (!question) return
    const indices = response.split(',').map((value) => Number(value) - 1)
    const answers = indices.flatMap((index) => question.options[index]?.label ?? [])
    if (answers.length !== indices.length || new Set(answers).size !== answers.length || (!question.multiSelect && answers.length !== 1)) {
      return notice('选项编号无效，请按问题提示重新回复。')
    }
    this.expireRequest(pending.key)
    await this.controls.respond(conversation.id, pending.item.requestId, { decision: 'allow', answers: { [question.id]: answers } })
    notice('已提交回答。')
  }

  private post(id: string, text: string, { expires = this.now() + FRESH, approval = null, ref, notification }: {
    expires?: number; approval?: string | null; ref?: string; notification?: WechatRemoteNotification
  } = {}): void {
    if (notification && !this.binding?.notifications[notification]) return
    const points = Array.from(text)
    const parts = []
    for (let offset = 0; offset < points.length;) {
      const limit = Math.min(points.length, offset + 480)
      const lineEnd = limit < points.length ? points.lastIndexOf('\n', limit - 1) : -1
      const end = lineEnd >= offset + 240 ? lineEnd + 1 : limit
      parts.push(points.slice(offset, end).join(''))
      offset = end
    }
    this.store.reply(id, parts, expires, this.now(), approval, ref, notification)
  }

  private async deliver(run: Running): Promise<void> {
    if (run.busy || !this.isCurrent(run)) return
    run.busy = true
    try {
      while (this.isCurrent(run) && run.binding.conversation && this.conversation(run.binding.conversation)) {
        const contextUsed = run.context
        const context = this.context(run)
        const next = context ? this.store.nextReply(this.now()) : null
        if (!context || !next) return
        if ((next.notification && !run.binding.notifications[next.notification]) ||
            (next.approval && !this.pending(run.binding.conversation, next.approval))) {
          this.store.replyState(next.id, 'rejected')
          continue
        }
        const id = 'antumi-' + createHash('sha256').update(JSON.stringify([run.binding.version, next.id])).digest('hex').slice(0, 32)
        this.store.replyState(next.id, 'sending')
        const result = await run.worker.call({ type: 'send', account: run.account, context, id, text: next.text })
        if (!this.isCurrent(run)) return
        if (result.type === 'send') this.store.replyState(next.id, 'accepted')
        else if (result.type === 'error' && result.code === 'auth') return this.requireReauth()
        else if (result.type === 'error' && result.code === 'limited') {
          this.store.replyState(next.id, 'queued', this.now() + 30_000)
          return
        } else if (result.type === 'error' && result.code === 'rejected') {
          this.store.replyState(next.id, 'rejected')
          if (run.context === contextUsed) {
            this.contextLost(run)
            this.setPhase('waiting')
          }
        } else {
          // An uncertain send can still have reached WeChat. Keep the context for later messages.
          this.store.replyState(next.id, 'unknown')
          this.log(result.type === 'error' ? `delivery (${result.code})` : 'delivery response')
          return
        }
      }
    } finally {
      run.busy = false
    }
  }

  private clean(run: Running, id: string, text: string): string {
    const roots = this.options.get(id).projectPaths.map((root) => ({ root, name: basename(root) }))
    const output = redact(withoutMachinePaths(text, homedir(), roots), [run.account.token, run.account.owner, run.account.bot]).text
    return output.length > 24_000 ? output.slice(0, 24_000) + '\n（其余内容见 Antumi）' : output
  }

  private context(run: Running): string | undefined {
    return run.context && this.now() - run.context.at <= CONTEXT_LIFE ? run.context.token : undefined
  }

  private contextLost(run: Running): void {
    run.contextAfter = Math.max(run.contextAfter, run.context?.at ?? 0)
    run.context = undefined
  }

  private requestKey(item: RemoteRequest): string { return `${item.kind}:${item.stageId}:${item.requestId}` }

  private expireRequest(key: string): void {
    const request = this.requests.get(key)
    if (request) this.store.cancelApproval(request.code)
    this.requests.delete(key)
  }

  private currentPairing(id: string): Pairing {
    if (this.pairing?.id !== id) throw new Rejection('wechat-pairing-expired')
    return this.pairing
  }

  private clearPairing(): void {
    if (this.pairing) clearTimeout(this.pairing.timer)
    this.pairing = null
  }

  private requireReauth(): void {
    if (this.binding && !this.binding.reauth) this.replace({ ...this.binding, enabled: false, reauth: true, version: randomUUID(), since: this.now() })
    this.setPhase('reauth')
  }

  private conversation(id: string): Conversation | null {
    try {
      const conversation = this.options.get(id)
      return canBindWechatConversation(conversation) ? conversation : null
    } catch { return null }
  }

  private requireConversation(id: string): Conversation {
    const conversation = this.conversation(id)
    if (!conversation) throw new Rejection('wechat-conversation-unavailable')
    return conversation
  }

  private agent(id: string): AgentProfile | null {
    const profile = this.options.profile(id)
    return profile && canBindWechatAgent(profile) ? profile : null
  }

  private requireAgent(id: string): AgentProfile {
    const profile = this.agent(id)
    if (!profile) throw new Rejection('wechat-agent-unavailable')
    return profile
  }

  // Its home conversation as it is now, where it has one WeChat may talk to.
  private currentHome(id: string, profile = this.agent(id)): Conversation | null {
    const home = profile?.homeConversationId ? this.conversation(profile.homeConversationId) : null
    return home && profile && isHome(home, profile) ? home : null
  }

  private agentName(profile: AgentProfile): string {
    return redact(profile.name.replace(/\s+/g, ' ').trim().slice(0, 40)).text || '智能体'
  }

  // Whether WeChat still talks to that conversation: for an agent, still its authorized home.
  private isTarget(run: Running, id: string, agentId: string | null): boolean {
    if (!this.isCurrent(run) || run.binding.conversation !== id || run.binding.agent !== agentId) return false
    return !agentId || (run.binding.agents.includes(agentId) && this.currentHome(agentId)?.id === id)
  }

  private replace(binding: WechatBinding | null): void {
    this.store.replace(binding)
    this.binding = binding
    this.phase = 'off'
    this.disconnect()
  }

  private isCurrent(run: Running): boolean {
    return !this.closed && this.running === run && this.binding?.version === run.binding.version
  }

  private openWorker(): IlinkWorker {
    const worker = this.launch(() => {
      if (this.worker !== worker || this.closed) return
      this.disconnect()
      if (this.pairing) return this.pairingFailed('network')
      this.store.recover()
      this.retryWorker()
    })
    this.worker = worker
    return worker
  }

  private retryWorker(): void {
    this.setPhase('error', 'network')
    this.reconnect = setTimeout(() => this.activate(), Math.min(30_000, 1000 * 2 ** Math.min(++this.failures, 5)))
  }

  private disconnect(): void {
    clearTimeout(this.reconnect)
    clearInterval(this.tick)
    const worker = this.worker
    this.worker = null
    this.running = null
    this.requests.clear()
    worker?.stop()
  }

  private setPhase(phase: WechatRemoteStatus['state'], error: WechatRemoteStatus['error'] = null): void {
    if (phase === this.phase && error === this.error && (phase === 'ready' || phase === 'waiting' || phase === 'connecting')) return
    this.phase = phase
    this.error = error
    this.options.changed(this.status())
  }

  private configure(act: () => void | Promise<void>): Promise<WechatRemoteStatus> {
    const result = this.settings.then(async () => {
      if (this.closed) throw new Rejection('wechat-unavailable')
      await act()
      return this.status()
    })
    this.settings = result.catch(() => {})
    return result
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resume) => setTimeout(resume, ms).unref())
  }

  private task(promise: Promise<void>, operation: 'pairing' | 'poll' | 'delivery', current: () => boolean): void {
    void promise.catch(() => {
      if (this.closed || !current()) return
      this.log(operation)
      if (operation === 'pairing') this.pairingFailed('network')
      if (operation === 'poll') {
        this.disconnect()
        this.store.recover()
        this.retryWorker()
      }
    })
  }

  private log(operation: string): void { console.error(`[antumi-core] WeChat remote ${operation} failed`) }
}
