import type { Task, TaskLaunchOptions, TaskStatus } from '@antumi/protocol'
import type { SquadService } from './squad-service'
import type { TaskService } from './task-service'
import { Rejection } from './rejection'

export type TaskUserActDeps = {
  tasks: Pick<TaskService, 'get' | 'isLaunching' | 'move' | 'start'>
  // Source automation as it is now (it is set after startup), which stops pushing a task once the user drives it.
  automatic(): { takeover(id: string): void } | null | undefined
  squads?: Pick<SquadService, 'complete'>
}

// The user's own acts on a task, which a plugin's tasks.start and tasks.complete go through too:
// each takes the task, and its conversation, over from source automation first, so an automatic
// run no longer acts on a task someone else now drives.
export function taskUserActs(deps: TaskUserActDeps) {
  const takeover = <T>(id: string, act: () => T): T => {
    const automatic = deps.automatic()
    automatic?.takeover(id)
    const task = deps.tasks.get(id)
    const conversationId = task.conversationId ?? task.sourceInvestigationConversationId
    if (conversationId) automatic?.takeover(conversationId)
    return act()
  }
  return {
    takeover,
    start: (id: string, allowBypass?: boolean, options?: TaskLaunchOptions): Promise<Task> => takeover(id, () => deps.tasks.start(id, allowBypass, undefined, options)),
    move: async (id: string, status: TaskStatus): Promise<Task> => {
      if (deps.tasks.isLaunching(id)) throw new Rejection('run-in-progress')
      // A team's task accepted by hand stops its team and tells the caller, as the team's own end would.
      const squads = deps.squads
      if (squads && status === 'done' && deps.tasks.get(id).squadId) return takeover(id, () => squads.complete(id))
      return takeover(id, () => deps.tasks.move(id, status))
    }
  }
}
