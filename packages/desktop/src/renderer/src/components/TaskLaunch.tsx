import { useEffect, useState } from 'react'
import { checkStartMode, heldMode, isAuthoritativeCatalog, type ChatCatalog, type ChatPermissionMode, type Task, type TaskLaunchOptions } from '@antumi/protocol'
import { agentDefaultModelChoice, resolveEffectiveModelChoice, resolveModel, useProviderCatalog, type ModelChoice, type ResolvedModel } from '../agent-models'
import { updateTask, useCore, useTaskLaunchSupported } from '../core-store'
import { providerFor } from '../model-provider-choice'
import { taskRunsOn } from '../task-profile'
import { AgentRoutePicker } from './AgentRoutePicker'
import { startModes, useAgentBackend } from './ChatOptionsBar'
import { useTaskProfile } from './TaskExecutorPicker'

export type TaskLaunch = ResolvedModel & {
  // undefined while core is asked, null when the agent lists none.
  catalog: ChatCatalog | null | undefined
  offered: readonly ChatPermissionMode[]
  // The task's own mode while it can take it, else planning.
  mode: ChatPermissionMode
  // Unfinished dependencies leave planning only.
  planOnly: boolean
  // Given to a saved agent, whose model it runs on unless one was picked for the task.
  given: boolean
  // Explicit model/effort kept on the task itself (undefined when following profile / agentDefault / external default).
  explicitModelId: string | undefined
  explicitEffort: string | undefined
  // The inherited default (saved agent or installed-agent default) shown under the Default entry.
  defaultSelection?: ModelChoice
}

// How the task starts from its details: as its launch says, within what its agent and model offer
// now. null when not `enabled`, when core does not keep a launch, or when there is no agent to start.
// One given to a saved agent starts on that agent's provider and model, and in the mode the user
// holds the agent to, until something else is picked for the task.
export function useTaskLaunch(task: Task, dependencies: readonly Task[], enabled = true): TaskLaunch | null {
  const supported = useTaskLaunchSupported() && enabled
  const providers = useCore((state) => state.modelProviders)
  const agentDefaultModels = useCore((state) => state.chatSettings?.agentDefaultModels)
  const profile = useTaskProfile(task)
  const runs = taskRunsOn(task.launch, profile)
  const provider = useCore((state) => task.conversationId && state.conversations[task.conversationId] ? state.conversations[task.conversationId]?.modelProvider ?? null : runs.modelProvider)
  const activeProvider = providerFor(providers, provider, task.agent ?? null)
  const activeBackend = useAgentBackend(task.agent ?? null, Boolean(activeProvider))
  const catalog = useProviderCatalog(task.agent, provider, supported && task.status === 'pending')
  if (!supported || !task.agent) return null
  const agentDefault = agentDefaultModelChoice(task.agent, provider, agentDefaultModels, catalog)
  const defaultSelection = profile
    ? resolveEffectiveModelChoice({ model: profile.model ?? undefined, effort: profile.effort ?? undefined }, agentDefault)
    : agentDefault
  const explicitChoice: ModelChoice = { model: task.launch.model ?? undefined, effort: task.launch.effort ?? undefined }
  const explicitResolved = resolveModel(catalog, explicitChoice)
  const authoritative = isAuthoritativeCatalog(catalog)
  const catalogLoaded = Boolean(catalog?.models.length)
  const explicitModelId = explicitChoice.model
    ? (authoritative ? explicitResolved.modelId : explicitChoice.model)
    : undefined
  const retiredModel = Boolean(explicitChoice.model && authoritative && !explicitModelId)
  const effective = resolveEffectiveModelChoice({ model: explicitModelId, effort: retiredModel ? undefined : explicitChoice.effort }, defaultSelection)
  const resolved = resolveModel(catalog, effective)
  const effectiveKnown = Boolean(effective.model ? resolved.modelId : resolved.defaultModel)
  const explicitEffort = !explicitChoice.effort
    ? undefined
    : explicitChoice.model
      ? (explicitResolved.modelId ? explicitResolved.effort : retiredModel ? undefined : explicitChoice.effort)
      : (catalogLoaded && effectiveKnown ? resolved.effort : explicitChoice.effort)
  const offered = startModes(task.agent, resolved.model, activeBackend, Boolean(activeProvider))
  const wanted = task.launch.permissionMode ?? (profile ? heldMode(profile, offered) : null) ?? 'plan'
  // Auto depends on the model, so the task's mode stands until the catalog says otherwise.
  const takes = offered.includes(wanted) || catalog === undefined
  const mode = takes && !checkStartMode(dependencies, wanted) ? wanted : 'plan'
  return {
    ...resolved,
    catalog,
    offered,
    mode,
    planOnly: checkStartMode(dependencies, 'ask') !== null,
    given: Boolean(task.profileId),
    explicitModelId,
    explicitEffort,
    defaultSelection
  }
}

// What a start sends: the mode it shows, and the task's own explicit model and effort as the catalog
// takes them. Before the catalog is in, core uses the task's
// own; inherited defaults (profile or agentDefaultModels) are never baked into the task launch.
export function launchOptions(launch: TaskLaunch): TaskLaunchOptions {
  return launch.catalog
    ? { permissionMode: launch.mode, model: launch.explicitModelId ?? null, effort: launch.explicitEffort ?? null }
    : { permissionMode: launch.mode }
}

// Whether one of the task's projects is no git repository, so a start that edits writes there itself;
// a reference project is only read.
export function useEditsInPlace(task: Task, enabled = true): boolean {
  const rpc = useCore((s) => s.rpc)
  const [inPlace, setInPlace] = useState(false)
  useEffect(() => {
    if (!enabled || !rpc?.features.includes('task-start')) return
    let current = true
    rpc.call('tasks.startOptions', { id: task.id }).then((repos) => {
      if (current) setInPlace(repos.some((repo) => !repo.git && !task.repos.find((each) => each.path === repo.path)?.reference))
    }, () => {})
    return () => { current = false }
  }, [enabled, rpc, task.id, task.repos])
  return inPlace
}

// The model and effort the task starts in, kept on the task as they are picked. The default model
// shows by name, so the button always says what will run.
export function TaskModelPicker({ task, launch }: { task: Task; launch: TaskLaunch }) {
  const { catalog } = launch
  const providerId = useCore((state) => task.conversationId && state.conversations[task.conversationId] ? state.conversations[task.conversationId]?.modelProvider ?? null : task.launch.modelProvider)
  if (!task.agent) return null
  const save = (next: TaskLaunchOptions) => void updateTask(task.id, { launch: { ...task.launch, ...next } })
  // The task's own pick as the catalog takes it, so a retired model reads as the default it starts on.
  return (
    <AgentRoutePicker agent={task.agent} catalog={catalog} choice={{ model: launch.explicitModelId, effort: launch.explicitEffort }} defaultSelection={launch.defaultSelection}
      modelProvider={task.profileId ? null : providerId ?? null} providerLocked={Boolean(task.conversationId)} size="large"
      onProvider={task.profileId ? undefined : (modelProvider) => save({ modelProvider, model: null, effort: null })}
      onChange={(next) => save(next.model ? { model: next.model, effort: next.effort ?? null } : next.effort ? { effort: next.effort } : { model: null, effort: null })} />
  )
}
