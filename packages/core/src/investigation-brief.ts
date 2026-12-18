import { squadRoster } from './squad-prompt'
import { DEFAULT_INVESTIGATION_PROMPT, hubLeader, type Squad, SOURCE_REPORT_TOOL, SOURCE_TASK_CREATE_TOOL, SOURCE_TASK_READ_TOOLS, untrustedSource, type AgentProfile, type SnapshotImagePath, type SourceSnapshot, type TaskSource } from '@antumi/protocol'

// What a conversation opened from an inbox issue reads first: the issue, fenced off as the
// tracker's words, and what to do with it. Opened by hand it starts read-only, so it stops at a
// finding and a plan, whatever kind of issue it is; the user decides whether to go on there.
// pending: images still being downloaded, sent as a later message.
// automatic: the user's prompt, sent after this, says what to do, so the brief only hands over the issue.
export function investigationBrief(source: TaskSource, snapshot: SourceSnapshot, images: readonly SnapshotImagePath[], pending = 0, automatic = false): string {
  return [
    '# 待分析的事项',
    untrustedSource(source, snapshot, images),
    ...(pending > 0 ? [`附件里还有 ${pending} 张图片在下载，下载好后会作为下一条消息发给你。先根据文字分析；只有看图才能确定的地方，说明需要看图，不要猜。`] : []),
    ...(automatic ? [] : ['## 请这样分析', [
      '1. 先弄清事项：它是缺陷、需求还是 PR，要解决什么，能否从代码或现有记录里确认，缺什么信息就问我。',
      '2. 查清现状，给出相关代码的文件和行号、影响范围：缺陷要定位根因（怎么复现、为什么会这样）；需求要看现在是怎么实现的、要动哪些地方、是否合理可行；PR 要评审它的改动。',
      '3. 给出结论和方案：改哪里、怎么改、有什么风险，以及怎么验证。不建议做或做不了时说明理由。',
      '4. 到这里停下，不要修改代码，等我确认后再动手。'
    ].join('\n')])
  ].join('\n\n')
}

// An automatic investigation's first message: the user's prompt, then how it works with Antumi,
// which the user does not edit so that it always matches what core does. executors: the saved
// agents the hub may give the task to (sourceExecutors); none for a bare hub.
export function automaticInstructions(prompt: string, tasks: boolean, executors: readonly Pick<AgentProfile, 'id' | 'name' | 'description' | 'agent'>[] = [], squad?: Squad): string {
  const rules = tasks
    ? `需要走任务流程时，先用 ${SOURCE_TASK_READ_TOOLS[0]} 查已登记的项目、可用的执行 Agent 和服务商，用 ${SOURCE_TASK_READ_TOOLS[1]} 查模型和推理强度，再用 ${SOURCE_TASK_CREATE_TOOL} 提交执行方案。分析结束后，Antumi 会为任务创建 worktree，并在独立工作区继续使用这条会话。方案被退回时按错误修正后再试。`
    : `这个来源由用户在会话里确认后才开始执行。确认需要修复的 Bug 可以先用 ${SOURCE_TASK_READ_TOOLS[0]} 选项目和执行 Agent，再用 ${SOURCE_TASK_CREATE_TOOL} 保存执行方案。只有工具返回方案待确认时，才提示用户可在结论下点「开始执行」。`
  return [
    ...(squad ? [`你是团队「${squad.name}」的队长，先只读分析事项，按以下分工安排执行。\n${squadRoster(squad)}`] : []),
    prompt.trim() || DEFAULT_INVESTIGATION_PROMPT['zh-CN'],
    '## 和 Antumi 的配合',
    'PR 类事项按用户授权在本会话审查、修复、验证和合并，无需新建任务。需要隔离时可以使用独立的 Git worktree，并在本会话继续。',
    '用户明确要求在本会话直接处理或不建任务时，按当前权限在本会话继续。不要提交建任务方案或要求用户点「开始执行」。',
    squad ? `需要团队执行时，用 ${SOURCE_TASK_READ_TOOLS[0]} 查项目，用 ${SOURCE_TASK_CREATE_TOOL} 提交方案和成员分工。agent 填 ${hubLeader(squad).agent}，不要另选智能体、模型或服务商，也不要再调用团队。${tasks ? '分析结束后' : '用户确认方案后'}，你将在本会话带领上述团队执行，届时再派活。` : rules,
    '走任务流程时，按最新要求区分要修改的仓库和仅供参考的仓库。用户直接接受已有方案时可以沿用。项目不清楚时先问用户。任务流程的代码修改在执行工作区进行。',
    ...(executors.length ? [[
      `执行方案可以交给下面的智能体：在 ${SOURCE_TASK_CREATE_TOOL} 里 profileId 填它的 id，agent 填它所用的外部智能体，模型和服务商用它自己的，不用填。不填 profileId 就按 agent 执行。`,
      ...executors.map((each) => `- ${each.name}（profileId：${each.id}，agent：${each.agent}）${each.description ? `：${each.description}` : ''}`)
    ].join('\n')] : []),
    `事项的状态和评论由 Antumi 按回写规则处理，不要自己去改。结束前用 ${SOURCE_REPORT_TOOL} 写一条结论；仅需回答或审查时用 answered，缺少信息时用 needs_input。最终回复直接说明结论和用户需要关注的事项，省略工具调用和内部结果字段。`
  ].join('\n\n')
}
