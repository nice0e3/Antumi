import type { ChatItem, ToolCall } from './chat'
import { isSubagent, workedFor } from './chat-text'
import { say } from './words'

// What the agent left working in the background, as the desktop's working line lists it
// (desktop background-work.ts and ChatWorking.tsx): subagents it sent off, and commands it left
// running past their turn.

// Within this of its time limit, a background command is about to be stopped: worth a warning.
export const LIMIT_SOON_MS = 5 * 60_000

export interface BackgroundWork {
  // The call's item, for its id (to stop it) and its start (to time it).
  item: ChatItem
  tool: ToolCall
}

// A command the agent left running in the background, as opposed to a subagent it sent off.
export function isBackgroundCommand(tool: ToolCall): boolean {
  return tool.background && !isSubagent(tool.name)
}

// Running subagents and background commands, oldest first.
export function backgroundWork(items: ChatItem[]): BackgroundWork[] {
  const out: BackgroundWork[] = []
  for (const item of items) {
    const tool = item.tool
    if (item.kind === 'tool' && tool !== null && tool.status === 'running' && (isSubagent(tool.name) || tool.background)) out.push({ item: item, tool: tool })
  }
  return out
}

// What the chat can stop on its own, apart from the turn, while it still runs.
export function canStop(tool: ToolCall): boolean {
  return tool.stoppable && tool.status === 'running'
}

// What the agent said the work is (a command's description, a subagent's task), else its title.
export function backgroundLabel(tool: ToolCall): string {
  const said = tool.description !== null ? tool.description.trim() : ''
  return said.length > 0 ? said : tool.title
}

// A command as people read it: without the env it starts under, the variables set ahead of it, and
// where its output goes, which the agent adds to run it in the background.
export function bareCommand(command: string): string {
  const first = command.trim().split('\n')[0] ?? ''
  return first
    .replace(/^env(?:\s+(?:-u\s+\S+|-\S+))*\s+/, '')
    .replace(/^(?:\w+=(?:'[^']*'|"[^"]*"|\S*)\s+)+/, '')
    .replace(/\s+(?:\d?>>?|&>)\s*\S+/g, '')
    .replace(/\s*&\s*$/, '')
    .trim()
}

// "2 个子 Agent、1 个命令": what is out, by kind.
export function backgroundCount(work: BackgroundWork[]): string {
  const subagents = work.filter((each: BackgroundWork) => isSubagent(each.tool.name)).length
  const commands = work.length - subagents
  const parts: string[] = []
  if (subagents > 0) parts.push(say('background_subagents', subagents))
  if (commands > 0) parts.push(say('background_commands', commands))
  return parts.join(say('background_separator'))
}

// When the agent's CLI stops the command, where the agent set a limit.
export function limitAt(work: BackgroundWork): number | null {
  return isBackgroundCommand(work.tool) && work.tool.backgroundLimitMs !== null ? work.item.at + work.tool.backgroundLimitMs : null
}

// The limit as a line says it: how soon, once close; the time of day it falls at, before then.
export function limitText(at: number, now: number): string {
  const left = at - now
  if (left <= LIMIT_SOON_MS) return say('background_limit_in', workedFor(Math.max(0, left)))
  const date = new Date(at)
  const minutes = String(date.getMinutes())
  return say('background_limit_at', `${date.getHours()}:${minutes.length < 2 ? '0' + minutes : minutes}`)
}

// How long it has run, as the desktop says it.
export function ranFor(work: BackgroundWork, now: number): string {
  return say('background_ran_for', workedFor(Math.max(0, now - work.item.at)))
}
