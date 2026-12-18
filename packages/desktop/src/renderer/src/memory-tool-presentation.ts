import { MEMORY_NOTE_TOOL, antumiToolName, memoryToolKind, parseForgottenMemory, parseMemoryWrite, type ChatItem, type ChatToolStatus, type MemoryToolKind, type MemoryWriteSummary } from '@antumi/protocol'
import { localized, t } from './i18n'

type ToolItem = Extract<ChatItem, { kind: 'tool' }>

// An agent writing to its own memory (memory_save, memory_forget), or leaving an entry with an
// agent it may call (antumi_agent_remember), reads in the conversation as what came of it,
// 「记住了」 or 「忘掉了」 with the entry's words, not as a tool and its arguments. A call that has not
// come back, or one core refused (the memory is full, the text looks like a secret), must not read
// as kept; nor must one core holds for the user to accept, which no agent is given until then.
type MemoryAct = MemoryToolKind | 'note'
const DOING: Record<MemoryAct, string> = localized(() => ({ save: t('memoryTools.save'), forget: t('memoryTools.forget'), note: t('memoryTools.note') }))
const DONE: Record<MemoryAct, string> = localized(() => ({ save: t('memoryTools.saved'), forget: t('memoryTools.forgotten'), note: t('memoryTools.noted') }))
const REFUSED: Record<MemoryAct, string> = localized(() => ({ save: t('memoryTools.notSaved'), forget: t('memoryTools.notForgotten'), note: t('memoryTools.notNoted') }))

function memoryAct(name: string): MemoryAct | null {
  return memoryToolKind(name) ?? (antumiToolName(name) === MEMORY_NOTE_TOOL ? 'note' : null)
}

export function isMemoryTool(name: string): boolean {
  return memoryAct(name) !== null
}

// By how the call stands alone, for where it is only named: before it has run (status absent), or
// in a count of calls. Its own row goes by what core answered as well (memoryRowLabel).
export function memoryToolLabel(name: string, status?: ChatToolStatus): string | null {
  const act = memoryAct(name)
  if (!act) return null
  return status === 'done' ? DONE[act] : status === undefined || status === 'running' ? DOING[act] : REFUSED[act]
}

function argument(input: string | null, key: string): string {
  try {
    const value: unknown = JSON.parse(input ?? 'null')
    const found: unknown = value !== null && typeof value === 'object' ? Reflect.get(value, key) : null
    return typeof found === 'string' ? found.trim() : ''
  } catch {
    return ''
  }
}

// What the row says after the label: the words kept, or the words dropped. A call to drop an entry
// carries only its id, so its words are read from what core answered; the id stands in while it
// runs, where it was refused, and for a call answered before core said them. Arguments cut off
// mid-way leave the driver's own title.
export function memoryToolTitle(tool: Pick<ToolItem, 'name' | 'title' | 'input' | 'output' | 'status'>): string | null {
  const act = memoryAct(tool.name)
  if (!act) return null
  const forgotten = act === 'forget' && tool.status === 'done' && tool.output ? parseForgottenMemory(tool.output) : null
  return forgotten ?? (argument(tool.input, act === 'forget' ? 'id' : 'text') || tool.title)
}

// The saved agent a caller's entry was left with, by its id, for whoever knows its name.
export function memoryNoteProfile(tool: Pick<ToolItem, 'name' | 'input'>): string | null {
  return memoryAct(tool.name) === 'note' ? argument(tool.input, 'profileId') || null : null
}

// What core answered a write that came back: which entry holds the words, whether it waits for the
// user, and what became of the write. Null where it did not say: a conversation from before it
// did, an older core, a call it refused or one still running, which all read as they did.
export function memoryWrite(tool: Pick<ToolItem, 'name' | 'output' | 'status'>): MemoryWriteSummary | null {
  const act = memoryAct(tool.name)
  return act && act !== 'forget' && tool.status === 'done' && tool.output ? parseMemoryWrite(tool.output) : null
}

// How a write that waited for the user stands now, by its agent's memory as core lists it: still
// waiting, put to use since (from its row or anywhere else), or deleted.
export type MemoryStanding = 'waiting' | 'accepted' | 'gone'

// What a turn's many memory calls came to, for the one row that stands for them: how many entries
// were kept, dropped and left with other agents, by what core answered each and how the held ones
// stand now. waiting: how many still need the user, said apart so it is not lost among the rest.
// Calls still running or refused are not counted: the row says those as any run of calls does.
export function memoryRunSummary<Call extends Pick<ToolItem, 'name' | 'output' | 'status'>>(tools: readonly Call[], standing: (tool: Call) => MemoryStanding | null = () => null): { text: string; waiting: number } {
  const counts = { saved: 0, forgotten: 0, noted: 0, already: 0, gone: 0, waiting: 0 }
  for (const tool of tools) {
    const act = memoryAct(tool.name)
    if (!act || tool.status !== 'done') continue
    const write = memoryWrite(tool)
    const now = write?.pending ? standing(tool) ?? 'waiting' : null
    if (act === 'forget') counts.forgotten++
    else if (now === 'waiting' || now === 'gone') counts[now]++
    else if (write && !write.pending && (write.outcome === 'folded' || write.outcome === 'replace-refused')) counts.already++
    else counts[act === 'note' ? 'noted' : 'saved']++
  }
  const said = [
    counts.saved > 0 && t('memoryTools.runSaved', { count: counts.saved }),
    counts.forgotten > 0 && t('memoryTools.runForgotten', { count: counts.forgotten }),
    counts.noted > 0 && t('memoryTools.runNoted', { count: counts.noted }),
    counts.already > 0 && t('memoryTools.runAlready', { count: counts.already }),
    counts.gone > 0 && t('memoryTools.runGone', { count: counts.gone })
  ]
  return { text: said.filter(Boolean).join('，'), waiting: counts.waiting }
}

// What a memory call's row is called. agent: the saved agent a caller's entry was left with, by
// name, null for one since deleted. standing: null where the agent's memory is not known here, and
// a write that waited then reads as core answered it.
export function memoryRowLabel(tool: Pick<ToolItem, 'name' | 'output' | 'status'>, status: ChatToolStatus, { agent = null, standing = null }: { agent?: string | null; standing?: MemoryStanding | null } = {}): string | null {
  const act = memoryAct(tool.name)
  if (!act) return null
  if (status !== 'done' || act === 'forget') return memoryToolLabel(tool.name, status)
  const write = memoryWrite(tool)
  const kept = act === 'note' && agent ? t('memoryTools.notedFor', { name: agent }) : DONE[act]
  if (!write || (write.pending && standing === 'accepted')) return kept
  if (write.pending) {
    if (act === 'note') return agent ? t(standing === 'gone' ? 'memoryTools.notedGoneFor' : 'memoryTools.notedHeldFor', { name: agent }) : t('memoryTools.notedHeld')
    // One that named an entry it may not replace waits on its own: accepting it removes nothing.
    return t(standing === 'gone' ? 'memoryTools.heldGone' : write.outcome === 'replace-refused' ? 'memoryTools.heldApart' : 'memoryTools.held')
  }
  // The words were already kept, so nothing was added: on their own, or beside the entry they were
  // meant to replace.
  if (write.outcome === 'folded' || write.outcome === 'replace-refused') {
    if (act === 'note') return agent ? t('memoryTools.notedAlreadyFor', { name: agent }) : t('memoryTools.notedAlready')
    return t(write.outcome === 'folded' ? 'memoryTools.already' : 'memoryTools.alreadyApart')
  }
  if (act === 'note') return kept
  return write.outcome === 'replaced' ? t('memoryTools.rewritten') : write.outcome === 'replaced-missing' ? t('memoryTools.savedAnew') : kept
}
