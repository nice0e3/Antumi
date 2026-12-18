// What Antumi says to an agent that plans in its reply rather than in a plan mode of its own (Pi,
// omp): the model is told it plans, ahead of each message in plan mode, and an extension of
// Antumi's refuses what would change anything. The plan it then offers is kept, or carried out.
export const PLAN_NOTE = '（Antumi 规划模式：只读代码、搜索文件，不要修改任何东西；在回复里给出完整的计划，用户确认后才会执行。）'
export const PLAN_SAVED = '计划已保存到任务里，等它依赖的任务完成后再执行。现在不要实现，也不要再修改计划，回复一句确认即可。'
export const PLAN_RUN = '按这个计划开始执行。'

// What sends a plan back for more work, with the user's word on it if they gave one.
export function planContinue(message: string | undefined): string {
  return message ? `继续规划：${message}` : '继续规划：请完善这个计划后再给我。'
}
