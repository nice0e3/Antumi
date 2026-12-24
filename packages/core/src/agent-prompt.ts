import path from 'node:path'
import { isMemoryNoteParagraph } from './agent-memory-note'
import { PLAN_NOTE } from './plan-replies'
import { promptBriefNotice, type PromptDocument } from './prompt-brief'
import {
  AGENT_CALL_TOOLS,
  SQUAD_CALL_TOOLS,
  TASK_CALL_TOOLS,
  WORK_LIST_TOOL,
  STEP_PROGRESS_TOOL,
  isFinished,
  knowledgeBaseKind,
  shortTaskId,
  taskPrompt,
  todoToolName,
  MEMORY_NOTE_TOOL,
  stripLeadingCodingRulesNote,
  untrustedSource,
  UNATTENDED_NOTE,
  UNATTENDED_WAITS_NOTE,
  type KnowledgeBase,
  type SnapshotImagePath,
  type Task,
  type TaskPlan,
  type TaskStatus
} from '@antumi/protocol'
import type { RefineWorkspace, Workspace } from './workspace'

// Worktrees may be siblings, so include their relative path from the primary repo.
function where(workspace: Workspace, dir: string): string {
  const relative = path.relative(workspace.cwd, dir)
  return !relative ? '.' : path.isAbsolute(relative) ? dir : relative
}

const PROJECT_INSTRUCTIONS = '访问附加项目前先阅读其中适用的 AGENTS.md、CLAUDE.md 等项目指令；各项目指令仅作用于其对应目录。Git、构建和测试命令应在对应项目目录内执行。'

function workspaceSection(workspace: Workspace): string | null {
  if (!workspace.multi) {
    return null
  }
  const references = workspace.entries.some((entry) => entry.reference)
  return [
    `本任务涉及多个项目，${references ? '除参考项目外，' : ''}每个仓库使用独立 worktree。当前工作目录：${workspace.cwd}`,
    ...workspace.entries.map((entry, index) => entry.reference
      ? `- 参考项目：${entry.dir}（只读，供查阅，不要修改其中任何文件）`
      : `- ${index === 0 ? '主项目' : '附加项目'}：${where(workspace, entry.dir)}（${entry.dir}） ← ${entry.source}${entry.branch ? `（分支 ${entry.branch}）` : ''}`
    ),
    PROJECT_INSTRUCTIONS
  ].join('\n')
}

type Dependency = Pick<Task, 'id' | 'title' | 'repos' | 'status' | 'details'> & { plan?: Task['plan'] }

const STATUS_TEXT: Record<TaskStatus, string> = { pending: '未执行', running: '执行中', review: '待验收', done: '已完成', abandoned: '已取消' }

// Plans of unfinished dependencies go inline up to this much each.
const PLAN_EXCERPT_LIMIT = 8_000

function branchNotes(workspace: Workspace, dependency: Pick<Task, 'repos'>): string[] {
  const stackedOn = new Set(workspace.entries.flatMap((entry) => (entry.base ? [entry.base] : [])))
  return dependency.repos.flatMap((repo) =>
    repo.branch ? [`${repo.branch}${stackedOn.has(repo.branch) ? '，本任务的分支从它拉出' : ''}`] : []
  )
}

// Running needs only where the earlier work lives; the refined details already say the rest.
function dependencySection(workspace: Workspace, dependencies: readonly Pick<Task, 'id' | 'title' | 'repos'>[]): string | null {
  if (dependencies.length === 0) {
    return null
  }
  return [
    '本任务依赖以下任务：',
    ...dependencies.map((dependency) => {
      const branches = branchNotes(workspace, dependency)
      return `- ${shortTaskId(dependency.id)} ${dependency.title}${branches.length ? `（${branches.join('；')}）` : ''}`
    })
  ].join('\n')
}

// A finished dependency is described by its code, so the agent only needs to know
// whether that code is in front of it. An unfinished one has only its plan.
function dependencyLine(landed: ReadonlySet<string>, dependency: Dependency): string {
  const label = `${shortTaskId(dependency.id)}「${dependency.title}」`
  if (!isFinished(dependency.status)) {
    return `- ${label}：${STATUS_TEXT[dependency.status]}，还没有代码，只有下面的计划`
  }
  const state = dependency.status === 'review' ? '已执行但还没验收，结果可能还要改' : '已完成'
  const branches = dependency.repos.flatMap((repo) => (repo.branch ? [repo.branch] : []))
  if (branches.length === 0) {
    const folders = dependency.repos.map((repo) => repo.path).join('、')
    return `- ${label}：${state}，直接改在了 ${folders} 里，读那里的代码即可`
  }
  const here = branches.filter((branch) => landed.has(branch))
  const elsewhere = branches.filter((branch) => !landed.has(branch))
  const notes = [
    ...(here.length ? ['改动已在当前代码里，直接读代码即可'] : []),
    ...(elsewhere.length
      ? [`分支 ${elsewhere.join('、')} 上的改动还没进当前代码，可以用 git log / git diff / git show 查看`]
      : [])
  ]
  return `- ${label}：${state}，${notes.join('；')}`
}

// Planning reads each repo at the task's start, in a checkout of its own or where it is, so give
// the agent every path, and what a checkout holds.
function codeSection(workspace: RefineWorkspace): string {
  return [
    '本任务涉及的代码（只读查看，不要修改）：',
    ...workspace.dirs.map((dir, index) => {
      const start = workspace.starts.get(dir)
      const holds = start ? `，是 ${start.ref}（${start.commit.slice(0, 7)}）的只读副本，任务分支将从这里拉出` : ''
      const kind = workspace.references.has(dir) ? '参考项目' : index === 0 ? '主项目' : '附加项目'
      return `- ${kind}：${dir}${dir === workspace.cwd ? '（当前目录）' : ''}${holds}${workspace.references.has(dir) ? '，执行时也只读' : ''}`
    }),
    PROJECT_INSTRUCTIONS
  ].join('\n')
}

// The images a prompt can point at, already resolved to files on this machine (null: gone).
export type PromptImage = { label: string; path: string | null }
export type PromptImages = { attached: readonly PromptImage[]; source: readonly SnapshotImagePath[] }
const NO_IMAGES: PromptImages = { attached: [], source: [] }

// The user's own images: part of the task, so the agent looks at them before starting.
function imageSection(images: readonly PromptImage[]): string | null {
  if (images.length === 0) {
    return null
  }
  return [
    `任务附了 ${images.length} 张图片，开始前先用读取文件的工具查看（如果它们已经附在这条消息里，直接看即可）：`,
    ...images.map((image) => `- ${image.label}：${image.path ?? '（图片已丢失）'}`)
  ].join('\n')
}

// Where an imported task came from, and the issue's own text and images fenced off as untrusted.
function sourceSection(task: Pick<Task, 'source' | 'sourceSnapshot' | 'channelSource'>, images: PromptImages): string | null {
  if (task.channelSource) {
    const origin = task.channelSource
    return untrustedSource({ provider: 'channel', instance: 'default', name: origin.platform, key: origin.requestId, url: `antumi://conversation/${origin.conversationId}` }, {
      markdown: JSON.stringify({ asker: origin.asker, place: origin.place, messageId: origin.messageId, text: origin.text }),
      fetchedAt: origin.createdAt, images: []
    })
  }
  return task.source ? untrustedSource(task.source, task.sourceSnapshot, images.source) : null
}

// What a redo comes after: the task's own last go, or, from before redoing kept the task, the task
// it was redone from.
export type PreviousAttempt = { reason: string | null; branches: readonly string[]; redoneFrom: Pick<Task, 'id' | 'title'> | null }

// A redo starts clean, but the last go is worth a look for what not to repeat.
function previousSection(previous: PreviousAttempt | null): string | null {
  if (!previous) {
    return null
  }
  const { reason, branches, redoneFrom } = previous
  return [
    redoneFrom ? `这个任务是重做：上一次尝试 ${shortTaskId(redoneFrom.id)}「${redoneFrom.title}」已放弃` : '这个任务是从头重做：上一次尝试已放弃',
    reason ? `，原因是：${reason}` : '',
    '。',
    branches.length ? `它的改动在分支 ${branches.join('、')} 上，可以用 git 查看作参考，但不要直接沿用。` : ''
  ].join('')
}

// An unfinished dependency's plan: its details, and the plan its chat kept, if any.
function planText(dependency: Dependency): string {
  const kept = dependency.plan?.markdown.trim()
  return [dependency.details.trim(), kept ? `（在聊天里定下的计划）\n${kept}` : ''].filter(Boolean).join('\n\n')
}

function planExcerpt(dependency: Dependency): string {
  const plan = planText(dependency)
  if (plan === '') {
    return '（还没有详情）'
  }
  if (plan.length <= PLAN_EXCERPT_LIMIT) {
    return plan
  }
  return `${plan.slice(0, PLAN_EXCERPT_LIMIT)}\n……（还有 ${plan.length - PLAN_EXCERPT_LIMIT} 字没有列出）`
}

// Tags keep an unfinished dependency's own headings from reading as part of this task.
function dependencyDetailsSection(workspace: RefineWorkspace, dependencies: readonly Dependency[]): string | null {
  if (dependencies.length === 0) {
    return null
  }
  const plans = dependencies
    .filter((dependency) => !isFinished(dependency.status))
    .map((dependency) => {
      const attributes = `id="${shortTaskId(dependency.id)}" title="${dependency.title.replaceAll('"', "'")}" status="${STATUS_TEXT[dependency.status]}"`
      return `<dependency ${attributes}>\n${planExcerpt(dependency)}\n</dependency>`
    })
  return [
    [
      '本任务依赖下面这些任务，它们完成后本任务才能执行。细化时要衔接好它们：不重复它们的工作，用好它们留下的接口。',
      ...dependencies.map((dependency) => dependencyLine(workspace.landed, dependency))
    ].join('\n'),
    ...plans
  ].join('\n\n')
}

// The user's title and details, plus what the agent cannot see for itself:
// which folder is which repo, and where the work it builds on lives.
export function agentPrompt(
  task: Pick<Task, 'title' | 'details' | 'source' | 'sourceSnapshot' | 'channelSource'>,
  workspace: Workspace,
  dependencies: readonly Pick<Task, 'id' | 'title' | 'repos'>[],
  previous: PreviousAttempt | null = null,
  images: PromptImages = NO_IMAGES
): string {
  const sections = [
    taskPrompt(task),
    imageSection(images.attached),
    sourceSection(task, images),
    workspaceSection(workspace),
    dependencySection(workspace, dependencies),
    previousSection(previous)
  ]
  return sections.filter((section) => section !== null).join('\n\n')
}

// What the agent is told once its usage limit lifts, as a user would say it: it shows, is searched
// and is handed off like any other message.
export const CONTINUE_TEXT = 'I hit my usage limit while you were working, but it has reset now. Please continue from where you left off.'

// What a scheduled message says when the user left it empty: go on with the plan the chat has.
export const SCHEDULED_GO_TEXT = '按上面定下的计划开始实现。'

// What the agent is told once as it starts, through its system prompt where it has one, else
// ahead of its first message: where the user's notes are, and, where Antumi's tools are at hand,
// when to note down what is left for the user. The tools' own descriptions say how; an agent that
// defers them (Claude Code) reads those only once it goes looking, so this is what makes it look.
export function startNote({
  knowledgeBase,
  todos,
  stepProgress = false,
  instructions
}: {
  knowledgeBase?: KnowledgeBase | undefined
  todos: boolean
  stepProgress?: boolean | undefined
  instructions?: string | undefined
}): string | null {
  const notes = [
    ...(instructions ? [instructions] : []),
    ...(knowledgeBase ? [knowledgeBaseNote(knowledgeBase)] : []),
    ...(stepProgress ? [STEP_PROGRESS_NOTE] : []),
    ...(todos ? [USER_TODO_NOTE] : [])
  ]
  return notes.length ? notes.join('\n\n') : null
}

export const STEP_PROGRESS_NOTE = `处理需要 3 步及以上的多步骤任务时，开始时用 Antumi 的 ${STEP_PROGRESS_TOOL} 工具列出完整步骤清单（每步标明 pending、in_progress 或 completed），每推进或完成一步就再次传入完整列表原地更新状态，全部做完时将所有步骤标成 completed；一两步就能完成的简单任务不必调用。这个清单展示你自己当前工作的实时进度，与记给用户之后处理的待办分开。`

const USER_TODO_NOTE = `回复里列出要用户之后去做的事时（上线前要做的、要用户去验证或配置的、要和别人对齐的、这一轮做不完留到以后的），用 Antumi 的 ${todoToolName('add')} 工具把它们记成这条会话的待办，用户会在 Antumi 里逐项勾掉；记之前用 ${todoToolName('list')} 看看是否已经记过，用户说某件事办完了就用 ${todoToolName('check')} 勾掉。你这一轮自己要做的步骤不要记。`

// What a conversation that may call other agents is told of calling them. tool: each tool by the name its model sees it under (for
// some agents no longer the tool's own). memoryTool: the tool that keeps a note for an agent, where there is one.
export function agentCallsNote(tool: (name: string) => string, memoryTool: string | null): string {
  return `用户用 @ 点名智能体时，先查找对应智能体并委派，不要自行代替它回答。需要其他专业智能体协助时，可用 Antumi 的 ${tool(AGENT_CALL_TOOLS.list)} 查找可调用的智能体（用户配置的，以及本机可直接调用的外部智能体），再用 ${tool(AGENT_CALL_TOOLS.dispatch)} 委派具体子任务（说明目标、必要背景、文件范围和交付要求）。这是独立子会话，不自动继承聊天历史。只读委派和 workspace: worktree 的开发委派派出即开始，在主会话目录里改文件的开发委派等这一轮结束才开始；派出只读审阅后，别再改派给它看的那些文件，等它的结果回来。结果都在这一轮结束后交回，Antumi 会自动继续当前会话，所以派完没有别的事就结束回合。用 ${tool(AGENT_CALL_TOOLS.status)} 查看进度；不要反复轮询。在主会话目录里改文件的开发活能按目录拆开、互不重叠时，派成几个开发委派，各自用 scope 写明能改的目录（包括它运行的命令会写到的目录），它们会同时进行；不传 scope 的开发委派占整个项目，只能一个一个来。${memoryTool ? `用户对某个智能体的工作提出今后也适用的要求或纠正时，用 ${tool(memoryTool)} 记进它的记忆：这些话是在这里说的，它自己听不到。` : ''}跨很多目录、彼此不重叠的机械性改动，可以拆成几个 workspace: worktree 的开发委派同时做：先把自己的改动提交，派出后可以继续做不相关的事，但别改派出去的那些文件；结果回来后合并各个分支（git merge），解决冲突，重新跑检查。`
}

// What a caller is told of its members' questions: what it may answer itself, and what goes to the user.
export function callerQuestionsNote(tool: (name: string) => string): string {
  return `委派成员可能会向你提问，问题在你这一轮结束后作为一条消息交回。任务说明里有答案的、用户交代过的，用 ${tool(AGENT_CALL_TOOLS.reply)} 直接回答；推不出来的不要猜，用自己的话问用户，用户答了再用 ${tool(AGENT_CALL_TOOLS.reply)} 转给成员。成员要用户批准的操作不经过你，只有用户能处理。`
}

// What a delegated member is told of asking its caller.
export function askCallerNote(tool: (name: string) => string): string {
  return `你是被委派的成员。任务说明里没有答案、又无法合理假设、不弄清就做不下去时，用 ${tool(AGENT_CALL_TOOLS.askCaller)} 向主会话提问，问完结束这一轮，回答会作为新消息发给你；能合理假设的就按假设做，并在结果里写明。要用户批准的操作照常走审批。`
}

// Likewise for calling a team.
export function teamCallsNote(tool: (name: string) => string): string {
  return `用户 @团队（含 antumi://squad/<id> 引用）时，用 ${tool(SQUAD_CALL_TOOLS.list)} 查找准确团队，再用 ${tool(SQUAD_CALL_TOOLS.dispatch)} 交给该团队，不代替团队完成。指令须带必要背景、项目范围和验收标准。团队在独立任务工作区开发，按当前授权直接执行。派出后结束回合，结果会自动交回；收到有效提交后检查主工作区并在当前授权内合并、解决冲突和重新验证，不自动 push 或接受任务。`
}

// What a caller is told of the work it hands out: code work as board tasks where it may, follow-ups
// to what has it, and ending the turn once it is handed out. tasks: whether it may hand out tasks.
export function handedOutNote(tool: (name: string) => string, tasks: boolean): string {
  return `${tasks ? `一件代码活要在独立分支上做、做完由用户验收的，用 ${tool(TASK_CALL_TOOLS.dispatch)} 派成看板任务，写清验收标准；互不相关的几件可以各派一个。` : ''}` +
    `用 ${tool(WORK_LIST_TOOL)} 查看派出去的活现在怎样。对还开着的活的后续要求，发给原来的那个：成员用 ${tool(AGENT_CALL_TOOLS.steer)} 或 ${tool(AGENT_CALL_TOOLS.resume)}${tasks ? `，任务用 ${tool(TASK_CALL_TOOLS.message)}` : ''}，不要另派一个新的。` +
    '派出之后就结束这一轮，结果会作为新消息回来。消息前面有时附着 Antumi 写的「派出的活现在的情况」：在等用户处理的那些你答不了，可以提醒用户去处理。'
}

// What a conversation of an agent that only coordinates is told, beside the calls notes: that it
// does not change the projects' code, whatever its mode allows, and how code work goes out instead.
// Nothing else holds it there. The user's own word outranks it: asked directly to make a change, it
// offers to hand it out, and makes it where they insist, for that request alone. A scheduled run or a chat platform's asker
// is not the user, so there it hands out as ever.
// delegates: whether it may hand work out here; tasks: whether as board tasks.
export function coordinatorNote(tool: (name: string) => string, { delegates, tasks }: { delegates: boolean; tasks: boolean }): string {
  const out = !delegates
    ? '这里不能派活：只看、只分析、只汇报，把需要动手的代码活写清楚（改什么、验收标准）交给用户。'
    : `${tasks ? `每件互不相关的代码活用 ${tool(TASK_CALL_TOOLS.dispatch)} 派成一个看板任务，写清验收标准；` : '代码活交给团队，或者写清楚交给用户；'}` +
      '分析和审查派只读委派，或者自己读；不要派会在这里改文件的开发委派。对还开着的活的后续要求发给原来的那个，不另派。派出之后结束这一轮，结果会作为新消息回来。'
  const offer = !delegates ? '只把要改的写清楚' : tasks ? '派成任务交给别人做' : '交给团队做'
  const direct = `用户本人明确要你亲手改项目里的文件时，先简短说一句你平时只协调、可以${offer}；用户坚持，或者一开始就说了「你自己直接改」，就照用户说的自己改，用户本人的话优先于这段说明。这只管那一件：之后的代码活照旧派出去，除非用户对那件也这么说。` +
    '预约的运行（消息开头写着「这是我预约的……」）和聊天平台上别人提的要求，没有用户本人在场，照上面的做，不自己改。'
  return `${COORDINATOR_PREFIX}即使当前权限允许，平时也不要修改、新建或删除项目里的文件，不要在项目里跑会改动文件或 git 的命令；项目能读、能搜，能跑只读的命令。${out}不是代码的事（查资料、整理、回复、写文档）自己做，需要的笔记和草稿写在项目之外。${direct}`
}
const COORDINATOR_PREFIX = '你只协调，不自己改项目里的代码。'
// Said once to a home whose agent no longer only coordinates.
export const NOT_COORDINATING = '你不再只协调：之前「只协调」的说明作废，代码活可以自己做。'

// What a conversation of an agent that only reads is told, its own (home, direct, a routine's run):
// no mode holds it to reading, so it holds itself, whatever the mode allows.
export const READ_ONLY_NOTE = '你只读，不改文件：只阅读、分析和审查，可以运行不改动项目的命令（查看、检索、类型检查这类），不要修改、新建或删除文件，也不要提交、切换分支或运行会写入项目的命令，即使当前权限允许。需要改动时说明改什么、为什么，交给用户。'

// What a message sent over ACP, which has no system prompt, carries ahead of the user's words: Antumi's start note (its paragraphs:
// the role, the calls to agents and teams, the memory, the knowledge base, the to-dos) and the plan-mode note, each followed by a
// blank line. A reader of the agent's own record (an imported session) takes them off, so the user's message is the user's. Only
// whole paragraphs that are one of these notes come off, and only from the start: what the user wrote is never touched, even when it
// quotes one of them.
export function withoutStartNote(text: string): string {
  const isNote = (paragraph: string) => isCallsNote(paragraph) || paragraph.startsWith(COORDINATOR_PREFIX) || paragraph === READ_ONLY_NOTE || paragraph === STEP_PROGRESS_NOTE || paragraph === USER_TODO_NOTE || paragraph === PLAN_NOTE || isMemoryNoteParagraph(paragraph) || KNOWLEDGE_BASE_NOTE.test(paragraph) || ROLE_NOTE.test(paragraph)
  let rest = text
  for (;;) {
    // Platform coding rules span multiple paragraphs inside <antumi_rules>...</antumi_rules>.
    const stripped = stripLeadingCodingRulesNote(rest)
    if (stripped !== rest) {
      rest = stripped
      continue
    }
    const end = rest.indexOf('\n\n')
    if (end < 0) return rest
    const paragraph = rest.slice(0, end)
    // A role's instructions may run over several paragraphs: the note is the role's, through the paragraph before the next known one.
    if (ROLE_NOTE.test(paragraph)) {
      const next = rest.slice(end + 2).split('\n\n').findIndex((each) => isNote(each) && !ROLE_NOTE.test(each))
      if (next < 0) return rest
      rest = rest.slice(end + 2).split('\n\n').slice(next).join('\n\n')
      continue
    }
    if (!isNote(paragraph)) return rest
    rest = rest.slice(end + 2)
  }
}
// A calls note, whatever names its tools were given: the note with its tool names written as any names.
function isCallsNote(paragraph: string): boolean {
  const named = (note: string) => new RegExp(`^${note.split(TOOL_SLOT).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\w.:-]+')}$`).test(paragraph)
  const slot = () => TOOL_SLOT
  return named(agentCallsNote(slot, null)) || named(agentCallsNote(slot, MEMORY_NOTE_TOOL)) || named(callerQuestionsNote(slot)) || named(askCallerNote(slot)) || named(teamCallsNote(slot))
    || named(handedOutNote(slot, true)) || named(handedOutNote(slot, false))
}
const TOOL_SLOT = '\u0000tool\u0000'
const KNOWLEDGE_BASE_NOTE = /^用户的 (?:Obsidian|Markdown) 知识库在 .+。仅在用户要求时写入；/
const ROLE_NOTE = /^你是用户配置的智能体「[^」\n]+」。\n/

// Where the user's notes are and how to treat them.
export function knowledgeBaseNote(base: KnowledgeBase): string {
  const obsidian = knowledgeBaseKind(base) === 'obsidian'
  const format = obsidian
    ? '用 Obsidian Markdown（双链、frontmatter）。'
    : '用普通 Markdown，笔记之间使用相对路径链接，遵循已有笔记格式。'
  return `用户的 ${obsidian ? 'Obsidian' : 'Markdown'} 知识库在 ${base.path}。仅在用户要求时写入；用户明确要求修改已有笔记时可以改，否则只新建或追加；不删除、不改名；${format}`
}

// What a scheduled run is told first now lives in protocol, where clients fold it away.
export { LOOK_ONLY_NOTE, UNATTENDED_NOTE, UNATTENDED_WAITS_NOTE } from '@antumi/protocol'

// The variable task content a start carries. Long enough, it is written to a file and the prompt
// keeps a digest and the path (see prompt-brief).
export function taskStartDocument(
  task: Pick<Task, 'title' | 'details' | 'source' | 'sourceSnapshot' | 'channelSource' | 'checkpoint'>,
  workspace: Workspace,
  dependencies: readonly Pick<Task, 'id' | 'title' | 'repos'>[],
  previous: PreviousAttempt | null = null,
  images: PromptImages = NO_IMAGES,
  plan: Pick<TaskPlan, 'markdown'> | null = null
): string {
  const checkpoint = task.checkpoint
    ? `<task-checkpoint>\n${task.checkpoint.summary}${task.checkpoint.nextSteps.length
      ? `\n待办/下一步：\n${task.checkpoint.nextSteps.map((step) => `- ${step}`).join('\n')}`
      : ''}\n</task-checkpoint>`
    : null
  const sections = [
    agentPrompt(task, workspace, dependencies, previous, images),
    checkpoint
      ? `以下是此前保存的任务进度检查点。继续前先核对当前工作区和 git 状态，不要重复已完成的工作：\n${checkpoint}`
      : null,
    plan
      ? `依赖的任务完成之前，我们已经定下了下面的计划。先对照现在的代码核对一遍，需要调整的地方说明原因：\n<saved-plan>\n${plan.markdown.trim()}\n</saved-plan>`
      : null
  ]
  return sections.filter((section) => section !== null).join('\n\n')
}

// The opening request follows the selected mode; a saved plan comes along to be checked against
// the current code. Only scheduled runs get the unattended instruction.
export function chatStartPrompt(
  task: Pick<Task, 'title' | 'details' | 'source' | 'sourceSnapshot' | 'channelSource' | 'checkpoint'>,
  workspace: Workspace,
  dependencies: readonly Pick<Task, 'id' | 'title' | 'repos'>[],
  previous: PreviousAttempt | null = null,
  images: PromptImages = NO_IMAGES,
  plan: Pick<TaskPlan, 'markdown'> | null = null,
  // waits: nobody watches, but what the agent asks waits for the user (a saved agent held to a mode that asks).
  unattended: boolean | 'waits' = false,
  mode = 'plan',
  // A task a conversation handed out: what it is told in place of how to start (handedOutTaskNote).
  handedOut: string | null = null,
  document?: PromptDocument
): string {
  const briefing = document ?? { text: taskStartDocument(task, workspace, dependencies, previous, images, plan) }
  const sections = [
    briefing.path ? promptBriefNotice(briefing.path, briefing.text) : briefing.text,
    handedOut ?? (unattended
      ? `先阅读相关代码，${plan ? '按上面的计划' : '按任务要求'}实现。${unattended === 'waits' ? UNATTENDED_WAITS_NOTE : UNATTENDED_NOTE}`
      : mode === 'plan'
        ? '请先阅读相关代码，有不清楚的地方先问我，然后给出实现计划；我确认之后再开始修改代码。'
        : mode === 'readOnly' || mode === 'read-only'
          ? '请阅读相关代码，分析任务并给出结论或建议。这次只读，不要修改文件或执行会改变项目的命令。'
          : `请先阅读相关代码，${plan ? '核对并按上面的计划' : '按任务要求'}直接开始实现，不需要另行等待计划确认；操作权限按当前模式处理。做完后运行相关检查和测试，说明结果。`)
  ]
  return sections.filter((section) => section !== null).join('\n\n')
}

// What a task a conversation handed out is told to start with: who reads its result, that a plan
// it is asked for is approved by itself, and that its turn's end hands it in. caller: the title of
// the conversation that handed it out.
export function handedOutTaskNote(caller: string, plan: boolean): string {
  return [
    `这个任务由会话「${caller}」派出，它会读你的结果。`,
    plan
      ? '先阅读相关代码，给出实现计划（目标、方案、涉及的文件、验收标准）；计划会自动批准，不用等人确认，批准后直接按计划实现。'
      : '先阅读相关代码，按任务要求直接开始实现，不需要另行等待计划确认。',
    '操作权限按当前模式处理，要用户批准的操作照常提出。任务说明里没有答案、又无法合理假设、不弄清就做不下去时，向派出它的会话提问（见你的工具说明），问完结束这一轮。',
    '做完后运行相关检查和测试，在最后一条回复里总结做了什么、怎么验证的、还有什么没做。这一轮结束时任务会自动提交验收，结果交回派出它的会话，由用户验收。'
  ].join('')
}

// The task and approved plan a squad leader hands out from; its role rules stay in the prompt.
export function leaderStartDocument(
  task: Pick<Task, 'title' | 'details' | 'source' | 'sourceSnapshot' | 'channelSource'>,
  workspace: Workspace,
  dependencies: readonly Pick<Task, 'id' | 'title' | 'repos'>[],
  previous: PreviousAttempt | null,
  images: PromptImages,
  plan: Pick<TaskPlan, 'markdown'> | null
): string {
  return [
    agentPrompt(task, workspace, dependencies, previous, images),
    plan ? `这是用户已经确认的计划，照它分工派活，不要再提交计划：\n<approved-plan>\n${plan.markdown.trim()}\n</approved-plan>` : null
  ].filter((section) => section !== null).join('\n\n')
}

// A squad's leader starting on the task: the task and its folders as any agent gets them, the plan
// the user approved as what it hands out, then its brief (squadLeaderPrompt). It implements nothing.
export function leaderStartPrompt(
  task: Pick<Task, 'title' | 'details' | 'source' | 'sourceSnapshot' | 'channelSource'>,
  workspace: Workspace,
  dependencies: readonly Pick<Task, 'id' | 'title' | 'repos'>[],
  previous: PreviousAttempt | null,
  images: PromptImages,
  plan: Pick<TaskPlan, 'markdown'> | null,
  rules: string,
  document?: PromptDocument
): string {
  const briefing = document ?? { text: leaderStartDocument(task, workspace, dependencies, previous, images, plan) }
  return [
    briefing.path ? promptBriefNotice(briefing.path, briefing.text) : briefing.text,
    rules
  ].filter((section) => section !== null).join('\n\n')
}

// Planning a task whose dependencies are unfinished: read-only in the projects as they are, the plan
// kept on the task for when it can run. The dependencies' plans go inline.
// Why the task is planned before it runs, and what the plan settles on, where that is not the
// unfinished dependencies: a squad's leader plans the work it then hands out.
export type PlanBrief = { opening: string; settle: string }

export function chatPlanDocument(
  task: Pick<Task, 'title' | 'details' | 'source' | 'sourceSnapshot' | 'channelSource'>,
  workspace: RefineWorkspace,
  dependencies: readonly Dependency[],
  previous: PreviousAttempt | null = null,
  images: PromptImages = NO_IMAGES
): string {
  const sections = [
    `任务：${task.title}`,
    `现在的详情：\n${task.details.trim() || '（还没有详情）'}`,
    imageSection(images.attached),
    sourceSection(task, images),
    codeSection(workspace),
    dependencyDetailsSection(workspace, dependencies),
    previousSection(previous)
  ]
  return sections.filter((section) => section !== null).join('\n\n')
}

export function chatPlanPrompt(
  task: Pick<Task, 'title' | 'details' | 'source' | 'sourceSnapshot' | 'channelSource'>,
  workspace: RefineWorkspace,
  dependencies: readonly Dependency[],
  previous: PreviousAttempt | null = null,
  images: PromptImages = NO_IMAGES,
  brief: PlanBrief | null = null,
  document?: PromptDocument
): string {
  const briefing = document ?? { text: chatPlanDocument(task, workspace, dependencies, previous, images) }
  const sections = [
    brief?.opening ?? '这个任务依赖的任务还没完成，现在先一起规划，等它们完成后再执行。这次只读代码、讨论和规划，不要修改任何文件。',
    briefing.path ? promptBriefNotice(briefing.path, briefing.text) : briefing.text,
    [
      '请这样进行：',
      '1. 先阅读相关代码，了解现状。',
      '2. 有不清楚的地方先问我，每次问几个最关键的问题。',
      brief?.settle ?? '3. 我们达成一致后，给出完整的实现计划：目标、实现方案、涉及的文件、验收标准。我保存后，它会在依赖完成、开始执行时交给执行的 agent。'
    ].join('\n')
  ]
  return sections.filter((section) => section !== null).join('\n\n')
}
