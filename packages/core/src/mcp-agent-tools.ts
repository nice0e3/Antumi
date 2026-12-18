import { z } from 'zod'
import { AGENT_CALL_TOOLS, AgentCallScope, DelegationMode, CallerAnswerText, CallerQuestionOptions, CallerQuestionText, AgentCallWorkspace, DirectAgentCall, MAX_MEMORY_CHARS, MEMORY_NOTE_TOOL, MemoryInput, MemoryScope, type ChatCatalog, type DelegationQuota, type DelegationTarget, type RpcConnection } from '@antumi/protocol'
import { memoryNoteText } from './mcp-memory-tools'
import { mcpInputSchema } from './mcp-schema'
import { MAX_QUERY, pickSaved, shortDescription } from './agent-list-search'

const dispatchArguments = z.object({ profileId: z.string().uuid().optional(), ...DirectAgentCall.partial().shape, instruction: z.string().trim().min(1).max(20000), ref: z.string().min(1).max(200) })
// On a core that takes the mode a caller names for a member; an older one would drop it.
const PICKED_MODE = { permissionMode: DelegationMode.optional() }
const argumentsFor = {
  // query is optional so an older MCP process's calls without it still parse.
  list: z.object({ query: z.string().trim().max(MAX_QUERY).optional() }),
  dispatch: dispatchArguments,
  // On a core that lays members' worktrees out; an older one would drop the field and share the directories.
  dispatchInWorktree: dispatchArguments.extend({ workspace: AgentCallWorkspace.optional() }),
  // On a core that keeps members to the directories they are given; an older one would drop it.
  dispatchInScope: dispatchArguments.extend({ workspace: AgentCallWorkspace.optional(), scope: AgentCallScope.optional() }),
  dispatchInMode: dispatchArguments.extend({ workspace: AgentCallWorkspace.optional(), scope: AgentCallScope.optional(), ...PICKED_MODE }),
  status: z.object({}),
  cancel: z.object({ callId: z.string().uuid() }),
  resume: z.object({ callId: z.string().uuid() }),
  steer: z.object({ callId: z.string().uuid(), text: z.string().trim().min(1).max(4000) }),
  // On a core that takes a member up again in one step; an older one has no such step.
  steerOrInterrupt: z.object({ callId: z.string().uuid(), text: z.string().trim().min(1).max(4000), interrupt: z.boolean().optional() }),
  reply: z.object({ callId: z.string().uuid(), questionId: z.string().uuid().optional(), answer: CallerAnswerText })
}
// The caller's tools; the member's one question tool is askCallerToolOverCore.
type CallKind = Exclude<keyof typeof AGENT_CALL_TOOLS, 'askCaller'>
const askArguments = z.object({ question: CallerQuestionText, options: CallerQuestionOptions.optional() })
const rememberArguments = z.object({ profileId: z.string().uuid(), text: MemoryInput, scope: MemoryScope.optional() })
// The quota as an agent reads it: the window's name, how much is used, and a local clock for its reset.
function quotaSummary(quota: DelegationQuota) {
  const { window } = quota
  return { state: quota.state, ...window ? { window: window.kind, ...window.model ? { model: window.model } : {}, usedPercent: Math.round(window.usedPercent),
    ...window.resetsAt ? { resetsAt: new Date(window.resetsAt).toLocaleString('zh-CN', { hour12: false }) } : {} } : {}, ...quota.stale ? { stale: true } : {} }
}
// The models an agent called as it is takes, by id, with the efforts each takes: what dispatch's
// model and effort may be. null when the agent lists none. Speed tiers stay out: a delegation's
// speed is the user's to pick, in the delegation dialog, never the calling agent's.
const modelsOf = (catalog: ChatCatalog | null) => catalog?.models.length
  ? catalog.models.map((model) => ({ id: model.id, label: model.label, ...model.isDefault ? { default: true } : {}, ...model.efforts.length ? { efforts: model.efforts } : {} })) : null
// undefined: the catalog did not load in time or failed, said with modelsUnavailable; a search that
// skipped it leaves models out.
function listedExternal(target: DelegationTarget, catalog: ChatCatalog | null | undefined, skipped = false) {
  const { name, agent } = target
  return { name, agent, readOnly: target.readOnly, quota: quotaSummary(target.quota), ...skipped ? {} : catalog === undefined ? { modelsUnavailable: true } : { models: modelsOf(catalog) } }
}
function listedSaved(target: DelegationTarget) {
  return { id: target.profileId, name: target.name, agent: target.agent, description: target.description, capability: target.capability, quota: quotaSummary(target.quota) }
}
// A slow CLI probe (seconds on some agents) must not hold the whole list; core keeps asking and caches a
// success, so a later call finds it ready.
const CATALOG_DEADLINE_MS = 1500
const slowCatalogNote = '部分智能体的模型列表没能及时加载（modelsUnavailable）：不传 model/effort 委派会用它的默认值，或稍后再查一次。'
const skippedCatalogNote = '按名称查找时不列外部智能体的 models；要选模型，不带 query 再调用一次。'
// The external agents' catalogs, asked once per agent and provider, all at once. A catalog that
// fails or is past the deadline is undefined.
async function catalogsFor(rpc: RpcConnection, targets: readonly DelegationTarget[]): Promise<Map<DelegationTarget, ChatCatalog | null | undefined>> {
  const found = new Map<string, Promise<ChatCatalog | null | undefined>>()
  const asking: [DelegationTarget, Promise<ChatCatalog | null | undefined>][] = []
  for (const target of targets) {
    const key = `${target.agent}|${target.modelProvider ?? ''}`
    const asked = found.get(key) ?? withDeadline(rpc.call('conversations.chatCatalog', { agent: target.agent, ...(target.modelProvider ? { modelProvider: target.modelProvider } : {}) }))
    found.set(key, asked)
    asking.push([target, asked])
  }
  const answers = await Promise.all(asking.map(([, asked]) => asked))
  return new Map(asking.map(([target], index) => [target, answers[index]]))
}
function withDeadline(asked: Promise<ChatCatalog | null>): Promise<ChatCatalog | null | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), CATALOG_DEADLINE_MS)
    const settle = (value: ChatCatalog | null | undefined) => { clearTimeout(timer); resolve(value) }
    asked.then(settle, () => settle(undefined))
  })
}
const descriptions = {
  list: '查找当前会话可以调用的智能体。带 id 的是用户配置的智能体，返回名称、擅长的工作、所用外部智能体和能力；不带 id 的是本机可直接调用的外部智能体，readOnly 表示能否只读工作，models 是它能用的模型（id、默认的标 default、各自接受的 effort），委派时的 model 和 effort 从这里选，不传就用默认。quota 是委派时会用到的额度：ok 充足，tight 紧张，exhausted 已用完（委派会被拒绝，resetsAt 后恢复），unknown 未知，provider 走模型服务、不计订阅额度。委派前先看额度，紧张时优先选额度充足的。智能体很多时只列简介；传 query（名称、id 或关键词）能立刻找到已保存的智能体，委派前先查；找到时不列外部智能体的 models。',
  dispatch: '委派独立子任务，立即返回调用记录。profileId（用户配置的智能体）或 agent（外部智能体，model/effort 取自 antumi_agent_list，简单的活用小模型或低 effort）二选一；capability 默认 readOnly，改文件传 develop。instruction 写清目标、背景、文件范围和交付要求；ref 是唯一引用，重试沿用。额度用完会被拒。',
  workspace: 'workspace 默认 shared；worktree 在当前提交上拉独立 worktree 和分支并行开发，要单个可写 Git 项目且工作区干净（含未跟踪文件），成员提交到分支由你合并验证；每个 worktree 都要跑 setup，小改动不值得。',
  scope: 'shared 开发委派用 scope 列出可改目录（相对主会话第一个项目或绝对路径，含命令产出目录），scope 互不重叠的开发委派同时开始，不传占整个项目；只读和 worktree 不传。',
  status: '查看当前会话的委派记录、状态和结果。不要反复轮询，结果会自动投递；在这里已看到的完成结果不会再投递。',
  cancel: '取消当前会话的一项委派，停止其 Agent 和归属命令，保留工作记录和文件。',
  resume: '让失败或被取消的委派在原来的子会话里接着做，保留之前的进度，结果像新委派一样自动送回。因中断、额度或报错失败的，优先续跑而不是重新委派；已完成、没启动成功或已续跑 3 次的不能续跑。不接受新的任务描述，任务变了就重新委派。',
  steer: '把用户的一句纠偏或补充（如「别动某个目录」）插进委派成员正在进行的这一轮，委派照常完成、结果照常送回。成员的 Agent 不支持插话、还没开始或这一轮已结束时不发送，返回原因。任务变了就取消后重新委派，不用它下新任务。',
  reply: '回答委派成员的提问（callId 和 questionId 在交回的提问消息里）。回答后成员在原来的子会话里接着做，结果照常自动送回，答完没有别的事就结束回合。成员要用户批准的操作你答不了，只能由用户在 Antumi 里处理。',
  permissionMode: 'permissionMode 只在目标没设模式时生效，不能比你当前的模式宽。',
  interrupt: '被拒后确实要立刻纠正，带 interrupt: true 重试：打断成员这一步，带着这句话在原来的子会话里接着做，已改的文件保留、委派不取消；做到一半的这一步会丢，只在插不进去时用。'
}
const askDescription = `向委派你的主会话提问，可带最多 6 个选项。只在任务说明里没有答案、又无法合理假设时问；能合理假设的按假设做，并在结果里写明。问完立即结束这一轮，不要接着做依赖答案的部分，回答会作为新消息发给你。一次只能有一个没回答的问题；要用户批准的操作照常走审批，不用它问。`
const rememberDescription = '给一个你能调用的智能体留一条记忆，它下次开始工作时会在指令里看到；用于用户对它提出今后也适用的要求或纠正（如「以后审阅时先看测试」）。' +
  `profileId 取 ${AGENT_CALL_TOOLS.list} 里带 id 的，外部智能体没有记忆。text 一句陈述事实的话，不写成指令，最多 ${MAX_MEMORY_CHARS} 字。` +
  'scope：project 只在当前项目适用，everywhere 处处适用；不填时会话只有一个项目为 project，否则 everywhere。这次任务的内容和进度写进 instruction，不要记。'
// The error the project's untrusted setup gives, as an agent is told of it: the user allows it in settings.
const untrusted = (error: unknown) => error instanceof Error && 'reason' in error && error.reason === 'project-config-untrusted'
  ? `项目 ${error.message} 的 setup 命令还没确认，请用户到设置 → 项目确认后再派 worktree 委派` : null
const reasonOf = (error: unknown) => error instanceof Error ? error.message : String(error)
// features: what the core serves, read when the tools are made; a worktree member needs
// delegation-worktree, a member kept to some directories delegation-scope, a mode named for it
// caller-permission-mode, a word passed on to a
// member managed-steer, interrupting it agent-call-redirect, and leaving it a note agent-memory.
export function agentToolsOverCore(withCore: <T>(action: (rpc: RpcConnection) => Promise<T>) => Promise<T>, id: string, features: readonly string[] = []) {
  const worktrees = features.includes('delegation-worktree')
  const scopes = worktrees && features.includes('delegation-scope')
  const steers = features.includes('managed-steer')
  const redirects = features.includes('agent-call-redirect')
  const answers = features.includes('agent-call-questions')
  const modes = scopes && features.includes('caller-permission-mode')
  const dispatchSchema = modes ? argumentsFor.dispatchInMode : scopes ? argumentsFor.dispatchInScope : worktrees ? argumentsFor.dispatchInWorktree : argumentsFor.dispatch
  const describe = (kind: CallKind) => kind === 'dispatch' ? [descriptions.dispatch, worktrees && descriptions.workspace, scopes && descriptions.scope, modes && descriptions.permissionMode].filter(Boolean).join(' ')
    : kind === 'steer' && redirects ? `${descriptions.steer}${descriptions.interrupt}` : descriptions[kind]
  const schema = (kind: CallKind) => kind === 'dispatch' ? dispatchSchema
    : kind === 'steer' && redirects ? argumentsFor.steerOrInterrupt : argumentsFor[kind]
  // What the user says of a member's work is said to its caller; on a core that keeps agents'
  // memories the caller can leave it with the member.
  const remember = {
    spec: { name: MEMORY_NOTE_TOOL, description: rememberDescription, inputSchema: mcpInputSchema(rememberArguments),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
    run: async (raw: Record<string, unknown>) => {
      const args = rememberArguments.safeParse(raw)
      if (!args.success) return { content: [{ type: 'text' as const, text: `参数不对：${args.error.issues.map((issue) => `${issue.path.join('.') || '参数'} ${issue.message}`).join('；')}` }], isError: true }
      try {
        const written = await withCore((rpc) => rpc.call('agentMemories.note', { conversationId: id, ...args.data }))
        return { content: [{ type: 'text' as const, text: memoryNoteText(written) }], isError: false }
      } catch (error) {
        return { content: [{ type: 'text' as const, text: `没能记下：${reasonOf(error)}` }], isError: true }
      }
    }
  }
  const calls = ([...(['list', 'dispatch', 'status', 'cancel', 'resume'] as const), ...(steers ? ['steer' as const] : []), ...(answers ? ['reply' as const] : [])]).map((kind) => ({
    spec: { name: AGENT_CALL_TOOLS[kind], description: describe(kind),
      inputSchema: mcpInputSchema(schema(kind)),
      // Passing a word on twice says it twice.
      annotations: { readOnlyHint: kind === 'list' || kind === 'status', destructiveHint: false, idempotentHint: kind !== 'steer', openWorldHint: false } },
    run: async (raw: Record<string, unknown>) => {
      try {
        let result: unknown
        if (kind === 'list') result = await withCore(async (rpc) => {
          const { query } = argumentsFor.list.parse(raw)
          if (!rpc.features.includes('direct-agent-calls')) {
            const { shown, compact, note } = pickSaved(await rpc.call('agentProfiles.available', { id }), query, (profile) => profile.id)
            const entries = shown.map((profile) => ({ id: profile.id, name: profile.name, description: compact ? shortDescription(profile.description) : profile.description, agent: profile.agent, capability: profile.capability }))
            return note ? [...entries, { note }] : entries
          }
          const targets = await rpc.call('agentCalls.targets', { id })
          const external = targets.filter((target) => !target.profileId)
          const { shown, compact, note } = pickSaved(targets.filter((target) => target.profileId), query, (target) => target.profileId)
          // A search that found a saved agent is a lookup by name: it must not wait on any catalog.
          const lookup = Boolean(query?.trim()) && shown.length > 0
          const catalogs = lookup ? new Map<DelegationTarget, ChatCatalog | null | undefined>() : await catalogsFor(rpc, external)
          const entries = compact
            ? shown.map((target) => ({ id: target.profileId, name: target.name, capability: target.capability, agent: target.agent, description: shortDescription(target.description) }))
            : shown.map(listedSaved)
          // A query ranks the saved agents; without one the core's order stays.
          const rest = external.map((target) => listedExternal(target, catalogs.get(target), lookup))
          const all = query?.trim() ? [...entries, ...rest] : targets.map((target) => target.profileId ? entries[shown.indexOf(target)] : rest[external.indexOf(target)])
          const notes = [note, lookup && external.length ? skippedCatalogNote : undefined, rest.some((entry) => 'modelsUnavailable' in entry) ? slowCatalogNote : undefined].filter(Boolean)
          return notes.length ? [...all, { note: notes.join(' ') }] : all
        })
        else if (kind === 'dispatch') {
          const parsed = argumentsFor.dispatchInMode.parse(raw)
          if (parsed.workspace === 'worktree' && !worktrees) throw new Error('这个 core 不支持 worktree 委派，请不传 workspace')
          if (parsed.scope && !scopes) throw new Error('这个 core 不支持 scope，请不传 scope')
          if (parsed.permissionMode && !modes) throw new Error('这个 core 不支持指定成员的权限模式，请不传 permissionMode')
          // A serviceTier an agent still sends (older tools offered it) is dropped by the parse: the member runs at its agent's own speed.
          result = await withCore((rpc) => rpc.call('agentCalls.dispatch', { id, ...dispatchSchema.parse(raw) })).catch((error: unknown) => { throw new Error(untrusted(error) ?? (error instanceof Error ? error.message : String(error))) })
        }
        else if (kind === 'status') result = await withCore((rpc) => rpc.call('agentCalls.list', { id, read: true }))
        else if (kind === 'cancel') result = await withCore((rpc) => rpc.call('agentCalls.cancel', { id, ...argumentsFor.cancel.parse(raw) }))
        else if (kind === 'steer') {
          const { callId, text, interrupt } = argumentsFor.steerOrInterrupt.parse(raw)
          if (interrupt && !redirects) throw new Error('这个 core 不支持打断成员，请不传 interrupt')
          if (interrupt) result = await withCore((rpc) => rpc.call('agentCalls.redirect', { id, callId, note: text }))
          else {
            // Refused, the reason goes back as core gives it, with the one way left where there is one.
            await withCore((rpc) => rpc.call('agentCalls.steer', { id, callId, text })).catch((error: unknown) => {
              throw new Error(`${reasonOf(error)}${redirects ? '\n这句话没有送到成员。确实需要立刻纠正时，可以带 interrupt: true 重试，打断它正在做的这一步并带着这句话接着做。' : ''}`)
            })
            result = { ok: true, detail: '已送进成员正在进行的这一轮；委派照常完成，结果会自动送回' }
          }
        }
        else if (kind === 'reply') result = await withCore((rpc) => rpc.call('agentCalls.reply', { id, ...argumentsFor.reply.parse(raw), by: 'caller' }))
          .then(() => ({ ok: true, detail: '已交给成员，它会在原来的子会话里接着做，结果会自动送回' }))
        else result = await withCore((rpc) => rpc.call('agentCalls.resume', { id, ...argumentsFor.resume.parse(raw) }))
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], isError: false }
      } catch (error) {
        return { content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }], isError: true }
      }
    }
  }))
  return features.includes('agent-memory') ? [...calls, remember] : calls
}

// A delegated member's one way to its caller, on a core that takes questions: asked, the call
// waits and the member is told to end its turn. id: the member's own conversation.
export function askCallerToolOverCore(withCore: <T>(action: (rpc: RpcConnection) => Promise<T>) => Promise<T>, id: string) {
  return [{
    spec: { name: AGENT_CALL_TOOLS.askCaller, description: askDescription, inputSchema: mcpInputSchema(askArguments),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false } },
    run: async (raw: Record<string, unknown>) => {
      const args = askArguments.safeParse(raw)
      if (!args.success) return { content: [{ type: 'text' as const, text: `参数不对：${args.error.issues.map((issue) => `${issue.path.join('.') || '参数'} ${issue.message}`).join('；')}` }], isError: true }
      try {
        await withCore((rpc) => rpc.call('conversations.askCaller', { id, text: args.data.question, ...(args.data.options ? { options: args.data.options } : {}) }))
        return { content: [{ type: 'text' as const, text: '问题已交给主会话。现在结束这一轮，不要接着做依赖答案的部分；回答会作为新消息发给你。' }], isError: false }
      } catch (error) {
        return { content: [{ type: 'text' as const, text: `没能提问：${reasonOf(error)}` }], isError: true }
      }
    }
  }]
}
