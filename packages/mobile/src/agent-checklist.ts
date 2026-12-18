import type { ChatTodo } from '@antumi/protocol'

// The agent's own steps for the running turn (the stage state's todos), shown as 步骤: progress it
// replaces at will, gone after the turn, never a to-do. How far along, and the step under way in the
// words it uses while at it.

export function checklistDone(todos: readonly ChatTodo[]): number {
  return todos.filter((todo) => todo.status === 'completed').length
}

export function currentStep(todos: readonly ChatTodo[]): string | null {
  const step = todos.find((todo) => todo.status === 'in_progress')
  return step ? step.activeForm || step.content : null
}

// Shown above the composer only while the turn runs and steps remain: a finished list, or one left
// from an earlier turn, says nothing new.
export function checklistShown(todos: readonly ChatTodo[], running: boolean): boolean {
  return running && todos.length > 0 && checklistDone(todos) < todos.length
}
