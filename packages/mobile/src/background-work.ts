import { isSubagent, type ChatItem } from '@antumi/protocol'

// What the agent left working in the background, as the computer's working line lists it:
// subagents it sent off, and commands it left running past their turn.

type Tool = Extract<ChatItem, { kind: 'tool' }>

// Running subagents and background commands, oldest first.
export function backgroundWork(items: readonly ChatItem[]): Tool[] {
  return items.filter((item): item is Tool => item.kind === 'tool' && item.status === 'running' && (isSubagent(item.name) || Boolean(item.background)))
}

// What the chat can stop on its own, apart from the turn, while it still runs.
export function canStop(tool: Tool): boolean {
  return Boolean(tool.stoppable) && tool.status === 'running'
}

// A computer that lets this phone stop it, and a phone that operates.
export function backgroundStoppable(features: readonly string[], operate: boolean): boolean {
  return operate && features.includes('mobile-background')
}

// What the agent said the work is (a command's description, a subagent's task), else its title.
export function backgroundLabel(tool: Tool): string {
  return tool.description?.trim() || tool.title
}

// A command as people read it: without the env it starts under, the variables set ahead of it, and
// where its output goes, which the agent adds to run it in the background.
export function bareCommand(command: string): string {
  return (command.trim().split('\n')[0] ?? '')
    .replace(/^env(?:\s+(?:-u\s+\S+|-\S+))*\s+/, '')
    .replace(/^(?:\w+=(?:'[^']*'|"[^"]*"|\S*)\s+)+/, '')
    .replace(/\s+(?:\d?>>?|&>)\s*\S+/g, '')
    .replace(/\s*&\s*$/, '')
    .trim()
}

// The stops still waiting for their work to report stopped: one whose work no longer runs is done.
export function stillStopping(stopping: ReadonlySet<string>, work: readonly Tool[]): Set<string> {
  return new Set(work.filter((tool) => stopping.has(tool.id)).map((tool) => tool.id))
}
