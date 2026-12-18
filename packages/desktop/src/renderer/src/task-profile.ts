import type { AgentProfile, Task, TaskLaunchOptions } from '@antumi/protocol'

// The saved agent a task is given to: null once it is gone, undefined for a task given to none.
export function taskProfile(task: Pick<Task, 'profileId'>, profiles: Readonly<Record<string, AgentProfile>>): AgentProfile | null | undefined {
  return task.profileId ? profiles[task.profileId] ?? null : undefined
}

// What a task starts on, as core settles it: what was picked for the task, over what its saved
// agent brings. The agent's provider always, and its model and effort where no model was picked.
export function taskRunsOn(launch: TaskLaunchOptions, profile: Pick<AgentProfile, 'model' | 'effort' | 'modelProvider'> | null | undefined): Pick<TaskLaunchOptions, 'model' | 'effort' | 'modelProvider'> {
  if (!profile) return { model: launch.model, effort: launch.effort, modelProvider: launch.modelProvider }
  return {
    model: launch.model ?? profile.model,
    effort: launch.model ? launch.effort : launch.effort ?? profile.effort,
    modelProvider: profile.modelProvider
  }
}
