import { base64Decode, base64Encode, base64UrlDecode, base64UrlEncode, concatBytes } from '../link/bytes'
import { ConnectCancel, MobileConnectError, computerUrls, connectMobile } from '../link/connector'
import type { MobileConnection } from '../link/connector'
import { isRecord, numberOf, parseJson, recordOrNull, textOrNull, textsOf } from '../link/json'
import type { JsonRecord, JsonValue } from '../link/json'
import { generateKeyPair, keyPairFromPrivate } from '../link/noise'
import type { NoiseKeyPair, RandomBytes } from '../link/noise'
import { decodeChatLink, decodePairingCode } from '../link/pairing'
import type { MobileHello, Welcome } from '../link/pairing'
import { RpcClient, RpcError } from '../link/rpc'
import type { SocketFactory } from '../link/socket'
import { appendChatText, chatItemKey, mergeChatItems, parseCachedChatItem, parseChatItems, prependChatItems, replaceChatStage } from '../model/chat'
import type { ChatImage, ChatItem } from '../model/chat'
import { parseCachedConversation, parseConversation } from '../model/conversation'
import { USAGE_WINDOW_KINDS, parseProvider, parseUsage } from '../model/usage'
import { isGit, parseCatalog, readyAgents } from '../model/start'
import { parseTask } from '../model/task'
import { parseAgentProfile, parseAgentProfiles } from '../model/agents'
import type { AgentProfile } from '../model/agents'
import { parseAgentWork } from '../model/agent-work'
import type { AgentWork } from '../model/agent-work'
import { parseRoutineRuns, parseRoutines } from '../model/routines'
import { parseSearchHits } from '../model/search-snippet'
import type { SearchHit } from '../model/search-snippet'
import type { RoutineRun, RoutineSummary } from '../model/routines'
import type { Task } from '../model/task'
import type { TaskImageRef } from '../model/new-attachments'
import { appendUploadedFiles, fileReferenceJson, MAX_FILE_BYTES } from '../model/uploaded-files'
import type { ComposedMessage, FileReference, UploadedFile } from '../model/uploaded-files'
import { LiveList, parseAgentCall, parseAgentCalls, parseTaskCall, parseTaskCalls } from '../model/handed-out'
import type { AgentCall, TaskCall } from '../model/handed-out'
import { parseTodoGroups } from '../model/todos'
import type { TodoGroup } from '../model/todos'
import type { StartModel } from '../model/start'
import type { AgentUsage, ModelProvider } from '../model/usage'
import type { Conversation } from '../model/conversation'
import { say } from '../model/words'
import { translateLanguageOf, translationKey } from '../model/translation'
import { paletteOf, themeModeOf } from '../model/palettes'
import { DEFAULT_BACKDROP, backdropSettingsJson, backdropSettingsOf } from '../model/backdrops'
import type { BackdropSettings } from '../model/backdrops'
import { markdownPacksJson, markdownPacksOf, markdownThemeOf } from '../model/markdown-themes'
import type { MarkdownThemePack } from '../model/markdown-themes'
import type { TranslationState } from '../model/translation'
import { computersJson, parseComputers } from './computers'
import type { Computer } from './computers'

// The phone's one link to a computer at a time and what it holds of it, as the Android app's
// session.ts: after every connect it reads everything again rather than catching up
// (docs/MOBILE.md, 断线恢复与冲突). Plain TypeScript: the pages read it and redraw on change, and
// the Node tests drive it against the real gateway.

export type LinkStatus = 'idle' | 'connecting' | 'online' | 'offline' | 'revoked'

export interface ChatView {
  items: ChatItem[]
  before: string | null
  truncated: boolean
}

// What the computer says a conversation may call, as each lookup answered (null: no answer).
export interface CallTargets {
  agents: JsonValue | null
  squads: JsonValue | null
}

// A message sent from this phone, shown until the chat holds it.
export interface Delivery {
  ref: string
  text: string
  images: ChatImage[]
  at: number
  // sending, sent or failed
  phase: string
  error: string | null
  // The files it carries, written after its text.
  references: FileReference[]
}

// Where the phone keeps what it must: its key in the system's secret store, the rest in its own
// files. Synchronous, as the system stores are.
export interface SessionStore {
  // null only when there is none; a store that cannot be read throws.
  readSecret(name: string): string | null
  writeSecret(name: string, value: string): void
  read(name: string): string | null
  write(name: string, value: string): void
  // The app's own files, for what it keeps of each computer to read while offline.
  readFile(name: string): string | null
  writeFile(name: string, value: string): void
  deleteFile(name: string): void
}

export interface SessionPlatform {
  socket: SocketFactory
  random: RandomBytes
  store: SessionStore
  hello: MobileHello
  now(): number
  // This install's Push Kit token, for a computer to push to while the app is closed; null where
  // the phone has none to give.
  pushToken?: () => Promise<string | null>
}

const PAGE_LIMIT = 200
const RETRY_MS = [1000, 2000, 5000, 10000, 30000]

// v4, from the platform's randomness: refs core checks as UUIDs.
export function uuidV4(random: RandomBytes): string {
  const bytes = random(16)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  let hex = ''
  for (let i = 0; i < 16; i++) {
    const byte = bytes[i].toString(16)
    hex += byte.length < 2 ? `0${byte}` : byte
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

// What a failed request tells the user.
export function failureText(error: Error, resumingTask: boolean = false): string {
  if (error instanceof RpcError && error.reason === 'chat-request-gone') return say('request_gone')
  if (error instanceof RpcError && error.reason === 'mobile-not-allowed') return say('view_only')
  if (resumingTask && error instanceof RpcError) {
    switch (error.reason) {
      case 'abandoned': return say('task_status_abandoned')
      case 'blocked': return say('needs_dependencies')
      case 'missing-repo': return say('needs_repo')
      case 'missing-agent': return say('needs_agent')
      case 'task-not-found': return say('task_gone')
    }
  }
  return say('error', error.message)
}

function asError<T>(error: T): Error {
  return error instanceof Error ? error : new Error(String(error))
}

export class Session {
  computers: Computer[] = []
  current: string | null = null
  status: LinkStatus = 'idle'
  welcome: Welcome | null = null
  conversations: Map<string, Conversation> = new Map<string, Conversation>()
  tasks: Map<string, Task> = new Map<string, Task>()
  chats: Map<string, ChatView> = new Map<string, ChatView>()
  deliveries: Map<string, Delivery[]> = new Map<string, Delivery[]>()
  // Each watched conversation's to-dos, as core last told, where the computer lets phones read them.
  todos: Map<string, TodoGroup[]> = new Map<string, TodoGroup[]>()
  // Background work asked to stop and not yet seen stopped, by conversation and item id.
  private stopping: Set<string> = new Set<string>()
  // The computer's model providers (no keys) and each agent's usage limits; usage null until read.
  providers: ModelProvider[] = []
  usage: AgentUsage[] | null = null
  // The computer's saved agents (agent-mobile) and routines (mobile-routines): null until it says,
  // or where it cannot.
  agents: AgentProfile[] | null = null
  routines: RoutineSummary[] | null = null
  // The agents the user turned off on the computer (mobile-disabled-agents); null until read where
  // the computer says, [] where it cannot.
  disabledAgents: string[] | null = null
  // The computer's default mode for a new conversation (default-permission-mode), null for none;
  // defaultModeKnown false until read where the computer has one, and a new chat waits for it.
  defaultPermissionMode: string | null = null
  defaultModeKnown: boolean = true
  // Ask for fingerprint, face or the screen PIN when the app opens, and after a minute away.
  lockOnOpen: boolean = false
  // The look: a palette of the desktop's, and light, dark or as the system is (model/palettes.ts).
  palette: string = 'terracotta'
  themeMode: string = 'system'
  // How replies are drawn (model/markdown-themes.ts), and what the app sits on (model/backdrops.ts).
  markdownTheme: string = 'default'
  // The user's own Markdown themes (model/markdown-themes.ts), picked as 'user:<id>'.
  markdownPacks: MarkdownThemePack[] = []
  backdrop: BackdropSettings = backdropSettingsOf(null)
  // The user's picture for the background, kept as a file of the app's; '' while there is none.
  backdropImage: string = ''
  // What a reply in another language is put into, and whether that happens as it comes on screen.
  translateTo: string = 'zh-CN'
  autoTranslate: boolean = false
  // Translations by translationKey, for as long as the app runs; which the user turned back.
  translations: Map<string, TranslationState> = new Map<string, TranslationState>()
  originals: Set<string> = new Set<string>()
  locked: boolean = false
  // A short message for the user, shown once.
  notice: string | null = null
  // A conversation a tapped push asked for, until the conversation list opens it.
  opening: string | null = null
  // Bumped on every change, for a page to tell whether it is behind.
  version: number = 0
  // What the conversations whose chat or 委派 page is open handed out, by the caller's id: its
  // delegated members (mobile-agent-calls) and board tasks (agent-mobile), read once and then kept
  // by their change notifications; why the members could not be read.
  agentCalls: Map<string, AgentCall[]> = new Map<string, AgentCall[]>()
  taskCalls: Map<string, TaskCall[]> = new Map<string, TaskCall[]>()
  agentCallsFailed: Map<string, string> = new Map<string, string>()
  private readonly following: Map<string, number> = new Map<string, number>()
  private callLists: Map<string, LiveList<AgentCall>> = new Map<string, LiveList<AgentCall>>()
  private taskLists: Map<string, LiveList<TaskCall>> = new Map<string, LiveList<TaskCall>>()

  private readonly platform: SessionPlatform
  private key: NoiseKeyPair | null = null
  private rpc: RpcClient | null = null
  // The pairing under way, which leaving the pairing page cancels.
  private pairing: ConnectCancel | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private attempt: number = 0
  private active: boolean = true
  private closed: boolean = false
  // Bumped whenever the link is dropped or replaced: a connect that finishes after it is stale.
  private generation: number = 0
  // How many pages show each chat (a caller's chat shows its waiting member's request too): it is
  // watched until the last one leaves.
  private readonly watched: Map<string, number> = new Map<string, number>()
  private opened: string[] = []
  private cacheTimer: ReturnType<typeof setTimeout> | null = null
  private readonly listeners: Set<() => void> = new Set<() => void>()
  private readonly outgoing: Map<string, Promise<void>> = new Map<string, Promise<void>>()
  private readonly images: Map<string, Promise<ImageBytes | null>> = new Map<string, Promise<ImageBytes | null>>()
  private backgroundAt: number | null = null
  // Bumped by each notification of agents, routines and chat defaults: a list read before one
  // arrived is older than what it said, and is not kept.
  private agentsRevision: number = 0
  private routinesRevision: number = 0
  private defaultsRevision: number = 0
  // Routines asked to run once and not yet answered: a second tap meanwhile asks nothing.
  private readonly startingRoutines: Set<string> = new Set<string>()

  constructor(platform: SessionPlatform) {
    this.platform = platform
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return (): void => {
      this.listeners.delete(listener)
    }
  }

  private changed(): void {
    this.version += 1
    if (this.status === 'online') this.saveCacheSoon()
    this.listeners.forEach((listener: () => void) => {
      try {
        listener()
      } catch (error) {
        console.error(`[antumi] a session listener failed: ${String(error)}`)
      }
    })
  }

  // A short message for the user, as the pages show the notice.
  tell(text: string): void {
    this.notice = text
    this.changed()
  }

  dismissNotice(): void {
    this.notice = null
    this.changed()
  }

  boot(): void {
    let saved: string | null = null
    let unreadable = false
    try {
      saved = this.platform.store.readSecret('phone-key')
    } catch (error) {
      // Not the same as none: a new key now would cut this phone off from every computer it
      // paired with. Nothing connects this run; the next start reads again.
      console.error(`[antumi] the phone's key is unreadable: ${String(error)}`)
      unreadable = true
    }
    let key: NoiseKeyPair | null = null
    if (saved !== null) {
      try {
        const privateKey = base64UrlDecode(saved)
        if (privateKey.length === 32) key = keyPairFromPrivate(privateKey)
      } catch {
        key = null
      }
    }
    if (key === null && !unreadable) {
      key = generateKeyPair(this.platform.random)
      this.platform.store.writeSecret('phone-key', base64UrlEncode(key.privateKey))
    }
    this.key = key
    if (unreadable) this.notice = say('phone_key_unreadable')
    this.computers = parseComputers(this.platform.store.read('computers'))
    this.lockOnOpen = this.platform.store.read('lock-on-open') === 'true'
    this.palette = paletteOf(this.platform.store.read('palette'))
    this.themeMode = themeModeOf(this.platform.store.read('theme-mode'))
    this.markdownPacks = markdownPacksOf(this.platform.store.read('markdown-packs'))
    this.markdownTheme = markdownThemeOf(this.platform.store.read('markdown-theme'), this.markdownPacks)
    this.backdrop = backdropSettingsOf(this.platform.store.read('backdrop'))
    this.backdropImage = this.platform.store.read('backdrop-image') ?? ''
    this.translateTo = translateLanguageOf(this.platform.store.read('translate-to'))
    this.autoTranslate = this.platform.store.read('auto-translate') === 'true'
    this.locked = this.lockOnOpen
    this.changed()
    if (this.computers.length > 0 && key !== null) void this.connect(this.computers[0].key)
  }

  computer(): Computer | null {
    const current = this.current
    if (current === null) return null
    return this.computers.find((each: Computer) => each.key === current) ?? null
  }

  // What the computer lets this phone do: as this link was told, or as last saved.
  access(): string | null {
    if (this.welcome !== null) return this.welcome.access
    const computer = this.computer()
    return computer === null ? null : computer.access
  }

  canOperate(): boolean {
    return this.access() === 'operate'
  }

  private saveComputers(computers: Computer[]): void {
    this.computers = computers
    this.platform.store.write('computers', computersJson(computers))
  }

  // The app came to the front or went behind: a link lost meanwhile is tried again on return.
  setActive(active: boolean): void {
    this.active = active
    const now = this.platform.now()
    if (!active) {
      if (this.backgroundAt === null) this.backgroundAt = now
    } else {
      if (this.backgroundAt !== null && this.lockOnOpen && now - this.backgroundAt > 60000) {
        this.locked = true
        this.changed()
      }
      this.backgroundAt = null
    }
    if (active && !this.closed && this.current !== null && (this.status === 'offline' || this.status === 'idle')) void this.connect(this.current)
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer)
    this.retryTimer = null
  }

  private retryLater(computerKey: string): void {
    this.clearRetry()
    const delay = RETRY_MS[Math.min(this.attempt, RETRY_MS.length - 1)]
    this.attempt += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      if (this.current === computerKey && this.active && !this.closed) void this.connect(computerKey)
    }, delay)
  }

  disconnect(): void {
    this.generation += 1
    this.clearRetry()
    const open = this.rpc
    this.rpc = null
    if (open !== null) open.close()
  }

  // For good: nothing reconnects after this.
  close(): void {
    this.closed = true
    this.cancelPairing()
    this.disconnect()
  }

  private clearHeld(): void {
    this.welcome = null
    this.tasks = new Map<string, Task>()
    this.providers = []
    this.usage = null
    this.agents = null
    this.routines = null
    this.disabledAgents = null
    this.defaultPermissionMode = null
    this.conversations = new Map<string, Conversation>()
    this.chats = new Map<string, ChatView>()
    this.deliveries = new Map<string, Delivery[]>()
    this.todos = new Map<string, TodoGroup[]>()
    this.stopping = new Set<string>()
    this.agentCalls = new Map<string, AgentCall[]>()
    this.taskCalls = new Map<string, TaskCall[]>()
    this.agentCallsFailed = new Map<string, string>()
    this.callLists = new Map<string, LiveList<AgentCall>>()
    this.taskLists = new Map<string, LiveList<TaskCall>>()
  }

  async connect(computerKey: string): Promise<void> {
    const computer = this.computers.find((each: Computer) => each.key === computerKey)
    const key = this.key
    if (computer === undefined || key === null) return
    if (this.closed) return
    const switching = this.current !== computerKey
    this.disconnect()
    const generation = this.generation
    this.current = computerKey
    this.status = 'connecting'
    if (switching) {
      this.clearHeld()
      this.watched.clear()
      this.opened = []
      this.showCached(computerKey)
    }
    this.changed()
    try {
      const link = await connectMobile({
        urls: computerUrls(computer.hosts, computer.port, computer.bridges), mode: 'connect', staticKey: key,
        computerKey: base64UrlDecode(computerKey), hello: this.platform.hello, random: this.platform.random, socket: this.platform.socket
      })
      if (this.generation !== generation || this.current !== computerKey) {
        link.close()
        return
      }
      await this.connected(link, computer)
    } catch (error) {
      if (this.generation !== generation || this.current !== computerKey) return
      if (error instanceof MobileConnectError && error.reason === 'rejected') {
        this.revoked()
        return
      }
      this.status = 'offline'
      this.changed()
      this.retryLater(computerKey)
    }
  }

  private revoked(): void {
    if (this.current !== null) this.platform.store.deleteFile(cacheName(this.current))
    this.status = 'revoked'
    this.clearHeld()
    this.changed()
  }

  private async connected(link: MobileConnection, computer: Computer): Promise<void> {
    const rpc = new RpcClient(link)
    this.rpc = rpc
    this.attempt = 0
    const welcome = link.welcome
    const hosts: string[] = []
    for (const host of (welcome.hosts ?? []).concat(computer.hosts)) {
      if (hosts.indexOf(host) < 0 && hosts.length < 16) hosts.push(host)
    }
    // A computer that says which bridges it has is believed: one it left would only fail.
    const bridges = welcome.bridges ?? computer.bridges
    const now = this.platform.now()
    this.saveComputers(this.computers.map((each: Computer) => each.key !== computer.key ? each : {
      key: each.key, name: welcome.computer, port: each.port, hosts: hosts, bridges: bridges, deviceId: welcome.deviceId,
      access: welcome.access, pairedAt: each.pairedAt, lastOnlineAt: now
    }))
    this.welcome = welcome
    this.status = 'online'
    const features = welcome.features
    if (features.indexOf('mobile-routines') < 0) this.routines = null
    if (features.indexOf('agent-mobile') < 0) this.agents = null
    this.disabledAgents = features.indexOf('mobile-disabled-agents') >= 0 ? null : []
    this.defaultPermissionMode = null
    this.defaultModeKnown = features.indexOf('default-permission-mode') < 0
    // A link given up on (a forgotten computer's, kept a moment to take its push back) still
    // delivers; what it says must not land in another computer's lists or cache.
    const on = (method: string, handler: (params: JsonValue) => void): void => {
      rpc.on(method, (params: JsonValue) => {
        if (this.rpc === rpc) handler(params)
      })
    }
    on('conversations.changed', (params: JsonValue) => {
      if (!isRecord(params)) return
      const conversation = parseConversation(params['conversation'])
      if (conversation === null) return
      this.conversations.set(conversation.id, conversation)
      this.changed()
    })
    on('conversations.deleted', (params: JsonValue) => {
      const id = isRecord(params) ? textOrNull(params['id']) : null
      if (id === null) return
      this.conversations.delete(id)
      this.chats.delete(id)
      this.deliveries.delete(id)
      this.todos.delete(id)
      this.changed()
    })
    on('conversations.chatItems', (params: JsonValue) => {
      if (!isRecord(params)) return
      const id = textOrNull(params['conversationId'])
      const chat = id === null ? undefined : this.chats.get(id)
      if (id === null || chat === undefined) return
      const items = parseChatItems(params['items'])
      const stage = textOrNull(params['replaceStage'])
      const next = stage !== null ? replaceChatStage(chat.items, stage, items) ?? chat.items : mergeChatItems(chat.items, items)
      this.chats.set(id, { items: next, before: chat.before, truncated: chat.truncated })
      this.reconcile(id)
      // Work asked to stop that no longer runs is no longer stopping.
      for (const item of items) {
        if (item.tool !== null && item.tool.status !== 'running') this.stopping.delete(`${id}/${item.id}`)
      }
      this.changed()
    })
    on('conversations.chatDelta', (params: JsonValue) => {
      if (!isRecord(params)) return
      const id = textOrNull(params['conversationId'])
      const itemId = textOrNull(params['itemId'])
      const append = textOrNull(params['append'])
      const chat = id === null ? undefined : this.chats.get(id)
      if (id === null || itemId === null || append === null || chat === undefined) return
      this.chats.set(id, { items: appendChatText(chat.items, textOrNull(params['stageId']), itemId, append), before: chat.before, truncated: chat.truncated })
      this.changed()
    })
    on('tasks.changed', (params: JsonValue) => {
      const task = isRecord(params) ? parseTask(params['task']) : null
      if (task === null) return
      this.tasks.set(task.id, task)
      this.changed()
    })
    on('tasks.deleted', (params: JsonValue) => {
      const id = isRecord(params) ? textOrNull(params['id']) : null
      if (id === null) return
      this.tasks.delete(id)
      this.changed()
    })
    on('todos.changed', (params: JsonValue) => {
      if (!isRecord(params)) return
      const id = textOrNull(params['conversationId'])
      if (id === null || !this.todosShown()) return
      this.todos.set(id, parseTodoGroups(params['groups']))
      this.changed()
    })
    on('usage.changed', (params: JsonValue) => {
      const usage = isRecord(params) ? parseUsage(params['usage']) : null
      if (usage === null) return
      const others = (this.usage ?? []).filter((each: AgentUsage) => each.agent !== usage.agent || each.account !== usage.account)
      this.usage = others.concat([usage])
      this.changed()
    })
    if (features.indexOf('agent-mobile') >= 0) {
      on('agentProfiles.changed', (params: JsonValue) => {
        const profile = isRecord(params) ? parseAgentProfile(params['profile']) : null
        if (profile === null) return
        this.agentsRevision += 1
        const agents = this.agents
        if (agents === null) return
        this.agents = agents.filter((each: AgentProfile) => each.id !== profile.id).concat([profile])
        this.changed()
      })
    }
    if (features.indexOf('agent-profile-deletion') >= 0) {
      on('agentProfiles.deleted', (params: JsonValue) => {
        const id = isRecord(params) ? textOrNull(params['id']) : null
        if (id === null) return
        this.agentsRevision += 1
        const agents = this.agents
        if (agents === null) return
        this.agents = agents.filter((each: AgentProfile) => each.id !== id)
        this.changed()
      })
    }
    if (features.indexOf('mobile-routines') >= 0) {
      on('mobile.routinesChanged', (params: JsonValue) => {
        const routines = isRecord(params) ? parseRoutines(params['routines']) : null
        if (routines === null) return
        this.routinesRevision += 1
        this.routines = routines
        this.changed()
      })
    }
    if (features.indexOf('mobile-disabled-agents') >= 0 || features.indexOf('default-permission-mode') >= 0) {
      on('mobile.chatDefaultsChanged', (params: JsonValue) => {
        if (!isRecord(params)) return
        this.defaultsRevision += 1
        this.takeChatDefaults(params)
        this.changed()
      })
    }
    // Subscribed before any list is read: a change told while one is on its way wins over it.
    if (features.indexOf('mobile-agent-calls') >= 0) {
      on('agentCalls.changed', (params: JsonValue) => {
        const call = isRecord(params) ? parseAgentCall(params['call']) : null
        const list = call === null ? undefined : this.callLists.get(call.parentId)
        if (call === null || list === undefined) return
        const now = list.changed(call)
        if (now === null) return
        this.agentCalls.set(call.parentId, now)
        this.changed()
      })
    }
    if (features.indexOf('agent-mobile') >= 0) {
      on('taskCalls.changed', (params: JsonValue) => {
        const call = isRecord(params) ? parseTaskCall(params['call']) : null
        const list = call === null ? undefined : this.taskLists.get(call.parentId)
        if (call === null || list === undefined) return
        const now = list.changed(call)
        if (now === null) return
        this.taskCalls.set(call.parentId, now)
        this.changed()
      })
    }
    on('modelProviders.changed', (params: JsonValue) => {
      if (!isRecord(params) || !Array.isArray(params['providers'])) return
      this.providers = this.providersOf(params['providers'])
      this.changed()
    })
    void link.closed.then((reason: string) => {
      if (this.rpc !== rpc) return
      this.rpc = null
      if (reason === 'revoked') {
        this.revoked()
        return
      }
      this.status = 'offline'
      const lost = this.platform.now()
      this.saveComputers(this.computers.map((each: Computer) => each.key !== computer.key ? each : {
        key: each.key, name: each.name, port: each.port, hosts: each.hosts, bridges: each.bridges, deviceId: each.deviceId,
        access: each.access, pairedAt: each.pairedAt, lastOnlineAt: lost
      }))
      this.changed()
      this.retryLater(computer.key)
    })
    this.changed()
    link.startReceiving()
    await this.refresh()
    void this.handInPushToken(rpc)
  }

  // On every connect, since the token can change: a computer that pushes to HarmonyOS is given
  // this phone's token, through the same call as the Android app's endpoint.
  private async handInPushToken(rpc: RpcClient): Promise<void> {
    const welcome = this.welcome
    const get = this.platform.pushToken
    if (welcome === null || get === undefined || welcome.features.indexOf('mobile-push-harmony') < 0) return
    try {
      const token = await get()
      if (token === null || this.rpc !== rpc) return
      await rpc.call('mobile.setPush', { subscription: { harmony: token } })
    } catch (error) {
      console.error(`[antumi] push token not handed in: ${String(error)}`)
    }
  }

  // A tapped push's link: the conversation to open once on its computer, or false when that
  // computer is not paired here.
  openLink(link: string): boolean {
    const chat = decodeChatLink(link)
    if (chat === null || !this.computers.some((each: Computer) => each.key === chat.computer)) return false
    this.opening = chat.conversation
    if (chat.computer !== this.current || this.status === 'offline' || this.status === 'idle') void this.connect(chat.computer)
    this.changed()
    return true
  }

  // The conversation a tap asked for, once.
  takeOpening(): string | null {
    const id = this.opening
    this.opening = null
    return id
  }

  // Everything again, from scratch: the list, and each chat being looked at.
  async refresh(): Promise<void> {
    const rpc = this.rpc
    if (rpc === null) return
    try {
      if (this.welcome !== null && this.welcome.features.indexOf('provider-selection-v2') >= 0) {
        const providers = await rpc.call('modelProviders.list', {})
        if (this.rpc !== rpc) return
        if (Array.isArray(providers)) this.providers = this.providersOf(providers)
      }
      // Delegated members too, and a team's or a group chat's waiting ones where the computer
      // can say: what waits on the user stays reachable after a reconnect, as on the computer.
      const params: JsonRecord = { includeTasks: true, includeDelegates: true }
      if (this.hasFeature('waiting-members')) params['includeWaitingMembers'] = true
      const list = await rpc.call('conversations.list', params)
      if (this.rpc !== rpc) return
      const conversations = new Map<string, Conversation>()
      if (Array.isArray(list)) {
        for (const raw of list) {
          const conversation = parseConversation(raw)
          if (conversation !== null) conversations.set(conversation.id, conversation)
        }
      }
      // An open chat stays while its page shows it: a member's leaves the snapshot once it no
      // longer waits, and the page would go blank. It is read again for what it is now.
      const kept: string[] = []
      this.watched.forEach((_: number, id: string) => {
        const held = this.conversations.get(id)
        if (held !== undefined && !conversations.has(id)) {
          conversations.set(id, held)
          kept.push(id)
        }
      })
      this.conversations = conversations
      this.changed()
      for (const id of kept) void this.readAgain(rpc, id)
      const tasks = await rpc.call('tasks.list', {})
      if (this.rpc !== rpc) return
      const held = new Map<string, Task>()
      if (Array.isArray(tasks)) {
        for (const raw of tasks) {
          const task = parseTask(raw)
          if (task !== null) held.set(task.id, task)
        }
      }
      this.tasks = held
      this.changed()
      const loads: Promise<void>[] = []
      this.watched.forEach((_: number, id: string) => loads.push(this.loadChat(id)))
      this.following.forEach((_: number, id: string) => loads.push(this.readHandedOut(rpc, id)))
      await Promise.all(loads)
    } catch (error) {
      if (this.rpc === rpc) this.tell(failureText(asError(error)))
    }
    await Promise.all([this.loadUsage(rpc), this.loadRoutines(rpc), this.loadChatDefaults(rpc)])
    // Apart from the rest too: the list of conversations does not wait on the agents.
    await this.loadAgents(rpc)
  }

  private async readAgain(rpc: RpcClient, id: string): Promise<void> {
    try {
      const read = parseConversation(await rpc.call('conversations.get', { id: id }))
      if (this.rpc !== rpc || read === null || !this.watched.has(id)) return
      this.conversations.set(read.id, read)
      this.changed()
    } catch (error) {
      console.info(`[antumi] open conversation not read again: ${asError(error).message}`)
    }
  }

  private async loadAgents(rpc: RpcClient): Promise<void> {
    if (!this.agentsSupported()) return
    try {
      // A change told while the list was on its way is newer than the list: read it again.
      while (this.rpc === rpc) {
        const revision = this.agentsRevision
        const agents = await rpc.call('agentProfiles.list', {})
        if (this.rpc !== rpc) return
        if (revision !== this.agentsRevision) continue
        this.agents = parseAgentProfiles(agents)
        this.changed()
        return
      }
    } catch (error) {
      console.error(`[antumi] agents not read: ${asError(error).message}`)
    }
  }

  private async loadRoutines(rpc: RpcClient): Promise<void> {
    if (!this.hasFeature('mobile-routines')) return
    const revision = this.routinesRevision
    try {
      const routines = parseRoutines(await rpc.call('mobile.routines', {}))
      if (this.rpc !== rpc || revision !== this.routinesRevision || routines === null) return
      this.routines = routines
      this.changed()
    } catch (error) {
      if (this.rpc === rpc) this.tell(failureText(asError(error)))
    }
  }

  // The agents turned off on the computer; on failure they stay unknown, and the agents ready to
  // start are then not offered (readyAgents asks again).
  private async loadChatDefaults(rpc: RpcClient): Promise<void> {
    if (!this.hasFeature('mobile-disabled-agents') && !this.hasFeature('default-permission-mode')) return
    const revision = this.defaultsRevision
    try {
      const defaults = recordOrNull(await rpc.call('mobile.chatDefaults', {}))
      if (this.rpc !== rpc || revision !== this.defaultsRevision || defaults === null) return
      this.takeChatDefaults(defaults)
      this.changed()
    } catch (error) {
      console.error(`[antumi] chat defaults not read: ${asError(error).message}`)
    }
  }

  // What the computer says of new chats, each part only where it says it (a notice may leave the
  // agents turned off out).
  private takeChatDefaults(defaults: JsonRecord): void {
    if (this.hasFeature('mobile-disabled-agents') && Array.isArray(defaults['disabledAgents'])) this.disabledAgents = textsOf(defaults['disabledAgents'])
    if (this.hasFeature('default-permission-mode')) {
      this.defaultPermissionMode = textOrNull(defaults['defaultPermissionMode'])
      this.defaultModeKnown = true
    }
  }

  // Whether the computer shows a phone its saved agents (agent-mobile).
  agentsSupported(): boolean {
    return this.hasFeature('agent-mobile')
  }

  // Whether this phone may start a routine's run by hand (mobile-routine-run, operate access).
  canRunRoutines(): boolean {
    return this.canOperate() && this.hasFeature('mobile-routine-run')
  }

  // What a saved agent has on its hands; null where the computer cannot say, which the notice tells.
  async agentWork(id: string): Promise<AgentWork | null> {
    if (!this.agentsSupported()) return null
    return parseAgentWork(await this.call('agentProfiles.work', { id: id }) ?? undefined)
  }

  // Its home conversation: the one it has, or one the computer opens now. Its id, or null where
  // the computer made none (an older one says so in the notice).
  async openAgentHome(id: string): Promise<string | null> {
    const home = parseConversation(await this.call('agentProfiles.openHome', { id: id }) ?? undefined)
    if (home === null) return null
    this.conversations.set(home.id, home)
    this.changed()
    return home.id
  }

  // A conversation to open that the phone may not hold, as a delegated member's or a routine run's:
  // read from the computer first where it is not held. Its id, or null where it cannot be read.
  async conversationToOpen(id: string, readAgain: boolean): Promise<string | null> {
    if (!readAgain && this.conversations.has(id)) return id
    const read = parseConversation(await this.call('conversations.get', { id: id }) ?? undefined)
    if (read === null) return null
    this.conversations.set(read.id, read)
    this.changed()
    return read.id
  }

  // Whether the computer shows phones what a conversation delegated (the 委派 page).
  delegationsSupported(): boolean {
    return this.hasFeature('mobile-agent-calls')
  }

  // A page showing what a conversation handed out: its members and tasks are read now and kept
  // while any such page is open, and read again on every connect.
  followHandedOut(id: string): void {
    const count = this.following.get(id) ?? 0
    this.following.set(id, count + 1)
    const rpc = this.rpc
    if (count === 0 && rpc !== null) void this.readHandedOut(rpc, id)
  }

  unfollowHandedOut(id: string): void {
    const count = this.following.get(id) ?? 0
    if (count > 1) {
      this.following.set(id, count - 1)
      return
    }
    this.following.delete(id)
    this.callLists.delete(id)
    this.taskLists.delete(id)
    this.agentCalls.delete(id)
    this.taskCalls.delete(id)
    this.agentCallsFailed.delete(id)
  }

  // The 委派 page's retry after a failed read.
  readHandedOutAgain(id: string): void {
    const rpc = this.rpc
    if (rpc === null || !this.following.has(id)) return
    this.agentCallsFailed.delete(id)
    this.changed()
    void this.readHandedOut(rpc, id)
  }

  agentCallsOf(id: string): AgentCall[] {
    return this.agentCalls.get(id) ?? []
  }

  taskCallsOf(id: string): TaskCall[] {
    return this.taskCalls.get(id) ?? []
  }

  // Whether the members were read on this link, for the page's loading line.
  agentCallsRead(id: string): boolean {
    return this.agentCalls.has(id)
  }

  // Why the members cannot be shown; null while they can.
  agentCallsError(id: string): string | null {
    if (this.status === 'online' && !this.delegationsSupported()) return say('delegations_unavailable')
    return this.agentCallsFailed.get(id) ?? null
  }

  // Members and tasks apart, at once: neither waits on the other.
  private async readHandedOut(rpc: RpcClient, id: string): Promise<void> {
    await Promise.all([this.readAgentCalls(rpc, id), this.readTaskCalls(rpc, id)])
  }

  private async readAgentCalls(rpc: RpcClient, id: string): Promise<void> {
    if (!this.hasFeature('mobile-agent-calls')) return
    const calls = new LiveList<AgentCall>()
    this.callLists.set(id, calls)
    try {
      const read = parseAgentCalls(await rpc.call('agentCalls.list', { id: id }))
      if (this.rpc !== rpc || this.callLists.get(id) !== calls) return
      this.agentCalls.set(id, calls.arrived(read))
      this.agentCallsFailed.delete(id)
      this.changed()
    } catch (error) {
      if (this.rpc !== rpc || this.callLists.get(id) !== calls) return
      this.agentCallsFailed.set(id, failureText(asError(error)))
      this.changed()
    }
  }

  private async readTaskCalls(rpc: RpcClient, id: string): Promise<void> {
    if (!this.hasFeature('agent-mobile')) return
    const tasks = new LiveList<TaskCall>()
    this.taskLists.set(id, tasks)
    try {
      const read = parseTaskCalls(await rpc.call('taskCalls.list', { id: id }))
      if (this.rpc !== rpc || this.taskLists.get(id) !== tasks) return
      this.taskCalls.set(id, tasks.arrived(read))
      this.changed()
    } catch (error) {
      // Without them the chat shows no review cards: the chat itself is what the page is for.
      console.info(`[antumi] handed-out tasks not read: ${asError(error).message}`)
    }
  }

  // The user's answer to what a member or task asked its caller, given in the caller's place: core
  // takes it from a phone only as the user's.
  async replyToCaller(parentId: string, callId: string, questionId: string, answer: string): Promise<boolean> {
    return (await this.call('agentCalls.reply', { id: parentId, callId: callId, questionId: questionId, answer: answer, by: 'user' })) !== null
  }

  // A handed-out task sent back from its review card, with the user's word to its conversation.
  async sendTaskBack(parentId: string, callId: string, text: string): Promise<boolean> {
    return (await this.call('taskCalls.message', { id: parentId, callId: callId, text: text, by: 'user' })) !== null
  }

  // The conversations whose chat text holds the query, each with a snippet of where; null where it
  // could not be asked. Shown only within what the list shows (the list filters by the ids).
  async searchConversations(query: string): Promise<SearchHit[] | null> {
    const rpc = this.rpc
    if (rpc === null) return null
    try {
      const hits = parseSearchHits(await rpc.call('conversations.search', { query: query, includeTasks: true, includeDelegates: true }))
      return this.rpc === rpc ? hits : null
    } catch (error) {
      // The list reports a failure only for the query it still shows.
      console.info(`[antumi] search failed: ${asError(error).message}`)
      return null
    }
  }

  // Archive and delete from the list (mobile-conversation-actions), for a phone that operates.
  conversationActionsSupported(): boolean {
    return this.status === 'online' && this.canOperate() && this.hasFeature('mobile-conversation-actions')
  }

  async archiveConversation(id: string): Promise<boolean> {
    return (await this.call('conversations.setArchived', { id: id, archived: true })) !== null
  }

  // Taking an archive back, as the list's undo does.
  async unarchiveConversation(id: string): Promise<boolean> {
    return (await this.call('conversations.setArchived', { id: id, archived: false })) !== null
  }

  async deleteConversation(id: string): Promise<boolean> {
    return (await this.call('conversations.delete', { id: id })) !== null
  }

  // A page of a routine's runs, latest first, before the given creation time; null where the
  // computer cannot say.
  async routineRuns(routineId: string, before: number | null, limit: number): Promise<RoutineRun[] | null> {
    const rpc = this.rpc
    if (rpc === null || !this.hasFeature('mobile-routines')) return null
    try {
      const runs = parseRoutineRuns(await rpc.call('routines.runs', { routineId: routineId, before: before, limit: limit }))
      return this.rpc === rpc ? runs : null
    } catch {
      return null
    }
  }

  // One run started by hand, as the computer's "run once": a paused routine starts too, and core
  // refuses it while the previous run is still at work, which the notice tells.
  async runRoutineNow(id: string): Promise<boolean> {
    if (!this.canRunRoutines() || this.startingRoutines.has(id)) return false
    this.startingRoutines.add(id)
    try {
      return (await this.call('routines.runNow', { id: id })) !== null
    } finally {
      this.startingRoutines.delete(id)
    }
  }

  // Apart from the rest: a computer that does not let phones read it still works without.
  private async loadUsage(rpc: RpcClient): Promise<void> {
    try {
      const usage = await rpc.call('usage.list', { windowKinds: USAGE_WINDOW_KINDS })
      if (this.rpc !== rpc || !Array.isArray(usage)) return
      const read: AgentUsage[] = []
      for (const raw of usage) {
        const each = parseUsage(raw)
        if (each !== null) read.push(each)
      }
      this.usage = read
      this.changed()
    } catch {
      // Left as it was.
    }
  }

  private providersOf(list: JsonValue[]): ModelProvider[] {
    const out: ModelProvider[] = []
    for (const raw of list) {
      const provider = parseProvider(raw)
      if (provider !== null) out.push(provider)
    }
    return out
  }

  // Whether the computer lets a phone pick a model provider.
  providersSupported(): boolean {
    return this.welcome !== null && this.welcome.features.indexOf('provider-selection-v2') >= 0
  }

  // The provider a conversation runs on from its next start; the agent restarts on it.
  async switchProvider(id: string, provider: string | null): Promise<void> {
    const changed = parseConversation(await this.call('conversations.setModelProvider', { id: id, modelProvider: provider }))
    if (changed === null) return
    this.conversations.set(id, changed)
    this.changed()
  }

  private saveCacheSoon(): void {
    if (this.cacheTimer !== null) clearTimeout(this.cacheTimer)
    this.cacheTimer = setTimeout(() => {
      this.cacheTimer = null
      this.writeCache()
    }, 1000)
  }

  // The list and the last few chats opened, with their latest items, for reading while offline.
  private writeCache(): void {
    const current = this.current
    if (current === null || this.status === 'revoked') return
    const conversations: Conversation[] = []
    this.conversations.forEach((conversation: Conversation) => conversations.push(conversation))
    const chats: CachedChat[] = []
    for (const id of this.opened.slice(-CACHED_CHATS)) {
      const chat = this.chats.get(id)
      if (chat !== undefined) chats.push({ id: id, items: chat.items.slice(-CACHED_ITEMS) })
    }
    try {
      this.platform.store.writeFile(cacheName(current), JSON.stringify({ v: 1, conversations: conversations, chats: chats }))
    } catch (error) {
      console.error(`[antumi] cache not saved: ${String(error)}`)
    }
  }

  private showCached(computerKey: string): void {
    const saved = this.platform.store.readFile(cacheName(computerKey))
    if (saved === null) return
    const cache = readCache(saved)
    if (cache === null || this.current !== computerKey) return
    for (const conversation of cache.conversations) this.conversations.set(conversation.id, conversation)
    for (const chat of cache.chats) {
      this.chats.set(chat.id, { items: chat.items, before: null, truncated: true })
      if (this.opened.indexOf(chat.id) < 0) this.opened.push(chat.id)
    }
  }

  // Projects the computer opened lately, the only ones a phone may start in.
  async recentProjects(): Promise<string[]> {
    const list = await this.call('projects.recent', {})
    const out: string[] = []
    if (Array.isArray(list)) {
      for (const each of list) {
        if (typeof each === 'string') out.push(each)
      }
    }
    return out
  }

  // The agents the computer can run now; null when it cannot say.
  async readyAgents(): Promise<string[] | null> {
    const rpc = this.rpc
    if (rpc === null) return null
    try {
      if (this.disabledAgents === null) await this.loadChatDefaults(rpc)
      // Unknown which are turned off: none is offered rather than one the user turned off.
      if (this.disabledAgents === null || this.rpc !== rpc) return null
      return readyAgents(await rpc.call('system.environment', {}), this.providers, this.disabledAgents)
    } catch {
      return null
    }
  }

  // The models an agent offers a new chat, on a provider where one is given; null when the computer
  // cannot say, and the start then takes the agent's own. A failed provider lookup never falls
  // back to the agent's own models.
  async agentModels(agent: string, provider: string | null): Promise<StartModel[] | null> {
    const rpc = this.rpc
    if (rpc === null) return null
    const params: JsonRecord = { agent: agent }
    if (provider !== null) params['modelProvider'] = provider
    try {
      return parseCatalog(await rpc.call('conversations.chatCatalog', params))
    } catch {
      return null
    }
  }

  // Whether a project is a git repo, which a worktree needs; null when the computer cannot say.
  async isGitProject(path: string): Promise<boolean | null> {
    const rpc = this.rpc
    if (rpc === null) return null
    try {
      return isGit(await rpc.call('projects.branches', { path: path }))
    } catch {
      return null
    }
  }

  // The way the desktop opens one: made without starting, started, then the first message. A model
  // or effort left null is the agent's own default. Its id, or null when it could not be made.
  async startConversation(options: StartOptions): Promise<string | null> {
    const params: JsonRecord = {
      agent: options.agent, projectPaths: options.projectPaths, deferStart: true, allowBypass: true, permissionMode: options.permissionMode
    }
    if (options.modelProvider !== null) params['modelProvider'] = options.modelProvider
    if (options.model !== null) params['model'] = options.model
    if (options.effort !== null) params['effort'] = options.effort
    if (options.serviceTier !== null) params['serviceTier'] = options.serviceTier
    if (options.worktree) params['worktree'] = true
    const created = parseConversation(await this.call('conversations.create', params))
    if (created === null) return null
    // A file goes into the conversation's own folder, which exists only now, before it starts; one
    // that cannot takes the conversation away again, so backing out leaves nothing half made.
    const uploaded: UploadedFile[] = []
    for (const file of options.files) {
      let done: UploadedFile | null = null
      try {
        done = await this.uploadFile(file.read(), file.name, created.id)
      } catch (error) {
        console.error(`[antumi] picked file unreadable: ${asError(error).message}`)
        this.tell(say('file_pick_failed'))
      }
      if (done === null) {
        const notice = this.notice
        await this.call('conversations.delete', { id: created.id })
        // Why the start failed, rather than any word on the cleanup.
        if (notice !== null) this.tell(notice)
        return null
      }
      uploaded.push(done)
    }
    this.conversations.set(created.id, created)
    this.changed()
    const started = parseConversation(await this.call('conversations.continue', { id: created.id }))
    if (started === null) return created.id
    this.conversations.set(started.id, started)
    this.changed()
    if (options.text.length > 0 || options.images.length > 0 || uploaded.length > 0) this.submit(created.id, options.text, options.images, false, uploaded)
    return created.id
  }

  // The chat goes on with another agent, handed what was said and the note. A running turn is
  // stopped for it only with stopRunning; a model or effort left null is the agent's own default.
  async handOff(id: string, options: HandoffOptions): Promise<boolean> {
    const params: JsonRecord = {
      id: id, agent: options.agent, note: options.note, stopRunning: options.stopRunning, allowBypass: true,
      permissionMode: options.permissionMode, model: options.model, effort: options.effort
    }
    if (this.welcome !== null && this.welcome.features.indexOf('handoff-provider') >= 0) params['modelProvider'] = options.modelProvider
    const done = parseConversation(await this.call('conversations.handoff', params))
    if (done === null) return false
    this.conversations.set(done.id, done)
    this.changed()
    return true
  }

  // Whether the computer takes a handoff from a phone.
  canHandOff(): boolean {
    return this.canOperate() && this.welcome !== null && this.welcome.features.indexOf('mobile-handoff') >= 0
  }

  private keepTask(value: JsonValue | null): Task | null {
    const task = parseTask(value ?? undefined)
    if (task === null) return null
    this.tasks.set(task.id, task)
    this.changed()
    return task
  }

  // A task in recent projects, the first its primary, for the agent to plan or carry out once started:
  // in the mode given, or planning first where none is.
  async createTask(options: NewTask): Promise<Task | null> {
    const launch: JsonRecord = { modelProvider: options.modelProvider, model: options.model, effort: options.effort }
    if (options.permissionMode !== null) launch['permissionMode'] = options.permissionMode
    const params: JsonRecord = { title: options.title, repos: options.repos, agent: options.agent, launch: launch }
    if (options.details.length > 0) params['details'] = options.details
    if (options.images.length > 0) params['images'] = options.images.map((image: TaskImageRef): JsonRecord => ({ id: image.id, name: image.name }))
    return this.keepTask(await this.call('tasks.create', params))
  }

  // In the mode the task keeps, as a start from its page on the computer.
  async startTask(id: string, mode: string): Promise<Task | null> {
    return this.keepTask(await this.call('tasks.start', { id: id, allowBypass: true, permissionMode: mode }))
  }

  async finishTask(id: string): Promise<Task | null> {
    return this.keepTask(await this.call('tasks.move', { id: id, status: 'done' }))
  }

  async cancelTask(id: string): Promise<Task | null> {
    return this.keepTask(await this.call('tasks.cancel', { id: id }))
  }

  // A held message goes out now rather than waiting its turn.
  async releaseQueued(id: string, ref: string): Promise<void> {
    await this.call('conversations.sendQueued', { id: id, ref: ref })
  }
  // A waiting message into the turn running now, for an agent that takes it.
  async insertQueued(id: string, ref: string): Promise<void> {
    await this.call('conversations.sendQueued', { id: id, ref: ref, now: true })
  }

  // Whether the computer tells a phone what an @ or a / in the input offers (mobile-mentions).
  mentionsSupported(): boolean {
    return this.welcome !== null && this.welcome.features.indexOf('mobile-mentions') >= 0 && this.canOperate()
  }

  // A lookup for the @ and / menus: quiet when it fails, the menu then showing less. null where the
  // computer cannot be asked.
  private async look(method: string, params: JsonRecord): Promise<JsonValue | null> {
    const rpc = this.rpc
    if (rpc === null || !this.mentionsSupported()) return null
    try {
      return await rpc.call(method, params)
    } catch (error) {
      console.info(`[antumi] ${method} unanswered: ${String(error)}`)
      return null
    }
  }

  draftCompletionsSupported(): boolean {
    return this.canOperate() && this.hasFeature('mobile-draft-completions')
  }

  async draftCompletions(agent: string, projects: string[], provider: string | null, mode: string, kind: string, query: string): Promise<JsonRecord | null> {
    if (!this.draftCompletionsSupported()) return null
    const params: JsonRecord = { agent: agent, projectPaths: projects, permissionMode: mode, kind: kind, query: query }
    if (provider !== null) params['modelProvider'] = provider
    return recordOrNull(await this.look('mobile.draftCompletions', params))
  }

  // The conversation's files and folders whose names match, for @.
  searchFiles(id: string, query: string): Promise<JsonValue | null> {
    return this.look('conversations.searchFiles', { id: id, query: query })
  }

  // The agents and teams the conversation may call, for @.
  async callTargets(id: string): Promise<CallTargets> {
    const agents = this.hasFeature('direct-agent-calls') ? await this.look('agentCalls.targets', { id: id }) : null
    const squads = this.hasFeature('squad-calls') ? await this.look('squadCalls.targets', { id: id }) : null
    return { agents: agents, squads: squads }
  }

  // The user's own commands, for /.
  savedCommands(): Promise<JsonValue | null> {
    return this.look('chatCommands.list', {})
  }

  private hasFeature(name: string): boolean {
    return this.welcome !== null && this.welcome.features.indexOf(name) >= 0
  }

  // Bytes into core's attachment store in chunks, every one on the link that began the upload; its
  // id for the commit, null where the computer gave none.
  private async uploadChunks(rpc: RpcClient, bytes: Uint8Array): Promise<string | null> {
    const begun = recordOrNull(await rpc.call('attachments.begin', { size: bytes.length }))
    const uploadId = begun === null ? null : textOrNull(begun['uploadId'])
    if (uploadId === null) return null
    for (let offset = 0; offset < bytes.length; offset += ATTACHMENT_CHUNK_BYTES) {
      const data = base64Encode(bytes.subarray(offset, offset + ATTACHMENT_CHUNK_BYTES))
      await rpc.call('attachments.append', { uploadId: uploadId, offset: offset, data: data })
    }
    return uploadId
  }

  // Whether the computer takes files other than pictures from this phone, kept in the
  // conversation's own folder and carried in a message as file references.
  filesSupported(): boolean {
    return this.canOperate() && this.hasFeature('mobile-file-attachments') && this.hasFeature('chat-references')
  }

  // A picked file into the conversation's folder on its computer, where its agent can read it; null
  // where it could not be, which the notice says.
  async uploadFile(bytes: Uint8Array, name: string, conversationId: string): Promise<UploadedFile | null> {
    if (bytes.length > MAX_FILE_BYTES) {
      this.tell(say('file_too_large', '10 MB'))
      return null
    }
    const rpc = this.rpc
    if (rpc === null) {
      this.tell(say('offline'))
      return null
    }
    if (!this.canOperate()) {
      this.tell(say('view_only'))
      return null
    }
    const trimmed = name.trim().slice(0, 255)
    const kept = trimmed.length > 0 ? trimmed : say('file_name')
    try {
      const uploadId = await this.uploadChunks(rpc, bytes)
      if (uploadId === null) return null
      const info = recordOrNull(await rpc.call('attachments.commitFile', { uploadId: uploadId, conversationId: conversationId, name: kept }))
      const path = info === null ? null : textOrNull(info['path'])
      if (info === null || path === null) return null
      return { path: path, name: kept, size: numberOf(info['size'], bytes.length) }
    } catch (error) {
      this.tell(failureText(asError(error)))
      return null
    }
  }

  // A picked image into core's attachment store, as the desktop uploads one; what to send it as.
  async uploadImage(bytes: Uint8Array, width: number, height: number): Promise<ChatImage | null> {
    const rpc = this.rpc
    if (rpc === null || bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return null
    try {
      const uploadId = await this.uploadChunks(rpc, bytes)
      if (uploadId === null) return null
      const info = recordOrNull(await rpc.call('attachments.commit', { uploadId: uploadId }))
      const id = info === null ? null : textOrNull(info['id'])
      if (id === null) return null
      const readWidth = info === null ? null : info['width']
      const readHeight = info === null ? null : info['height']
      return { id: id, width: typeof readWidth === 'number' ? readWidth : width, height: typeof readHeight === 'number' ? readHeight : height }
    } catch (error) {
      this.tell(failureText(asError(error)))
      return null
    }
  }

  setLockOnOpen(lock: boolean): void {
    this.lockOnOpen = lock
    this.platform.store.write('lock-on-open', lock ? 'true' : 'false')
    this.changed()
  }

  unlock(): void {
    this.locked = false
    this.changed()
  }

  setPalette(palette: string): void {
    this.palette = paletteOf(palette)
    this.platform.store.write('palette', this.palette)
    this.changed()
  }

  setMarkdownTheme(theme: string): void {
    this.markdownTheme = markdownThemeOf(theme, this.markdownPacks)
    this.platform.store.write('markdown-theme', this.markdownTheme)
    this.changed()
  }

  // How many settings of a group differ from the default, as the desktop counts them for its
  // 「本组有 N 项自定义设置」: colours (palette, light or dark), backdrop or markdown.
  customizedCount(group: string): number {
    if (group === 'colors') return (this.palette !== 'terracotta' ? 1 : 0) + (this.themeMode !== 'system' ? 1 : 0)
    if (group === 'markdown') return this.markdownTheme !== 'default' ? 1 : 0
    if (group !== 'backdrop') return 0
    const now = this.backdrop
    let count = 0
    if (now.mode !== DEFAULT_BACKDROP.mode) count += 1
    if (now.preset !== DEFAULT_BACKDROP.preset) count += 1
    if (now.opacity !== DEFAULT_BACKDROP.opacity) count += 1
    if (now.blur !== DEFAULT_BACKDROP.blur) count += 1
    if (now.surfaceOpacity !== DEFAULT_BACKDROP.surfaceOpacity) count += 1
    if (now.fit !== DEFAULT_BACKDROP.fit) count += 1
    return count
  }

  // A group back to its defaults; the user's own themes and picture stay, only no longer in use.
  resetGroup(group: string): void {
    if (group === 'colors') {
      this.setPalette('terracotta')
      this.setThemeMode('system')
    } else if (group === 'markdown') {
      this.setMarkdownTheme('default')
    } else if (group === 'backdrop') {
      this.setBackdrop(backdropSettingsOf(null))
    }
  }

  // A theme of the user's, added or saved over the one with its id, and picked, as the desktop does.
  // False when the library is full.
  saveMarkdownPack(pack: MarkdownThemePack): boolean {
    const exists = this.markdownPacks.some((each: MarkdownThemePack) => each.id === pack.id)
    if (!exists && this.markdownPacks.length >= 24) return false
    const next = exists ? this.markdownPacks.map((each: MarkdownThemePack) => each.id === pack.id ? pack : each) : this.markdownPacks.concat([pack])
    this.markdownPacks = markdownPacksOf(markdownPacksJson(next))
    this.platform.store.write('markdown-packs', markdownPacksJson(this.markdownPacks))
    this.setMarkdownTheme(`user:${pack.id}`)
    return true
  }

  // Removed from the library; when it was in use, replies go back to the default theme.
  removeMarkdownPack(id: string): void {
    this.markdownPacks = this.markdownPacks.filter((each: MarkdownThemePack) => each.id !== id)
    this.platform.store.write('markdown-packs', markdownPacksJson(this.markdownPacks))
    if (this.markdownTheme === `user:${id}`) this.setMarkdownTheme('default')
    else this.changed()
  }

  setBackdrop(settings: BackdropSettings): void {
    this.backdrop = backdropSettingsOf(backdropSettingsJson(settings))
    this.platform.store.write('backdrop', backdropSettingsJson(this.backdrop))
    this.changed()
  }

  // The picture's path, once the platform has kept a copy; '' when it is cleared.
  setBackdropImage(path: string): void {
    this.backdropImage = path
    this.platform.store.write('backdrop-image', path)
    this.changed()
  }

  setThemeMode(mode: string): void {
    this.themeMode = themeModeOf(mode)
    this.platform.store.write('theme-mode', this.themeMode)
    this.changed()
  }

  setTranslateTo(to: string): void {
    this.translateTo = translateLanguageOf(to)
    this.platform.store.write('translate-to', this.translateTo)
    this.changed()
  }

  setAutoTranslate(auto: boolean): void {
    this.autoTranslate = auto
    this.platform.store.write('auto-translate', auto ? 'true' : 'false')
    this.changed()
  }

  // Whether this computer translates for this phone: it lets phones (mobile-translate, which an
  // older core lacks though it says translate), and this one may operate.
  translateSupported(): boolean {
    return this.welcome !== null && this.welcome.features.indexOf('mobile-translate') >= 0 && this.canOperate()
  }

  translation(conversationId: string, itemKey: string): TranslationState | null {
    return this.translations.get(translationKey(conversationId, itemKey, this.translateTo)) ?? null
  }

  showingOriginal(conversationId: string, itemKey: string): boolean {
    return this.originals.has(translationKey(conversationId, itemKey, this.translateTo))
  }

  toggleOriginal(conversationId: string, itemKey: string): void {
    const key = translationKey(conversationId, itemKey, this.translateTo)
    if (this.originals.has(key)) this.originals.delete(key)
    else this.originals.add(key)
    this.changed()
  }

  // A reply into the chosen language by the conversation's agent on its smallest model. Once per
  // reply and language: a failure stays on the reply until asked again.
  async translate(conversationId: string, itemKey: string, text: string, again: boolean = false): Promise<void> {
    const key = translationKey(conversationId, itemKey, this.translateTo)
    const current = this.translations.get(key)
    if (current !== undefined && (current.state === 'pending' || current.state === 'done' || (current.state === 'failed' && !again))) return
    const rpc = this.rpc
    this.originals.delete(key)
    if (rpc === null) {
      this.translations.set(key, { state: 'failed', text: '', model: '', error: say('not_connected') })
      this.changed()
      return
    }
    this.translations.set(key, { state: 'pending', text: '', model: '', error: '' })
    if (this.translations.size > 300) {
      const oldest = this.translations.keys().next().value
      if (oldest !== undefined && oldest !== key) this.translations.delete(oldest)
    }
    this.changed()
    try {
      const result = await rpc.call('conversations.translate', { id: conversationId, text: text, to: this.translateTo })
      const record = recordOrNull(result)
      const translated = record !== null ? textOrNull(record['text']) : null
      if (translated === null) throw new Error(say('translate_failed'))
      this.translations.set(key, { state: 'done', text: translated, model: (record !== null ? textOrNull(record['model']) : null) ?? '', error: '' })
    } catch (error) {
      this.translations.set(key, { state: 'failed', text: '', model: '', error: failureText(asError(error)) })
    }
    this.changed()
  }

  private async loadChat(id: string): Promise<void> {
    const rpc = this.rpc
    if (rpc === null) return
    const page = recordOrNull(await rpc.call('conversations.watchChat', { id: id, limit: PAGE_LIMIT }))
    if (this.rpc !== rpc || page === null) return
    this.chats.set(id, { items: parseChatItems(page['items']), before: textOrNull(page['before']), truncated: page['truncated'] === true })
    this.reconcile(id)
    this.changed()
    await this.loadTodos(rpc, id)
  }

  // A computer that lets this phone read to-dos (mobile-todos). They show while there are any: the
  // computer's switch that turns them off is a setting phones are not given.
  todosShown(): boolean {
    return this.welcome !== null && this.welcome.features.indexOf('mobile-todos') >= 0
  }

  todosOf(id: string): TodoGroup[] {
    return this.todos.get(id) ?? []
  }

  private async loadTodos(rpc: RpcClient, id: string): Promise<void> {
    if (!this.todosShown()) return
    try {
      const groups = await rpc.call('todos.list', { id: id })
      if (this.rpc !== rpc) return
      this.todos.set(id, parseTodoGroups(groups))
      this.changed()
    } catch (error) {
      // A list that cannot be read is no list: the chat itself is what the page is for.
      console.error(`[antumi] to-dos not read: ${asError(error).message}`)
    }
  }

  // Ticks one item, or a whole group with no item named, as the computer's panel does; the answer
  // is the list as it now stands.
  async checkTodo(id: string, groupId: string, itemId: string | null, done: boolean): Promise<void> {
    const params: JsonRecord = { id: id, groupId: groupId, done: done }
    if (itemId !== null) params['itemId'] = itemId
    const groups = await this.call('todos.check', params)
    if (groups === null) return
    this.todos.set(id, parseTodoGroups(groups))
    this.changed()
  }

  // A computer that lets this phone stop background work on its own (mobile-background).
  backgroundStoppable(): boolean {
    return this.welcome !== null && this.welcome.features.indexOf('mobile-background') >= 0 && this.canOperate()
  }

  stoppingWork(id: string, itemId: string): boolean {
    return this.stopping.has(`${id}/${itemId}`)
  }

  // Stops one piece of the conversation's background work, apart from the turn. It shows as
  // stopping until the call reports stopped; a stop that did not go through can be asked again.
  async stopBackground(id: string, itemId: string): Promise<void> {
    const key = `${id}/${itemId}`
    if (this.stopping.has(key)) return
    this.stopping.add(key)
    this.changed()
    const done = await this.call('conversations.stopBackground', { id: id, itemId: itemId })
    if (done === null) {
      this.stopping.delete(key)
      this.changed()
    }
  }

  async watch(id: string): Promise<void> {
    this.watched.set(id, (this.watched.get(id) ?? 0) + 1)
    this.opened = this.opened.filter((each: string) => each !== id).concat([id])
    try {
      await this.loadChat(id)
    } catch (error) {
      this.tell(failureText(asError(error)))
    }
  }

  unwatch(id: string): void {
    const count = this.watched.get(id) ?? 0
    if (count > 1) {
      this.watched.set(id, count - 1)
      return
    }
    this.watched.delete(id)
    const rpc = this.rpc
    if (rpc !== null) rpc.call('conversations.unwatchChat', { id: id }).catch(() => {})
  }

  async loadOlder(id: string): Promise<void> {
    const rpc = this.rpc
    const chat = this.chats.get(id)
    if (rpc === null || chat === undefined || chat.before === null) return
    try {
      const page = recordOrNull(await rpc.call('conversations.chatItems', { id: id, before: chat.before, limit: PAGE_LIMIT }))
      const current = this.chats.get(id)
      if (page === null || current === undefined) return
      this.chats.set(id, { items: prependChatItems(current.items, parseChatItems(page['items'])), before: textOrNull(page['before']), truncated: page['truncated'] === true })
      this.changed()
    } catch (error) {
      this.tell(failureText(asError(error)))
    }
  }

  // A request that tells the user when it fails; null then.
  private async call(method: string, params: JsonRecord): Promise<JsonValue | null> {
    const rpc = this.rpc
    if (rpc === null) {
      this.tell(say('offline'))
      return null
    }
    try {
      return await rpc.call(method, params)
    } catch (error) {
      this.tell(failureText(asError(error)))
      return null
    }
  }

  // A message the chat now holds, or one core took into its queue, leaves the phone's own list.
  private reconcile(id: string): void {
    const messages = this.deliveries.get(id)
    const chat = this.chats.get(id)
    if (messages === undefined || chat === undefined) return
    const submitted = new Set<string>()
    const users = new Set<string>()
    const queued = new Set<string>()
    for (const item of chat.items) {
      if (item.kind === 'user') {
        users.add(item.id)
        if (item.delivery === 'submitted') submitted.add(item.id)
      }
      if (item.state !== null) item.state.queue.forEach((entry) => queued.add(entry.ref))
    }
    const left = messages.filter((message: Delivery) => !submitted.has(`u:${message.ref}`) && !queued.has(message.ref) && !(message.phase === 'sent' && users.has(`u:${message.ref}`)))
    if (left.length > 0) this.deliveries.set(id, left)
    else this.deliveries.delete(id)
  }

  // Kept in order per chat, starting a stopped conversation first, without holding the input.
  // steer: into the turn running now, for an agent that takes it (the stage's steerable), rather
  // than waiting in the queue for the turn's end.
  // files: kept by core for this conversation already (uploadFile), their paths written after the text.
  submit(id: string, text: string, images: ChatImage[] = [], steer: boolean = false, files: UploadedFile[] = []): void {
    const trimmed = text.trim()
    const held = this.conversations.get(id)
    if (files.length > 0 && held === undefined) return
    const composed: ComposedMessage = files.length > 0 && held !== undefined ? appendUploadedFiles(trimmed, files, held.agent) : { text: trimmed, references: [] }
    if (composed.text.length === 0 && images.length === 0) return
    const message: Delivery = {
      ref: uuidV4(this.platform.random), text: composed.text, images: images, at: this.platform.now(), phase: 'sending', error: null, references: composed.references
    }
    const rpc = this.rpc
    this.deliveries.set(id, (this.deliveries.get(id) ?? []).concat([message]))
    this.changed()
    const update = (phase: string, error: string | null): void => {
      const messages = this.deliveries.get(id)
      if (messages === undefined) return
      this.deliveries.set(id, messages.map((each: Delivery) => each.ref !== message.ref ? each : { ref: each.ref, text: each.text, images: each.images, at: each.at, phase: phase, error: error, references: each.references }))
      this.reconcile(id)
      this.changed()
    }
    const previous = this.outgoing.get(id) ?? Promise.resolve()
    const delivery: Promise<void> = previous.then(async () => {
      let preparingTask = false
      try {
        if (rpc === null || this.rpc !== rpc) throw new Error(say('offline'))
        const conversation = this.conversations.get(id)
        const taskId = conversation?.taskId
        if (taskId && (conversation.sessionId === null || this.tasks.get(taskId)?.status !== 'running')) {
          if (this.welcome === null || this.welcome.features.indexOf('mobile-task-chat-resume') < 0) {
            update('notSent', say('task_chat_resume_unsupported'))
            return
          }
          preparingTask = true
          const resumed = await rpc.call('tasks.resumeChat', { id: taskId })
          if (this.rpc !== rpc) throw new Error(say('offline'))
          this.keepTask(resumed)
        } else if (conversation !== undefined && conversation.sessionId === null) {
          const continued = parseConversation(await rpc.call('conversations.continue', { id: id }))
          if (continued !== null) {
            this.conversations.set(id, continued)
            this.changed()
          }
        }
        if (this.rpc !== rpc) throw new Error(say('offline'))
        // The task's chat is ready: from here a failure is a failed send, not a task that was not prepared.
        preparingTask = false
        const params: JsonRecord = { id: id, ref: message.ref, text: message.text, images: message.images.map((image: ChatImage) => image.id) }
        if (steer) params['steer'] = true
        else params['queue'] = true
        if (message.references.length > 0 && this.hasFeature('chat-references')) params['references'] = message.references.map(fileReferenceJson)
        await rpc.call('conversations.send', params)
        update('sent', null)
      } catch (error) {
        update(preparingTask ? 'notSent' : 'failed', failureText(asError(error), preparingTask))
      }
    }).finally(() => {
      if (this.outgoing.get(id) === delivery) this.outgoing.delete(id)
    })
    this.outgoing.set(id, delivery)
  }

  // A failed message goes back to the input, and off the list.
  takeBack(id: string, ref: string): Delivery | null {
    const messages = this.deliveries.get(id) ?? []
    const message = messages.find((each: Delivery) => each.ref === ref && (each.phase === 'failed' || each.phase === 'notSent'))
    if (message === undefined) return null
    const left = messages.filter((each: Delivery) => each.ref !== ref)
    if (left.length > 0) this.deliveries.set(id, left)
    else this.deliveries.delete(id)
    this.changed()
    return message
  }

  async respond(id: string, requestId: string, decision: string, choice: string | null, mode: string | null, answers: Map<string, string[]> | null): Promise<boolean> {
    const params: JsonRecord = { id: id, requestId: requestId, decision: decision }
    if (choice !== null) params['choice'] = choice
    if (mode !== null) params['mode'] = mode
    if (answers !== null) {
      const record: JsonRecord = {}
      answers.forEach((values: string[], question: string) => {
        record[question] = values
      })
      params['answers'] = record
    }
    const done = await this.call('conversations.respond', params)
    // Answered elsewhere meanwhile: the chat as it stands now.
    if (done === null && this.watched.has(id)) this.loadChat(id).catch(() => {})
    return done !== null
  }

  async interrupt(id: string): Promise<void> {
    await this.call('conversations.interrupt', { id: id })
  }

  async continueChat(id: string): Promise<void> {
    const continued = parseConversation(await this.call('conversations.continue', { id: id }))
    if (continued === null) return
    this.conversations.set(id, continued)
    this.changed()
  }

  async retryTurn(id: string, stageId: string, itemId: string): Promise<void> {
    await this.call('conversations.retryTurn', { id: id, stageId: stageId, itemId: itemId })
  }

  async cancelQueued(id: string, ref: string): Promise<void> {
    await this.call('conversations.cancelQueued', { id: id, ref: ref })
  }

  // Whether the computer took it; a refusal is told as a notice.
  async setOption(id: string, option: string, value: string): Promise<boolean> {
    return (await this.call('conversations.setOption', { id: id, option: option, value: value })) !== null
  }

  // A running team's member whose mode the user may switch for the rest of its run.
  memberModeSwitchSupported(): boolean {
    return this.hasFeature('squad-member-mode-switch')
  }

  // Whether Codex's speed tier can be picked for a conversation.
  serviceTiersSupported(): boolean {
    return this.hasFeature('chat-service-tier')
  }

  // Pairing: the handshake, then the user's answer on the computer, with the code to show meanwhile.
  // An error to show, or null once paired.
  async pair(text: string, onCode: (code: string) => void): Promise<string | null> {
    const code = decodePairingCode(text)
    const key = this.key
    if (key === null) return say('phone_key_unreadable')
    if (code === null) return say('not_a_pairing_code')
    let psk: Uint8Array
    let computerKey: Uint8Array
    try {
      psk = base64UrlDecode(code.psk)
      computerKey = base64UrlDecode(code.key)
    } catch {
      return say('not_a_pairing_code')
    }
    // The computer this phone is on stays until the new one is paired, as on Android.
    this.cancelPairing()
    const cancel = new ConnectCancel()
    this.pairing = cancel
    try {
      const link = await connectMobile({
        urls: computerUrls(code.hosts, code.port, code.bridges), mode: 'pair', staticKey: key, computerKey: computerKey,
        pairingId: code.pairing, psk: psk, hello: this.platform.hello, random: this.platform.random, socket: this.platform.socket,
        onPairingCode: (value: string) => {
          if (this.pairing === cancel) onCode(value)
        },
        cancel: cancel
      })
      if (this.pairing !== cancel) {
        link.close()
        return say('pairing_cancelled')
      }
      this.pairing = null
      if (this.closed) {
        link.close()
        return say('pairing_failed', say('closed'))
      }
      // Paired: whatever else was connecting meanwhile gives way.
      this.disconnect()
      const now = this.platform.now()
      const computer: Computer = {
        key: code.key, name: link.welcome.computer, port: code.port, hosts: code.hosts, bridges: code.bridges,
        deviceId: link.welcome.deviceId, access: link.welcome.access, pairedAt: now, lastOnlineAt: now
      }
      this.saveComputers([computer].concat(this.computers.filter((each: Computer) => each.key !== code.key)))
      this.watched.clear()
      this.current = code.key
      this.status = 'connecting'
      this.clearHeld()
      await this.connected(link, computer)
      return null
    } catch (error) {
      if (cancel.cancelled) return say('pairing_cancelled')
      return say('pairing_failed', asError(error).message)
    } finally {
      if (this.pairing === cancel) this.pairing = null
    }
  }

  // The user left the pairing page: its sockets close and the computer's prompt goes unanswered.
  cancelPairing(): void {
    const pairing = this.pairing
    this.pairing = null
    if (pairing !== null) pairing.cancel()
  }

  forget(computerKey: string): void {
    this.platform.store.deleteFile(cacheName(computerKey))
    if (this.current === computerKey) {
      // The computer is told to stop pushing here before the link closes, but not waited on long.
      const rpc = this.rpc
      const tell = rpc !== null && this.welcome !== null && this.welcome.features.indexOf('mobile-push') >= 0
      this.rpc = null
      this.disconnect()
      if (rpc !== null) {
        const told: Promise<JsonValue | null> = tell ? rpc.call('mobile.setPush', { subscription: null }).catch((): null => null) : Promise.resolve(null)
        const limit = new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000))
        void Promise.race([told, limit]).then(() => rpc.close())
      }
      this.current = null
      this.status = 'idle'
      this.clearHeld()
    }
    this.saveComputers(this.computers.filter((each: Computer) => each.key !== computerKey))
    this.changed()
  }

  // The chat as it stands, with what this phone sent and the chat does not hold yet at its end.
  chatItems(id: string): ChatItem[] {
    const chat = this.chats.get(id)
    const items = chat === undefined ? [] : chat.items
    const messages = this.deliveries.get(id)
    if (messages === undefined || messages.length === 0) return items
    const present = new Set<string>()
    for (const item of items) {
      if (item.kind === 'user') present.add(item.id)
    }
    const local: ChatItem[] = []
    for (const message of messages) {
      if (present.has(`u:${message.ref}`)) continue
      local.push({
        id: `u:${message.ref}`, stageId: 'local', revision: 0, at: message.at, kind: 'user', text: message.text, streaming: false, images: message.images,
        delivery: null, tool: null, approval: null, question: null, turn: null, notice: null, usageLimit: null, todos: [], state: null,
        references: message.references
      })
    }
    return items.concat(local)
  }

  // A chat image's bytes, read from core in chunks; null when the computer cannot give it.
  image(id: string): Promise<ImageBytes | null> {
    const known = this.images.get(id)
    if (known !== undefined) return known
    const loading = this.readImage(id).catch((): null => {
      this.images.delete(id)
      return null
    })
    this.images.set(id, loading)
    return loading
  }

  private async readImage(id: string): Promise<ImageBytes | null> {
    const rpc = this.rpc
    if (rpc === null) throw new Error('offline')
    const info = recordOrNull(await rpc.call('attachments.stat', { id: id }))
    if (info === null) return null
    const size = info['size']
    const width = info['width']
    const height = info['height']
    const mime = textOrNull(info['mime'])
    if (typeof size !== 'number' || typeof width !== 'number' || typeof height !== 'number' || mime === null) return null
    if (size <= 0 || size > MAX_IMAGE_BYTES) return null
    const parts: Uint8Array[] = []
    for (let offset = 0; offset < size; offset += ATTACHMENT_CHUNK_BYTES) {
      const chunk = recordOrNull(await rpc.call('attachments.read', { id: id, offset: offset, length: Math.min(ATTACHMENT_CHUNK_BYTES, size - offset) }))
      const data = chunk === null ? null : textOrNull(chunk['data'])
      if (data === null) return null
      parts.push(base64Decode(data))
    }
    const bytes = concatBytes(parts)
    if (bytes.length !== size) return null
    return { mime: mime, width: width, height: height, bytes: bytes }
  }

  delivery(id: string, itemId: string): Delivery | null {
    const messages = this.deliveries.get(id) ?? []
    return messages.find((each: Delivery) => `u:${each.ref}` === itemId) ?? null
  }
}

// A file picked on the phone for a new conversation's first message, read only when it is sent;
// read throws where it cannot be read.
export interface FileToSend {
  name: string
  read: () => Uint8Array
}

export interface StartOptions {
  agent: string
  projectPaths: string[]
  worktree: boolean
  text: string
  images: ChatImage[]
  files: FileToSend[]
  permissionMode: string
  modelProvider: string | null
  model: string | null
  effort: string | null
  // Codex's speed tier where one was picked (chat-service-tier); null for its own default.
  serviceTier: string | null
}

export interface NewTask {
  title: string
  details: string
  repos: string[]
  agent: string
  modelProvider: string | null
  model: string | null
  effort: string | null
  // null plans first.
  permissionMode: string | null
  images: TaskImageRef[]
}

export interface HandoffOptions {
  agent: string
  note: string
  stopRunning: boolean
  permissionMode: string
  modelProvider: string | null
  model: string | null
  effort: string | null
}

const CACHED_CHATS = 5
const CACHED_ITEMS = 100

export interface CachedChat {
  id: string
  items: ChatItem[]
}

export interface Cache {
  conversations: Conversation[]
  chats: CachedChat[]
}

// The key's own characters are base64url, safe in a file name.
function cacheName(computerKey: string): string {
  return `cache-${computerKey.slice(0, 43)}.json`
}

// Re-parsed through the current model readers: an older build may have written fewer fields, and
// anything unreadable is skipped rather than crashing the offline view.
export function readCache(saved: string): Cache | null {
  const parsed = recordOrNull(parseJson(saved))
  if (parsed === null || parsed['v'] !== 1) return null
  const rawConversations = parsed['conversations']
  const rawChats = parsed['chats']
  if (!Array.isArray(rawConversations) || !Array.isArray(rawChats)) return null
  const byConversation = new Map<string, Conversation>()
  for (const raw of rawConversations) {
    const conversation = parseCachedConversation(raw)
    if (conversation !== null) byConversation.set(conversation.id, conversation)
  }
  const conversations: Conversation[] = []
  byConversation.forEach((conversation: Conversation) => conversations.push(conversation))
  const byChat = new Map<string, CachedChat>()
  for (const raw of rawChats) {
    const entry = recordOrNull(raw)
    if (entry === null) continue
    const id = textOrNull(entry['id'])
    const rawItems = entry['items']
    if (id === null || id.length === 0 || !Array.isArray(rawItems)) continue
    const items: ChatItem[] = []
    for (const rawItem of rawItems) {
      const item = parseCachedChatItem(rawItem)
      if (item !== null) items.push(item)
    }
    byChat.set(id, { id: id, items: items })
  }
  const chats: CachedChat[] = []
  byChat.forEach((chat: CachedChat) => chats.push(chat))
  return { conversations: conversations, chats: chats }
}

// An image from core's attachment store: its bytes and what they are. Kept while the app runs.
export interface ImageBytes {
  mime: string
  width: number
  height: number
  bytes: Uint8Array
}

const ATTACHMENT_CHUNK_BYTES = 512 * 1024
const MAX_IMAGE_BYTES = 10 * 1024 * 1024

// The key a row of a list is drawn under: a new one whenever what it shows changes.
export function itemKey(item: ChatItem): string {
  return `${chatItemKey(item)}:${item.revision}:${item.text.length}`
}

export function contextText(used: number | null, window: number | null): string | null {
  if (used === null || window === null || window <= 0) return null
  return say('context_use', Math.round(Math.min(1, used / window) * 100))
}
