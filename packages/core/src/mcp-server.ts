import { teamToolsOverCore } from './mcp-team-tools'
import { agentToolsOverCore, askCallerToolOverCore } from './mcp-agent-tools'
import { workToolsOverCore } from './mcp-work-tools'
import { taskCallToolsOverCore } from './mcp-task-call-tools'
import { bookmarkToolsOverCore } from './mcp-bookmark-tools'
import { imageToolsOverCore } from './mcp-image-tools'
import { videoToolsOverCore } from './mcp-video-tools'
import { squadToolsOverCore, type SquadTools } from './mcp-squad-tools'
import { stepProgressTools } from './mcp-step-progress-tools'
import { todoToolsOverCore } from './mcp-todo-tools'
import { taskBriefToolsOverCore } from './mcp-task-brief-tools'
import { conversationMemory, memoryToolsOverCore } from './mcp-memory-tools'
import { sourceToolsOverCore } from './mcp-source-tools'
import { pullRequestToolsOverCore } from './mcp-pull-request-tools'
import { managementToolsOverCore } from './mcp-management-tools'
import { askOwnsProcess, processGate } from './mcp-process-gate'
import { compactSchema } from './mcp-schema'
import readline from 'node:readline'
import { readFile, stat } from 'node:fs/promises'
import { extname, isAbsolute } from 'node:path'
import { z } from 'zod'
import { AgentKind, workspaceReadOnlyFor, agentDescriptor, connectRpc, MANAGEMENT_TOOL_GROUPS, managementToolsOff, type AntumiToolGroup, coreUrl, canDelegate, imageMarker, isPreviewImage, PREVIEW_EXTENSIONS, PREVIEW_FILES_MAX, PREVIEW_LAYOUTS, previewLayout, PreviewInput, SHOW_PREVIEW_TOOL, type ChatImage, type Conversation, type PreviewLayout, type RpcConnection } from '@antumi/protocol'
import { readCoreEndpoint, antumiPaths } from '@antumi/protocol/node'
import { AttachmentStore } from './attachment-store'
import { BROWSER_ARGUMENTS, BROWSER_TOOL_SPECS, browserToolsOverCore, type BrowserTools, type ToolOutcome } from './mcp-browser-tools'
import { HISTORY_ARGUMENTS, HISTORY_TOOL_SPECS, historyToolsOverCore, type HistoryTools } from './mcp-history-tools'
import { TERMINAL_ARGUMENTS, TERMINAL_TOOL_SPECS, terminalToolsOverCore, type TerminalTools } from './mcp-terminal-tools'

// A tools-only MCP server over stdio, giving an agent Antumi's own tools: showing a file it wrote in
// the chat, the browser Antumi hosts, terminals of its own in the app's panel, and, unless the user
// turned it off, reading their history in Antumi.
// Messages are newline-delimited JSON-RPC 2.0; stdout is the channel, so logs go to stderr.

const Message = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.unknown().optional()
})
const InitializeParams = z.object({ protocolVersion: z.string() })
const CallParams = z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()).optional() })

// Tools and basic lifecycle are the same in every published MCP revision.
const FALLBACK_PROTOCOL_VERSION = '2025-06-18'

const LAYOUT_NAMES: Record<PreviewLayout, string> = { compare: '并排', tabs: '页签', grid: '网格' }

const PREVIEW_TOOL = {
  name: SHOW_PREVIEW_TOOL,
  title: '在对话里展示网页或图片',
  description:
    '在用户的对话里展示磁盘上的文件：HTML、SVG 渲染成页面，PNG、JPEG、GIF、WebP 显示成图片。做完样稿、原型、图表或截图要给用户看时调用，别只在回复里写路径；中间产物不调。' +
    '一个文件用 path；几个相关的（改动前后、几种方案、一组截图）放进 files 一次展示，各配 title，不要分开调或自己拼图。' +
    'layout：compare 并排（2–4 张图）、tabs 切换、grid 网格，不填按数量选；含 HTML 时只能 tabs。' +
    '用已写到磁盘的绝对路径；HTML 可相对引用同目录的样式和图片，跟随用户的浅色/深色主题，不能联网。',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '一个文件时：文件的绝对路径' },
      files: {
        type: 'array',
        description: `几个文件时用它代替 path，最多 ${PREVIEW_FILES_MAX} 个，按给用户看的顺序`,
        items: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '文件的绝对路径' },
            title: { type: 'string', description: '这一个的说明，如「改动前」「方案 A」' }
          },
          required: ['path']
        },
        maxItems: PREVIEW_FILES_MAX
      },
      title: { type: 'string', description: '给用户看的标题，可选' },
      layout: { type: 'string', enum: [...PREVIEW_LAYOUTS] }
    }
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
} as const

const previewDirectoryText = (directory: string) => `本会话的产物目录：${directory}。要给用户看的样稿、截图写到这里，再用 path 或 files 展示。`

export type McpTools = {
  planOnly?: boolean
  initialized?: () => Promise<void>
  // The client has its tools: an agent that loads the server alongside its session (OpenCode) can
  // offer them only from then on.
  listed?: () => Promise<void>
  // Checks the file may be shown (it exists, and is a page, an SVG or a picture); throws with the reason if not.
  // Checks a file can be shown; a picture may come back stored, for clients that cannot read the path.
  preview: (path: string) => Promise<ChatImage | null | void>
  previewDirectory?: string
  // The browser tools, there when the server was started for a conversation.
  browser?: BrowserTools
  // The user's bookmarks, there with the browser.
  bookmarks?: ReturnType<typeof bookmarkToolsOverCore>
  // Drawing with the WorkBuddy account the conversation runs as; there only for a WorkBuddy conversation. It spends that account's credits, so a read-only conversation has none.
  images?: ReturnType<typeof imageToolsOverCore>
  // Filming with that account; likewise only for a WorkBuddy conversation that may act.
  videos?: ReturnType<typeof videoToolsOverCore>
  // Terminals of the conversation's own in the app's panel, there likewise.
  terminal?: TerminalTools
  // The user's conversations, tasks and group chats, read-only; there unless turned off.
  history?: HistoryTools
  teams?: ReturnType<typeof teamToolsOverCore>
  agents?: ReturnType<typeof agentToolsOverCore>
  // What the conversation handed out, there where it may delegate on a core that lists it.
  work?: ReturnType<typeof workToolsOverCore>
  // The board tasks it hands out, there likewise on a core with task-calls.
  tasks?: ReturnType<typeof taskCallToolsOverCore>
  // A delegated member's question to its caller, there for a member on a core that takes them.
  askCaller?: ReturnType<typeof askCallerToolOverCore>
  squad?: SquadTools
  management?: Awaited<ReturnType<typeof managementToolsOverCore>>
  // The agent's own in-place step checklist, for agents whose headless wire omits a native one.
  stepProgress?: ReturnType<typeof stepProgressTools>
  // The conversation's to-dos, there when the server was started for one.
  todo?: ReturnType<typeof todoToolsOverCore>
  // The conversation's task brief checklist and progress, there for a task or squad member.
  taskBrief?: ReturnType<typeof taskBriefToolsOverCore>
  // The memory of the saved agent the conversation runs as, there when it runs with one.
  memory?: ReturnType<typeof memoryToolsOverCore>
  // The task's pull requests, there when core has them and the server serves a conversation.
  pullRequests?: ReturnType<typeof pullRequestToolsOverCore>
  // The issue summary, there when the conversation came from an issue that can be written back to.
  source?: ReturnType<typeof sourceToolsOverCore>
  // Before each call: why no tool may be called at all, or null (see processGate).
  gate?: () => Promise<string | null>
}

export type McpResponse = {
  jsonrpc: '2.0'
  id: string | number | null
  result?: unknown
  error?: { code: number; message: string }
}

export async function serveMcpLines(
  lines: AsyncIterable<string>,
  handle: (line: string) => Promise<McpResponse | null>,
  write: (response: McpResponse) => void
): Promise<void> {
  const inFlight = new Set<Promise<void>>()
  for await (const line of lines) {
    if (!line.trim()) continue
    const task = Promise.resolve().then(() => handle(line)).then((response) => {
      if (response) write(response)
    }, (error: unknown) => {
      console.error(`antumi mcp: request failed: ${describe(error)}`)
      try {
        const request = Message.safeParse(JSON.parse(line))
        if (request.success && request.data.id !== undefined) {
          write({ jsonrpc: '2.0', id: request.data.id, error: { code: -32603, message: 'internal error' } })
        }
      } catch {
        // Malformed requests have no id to answer.
      }
    })
    inFlight.add(task)
    void task.then(() => inFlight.delete(task), () => inFlight.delete(task))
  }
  await Promise.all(inFlight)
}

type McpResult = { content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>; isError: boolean }
type WithCore = <T>(action: (rpc: RpcConnection) => Promise<T>) => Promise<T>

function textResult(text: string, isError = false): McpResult {
  return { content: [{ type: 'text', text }], isError }
}

function outcomeResult(outcome: ToolOutcome): McpResult {
  return {
    content: [...(outcome.image ? [{ type: 'image' as const, data: outcome.image.data, mimeType: outcome.image.mimeType }] : []), { type: 'text', text: outcome.text }],
    isError: outcome.isError ?? false
  }
}

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error))

// What the model may call: the tool as listed, and what a call with its arguments does. Bad
// arguments are the model's to fix, so they come back as a tool error it can read.
type ToolEntry = { spec: object & { name: string }; run(args: Record<string, unknown>): Promise<McpResult> }

function toolTable({ preview, previewDirectory, browser, bookmarks, images, videos, terminal, history, squad, agents, work, tasks, askCaller, teams, management, stepProgress, todo, taskBrief, memory, pullRequests, source, planOnly }: McpTools): ToolEntry[] {
  const entries: ToolEntry[] = [
    {
      // The directory goes in the description: not every host shows a server's instructions.
      spec: previewDirectory ? { ...PREVIEW_TOOL, description: `${PREVIEW_TOOL.description}样稿写到本会话的产物目录 ${previewDirectory}；会话外的文件要用户在预览卡片上授权。` } : PREVIEW_TOOL,
      run: async (raw) => {
        const args = PreviewInput.safeParse(raw)
        if (!args.success) return textResult(`path 需要是文件的绝对路径；files 是 1–${PREVIEW_FILES_MAX} 个 { path, title }。`, true)
        const { path, files, layout } = args.data
        if (previewDirectory && !path && !files) return textResult(previewDirectoryText(previewDirectory))
        if (Boolean(path) === Boolean(files)) return textResult('path 和 files 二选一：一个文件用 path，几个用 files。', true)
        // A stored picture rides along as a marker, which the agent's driver turns into the call's image.
        const withImages = (text: string, images: readonly (ChatImage | null | void)[]) =>
          [text, ...images.flatMap((image) => (image ? [imageMarker(image)] : []))].join('\n')
        if (path) {
          try {
            const image = await preview(path)
            return textResult(withImages(isPreviewImage(path)
              ? '已在对话里展示给用户。用户会在这一条下面看到这张图片。'
              : '已在对话里展示给用户，不用再截图。用户会在这一条下面看到页面。', [image]))
          } catch (error) {
            return textResult(`没能展示：${describe(error)}`, true)
          }
        }
        const paths = (files ?? []).map((file) => file.path)
        const shown = await Promise.all(paths.map((each) => preview(each).then((image) => ({ image }), (error: unknown) => ({ refused: `${each}：${describe(error)}` }))))
        const refused = shown.flatMap((each) => ('refused' in each ? [each.refused] : []))
        if (refused.length > 0) return textResult(`没能展示，一个都没放出来：${refused.join('；')}`, true)
        const used = previewLayout(paths, layout ?? null)
        const changed = layout && layout !== used ? `（${LAYOUT_NAMES[layout]}放不下这一组，改成了${LAYOUT_NAMES[used]}）` : ''
        return textResult(withImages(`已在对话里展示给用户：${paths.length} 个文件，${LAYOUT_NAMES[used]}排列${changed}。用户会在这一条下面看到它们。`, shown.map((each) => ('image' in each ? each.image : null))))
      }
    }
  ]
  if (browser) {
    for (const { kind, ...spec } of BROWSER_TOOL_SPECS) {
      if (planOnly && !spec.annotations.readOnlyHint) continue
      entries.push({
        spec,
        run: async (raw) => {
          const args = BROWSER_ARGUMENTS[kind].safeParse(raw)
          if (!args.success) return textResult(`参数不对：${args.error.issues.map((issue) => `${issue.path.join('.') || '参数'} ${issue.message}`).join('；')}`, true)
          return outcomeResult(await browser.call(kind, args.data))
        }
      })
    }
  }
  if (bookmarks) entries.push(...bookmarks)
  if (images && !planOnly) entries.push(...images)
  if (videos && !planOnly) entries.push(...videos)
  if (terminal) {
    for (const { kind, ...spec } of TERMINAL_TOOL_SPECS) {
      if (planOnly && !spec.annotations.readOnlyHint) continue
      entries.push({
        spec,
        run: async (raw) => {
          const args = TERMINAL_ARGUMENTS[kind].safeParse(raw)
          if (!args.success) return textResult(`参数不对：${args.error.issues.map((issue) => `${issue.path.join('.') || '参数'} ${issue.message}`).join('；')}`, true)
          return outcomeResult(await terminal.call(kind, args.data))
        }
      })
    }
  }
  if (history) {
    for (const { kind, ...spec } of HISTORY_TOOL_SPECS) {
      entries.push({
        spec,
        run: async (raw) => {
          const args = HISTORY_ARGUMENTS[kind].safeParse(raw)
          if (!args.success) return textResult(`参数不对：${args.error.issues.map((issue) => `${issue.path.join('.') || '参数'} ${issue.message}`).join('；')}`, true)
          return outcomeResult(await history.call(kind, args.data))
        }
      })
    }
  }
  if (squad) entries.push(...squad)
  if (agents) entries.push(...agents)
  if (work) entries.push(...work)
  // Handing a task out is refused for a caller that only reads, with the reason, as delegating to write is.
  if (tasks) entries.push(...tasks)
  // Asking changes nothing: a read-only member asks too.
  if (askCaller) entries.push(...askCaller)
  if (teams) entries.push(...teams)
  if (management) entries.push(...management.filter((entry) => !planOnly || entry.spec.annotations.readOnlyHint))
  if (stepProgress) entries.push(...stepProgress)
  // Antumi's list, not the checkout: a planning agent writes to it too.
  if (todo) entries.push(...todo)
  // The task brief's checklist and progress: a planning agent refines it too.
  if (taskBrief) entries.push(...taskBrief)
  // Likewise what its agent keeps for next time: a read-only member writes to it too.
  if (memory) entries.push(...memory)
  if (source) entries.push(...source)
  if (pullRequests) entries.push(...pullRequests.filter((entry) => !planOnly || entry.spec.annotations.readOnlyHint))
  return entries
}

// Hand-written schemas are compacted as the Zod-made ones are (see mcpInputSchema).
const advertised = (spec: ToolEntry['spec']) => ('inputSchema' in spec ? { ...spec, inputSchema: compactSchema(spec.inputSchema) } : spec)

export function createMcpHandler(tools: McpTools) {
  const table = toolTable(tools)
  const specs = table.map((entry) => advertised(entry.spec))
  return async (line: string): Promise<McpResponse | null> => {
    let raw: unknown
    try {
      raw = JSON.parse(line)
    } catch {
      return { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }
    }
    const message = Message.safeParse(raw)
    if (!message.success) {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'invalid request' } }
    }
    const { id, method, params } = message.data
    // Notifications (no id), such as notifications/initialized, need no answer.
    if (id === undefined) {
      return null
    }
    const reply = (result: unknown): McpResponse => ({ jsonrpc: '2.0', id, result })
    switch (method) {
      case 'initialize': {
        const requested = InitializeParams.safeParse(params)
        await tools.initialized?.()
        return reply({
          protocolVersion: requested.success ? requested.data.protocolVersion : FALLBACK_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: 'antumi', version: '0.0.0' }
        })
      }
      case 'ping':
        return reply({})
      case 'tools/list': {
        const listed = reply({ tools: specs })
        void tools.listed?.()
        return listed
      }
      case 'tools/call': {
        const call = CallParams.safeParse(params)
        const entry = call.success ? table.find((candidate) => candidate.spec.name === call.data.name) : undefined
        if (!call.success || !entry) {
          return { jsonrpc: '2.0', id, error: { code: -32602, message: `unknown tool` } }
        }
        const refused = await tools.gate?.()
        if (refused) return reply(textResult(refused, true))
        return reply(await entry.run(call.data.arguments ?? {}))
      }
      default:
        return { jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } }
    }
  }
}

// A file the agent wants shown: it exists, is a file, and is the kind the desktop renders.
export async function checkPreviewFile(path: string): Promise<void> {
  if (!isAbsolute(path)) throw new Error('要用绝对路径')
  const extension = extname(path).slice(1).toLowerCase()
  if (!PREVIEW_EXTENSIONS.has(extension)) throw new Error('只能展示 .html、.htm、.svg，或 .png、.jpg、.jpeg、.gif、.webp 图片')
  const info = await stat(path).catch(() => null)
  if (!info?.isFile()) throw new Error(`文件不存在：${path}`)
}

// The same check, and a picture put in the attachment store too: a phone, which cannot read the
// computer's files, shows it from there, and so does the desktop once the file is gone. One the store
// will not take (too many pixels) still shows from its path.
export function storingPreview(attachments: Pick<AttachmentStore, 'put'>): (path: string) => Promise<ChatImage | null> {
  return async (path) => {
    await checkPreviewFile(path)
    if (!isPreviewImage(path)) return null
    try {
      const info = await attachments.put(await readFile(path))
      return { id: info.id, width: info.width, height: info.height }
    } catch {
      return null
    }
  }
}

function scopedPreview(withCore: WithCore, attachments: Pick<AttachmentStore, 'put'>, conversationId: string) {
  return (path: string) => withCore(async (rpc) => {
    if (!isPreviewImage(path)) {
      await rpc.call('previews.check', { conversationId, path })
      return null
    }
    const file = await rpc.call('previews.read', { conversationId, path })
    if (!file) throw new Error('找不到可预览的文件')
    try {
      const info = await attachments.put(Buffer.from(file.data, 'base64'))
      return { id: info.id, width: info.width, height: info.height }
    } catch {
      return null
    }
  })
}

// A group chat member only talks: like a read-only workspace it gets no tool that acts, and no to-dos,
// since its findings go to the group's summary, not onto a list of the user's.
export function conversationToolLimits(conversation: Pick<Conversation, 'workspaceReadOnly' | 'readOnlyByInstruction' | 'taskId' | 'discussionId' | 'parentConversationId'>): { readOnly: boolean; todos: boolean } {
  const member = Boolean(conversation.discussionId)
  return { readOnly: workspaceReadOnlyFor(conversation) || member, todos: !member && !conversation.parentConversationId }
}

// A server started for a conversation has the browser tools, acting for that conversation alone;
// one without has the preview tool alone. `history` adds the tools that read the user's history.
// Each call connects anew, so a core restart between calls is harmless.
// Whether a conversation is given the drawing tool: only one of the WorkBuddy agent, on a core that has it, so no other agent spends a
// WorkBuddy account's credits.
export function drawsWithWorkbuddy(scope: { agent: string; features: readonly string[] } | null): boolean {
  return scope !== null && makes(scope.agent, 'image') && scope.features.includes('workbuddy-images')
}
// Whether an agent's descriptor says its conversations make this with their account.
function makes(name: string, kind: 'image' | 'video'): boolean {
  const agent = AgentKind.safeParse(name)
  return agent.success && (agentDescriptor(agent.data).accountMedia ?? []).includes(kind)
}

// Likewise for filming, on a core that has it.
export function filmsWithWorkbuddy(scope: { agent: string; features: readonly string[] } | null): boolean {
  return scope !== null && makes(scope.agent, 'video') && scope.features.includes('workbuddy-video')
}

export function needsStepChecklist(scope: { agent: string; discussion?: boolean } | null): boolean {
  if (!scope || scope.discussion) return false
  const agent = AgentKind.safeParse(scope.agent)
  return agent.success && Boolean(agentDescriptor(agent.data).mcpStepChecklist)
}

// off: the groups of tools the user turned off, neither listed nor built.
export async function serveMcp(home: string | undefined, conversationId?: string, planOnly = false, initialized?: () => Promise<void>, history = false, todos = true, listed?: () => Promise<void>, off: readonly AntumiToolGroup[] = []): Promise<void> {
  const withCore = async <T>(work: (rpc: RpcConnection) => Promise<T>): Promise<T> => {
    const endpoint = await readCoreEndpoint(home)
    if (!endpoint) {
      throw new Error('Antumi core 没有运行')
    }
    const rpc = await connectRpc(coreUrl(endpoint))
    try {
      return await work(rpc)
    } finally {
      rpc.close()
    }
  }
  const scope = conversationId ? await withCore(async (rpc) => {
    const conversation = await rpc.call('conversations.get', { id: conversationId })
    const run = rpc.features.includes('squads') ? await rpc.call('squads.roster', { id: conversationId }) : null
    const target = conversation.taskId ? { kind: 'task' as const, id: conversation.taskId } : { kind: 'conversation' as const, id: conversation.id }
    const view = rpc.features.includes('source-writeback') && !conversation.parentConversationId
      ? await rpc.call('sources.writeback', { target }).catch(() => null)
      : null
    // The summary is drafted to be posted, so a tracker that takes no comments gets no tool for it.
    // A task from a chat platform has no issue, but its summary goes back to the thread it came from.
    const chat = view?.supported !== true && view?.reportable === true
    const writeback = (view?.supported === true && (view.comments || rpc.features.includes('source-auto-fix'))) || chat || (!!conversation.autoInvestigationId && rpc.features.includes('source-auto-fix'))
    return { ...conversationToolLimits(conversation), discussion: Boolean(conversation.discussionId), agent: conversation.agent, run, features: rpc.features, writeback, audience: chat ? 'chat' as const : 'issue' as const, hubTasks: !!conversation.autoInvestigationId && !conversation.taskId && rpc.features.includes('source-hub-tasks'), delegate: rpc.features.includes('agent-profiles') && canDelegate(conversation, Boolean(run)), taskBrief: rpc.features.includes('task-briefs') && Boolean(conversation.taskId || conversation.squadRunId), asks: rpc.features.includes('agent-call-questions') && (Boolean(conversation.agentCallId) || (Boolean(conversation.taskId) && rpc.features.includes('task-calls') && await rpc.call('taskCalls.ofConversation', { id: conversationId }).then((call) => call !== null, () => false))), memory: conversation.discussionId ? null : await conversationMemory(rpc, conversationId) }
  }) : null
  const attachments = new AttachmentStore(antumiPaths(home).attachments)
  const previewDirectory = conversationId && scope?.features.includes('scoped-agent-previews')
    ? await withCore((rpc) => rpc.call('previews.directory', { conversationId }))
    : null
  // Managing Antumi goes by kind (saved agents, teams, routines…); with every kind off, core is not even asked.
  const managementOff = managementToolsOff(off)
  const manages = MANAGEMENT_TOOL_GROUPS.some((group) => !off.includes(group))
  const handle = createMcpHandler({
    planOnly: planOnly || scope?.readOnly,
    ...(conversationId ? { gate: processGate(() => withCore((rpc) => askOwnsProcess(rpc, conversationId, process.pid))) } : {}),
    ...(conversationId && manages ? { management: (await managementToolsOverCore(withCore, conversationId, planOnly)).filter((entry) => !managementOff.has(entry.spec.name)) } : {}),
    ...(conversationId && scope?.run ? { squad: squadToolsOverCore(withCore, conversationId, scope.run) } : {}),
    ...(conversationId && scope?.delegate && scope.features.includes('squad-calls') ? { teams: teamToolsOverCore(withCore, conversationId, scope.features) } : {}),
    ...(conversationId && scope?.delegate ? { agents: agentToolsOverCore(withCore, conversationId, scope.features) } : {}),
    ...(conversationId && scope?.delegate && scope.features.includes('agent-work-tools') ? { work: workToolsOverCore(withCore, conversationId) } : {}),
    ...(conversationId && scope?.delegate && scope.features.includes('task-calls') ? { tasks: taskCallToolsOverCore(withCore, conversationId, scope.features) } : {}),
    ...(conversationId && scope?.asks ? { askCaller: askCallerToolOverCore(withCore, conversationId) } : {}),
    initialized,
    ...(listed ? { listed } : {}),
    ...(conversationId && previewDirectory
      ? { preview: scopedPreview(withCore, attachments, conversationId), previewDirectory: previewDirectory.path }
      : { preview: storingPreview(attachments) }),
    ...(conversationId ? {
      // Bookmarks are addresses for the browser, so they go with it.
      ...(off.includes('browser') ? {} : { browser: browserToolsOverCore(withCore, conversationId, attachments), bookmarks: bookmarkToolsOverCore(withCore) }),
      ...(drawsWithWorkbuddy(scope) ? { images: imageToolsOverCore(withCore, conversationId, attachments) } : {}),
      ...(filmsWithWorkbuddy(scope) ? { videos: videoToolsOverCore(withCore, conversationId) } : {}),
      ...(off.includes('terminal') ? {} : { terminal: terminalToolsOverCore(withCore, conversationId) }),
      ...(needsStepChecklist(scope) ? { stepProgress: stepProgressTools() } : {}),
      ...(todos && scope?.todos !== false ? { todo: todoToolsOverCore(withCore, conversationId) } : {}),
      ...(scope?.taskBrief ? { taskBrief: taskBriefToolsOverCore(withCore, conversationId) } : {}),
      ...(scope?.memory ? { memory: memoryToolsOverCore(withCore, conversationId) } : {}),
      ...(scope?.features.includes('pull-requests') && !off.includes('pullRequests') ? { pullRequests: pullRequestToolsOverCore(withCore, conversationId) } : {}),
      ...(scope?.writeback ? { source: sourceToolsOverCore(withCore, conversationId, { tasks: scope.hubTasks, audience: scope.audience }) } : {})
    } : {}),
    ...(history ? { history: historyToolsOverCore(withCore, conversationId ?? null) } : {})
  })
  const lines = readline.createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY })
  await serveMcpLines(lines, handle, (response) => { process.stdout.write(`${JSON.stringify(response)}\n`) })
}
