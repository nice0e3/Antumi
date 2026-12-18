import { createContext, useContext, useEffect } from 'react'
import { RpcError, memoryCapacity, memoryUse, type AgentCall, type AgentMemory, type ChatItem, type Conversation, type MemoryScope, type RpcConnection } from '@antumi/protocol'
import { changeAgentMemories, useAgentMemorySupported, useCore, watchAgentMemories, type AgentMemoryList } from './core-store'
import { getLocale, t } from './i18n'
import { reasonText } from './labels'
import { memoryNoteProfile, memoryWrite, type MemoryStanding } from './memory-tool-presentation'

// A saved agent's memory as the app shows it: core keeps it and every rule of it (agent-memory.ts
// in protocol), and this only reads it into the groups a person looks through.

// An agent's memory, asked of core by the first thing to show it and kept current from then on.
// Null until core answers, where core keeps none, and for an agent that is not a saved one.
export function useAgentMemories(profileId: string | null): AgentMemoryList | null {
  const rpc = useCore((s) => s.rpc)
  const supported = useAgentMemorySupported()
  useEffect(() => {
    if (rpc && supported && profileId) watchAgentMemories(rpc, profileId)
  }, [rpc, supported, profileId])
  return useCore((s) => (supported && profileId ? s.agentMemories[profileId] ?? null : null))
}

// Why core's latest listing of it failed, while it has not been asked again.
export function useAgentMemoriesProblem(profileId: string): string | null {
  return useCore((s) => s.agentMemoryProblems[profileId] ?? null)
}

const folders = (project: string) => project.split(/[\\/]/).filter(Boolean)

// A project is named by its folder; its path is a hover away.
export function memoryProjectName(project: string): string {
  return folders(project).at(-1) ?? project
}

// The names an agent's projects go by where they are listed together: each by its folder, and
// those whose folders share a name with as many of the folders above as tell them apart.
export function memoryProjectNames(memories: readonly Pick<AgentMemory, 'project'>[]): (project: string) => string {
  const names = new Map<string, string>()
  const settle = (projects: readonly string[], depth: number): void => {
    const named = new Map<string, string[]>()
    for (const project of projects) {
      const name = folders(project).slice(-depth).join(project.includes('/') ? '/' : '\\') || project
      named.set(name, [...(named.get(name) ?? []), project])
    }
    for (const [name, same] of named) {
      // Told apart, or with no folder left above to tell them apart by.
      if (same.length === 1 || same.every((project) => folders(project).length <= depth)) for (const project of same) names.set(project, name)
      else settle(same, depth + 1)
    }
  }
  settle([...new Set(memories.flatMap((memory) => memory.project ?? []))], 1)
  return (project) => names.get(project) ?? memoryProjectName(project)
}

export type MemoryGroup = { project: string | null; memories: AgentMemory[]; used: number; capacity: number }

// The entries in use by where they apply, in the order an agent is given them: what applies
// everywhere, then each project in the order it first got an entry.
export function memoryGroups(memories: readonly AgentMemory[]): MemoryGroup[] {
  const active = memories.filter((memory) => memory.status === 'active')
  const projects = [...new Set(active.flatMap((memory) => memory.project ?? []))]
  return [null, ...projects].flatMap((project) => {
    const own = active.filter((memory) => memory.project === project)
    return own.length > 0 ? [{ project, memories: own, used: memoryUse(memories, project), capacity: memoryCapacity(project) }] : []
  })
}

// Where a new entry may go: everywhere, or a project the agent already remembers something of,
// waiting ones included.
export function memoryScopes(memories: readonly AgentMemory[]): (string | null)[] {
  return [null, ...new Set(memories.flatMap((memory) => memory.project ?? []))]
}

// The entry a waiting one takes the place of when the user accepts it, as core finds it then:
// null for one written to replace nothing, and once the entry it names is gone.
export function memoryReplaced(memories: readonly AgentMemory[], memory: AgentMemory): AgentMemory | null {
  if (memory.status !== 'pending' || !memory.replaces) return null
  return memories.find((each) => each.id === memory.replaces && each.id !== memory.id) ?? null
}

// The list once core has put a waiting entry to use: the entry as it now reads, without the one
// it took the place of.
export function withAccepted(memories: readonly AgentMemory[], waiting: AgentMemory, accepted: AgentMemory): AgentMemory[] {
  const replaced = memoryReplaced(memories, waiting)
  return memories.filter((each) => each.id !== replaced?.id).map((each) => (each.id === accepted.id ? accepted : each))
}

// Where focus goes once an entry is deleted: the entry now in its place, else the one before it,
// by its words. Never a control that deletes or accepts, which the next key or click would set off
// on an entry the user did not mean. Null when it was the last.
export function memoryAfter(shown: readonly Pick<AgentMemory, 'id'>[], removed: string): string | null {
  const at = shown.findIndex((each) => each.id === removed)
  return (shown[at + 1] ?? shown[at - 1])?.id ?? null
}

// The second click of a double click. The first has already taken its entry away and the list has
// moved up under the pointer, so this one would land on a neighbour.
export function repeatedClick(event: { detail: number }): boolean {
  return event.detail > 1
}

// Which entry is being written once another is asked for (an entry's id, or 'new'): the one
// asked for, unless the one open holds words not yet kept. Those stay, and the form says so.
export function writingNext(open: string | null, unsaved: boolean, asked: string): { writing: string; held: boolean } {
  return open !== null && open !== asked && unsaved ? { writing: open, held: true } : { writing: asked, held: false }
}

// A scope this close to its limit has room for an entry or two at most.
const NEARLY_FULL = 0.9
export function memoryNearlyFull(group: Pick<MemoryGroup, 'used' | 'capacity'>): boolean {
  return group.used >= group.capacity * NEARLY_FULL
}

export function memoryCount(count: number): string {
  return count.toLocaleString(getLocale())
}

// What a delegation left in its agent's memory, in use and still waiting: null when nothing.
export function callMemories(memories: readonly AgentMemory[], callId: string): { kept: number; waiting: number } | null {
  const own = memories.filter((memory) => memory.source?.callId === callId)
  const waiting = own.filter((memory) => memory.status === 'pending').length
  return own.length > 0 ? { kept: own.length - waiting, waiting } : null
}

export function callMemoriesText({ kept, waiting }: { kept: number; waiting: number }): string {
  if (waiting === 0) return t('AgentMemories.callKept', { count: kept })
  return kept === 0 ? t('AgentMemories.callWaiting', { count: waiting }) : t('AgentMemories.callKeptAndWaiting', { kept, waiting })
}

// The project a conversation works in, to offer as where an entry applies: its first that is not
// only there to be read. core files the entry under that project's main checkout. A guess at what
// core decides, for where core cannot be asked (callNotePlace).
export function workedInProject(conversation: Pick<Conversation, 'projectPaths' | 'referencePaths'> | undefined): string | null {
  const paths = conversation?.projectPaths ?? []
  return paths.find((path) => !conversation?.referencePaths?.includes(path)) ?? paths[0] ?? null
}

// Where an entry the user leaves with a call's agent may apply, and where it does unless they say:
// project is null where only everywhere is on offer.
export type NotePlace = { project: string | null; scope: MemoryScope }

// As core works it out for the conversation the agent ran the call in (agentMemories.scope): the
// project its own entries from that run are kept under, and where its writes went by default,
// which is everywhere for a conversation with several projects. Where core does not answer for
// that agent (an older core, a conversation since deleted), the calling conversation's project as
// this app reads it, as before.
export async function callNotePlace(rpc: RpcConnection | null, call: Pick<AgentCall, 'conversationId'> & { profile: Pick<AgentCall['profile'], 'id'> }, caller: Pick<Conversation, 'projectPaths' | 'referencePaths'> | undefined): Promise<NotePlace> {
  const told = await rpc?.call('agentMemories.scope', { conversationId: call.conversationId }).catch(() => null) ?? null
  if (told?.profileId === call.profile.id) return { project: told.project, scope: told.project === null ? 'everywhere' : told.defaultScope }
  const project = workedInProject(caller)
  return { project, scope: project === null ? 'everywhere' : 'project' }
}

// The saved agent a conversation runs as, whose memory its agent's own writes go to: null for a
// conversation that is no agent's.
export const ChatMemoryOwner = createContext<string | null>(null)

// A write core held for the user, where its call is shown. standing: null until core has listed
// that agent's memory. replaced: the entry in use that accepting it does away with.
export type HeldMemory = { profileId: string; id: string; standing: MemoryStanding | null; replaced: AgentMemory | null }

// How a held write stands in its agent's memory as core lists it now.
export function heldMemory(profileId: string, id: string, list: Pick<AgentMemoryList, 'memories'> | null): HeldMemory {
  const entry = list?.memories.find((each) => each.id === id)
  if (!list) return { profileId, id, standing: null, replaced: null }
  if (!entry) return { profileId, id, standing: 'gone', replaced: null }
  return entry.status === 'active' ? { profileId, id, standing: 'accepted', replaced: null } : { profileId, id, standing: 'waiting', replaced: memoryReplaced(list.memories, entry) }
}

type MemoryCall = Pick<Extract<ChatItem, { kind: 'tool' }>, 'name' | 'input' | 'output' | 'status'>

// The writes among these calls that core held, each as it stands now, for the rows that show them.
// Only what the user can act on: a write to a saved agent's memory, on a core that keeps one. A
// caller's entry is its agent's; the conversation's own agent's is the rest (ChatMemoryOwner).
export function useHeldMemories<Call extends MemoryCall>(tools: readonly Call[]): ReadonlyMap<Call, HeldMemory> {
  const rpc = useCore((s) => s.rpc)
  const supported = useAgentMemorySupported()
  const owner = useContext(ChatMemoryOwner)
  const saved = useCore((s) => s.agentProfiles)
  const lists = useCore((s) => s.agentMemories)
  const held = supported ? tools.flatMap((tool) => {
    const write = memoryWrite(tool)
    const profileId = write?.pending ? memoryNoteProfile(tool) ?? owner : null
    return write && profileId && saved[profileId] ? [{ tool, profileId, id: write.id }] : []
  }) : []
  const asked = [...new Set(held.map((each) => each.profileId))].join(' ')
  useEffect(() => {
    if (rpc) for (const profileId of asked.split(' ').filter(Boolean)) watchAgentMemories(rpc, profileId)
  }, [rpc, asked])
  return new Map(held.map(({ tool, profileId, id }) => [tool, heldMemory(profileId, id, lists[profileId] ?? null)]))
}

// A held entry put to use from where its call is shown, the list changed as the agent's own page
// would change it. One already accepted comes back as it is; one deleted since leaves the list
// here too, and its row says so. Anything else core refused (its scope is full) is said in words.
export async function acceptAgentMemory(rpc: RpcConnection | null, { profileId, id }: Pick<HeldMemory, 'profileId' | 'id'>): Promise<{ problem: string | null }> {
  if (!rpc) return { problem: t('coreStore.notConnectedToAntumiCore') }
  try {
    const accepted = await rpc.call('agentMemories.accept', { id })
    changeAgentMemories(profileId, (list) => {
      const waiting = list.memories.find((each) => each.id === id)
      return waiting ? { ...list, memories: withAccepted(list.memories, waiting, accepted) } : list
    })
    return { problem: null }
  } catch (error) {
    if (error instanceof RpcError && error.reason === 'memory-not-found') changeAgentMemories(profileId, (list) => ({ ...list, memories: list.memories.filter((each) => each.id !== id) }))
    return { problem: memoryProblemText(error) }
  }
}

// Why core refused, in words for the form the entry was typed in rather than a toast over the page.
export function memoryProblemText(error: unknown): string {
  if (error instanceof RpcError && error.reason) return reasonText(error.reason, error.message)
  return error instanceof Error ? error.message : String(error)
}

// The user's own entry, new or the one named rewritten, shown at once where it was kept; else why
// core refused it.
export async function saveAgentMemory(rpc: RpcConnection | null, entry: { profileId: string; id?: string; text: string; project: string | null }): Promise<{ problem: string | null }> {
  if (!rpc) return { problem: t('coreStore.notConnectedToAntumiCore') }
  try {
    const saved = await rpc.call('agentMemories.save', entry)
    changeAgentMemories(entry.profileId, (list) => ({ ...list, memories: list.memories.some((each) => each.id === saved.id) ? list.memories.map((each) => (each.id === saved.id ? saved : each)) : [...list.memories, saved] }))
    return { problem: null }
  } catch (error) {
    return { problem: memoryProblemText(error) }
  }
}
