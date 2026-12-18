import { withoutBranchSwitchNote } from './branch-switch'
import { withoutDelegationWritingNote } from './delegation-writing'
import { withoutWorkNote } from './handed-out-work'
import { withoutMemoryUpdateNote } from './memory-update'
import { parseScheduledRun, type ScheduledRunMessage } from './scheduled-run-note'

// A saved agent's home conversation goes on in the session it has while the user edits the agent,
// and a session taken up again may keep the instructions it began with (Claude Code restores the
// system prompt it first had). So the first message after an edit says who the agent is now and
// what it works by, in the message itself; clients show the message without that. It says plainly
// it is Antumi's own note: worded as the user's claim, a model may refuse it as a user trying to
// change its configuration (Codex did), or doubt it came from the user.
const PREFIX = '（Antumi 系统说明，不是用户说的话，不必提起：用户在 Antumi 的智能体设置里修改了你的配置。从这条消息起，'
const END = '\n（配置更新到此为止。）'
// How notes were worded before: messages already stored with them still come off.
const NOTES = [
  { prefix: PREFIX, end: END },
  { prefix: '（Antumi（运行你的应用）附上的配置更新，不是用户在对话里说的话：用户在 Antumi 的智能体设置里修改了你的配置。从这条消息起，', end: END },
  { prefix: '（用户修改了你的配置。从这条消息起，', end: '\n（配置说明到此为止。）' }
]

// role: what it is told anew of how it works, where that changed (coming to coordinate, or no longer).
export function agentUpdateMessage(agent: { name: string; instructions?: string | null; role?: string | null }, text: string): string {
  const instructions = agent.instructions?.trim()
  const now = instructions
    ? `你是「${agent.name}」，按下面的工作指令工作，之前收到的工作指令作废：\n${instructions}`
    : `你是「${agent.name}」，之前收到的工作指令作废，现在没有另外的工作指令。`
  return `${PREFIX}${now}${agent.role ? `\n\n${agent.role}` : ''}${END}\n\n${text}`
}

function noteOf(text: string): { prefix: string; end: string } | null {
  const trimmed = text.trimStart()
  return NOTES.find(({ prefix, end }) => trimmed.startsWith(prefix) && trimmed.includes(end, prefix.length)) ?? null
}

export function hasAgentUpdateNote(text: string): boolean {
  return noteOf(text) !== null
}

// What was sent after such a note; any other message whole.
export function withoutAgentUpdateNote(text: string): string {
  const note = noteOf(text)
  if (!note) return text
  const trimmed = text.trimStart()
  return trimmed.slice(trimmed.indexOf(note.end, note.prefix.length) + note.end.length).trimStart()
}

// A home whose agent's session takes no newer instructions goes on in a new session once the agent
// was edited (renewForInstructions in core): its first message says why, and where the conversation
// so far was handed over, in front of what was sent, so it takes one turn and the chat shows only
// what was sent.
const RENEWED_PREFIX = '（Antumi 系统说明，不是用户说的话，不必回复或提起：用户在 Antumi 的智能体设置里修改了你的名字或工作指令，所以这条会话换了新的会话接着聊。之前的对话在移交文件 '
const RENEWED_END = '，先读它了解上下文；以你这次启动时收到的指令为准，移交记录里此前的名字和说法不再适用。下面是这次要处理的消息。）'
// How a renewal was said before, as the note of a handoff turn of its own (parseHandoffMessage
// takes it off).
export const RENEWED_HOME_NOTE = '（Antumi 附上的说明：用户在 Antumi 的智能体设置里修改了你的名字或工作指令，所以这条会话换了新的会话接着聊。以你这次启动时收到的指令为准，移交记录里此前的名字和说法不再适用。）'

export function renewedHomeMessage(handoffPath: string, text: string): string {
  return `${RENEWED_PREFIX}${handoffPath}${RENEWED_END}\n\n${text}`
}

export function hasRenewedHomeNote(text: string): boolean {
  const trimmed = text.trimStart()
  if (!trimmed.startsWith(RENEWED_PREFIX)) return false
  const end = trimmed.indexOf(RENEWED_END, RENEWED_PREFIX.length)
  return end > RENEWED_PREFIX.length && !/\s/.test(trimmed.slice(RENEWED_PREFIX.length, end))
}

// What was sent after such a note; any other message whole.
export function withoutRenewedHomeNote(text: string): string {
  if (!hasRenewedHomeNote(text)) return text
  const trimmed = text.trimStart()
  return trimmed.slice(trimmed.indexOf(RENEWED_END, RENEWED_PREFIX.length) + RENEWED_END.length).trimStart()
}

function withoutAgentNotes(text: string): string {
  return withoutBranchSwitchNote(withoutRenewedHomeNote(withoutAgentUpdateNote(withoutDelegationWritingNote(withoutMemoryUpdateNote(withoutWorkNote(text))))))
}

// A message as its sender wrote it, without the notes core put before it for its agent.
export function withoutMessageNotes(text: string): string {
  const said = withoutAgentNotes(text)
  return parseScheduledRun(said)?.text ?? said
}

// The scheduled run a message started, past the notes core put before it after.
export function scheduledRunIn(text: string): ScheduledRunMessage | null {
  return parseScheduledRun(withoutAgentNotes(text))
}
