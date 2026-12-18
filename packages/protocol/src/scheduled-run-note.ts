// What a scheduled run is told first: it starts with nobody there to answer.
export const UNATTENDED_NOTE = '这是我预约的无人值守运行，现在没有人能回答你：不要停下来等我确认，直接做下去；做完后运行相关的检查和测试，总结做了什么、还有什么没做。遇到必须由我决定的问题，写清楚问题和你的建议后停下。'
// For a run of an agent the user holds to a mode that asks: what it asks waits for them.
export const UNATTENDED_WAITS_NOTE = '这是我预约的运行，我现在不一定在：需要我确认的操作照常提出，我回来后处理，不要为了绕开确认换一种做法；做完后运行相关的检查和测试，总结做了什么、还有什么没做。'
// For a run asked to only look (a routine's 这次只读, a patrol): said after the note above, which it narrows.
export const LOOK_ONLY_NOTE = '这次只看不改：只阅读、检查和汇报，可以运行不改动项目的命令，不要修改、新建或删除文件，也不要提交或运行会写入项目的命令；需要改的写进总结，由我决定。'

// A routine's run names the routine before the note, so a client can say which one sent it.
const ROUTINE_PREFIX = '（定时任务「'
const ROUTINE_END = '」）'
const NOTES = [UNATTENDED_NOTE, UNATTENDED_WAITS_NOTE]

export function scheduledRunMessage(note: string, text: string, routine?: string | null): string {
  return `${routine ? `${ROUTINE_PREFIX}${routine}${ROUTINE_END}` : ''}${note}\n\n${text}`.trim()
}

// routine: the routine's title, null for a run from before titles or of a one-off schedule.
// note: what the agent was told, for a client to show on demand. text: what the run asked.
export type ScheduledRunMessage = { routine: string | null; note: string; text: string }

export function parseScheduledRun(message: string): ScheduledRunMessage | null {
  const trimmed = message.trimStart()
  let routine: string | null = null
  let rest = trimmed
  if (trimmed.startsWith(ROUTINE_PREFIX)) {
    const end = NOTES.map((note) => trimmed.indexOf(`${ROUTINE_END}${note}`, ROUTINE_PREFIX.length)).filter((at) => at > ROUTINE_PREFIX.length)
    if (end.length === 0) return null
    const at = Math.min(...end)
    routine = trimmed.slice(ROUTINE_PREFIX.length, at)
    rest = trimmed.slice(at + ROUTINE_END.length)
  }
  const said = NOTES.find((note) => rest.startsWith(note))
  if (!said) return null
  const note = rest.startsWith(LOOK_ONLY_NOTE, said.length) ? said + LOOK_ONLY_NOTE : said
  const after = rest.slice(note.length)
  // The note is the whole message, or a paragraph of its own: never the start of something the user wrote.
  if (after && !after.startsWith('\n\n')) return null
  return { routine, note, text: after.trimStart() }
}
