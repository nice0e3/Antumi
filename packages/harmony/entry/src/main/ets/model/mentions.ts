import { recordOrNull, recordsOf, textOf, textOrNull } from '../link/json'
import type { JsonValue } from '../link/json'

// A slash command the agent offers in its chat, or one of its skills.
export interface AgentCommand {
  name: string
  description: string
  // What it takes after its name, or null when it takes nothing.
  argumentHint: string | null
  skill: boolean
  inline?: boolean
}

// What an @ or a / at the caret in the input offers, as the desktop's composer has them
// (chat-mentions.ts, chat-commands.ts): files and folders of the conversation's projects, the
// agents and teams it may call, the agent's own commands and skills, the user's own commands. A
// pick goes into the text as the agent reads it, at once: the phone's input is plain text, with no
// chips standing for what is written out on sending.

// Agents that read @path themselves, attaching the file (protocol's capabilities.pathMentions);
// the rest get the path to read. Checked against the descriptors in the tests.
const PATH_MENTIONS: string[] = ['claude', 'gemini']

export function readsPathMentions(agent: string): boolean {
  return PATH_MENTIONS.indexOf(agent) >= 0
}

// The @word or /word the caret is in, and where it runs: an @ not right after a letter, digit, dot
// or dash (me@host is no mention; 看看@README is one), a / at the start or following whitespace.
export interface Trigger {
  // Only a leading slash offers saved and native commands.
  leadingSlash: boolean
  kind: string
  start: number
  end: number
  query: string
}

export function triggerAt(text: string, caret: number): Trigger | null {
  const end = Math.max(0, Math.min(caret, text.length))
  const before = text.slice(0, end)
  const command = /(?:^|\s)[/$]([^\s/$]*)$/.exec(before)
  const match = command ?? /(?:^|[^\w.-])@(\S*)$/.exec(before)
  if (match === null) return null
  const query = match[1] ?? ''
  const start = end - query.length - 1
  return { kind: command === null ? 'mention' : 'command', leadingSlash: start === 0 && before[0] === '/', start, end, query }
}

export interface Suggestion {
  // file, directory, agent, squad, command, skill or saved
  kind: string
  // What the list shows, and under it.
  name: string
  detail: string
  // What the pick puts in place of the @word or /word.
  text: string
  // A saved command that takes what follows its name: the name goes in, for the rest to be typed.
  takesArguments: boolean
}

interface Ranked {
  pick: Suggestion
  index: number
  rank: number
}

// Names that start with the query first, then names with it inside, then details with it.
export function rankPicks(picks: Suggestion[], query: string): Suggestion[] {
  const needle = query.toLowerCase()
  const rank = (pick: Suggestion): number => {
    const name = pick.name.toLowerCase()
    if (name.startsWith(needle)) return 0
    if (name.indexOf(needle) >= 0) return 1
    return needle.length > 0 && pick.detail.toLowerCase().indexOf(needle) >= 0 ? 2 : -1
  }
  const ranked: Ranked[] = []
  picks.forEach((pick: Suggestion, index: number) => {
    const at = rank(pick)
    if (at >= 0) ranked.push({ pick: pick, index: index, rank: at } as Ranked)
  })
  ranked.sort((a: Ranked, b: Ranked) => a.rank - b.rank || a.index - b.index)
  return ranked.map((each: Ranked) => each.pick)
}

// A file's or folder's mention as the agent reads it: @path for one that attaches it, the bare
// path (in backticks when it has a space) for the rest; inside the working folder, the shorter path.
export function pathText(path: string, relative: string | null, directory: boolean, agent: string): string {
  const shown = relative !== null ? relative : path
  const written = directory ? `${shown}/` : shown
  const spaced = /\s/.test(written)
  if (readsPathMentions(agent)) return spaced ? `@"${written}"` : `@${written}`
  // A bare root file could otherwise run as a slash command in the phone's plain-text input.
  const slashWord = /^\/[^\s/]+$/.test(written)
  return spaced || slashWord ? `\`${written}\`` : written
}

// A team's mention: the link core reads as that team (antumi://squad/<id>), labelled @name.
export function squadText(id: string, name: string): string {
  const label = `@${name}`.replace(/\s+/g, ' ').trim().replace(/[\\[\]<>*_]/g, (mark: string) => `\\${mark}`)
  return `[${label}](antumi://squad/${id})`
}

// The input with [start, end) replaced by a pick's text, set apart by a space from what runs into
// it on either side (Claude takes @path up to the next space), and where the caret goes: past the
// space after it.
export interface Placed {
  text: string
  caret: number
}

export function placePick(text: string, trigger: Trigger, inserted: string): Placed {
  const before = text.slice(0, trigger.start)
  const lead = before.length === 0 || /\s$/.test(before) ? before : `${before} `
  const after = text.slice(trigger.end)
  const spaced = /^\s/.test(after) ? after : ` ${after}`
  return { text: lead + inserted + spaced, caret: lead.length + inserted.length + 1 }
}

export function placeSuggestion(text: string, trigger: Trigger, pick: Suggestion): Placed {
  if (pick.kind === 'saved' && !pick.takesArguments && trigger.start === 0 && trigger.end === text.length) {
    return { text: pick.text, caret: pick.text.length }
  }
  return placePick(text, trigger, pick.text)
}

// A saved command's prompt with what followed its name in place of $ARGUMENTS, or after it.
export function expandPrompt(prompt: string, args: string): string {
  const typed = args.trim()
  if (prompt.indexOf('$ARGUMENTS') >= 0) return prompt.split('$ARGUMENTS').join(typed).trim()
  return typed.length > 0 ? `${prompt}\n\n${typed}` : prompt
}

export interface SavedCommand {
  name: string
  description: string
  prompt: string
  projectPath: string | null
}

export function commandPicks(trigger: Trigger, offered: AgentCommand[], saved: SavedCommand[]): Suggestion[] {
  const leading = trigger.leadingSlash
  const picks: Suggestion[] = []
  if (leading) {
    for (const command of saved) {
      const takes = command.prompt.indexOf('$ARGUMENTS') >= 0
      picks.push({ kind: 'saved', name: command.name, detail: command.description || command.prompt.split('\n')[0] || '',
        text: takes ? `/${command.name}` : command.prompt, takesArguments: takes })
    }
  }
  for (const command of offered) {
    if (leading || (command.skill && command.inline)) {
      picks.push({ kind: command.skill ? 'skill' : 'command', name: command.name, detail: command.description,
        text: `${leading ? '/' : '$'}${command.name}`, takesArguments: command.skill || command.argumentHint !== null })
    }
  }
  return rankPicks(picks, trigger.query)
}

// The user's own commands, offered where their project matches (or everywhere without one).
export function savedCommands(value: JsonValue | null, projectPaths: string[]): SavedCommand[] {
  const out: SavedCommand[] = []
  for (const record of recordsOf(value === null ? undefined : value)) {
    const name = textOrNull(record['name'])
    const prompt = textOrNull(record['prompt'])
    if (name === null || prompt === null) continue
    const project = textOrNull(record['projectPath'])
    if (project !== null) {
      const base = project.replace(/[\\/]+$/, '')
      if (!projectPaths.some((folder: string) => folder === base || folder.startsWith(base + '/') || folder.startsWith(base + '\\'))) continue
    }
    out.push({ name: name, description: textOf(record['description'], ''), prompt: prompt, projectPath: project })
  }
  return out
}

// A message that names one of the user's own commands, /name and what follows: its prompt, with
// that in place; null when it names none of them.
export function expandSaved(text: string, commands: SavedCommand[]): string | null {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (match === null) return null
  const name = (match[1] ?? '').toLowerCase()
  const command = commands.find((each: SavedCommand) => each.name.toLowerCase() === name)
  return command === undefined ? null : expandPrompt(command.prompt, match[2] ?? '')
}

// What a file search found, as picks.
export function filePicks(value: JsonValue | null, agent: string, cwd: string): Suggestion[] {
  const out: Suggestion[] = []
  for (const record of recordsOf(value === null ? undefined : value)) {
    const path = textOrNull(record['path'])
    const relative = textOrNull(record['relative'])
    const root = textOrNull(record['root'])
    if (path === null || relative === null) continue
    const directory = record['kind'] === 'directory'
    const slash = relative.lastIndexOf('/')
    const name = slash >= 0 ? relative.slice(slash + 1) : relative
    out.push({
      kind: directory ? 'directory' : 'file', name: directory ? `${name}/` : name, detail: slash >= 0 ? relative.slice(0, slash) : '',
      text: pathText(path, root === cwd ? relative : null, directory, agent), takesArguments: false
    })
  }
  return out
}

// The agents a conversation may call (agentCalls.targets), named as the user knows them.
export function agentPicks(value: JsonValue | null): Suggestion[] {
  const out: Suggestion[] = []
  for (const record of recordsOf(value === null ? undefined : value)) {
    const name = textOrNull(record['name'])
    if (name === null) continue
    out.push({ kind: 'agent', name: name, detail: textOf(record['description'], ''), text: `@${name}`, takesArguments: false })
  }
  return out
}

// The teams it may call (squadCalls.targets), each as its link.
export function squadPicks(value: JsonValue | null): Suggestion[] {
  const out: Suggestion[] = []
  for (const record of recordsOf(value === null ? undefined : value)) {
    const squad = recordOrNull(record['squad'])
    const id = squad === null ? null : textOrNull(squad['id'])
    const name = squad === null ? null : textOrNull(squad['name'])
    if (id === null || name === null || textOrNull(record['reason']) !== null) continue
    out.push({ kind: 'squad', name: name, detail: textOf(squad!['description'], ''), text: squadText(id, name), takesArguments: false })
  }
  return out
}
