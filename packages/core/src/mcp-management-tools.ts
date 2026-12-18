import { z } from 'zod'
import {
  AgentProfileFields, ChatCommandFields, MANAGEMENT_EDIT_TOOLS, MANAGEMENT_READ_TOOLS, MANAGEMENT_TOOLS, MAX_SQUAD_MEMBERS, MIN_SQUAD_MEMBERS, RequestedTarget, RoutineSchedule, RoutineTarget, SquadFields, SquadMember, rpcMethods,
  type Conversation, type RpcConnection, type RpcMethod, type RpcParams, type Squad
} from '@antumi/protocol'
import { mcpInputSchema } from './mcp-schema'

type WithCore = <T>(action: (rpc: RpcConnection) => Promise<T>) => Promise<T>
type Access = 'none' | 'readOnly' | 'write'

function managementAccess(conversation: Conversation, squad: boolean): Access {
  if (squad || conversation.parentConversationId || conversation.discussionId || conversation.squadRunId
    || conversation.routineId || conversation.helperOf || conversation.archivedAt != null) return 'none'
  return conversation.workspaceReadOnly || conversation.planOnly
    || ['plan', 'readOnly', 'read-only'].includes(conversation.chatOptions?.permissionMode ?? '') ? 'readOnly' : 'write'
}

async function scope(rpc: RpcConnection, id: string) {
  const conversation = await rpc.call('conversations.get', { id })
  if (managementAccess(conversation, false) === 'none') return 'none'
  // A task's leader has no squadRunId; its planning stage may not have a run yet either.
  if (conversation.taskId && rpc.features.includes('squads')) {
    const task = await rpc.call('tasks.get', { id: conversation.taskId })
    if (task.squadId) return 'none'
  }
  const squad = rpc.features.includes('squads') && await rpc.call('squads.roster', { id })
  return managementAccess(conversation, Boolean(squad))
}

function invalid(error: z.ZodError): Error {
  return new Error(`参数不对：${error.issues.map((issue) => `${issue.path.join('.') || '参数'} ${issue.message}`).join('；')}`)
}

function spec(name: string, description: string, input: z.ZodType) {
  const readOnly = MANAGEMENT_READ_TOOLS.includes(name)
  const edit = MANAGEMENT_EDIT_TOOLS.includes(name)
  return {
    name, description, inputSchema: mcpInputSchema(input),
    annotations: { readOnlyHint: readOnly, destructiveHint: edit, idempotentHint: readOnly || edit || name === MANAGEMENT_TOOLS.skillSetActivation, openWorldHint: name === MANAGEMENT_TOOLS.skillSearch || name === MANAGEMENT_TOOLS.skillInstall }
  }
}

// Reuse the RPC contracts, with stricter or flatter MCP input schemas where needed; calls still
// validate against the full `params` contract before reaching core.
function tool<M extends RpcMethod>(name: string, feature: string, description: string, method: M, params: z.ZodType<RpcParams<M>>,
  input?: z.ZodType) {
  return {
    feature,
    spec: spec(name, description, input ?? params),
    run: async (withCore: WithCore, raw: Record<string, unknown>) => {
      if (input) {
        const checked = input.safeParse(raw)
        if (!checked.success) throw invalid(checked.error)
      }
      const args = params.safeParse(raw)
      if (!args.success) throw invalid(args.error)
      return withCore((rpc) => rpc.call(method, args.data))
    }
  }
}

// An edit where the RPC saves the whole item: the fields given go over what core has saved, so one
// left out keeps its value rather than taking the default a new item would get.
function editTool<M extends RpcMethod, T extends { id: string }>(name: string, feature: string, description: string, input: z.ZodObject, what: string,
  saved: (rpc: RpcConnection) => Promise<ReadonlyArray<T>>, method: M, params: z.ZodType<RpcParams<M>>,
  keep: (current: T, given: Record<string, unknown>) => Record<string, unknown> = (_current, given) => given) {
  return {
    feature,
    spec: spec(name, description, input),
    run: async (withCore: WithCore, raw: Record<string, unknown>) => {
      const args = input.safeParse(raw)
      if (!args.success) throw invalid(args.error)
      const given = Object.fromEntries(Object.entries(args.data).filter(([key]) => key in raw))
      return withCore(async (rpc) => {
        const current = (await saved(rpc)).find((each) => each.id === given.id)
        if (!current) throw new Error(`找不到 ID 为 ${String(given.id)} 的${what}，先查询再修改`)
        const merged = params.safeParse({ ...current, ...keep(current, given) })
        if (!merged.success) throw invalid(merged.error)
        return rpc.call(method, merged.data)
      })
    }
  }
}

const EditId = z.object({ id: z.string().uuid() })
// The mode a profile works in when delegated to is the user's to set: an agent setting it could hand
// its own work to a member asking nothing. Who it answers is the user's too: an agent could put
// one on a chat platform, or take one off. Its permissions least of all: an agent could allow
// itself everything. Nor where its home conversation works: an agent could point one at any folder.
// Nor whether it only coordinates: that is how far the user lets it go in the projects.
// Nor its face, which the user rerolls. An edit keeps what the user set.
const ProfileInput = AgentProfileFields.omit({ delegationMode: true, audience: true, permissions: true, projectPaths: true, coordinator: true, avatar: true })
// A member's `profile` is a read-only snapshot filled by core from `profileId`, never supplied over MCP.
// Nor its permission mode, which goes before the team's: an agent could have a member allow everything.
const SquadMemberInput = SquadMember.omit({ profile: true, permissionMode: true }).strict()
// A member list handed in whole keeps the mode the user picked for each member it still holds.
function keepMemberModes(current: Squad, given: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(given.members)) return given
  const modes = new Map(current.members.map((member) => [member.id, member.permissionMode ?? null]))
  const withMode = (member: unknown) => {
    const parsed = SquadMemberInput.safeParse(member)
    return parsed.success ? { ...parsed.data, permissionMode: modes.get(parsed.data.id) ?? null } : member
  }
  return { ...given, members: given.members.map(withMode) }
}
const SquadCreateInput = z.object({ ...SquadFields.shape, members: z.array(SquadMemberInput).min(MIN_SQUAD_MEMBERS).max(MAX_SQUAD_MEMBERS) }).strict()
const SquadUpdateInput = SquadCreateInput.partial().extend(EditId.shape).strict()
// Desktop/core-internal conversation target fields (rich references, limit resume, plan approval) stay off MCP.
const [ScheduleTaskTarget, ScheduleConversationTarget] = RequestedTarget.options
const ScheduleCreateInput = rpcMethods['schedules.create'].params.extend({
  target: z.discriminatedUnion('kind', [
    ScheduleTaskTarget.strict(),
    ScheduleConversationTarget.omit({ resumes: true, references: true, plan: true }).strict()
  ])
}).strict()
// Every branch's fields in one object, all optional: MCP hosts count a union's branches in full.
// Calls still pass the union itself (`params`) before they reach core.
function flattened(options: readonly z.ZodObject[]) {
  const fields = options.flatMap((option) => Object.entries(option.shape).filter(([key]) => key !== 'kind').map(([key, field]) => [key, field.optional()]))
  return z.object({ kind: z.enum(options.map((option) => option.shape.kind.value)), ...Object.fromEntries(fields) }).strict()
}
const RoutineTargetInput = flattened(RoutineTarget.options).extend({ projectPaths: RoutineTarget.options[0].shape.projectPaths, text: RoutineTarget.options[0].shape.text })
const RoutineCreateInput = rpcMethods['routines.create'].params.omit({ patrol: true }).extend({
  schedule: flattened(RoutineSchedule.options),
  target: RoutineTargetInput
}).strict()
const RoutineUpdateInput = RoutineCreateInput.partial().extend(EditId.shape).strict()

const tools = [
  tool(MANAGEMENT_TOOLS.profileList, 'agent-profiles',
    '列出全部已保存的智能体配置，包含 ID、归档状态、角色指令、外部智能体、模型、技能和 MCP 选择。创建团队或检查重名时用；可委派的智能体仍用 antumi_agent_list 查询。只读。',
    'agentProfiles.list', rpcMethods['agentProfiles.list'].params),
  tool(MANAGEMENT_TOOLS.profileCreate, 'agent-profiles',
    '创建「我的智能体」配置，不会启动会话或修改已有配置。name 和 agent 必填，其余沿用现有默认值；capability 默认只读，开发角色需显式设为 develop。创建前先查已有配置；成功返回配置和 ID。',
    'agentProfiles.save', ProfileInput.strict()),
  editTool(MANAGEMENT_TOOLS.profileUpdate, 'agent-profiles',
    '修改已保存的「我的智能体」配置。id 必填，只传要改的字段，未传的字段保持原值；数组字段（skills、mcpServers、callableProfiles）整体替换。先查询配置获取 ID 和当前值；不会启动会话，已在运行的会话不受影响，智能体的常驻会话从下一条消息起按新配置。成功返回修改后的配置。',
    ProfileInput.partial().extend(EditId.shape).strict(), '智能体配置', (rpc) => rpc.call('agentProfiles.list', {}),
    'agentProfiles.save', rpcMethods['agentProfiles.save'].params),
  tool(MANAGEMENT_TOOLS.squadList, 'squads',
    '列出已保存的团队配置，包含 ID、归档状态、队长、成员和职责；不包含团队运行记录。只读。',
    'squads.list', rpcMethods['squads.list'].params),
  tool(MANAGEMENT_TOOLS.squadCreate, 'squads',
    `创建团队配置，不启动任务。提供 ${MIN_SQUAD_MEMBERS}–${MAX_SQUAD_MEMBERS} 名成员（各自唯一 UUID id），leaderId 指向其中一名成员作为队长；可用 profileId 引用已保存智能体（先查配置获取 ID）。成功返回团队和 ID。`,
    'squads.create', rpcMethods['squads.create'].params.strict(), SquadCreateInput),
  editTool(MANAGEMENT_TOOLS.squadUpdate, 'squads',
    '修改团队配置。id 必填，仅传待改字段，其余保持原值；members 整体替换（传完整列表，leaderId 须指向其中一名成员）。先查团队获取 ID 和成员；不影响运行中的团队任务。',
    SquadUpdateInput, '团队', (rpc) => rpc.call('squads.list', {}),
    'squads.update', rpcMethods['squads.update'].params, keepMemberModes),
  tool(MANAGEMENT_TOOLS.scheduleList, 'schedules',
    '列出一次性预约及近期执行记录，包含 ID、目标、状态、计划时间和错误。只读。',
    'schedules.list', rpcMethods['schedules.list'].params),
  tool(MANAGEMENT_TOOLS.scheduleCreate, 'schedules',
    '创建一次性预约：target.kind 为 task 启动已有任务（taskId），为 conversation 向会话（conversationId）发送 text（空文本表示继续计划）。notBefore 为 Unix 毫秒时间戳，null 表示额度允许时尽快执行；周期任务用 antumi_routine_create。',
    'schedules.create', rpcMethods['schedules.create'].params.strict(), ScheduleCreateInput),
  tool(MANAGEMENT_TOOLS.scheduleUpdate, 'schedules',
    '修改还在等待的一次性预约。id 必填；notBefore 改执行时间（Unix 毫秒时间戳，null 表示额度允许时尽快执行）；text 改会话预约要发送的内容，任务预约不能改 text。已开始或已结束的预约不能修改。先查询预约获取 ID；成功返回修改后的预约。',
    'schedules.update', rpcMethods['schedules.update'].params.strict()),
  tool(MANAGEMENT_TOOLS.routineList, 'routines',
    '列出周期例程，包含 ID、周期、任务指令、启用状态、下次执行时间及最近一次结果。只读。',
    'routines.list', rpcMethods['routines.list'].params),
  tool(MANAGEMENT_TOOLS.routineCreate, 'routines',
    '创建周期例程（默认每次新开会话，按 core 本地时区）。schedule 按 kind 传参：hourly(every, 可选 minute 0–59 默认整点)、daily/weekdays(time HH:MM)、weekly(days 0=周日, time)、cron(expression 五段 Cron，如 0 9 1 * *)、manual。target 按 kind 传参：new(agent 或 auto, projectPaths, text, 可选 model/effort)、profile(profileId, into: new|home, projectPaths，home 传 [], text)。enabled 默认 true。',
    'routines.create', rpcMethods['routines.create'].params.omit({ patrol: true }).strict(), RoutineCreateInput),
  tool(MANAGEMENT_TOOLS.routineUpdate, 'routines',
    '修改例程。id 必填，仅传待改字段（title、schedule、target、enabled、conversationMode），其余保持原值；schedule/target 整体替换（格式同 antumi_routine_create，hourly 省略 minute 恢复整点）。先查例程获取 ID；不影响当次运行。',
    'routines.update', rpcMethods['routines.update'].params.omit({ patrol: true }).strict(), RoutineUpdateInput),
  tool(MANAGEMENT_TOOLS.skillList, 'skills-library',
    '列出 Antumi 已安装的技能仓库、仓库 ID、可用技能和启用策略。安装前检查是否已有，启用前从结果选择技能名称。只读。',
    'skills.list', rpcMethods['skills.list'].params),
  tool(MANAGEMENT_TOOLS.skillSearch, 'skills-search',
    '按 query 搜索公开技能市场，返回匹配仓库地址与技能名称；搜索不会安装。安装的是技能所在的整个仓库。只读，会访问公开索引。',
    'skills.search', rpcMethods['skills.search'].params.strict()),
  tool(MANAGEMENT_TOOLS.skillInstall, 'skills-library',
    '从 https Git 仓库地址 url 安装技能到 Antumi 技能库，固定在当前提交，不修改外部智能体自己的配置。安装成功默认不启用，返回仓库 ID 和技能列表；按用户要求再调用 antumi_skill_set_activation 显式启用。重复安装会报错，不自动更新。',
    'skills.install', rpcMethods['skills.install'].params.strict()),
  tool(MANAGEMENT_TOOLS.skillSetActivation, 'skills-activation',
    '显式设置已安装仓库 id 的技能启用策略。activation.mode 为 selected 时 skills 是启用的名称列表，为 all 时启用全部可用技能；agents 为 null 表示全部兼容的外部智能体，数组表示指定范围。本次设置替换该仓库的原策略，先查询当前策略再按用户要求修改；重名冲突会拒绝。下次启动智能体时生效。',
    'skills.setActivation', rpcMethods['skills.setActivation'].params.strict()),
  tool(MANAGEMENT_TOOLS.commandList, 'chat-commands',
    '列出用户保存的聊天斜杠命令，包含 ID、名称、说明、提示词和项目范围。创建前查询，避免同一范围重名。只读。',
    'chatCommands.list', rpcMethods['chatCommands.list'].params),
  tool(MANAGEMENT_TOOLS.commandCreate, 'chat-commands',
    '创建聊天斜杠命令，不修改已有命令。name 不带 /，description 是简短说明，prompt 是提示词（可用 $ARGUMENTS 代入命令后的输入），projectPath 为 null 时全局可用，为项目绝对路径时仅该项目可用。成功返回命令和 ID。',
    'chatCommands.save', ChatCommandFields.strict()),
  editTool(MANAGEMENT_TOOLS.commandUpdate, 'chat-commands',
    '修改已保存的聊天斜杠命令。id 必填，只传要改的字段（name、description、prompt、projectPath），未传的保持原值；改名或改范围时不能与同一范围已有命令重名。先查询命令获取 ID；成功返回修改后的命令。',
    ChatCommandFields.partial().extend(EditId.shape).strict(), '聊天命令', (rpc) => rpc.call('chatCommands.list', {}),
    'chatCommands.save', rpcMethods['chatCommands.save'].params)
]

export async function managementToolsOverCore(withCore: WithCore, id: string, planOnly = false) {
  const initial = await withCore(async (rpc) => ({ access: await scope(rpc, id), features: rpc.features }))
  if (initial.access === 'none') return []
  return tools.filter((entry) => initial.features.includes(entry.feature)
    && (!(planOnly || initial.access === 'readOnly') || entry.spec.annotations.readOnlyHint))
    .map((entry) => ({
      spec: entry.spec,
      run: async (raw: Record<string, unknown>) => {
        try {
          const result = await entry.run(async (action) => withCore(async (rpc) => {
            if (!rpc.features.includes(entry.feature)) throw new Error('当前 Antumi core 不支持这项操作')
            const access = await scope(rpc, id)
            if (access === 'none') throw new Error('当前会话不能使用 Antumi 管理工具')
            if ((planOnly || access === 'readOnly') && !entry.spec.annotations.readOnlyHint) throw new Error('规划或只读模式只能查询 Antumi 配置，不能创建、安装或启用')
            return action(rpc)
          }), raw)
          return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], isError: false }
        } catch (error) {
          return { content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }], isError: true }
        }
      }
    }))
}
