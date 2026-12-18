import { z } from 'zod'
import { BROWSER_TOOL_KINDS } from './chat'
import { MANAGEMENT_TOOLS } from './mcp-management'
import { PULL_REQUEST_TOOLS } from './pull-request'
import { TERMINAL_TOOLS } from './terminal'

// The tools that manage what the user saved in Antumi, one group per kind of thing, so a user who
// wants agents to keep routines can leave saved agents out.
export const MANAGEMENT_TOOL_GROUPS = ['profiles', 'squads', 'schedules', 'routines', 'skills', 'chatCommands'] as const
export type ManagementToolGroup = (typeof MANAGEMENT_TOOL_GROUPS)[number]

export const MANAGEMENT_GROUP_TOOLS: Readonly<Record<ManagementToolGroup, readonly string[]>> = {
  profiles: [MANAGEMENT_TOOLS.profileList, MANAGEMENT_TOOLS.profileCreate, MANAGEMENT_TOOLS.profileUpdate],
  squads: [MANAGEMENT_TOOLS.squadList, MANAGEMENT_TOOLS.squadCreate, MANAGEMENT_TOOLS.squadUpdate],
  schedules: [MANAGEMENT_TOOLS.scheduleList, MANAGEMENT_TOOLS.scheduleCreate, MANAGEMENT_TOOLS.scheduleUpdate],
  routines: [MANAGEMENT_TOOLS.routineList, MANAGEMENT_TOOLS.routineCreate, MANAGEMENT_TOOLS.routineUpdate],
  skills: [MANAGEMENT_TOOLS.skillList, MANAGEMENT_TOOLS.skillSearch, MANAGEMENT_TOOLS.skillInstall, MANAGEMENT_TOOLS.skillSetActivation],
  chatCommands: [MANAGEMENT_TOOLS.commandList, MANAGEMENT_TOOLS.commandCreate, MANAGEMENT_TOOLS.commandUpdate]
}

// The groups of Antumi's own tools the user can switch off for agents (ChatSettings.antumiTools),
// served or not from an agent's next start. To-dos and history have settings of their own
// (userTodos, readHistory); the rest of Antumi's tools are always served.
export const AntumiToolGroup = z.enum(['terminal', 'pullRequests', 'browser', ...MANAGEMENT_TOOL_GROUPS])
export type AntumiToolGroup = z.infer<typeof AntumiToolGroup>
export const ANTUMI_TOOL_GROUPS = AntumiToolGroup.options

export function isManagementToolGroup(group: AntumiToolGroup): group is ManagementToolGroup {
  return MANAGEMENT_TOOL_GROUPS.some((each) => each === group)
}

// Each group as it is when the user has not said. Managing Antumi itself is the largest set and one
// few conversations need, so all of it is off, for a home that had it before too.
export const ANTUMI_TOOL_DEFAULTS: Readonly<Record<AntumiToolGroup, boolean>> = {
  terminal: true, pullRequests: true, browser: true,
  profiles: false, squads: false, schedules: false, routines: false, skills: false, chatCommands: false
}

// How many tools a group serves at most, as the user is told; the browser's include its bookmarks.
export const ANTUMI_TOOL_COUNTS: Readonly<Record<AntumiToolGroup, number>> = {
  terminal: TERMINAL_TOOLS.length,
  pullRequests: Object.keys(PULL_REQUEST_TOOLS).length,
  browser: BROWSER_TOOL_KINDS.length + 1,
  profiles: MANAGEMENT_GROUP_TOOLS.profiles.length,
  squads: MANAGEMENT_GROUP_TOOLS.squads.length,
  schedules: MANAGEMENT_GROUP_TOOLS.schedules.length,
  routines: MANAGEMENT_GROUP_TOOLS.routines.length,
  skills: MANAGEMENT_GROUP_TOOLS.skills.length,
  chatCommands: MANAGEMENT_GROUP_TOOLS.chatCommands.length
}

// Every group, on or off, from what the settings hold; a group left out, or not a yes or no, takes its default.
export function antumiToolsOn(saved: Readonly<Record<string, unknown>> | undefined): Record<AntumiToolGroup, boolean> {
  const on = (group: AntumiToolGroup) => {
    const value = saved?.[group]
    return typeof value === 'boolean' ? value : ANTUMI_TOOL_DEFAULTS[group]
  }
  return {
    terminal: on('terminal'), pullRequests: on('pullRequests'), browser: on('browser'),
    profiles: on('profiles'), squads: on('squads'), schedules: on('schedules'), routines: on('routines'), skills: on('skills'), chatCommands: on('chatCommands')
  }
}

export function antumiToolsOff(saved: Readonly<Record<string, unknown>> | undefined): AntumiToolGroup[] {
  const on = antumiToolsOn(saved)
  return ANTUMI_TOOL_GROUPS.filter((group) => !on[group])
}

// The management tools a conversation is not handed, by name.
export function managementToolsOff(off: readonly AntumiToolGroup[]): Set<string> {
  return new Set(off.flatMap((group) => (isManagementToolGroup(group) ? MANAGEMENT_GROUP_TOOLS[group] : [])))
}
