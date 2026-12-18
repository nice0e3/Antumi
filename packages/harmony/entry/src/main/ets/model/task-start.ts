import type { Task } from './task'
import { checkStart, checkStartMode } from './task'

// Starting a task as the computer does from its details, as the Android app's task-start.ts: in the
// mode the task keeps, planning when it keeps none or while what it builds on is unfinished. The
// mode is not checked against the model's own list here; core refuses one the agent does not take.

export function dependenciesOf(task: Task, tasks: Map<string, Task>): Task[] {
  const out: Task[] = []
  for (const id of task.dependsOn) {
    const found = tasks.get(id)
    if (found !== undefined) out.push(found)
  }
  return out
}

export function startModeOf(task: Task, tasks: Map<string, Task>): string {
  const wanted = task.permissionMode ?? 'plan'
  return checkStartMode(dependenciesOf(task, tasks), wanted) !== null ? 'plan' : wanted
}

export function startBlockerOf(task: Task, tasks: Map<string, Task>): string | null {
  return checkStart(task, dependenciesOf(task, tasks))
}

// A new task either plans first, as one keeps no mode, or runs in a mode the user picks ('plan' or
// 'run'); the choice is offered only where the agent has both. Planning sends no mode, as before
// the choice existed.

export function runModesOf(modes: string[]): string[] {
  return modes.filter((mode: string) => mode !== 'plan')
}

export function offersStartChoice(modes: string[]): boolean {
  return modes.indexOf('plan') >= 0 && runModesOf(modes).length > 0
}

// The mode to keep, null to plan first.
export function newTaskMode(start: string, modes: string[], picked: string): string | null {
  if (start === 'plan' || !offersStartChoice(modes)) return null
  return picked !== 'plan' && modes.indexOf(picked) >= 0 ? picked : runModesOf(modes)[0]
}
