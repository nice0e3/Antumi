import { z } from 'zod'
import type { ChatItem } from '@antumi/protocol'
import type { ChatRecord, ChatStageOptions } from '../../chat-driver'
import { AcpDriver } from '../acp/acp-driver'
import { opencodeDialect } from './opencode-dialect'

export const OPENCODE_MODES = opencodeDialect.modes

const PromptReply = z.looseObject({ result: z.looseObject({ stopReason: z.string().optional() }).optional() })

const GOAL_NOTICE = '/goal 已交给 OpenCode 在后台执行，OpenCode 暂不把进度和状态传回 Antumi；可用 /goal pause 暂停、/goal resume 继续、/goal clear 清除。'

// OpenCode's own /goal (its GoalPlugin) takes an argument; a bare /goal only reports an error.
export function isOpenCodeGoalCommand(text: string): boolean {
  return /^\/goal\s+\S/.test(text.trim())
}

function visible(item: ChatItem): boolean {
  if (item.kind === 'assistant' || item.kind === 'reasoning') return item.text.trim().length > 0
  if (item.kind === 'todos') return item.todos.length > 0
  return item.kind === 'tool' || item.kind === 'approval' || item.kind === 'question'
}

export class OpenCodeAcp extends AcpDriver {
  constructor(stageId: string, options: ChatStageOptions) {
    super(opencodeDialect, stageId, options)
  }

  override apply(record: ChatRecord): void {
    const ref = this.activeTurnRef()
    super.apply(record)
    if (ref === null || this.activeTurnRef() !== null) return
    // OpenCode's ACP answers end_turn as soon as its GoalPlugin takes /goal, and streams nothing of
    // the rounds it then runs in the background. Say so, unless the turn showed something after all.
    const turn = this.items.get(`turn:${ref}`)
    if (turn?.kind !== 'turn' || turn.state !== 'completed') return
    if (record.dir !== 'in' || PromptReply.safeParse(record.frame).data?.result?.stopReason !== 'end_turn') return
    const user = this.items.get(`u:${ref}`)
    if (user?.kind !== 'user' || !isOpenCodeGoalCommand(user.text) || !this.offersGoal()) return
    const items = this.items.list()
    const start = items.findIndex((item) => item.id === user.id)
    if (items.slice(start + 1).some(visible)) return
    this.items.notice('info', GOAL_NOTICE, record.at, { id: `opencode-goal:${ref}` })
  }

  private offersGoal(): boolean {
    const state = this.items.get('state')
    return state?.kind === 'state' && state.commands.some((command) => command.name === 'goal')
  }
}
