import { t } from './i18n'
import { CHAT_COMMAND_ARGUMENTS, commandMatches, commandOf, type ChatCommand, type SavedChatCommand } from '@antumi/protocol'
import { isInside } from './terminal-commands'

// A command the composer offers: the user's own, which it expands into the input, or the agent's,
// which goes to the agent as typed.
export type CommandEntry =
  | { source: 'antumi'; name: string; description: string; argumentHint: string | null; command: SavedChatCommand }
  | (ChatCommand & { source: 'agent'; kind: 'command' | 'skill' })

export function antumiEntries(commands: readonly SavedChatCommand[], projectPaths: readonly string[]): CommandEntry[] {
  return commands
    .filter((command) => command.projectPath === null || projectPaths.some((project) => isInside(project, command.projectPath ?? '')))
    .map((command) => ({
      source: 'antumi',
      name: command.name,
      description: command.description || command.prompt.split('\n')[0] || '',
      argumentHint: takesArguments(command) ? t('chatCommands.arguments') : null,
      command
    }))
}

// The pinned ones a conversation on these projects shows above its composer, in the order pinned.
export function pinnedCommands(commands: readonly SavedChatCommand[], projectPaths: readonly string[]): SavedChatCommand[] {
  return antumiEntries(commands.filter((command) => command.pinnedAt != null), projectPaths)
    .flatMap((entry) => entry.source === 'antumi' ? [entry.command] : [])
    .sort((a, b) => (a.pinnedAt ?? 0) - (b.pinnedAt ?? 0))
}

export function agentEntries(commands: readonly ChatCommand[], builtIn: readonly ChatCommand[] = []): CommandEntry[] {
  return commands.map((command) => ({
    ...command,
    argumentMode: command.argumentMode ?? builtIn.find((entry) => entry.name === command.name)?.argumentMode,
    source: 'agent',
    kind: command.kind ?? 'command'
  }))
}

export function isAgentCommand(text: string, entries: readonly CommandEntry[]): boolean {
  const input = commandOf(text)
  return input !== null && entries.some((entry) => entry.source === 'agent' && commandMatches(entry, input))
}

// Drafts only complete names; skills always wait for the user's task before being sent.
export function commandSelection(entry: CommandEntry, complete: boolean, prefix: '/' | '$' = '/'): { text: string; send: boolean } {
  // One that runs a plugin command is run as typed, as a lone agent command is sent; Tab leaves room for words.
  if (entry.source === 'antumi' && entry.command.run && !complete) return { text: `/${entry.name}`, send: true }
  if (complete || (entry.source === 'antumi' && entry.argumentHint) || (entry.source === 'agent' && entry.kind === 'skill')) {
    return { text: `${prefix}${entry.name} `, send: false }
  }
  return entry.source === 'antumi'
    ? { text: expandPrompt(entry.command.prompt, ''), send: false }
    : { text: `/${entry.name}`, send: true }
}

export function takesArguments(command: Pick<SavedChatCommand, 'prompt'>): boolean {
  return command.prompt.includes(CHAT_COMMAND_ARGUMENTS)
}

export type CommandRange = { start: number; end: number; query: string; leadingSlash: boolean }

// The /name or $name the caret is in: at the start of the input or after whitespace, so URLs, paths like
// /tmp/rev, @/path mentions and prose like 前端/后端 stay literal. Only up to the caret is replaced
// so text to the right stays put.
export function commandRange(
  text: string,
  caret: number = text.length,
  mentions: readonly { start: number; end: number }[] = []
): CommandRange | null {
  const end = Math.max(0, Math.min(caret, text.length))
  const match = /(?:^|\s)[/$]([^\s/$]*)$/.exec(text.slice(0, end))
  if (!match) return null
  const query = match[1] ?? ''
  const start = end - query.length - 1
  if (mentions.some((mention) => mention.start < end && mention.end > start)) return null
  return { start, end, query, leadingSlash: start === 0 && text[0] === '/' }
}

export function commandQuery(
  text: string,
  caret: number = text.length,
  mentions: readonly { start: number; end: number }[] = []
): string | null {
  return commandRange(text, caret, mentions)?.query ?? null
}

// Only a leading / offers commands. Other triggers complete a native $skill mention.
export function offeredCommands(entries: readonly CommandEntry[], range: CommandRange): CommandEntry[] {
  return range.leadingSlash ? [...entries] : entries.filter((entry) => entry.source === 'agent' && entry.kind === 'skill' && entry.inline === true)
}

// Replace only the active /query, adding spaces around it where neighboring text would run into it,
// and put the caret past the trailing space so a second / can follow immediately.
export function insertCommand(text: string, range: CommandRange, inserted: string): {
  from: number
  to: number
  insert: string
  text: string
  caret: number
} {
  const before = text.slice(0, range.start)
  const after = text.slice(range.end)
  const lead = before !== '' && !/\s$/.test(before) ? ' ' : ''
  const trailingSpace = inserted.endsWith(' ')
  const body = trailingSpace ? inserted.slice(0, -1) : inserted
  const hasHorizontalSpace = /^[ \t]/.test(after)
  const gap = trailingSpace ? (hasHorizontalSpace ? '' : ' ') : (after !== '' && !/^\s/.test(after) ? ' ' : '')
  const insert = lead + body + gap
  const caret = range.start + lead.length + body.length + (trailingSpace || gap !== '' ? 1 : 0)
  return { from: range.start, to: range.end, insert, text: before + insert + after, caret }
}

// Names that start with the query first, then names with it inside, then descriptions with it;
// each source keeps its own order.
export function matchCommands(entries: readonly CommandEntry[], query: string): CommandEntry[] {
  const needle = query.toLowerCase()
  const rank = (entry: CommandEntry) => {
    const name = entry.name.toLowerCase()
    if (name.startsWith(needle)) return 0
    if (name.includes(needle)) return 1
    return needle && entry.description.toLowerCase().includes(needle) ? 2 : -1
  }
  return entries
    .map((entry, index) => ({ entry, index, rank: rank(entry) }))
    .filter((each) => each.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((each) => each.entry)
}

// A prompt with what followed the command's name in place of $ARGUMENTS, or after it when it has none.
export function expandPrompt(prompt: string, args: string): string {
  const typed = args.trim()
  if (prompt.includes(CHAT_COMMAND_ARGUMENTS)) return prompt.split(CHAT_COMMAND_ARGUMENTS).join(typed).trim()
  return typed ? `${prompt}\n\n${typed}` : prompt
}

// The user's own command a message names, with what follows it: `/name args`.
export function typedAntumiCommand(text: string, entries: readonly CommandEntry[]): { command: SavedChatCommand; args: string } | null {
  const input = commandOf(text)
  if (!input) return null
  const name = input.name.toLowerCase()
  const entry = entries.find((each) => each.source === 'antumi' && each.name.toLowerCase() === name)
  return entry?.source === 'antumi' ? { command: entry.command, args: input.args } : null
}

// The slash command a message names when it runs a plugin command rather than expanding a prompt.
export function typedRunCommand(text: string, entries: readonly CommandEntry[]): { pluginId: string; run: string; name: string; args: string } | null {
  const typed = typedAntumiCommand(text, entries)
  const { run, pluginId } = typed?.command ?? {}
  return typed && run && pluginId ? { pluginId, run, name: typed.command.name, args: typed.args } : null
}
