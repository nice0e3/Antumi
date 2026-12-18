import { z } from 'zod'
import { antumiToolName } from './chat'

// What is left to do after a turn, kept per conversation by Antumi rather than in an agent's session,
// so it outlives the turn, a restart and a handoff: what the agent writes down for the user (or for
// whichever agent goes on), and what the user adds. Grouped as a reply lists them: a heading, the
// items under it. Not the agent's own step list for the turn (ChatTodo), which it replaces at will.
export const TODO_OWNERS = ['user', 'agent'] as const
export const TodoOwner = z.enum(TODO_OWNERS)
export type TodoOwner = z.infer<typeof TodoOwner>

export const MAX_TODO_GROUPS = 50
export const MAX_TODO_ITEMS = 30
// Exceeds one conversation's maximum (MAX_TODO_GROUPS * MAX_TODO_ITEMS) so a single session never splits.
export const MAX_TODO_BATCH_ITEMS = 2000

export const TodoTitle = z.string().trim().min(1).max(120)
export const TodoText = z.string().trim().min(1).max(500)

export const TodoItem = z.object({
  id: z.string(),
  text: TodoText,
  // Who it falls to: the user, or an agent, which may do it when asked.
  owner: TodoOwner,
  done: z.boolean(),
  createdAt: z.number(),
  doneAt: z.number().nullable()
})
export type TodoItem = z.infer<typeof TodoItem>

export const TodoGroup = z.object({
  id: z.string(),
  title: TodoTitle,
  // When or why, in a few words: 上线前, 可选.
  note: z.string().trim().max(120).nullable(),
  items: z.array(TodoItem).max(MAX_TODO_ITEMS),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type TodoGroup = z.infer<typeof TodoGroup>

export const TodoList = z.array(TodoGroup).max(MAX_TODO_GROUPS)

export const TodoBatchTarget = z.object({
  conversationId: z.string(),
  groupId: z.string(),
  itemId: z.string()
})
export type TodoBatchTarget = z.infer<typeof TodoBatchTarget>

export const TodoBatchFailure = TodoBatchTarget.extend({
  reason: z.string()
})
export type TodoBatchFailure = z.infer<typeof TodoBatchFailure>

export function todoGroupDone(group: Pick<TodoGroup, 'items'>): boolean {
  return group.items.length > 0 && group.items.every((item) => item.done)
}

export function openTodoCount(groups: readonly Pick<TodoGroup, 'items'>[]): number {
  return groups.reduce((sum, group) => sum + group.items.filter((item) => !item.done).length, 0)
}

// The agent's tools for them, through Antumi's MCP server. Named for the user: an agent that sees
// only the names (Claude Code defers MCP tools) would take a bare todo for its own plan.
export const TODO_TOOLS = ['list', 'add', 'check'] as const
export type TodoToolKind = (typeof TODO_TOOLS)[number]
export function todoToolName(kind: TodoToolKind): string {
  return `user_todo_${kind}`
}
// How the tools' replies name each item and group. The desktop finds the call that made a to-do by
// these, so the wording is shared rather than repeated.
export const todoItemMarker = (id: string): string => `（id ${id}）`
export const todoGroupMarker = (id: string): string => `（组 id ${id}）`
export function todoToolKind(name: string): TodoToolKind | null {
  const own = antumiToolName(name)
  return TODO_TOOLS.find((kind) => own === todoToolName(kind)) ?? null
}

// The agent's own step checklist for the running turn, where its headless wire leaves out its
// native task tools (Claude Code's `-p`). Separate from user_todo_*: shown in-place in the chat and
// dock rather than saved as follow-up work for the user.
export const STEP_PROGRESS_TOOL = 'step_progress'
export const MAX_STEP_PROGRESS_ITEMS = 50
export const StepProgressStatus = z.enum(['pending', 'in_progress', 'completed'])
export type StepProgressStatus = z.infer<typeof StepProgressStatus>
export const StepProgressItem = z.object({
  content: z.string().trim().min(1).max(300),
  status: StepProgressStatus,
  activeForm: z.string().trim().min(1).max(300).optional()
})
export type StepProgressItem = z.infer<typeof StepProgressItem>
export const StepProgressInput = z.object({
  steps: z.array(StepProgressItem).max(MAX_STEP_PROGRESS_ITEMS)
})
export type StepProgressInput = z.infer<typeof StepProgressInput>

export function isStepProgressTool(name: string): boolean {
  return antumiToolName(name) === STEP_PROGRESS_TOOL
}
