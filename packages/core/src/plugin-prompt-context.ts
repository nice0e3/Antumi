import {
  isLocked, promptMatcher, promptMatches, PROMPT_CONTEXT_MESSAGE_LIMIT, PROMPT_MATCH_CHARS,
  type ChatReference, type PluginPromptContextAnswer, type PromptMatcher
} from '@antumi/protocol'
import { EventBreaker } from './plugin-event-queue'
import { pluginContextBlocker, type PluginSendTarget } from './plugin-conversations'
import type { PluginRateLimits } from './plugin-rate-limits'
import type { PluginPromptContextTarget } from './plugin-service'

export const PROMPT_CONTEXT_MS = 3000
export const MAX_PROMPT_CONTEXT_PLUGINS = 3
// Sends retried with the same ref get what the first was given, rather than asking again.
const REMEMBERED_SENDS = 64
// An agent's slash command takes the rest of the message as its arguments: nothing is added to one.
const SLASH_COMMAND = /^\/[A-Za-z][\w:.-]*(?:\s|$)/

export type PromptContextDeps = {
  targets(): PluginPromptContextTarget[]
  ask(id: string, conversationId: string, text: string, signal: AbortSignal): Promise<PluginPromptContextAnswer>
  // Throws when there is none.
  conversation(id: string): PluginSendTarget
  limits: Pick<PluginRateLimits, 'take'>
  // Keeps the text as pasted text of the conversation's (AttachmentStore.putText), returning its path.
  putText(conversationId: string, text: Uint8Array): Promise<string>
  // Whose prompt context is paused changed: the plugin listing carries it.
  changed(): void
  now?: () => number
  log?: (line: string) => void
}
// What goes after the user's text, with its references' offsets from the start of it.
export type PromptAddition = { text: string; references: ChatReference[] }
type Entry = PluginPromptContextTarget & { matcher: PromptMatcher }

const END = '补充的上下文到此为止。）'
// Until none is left: taking one out may join the text around it into another.
function withoutEnd(text: string): string {
  let rest = text
  while (rest.includes(END)) rest = rest.replaceAll(END, '')
  return rest
}
// A name or title in the block's first line: on that line, inside its 「」, with no end of its own.
function inHeader(text: string): string {
  return withoutEnd(text.replace(/[「」]/g, '')).replace(/\s+/g, ' ').trim()
}
// What the agent reads of one plugin's context: delimited, said to be Antumi's and not the user's.
// Nothing the plugin gives (its name, the title, the text) can close the block early.
export function promptContextBlock(plugin: string, title: string | undefined, text: string): string {
  const heading = title ? inHeader(title) : ''
  return `（插件「${inHeader(plugin)}」补充的上下文${heading ? `「${heading}」` : ''}，由 Antumi 附上，不是用户说的话：\n${withoutEnd(text)}\n${END}`
}

// The user's message with what was added after it, their own text and references as they were.
export function withPromptAddition(text: string, references: readonly ChatReference[] | undefined, addition: PromptAddition): { text: string; references: ChatReference[] } {
  const shift = text.length
  return {
    text: text + addition.text,
    references: [...references ?? [], ...addition.references.map((reference) => ({ ...reference, start: reference.start + shift, end: reference.end + shift }))]
  }
}

// Context plugins add to a message a person sends (docs/PLUGIN-SYSTEM-PLAN.md, 发送前补充上下文).
// The send path asks prepare first: with no plugin declaring promptContext that is one length
// check; otherwise one pass of the precompiled matchers over the message's start, and only a match
// goes further. At most three plugins are asked, together, for at most PROMPT_CONTEXT_MS.
export class PluginPromptContext {
  private entries: Entry[] = []
  private readonly breakers = new Map<string, EventBreaker>()
  private readonly recent = new Map<string, Promise<PromptAddition | null>>()
  private readonly now: () => number
  private readonly log: (line: string) => void

  constructor(private readonly deps: PromptContextDeps) {
    this.now = deps.now ?? Date.now
    this.log = deps.log ?? ((line) => console.error(`[antumi-core] ${line}`))
  }

  // For when the plugins change, not on each message. In a stable order: by plugin id.
  rebuild(): void {
    const entries: Entry[] = []
    for (const target of this.deps.targets()) {
      try { entries.push({ ...target, matcher: promptMatcher(target.declaration.match) }) }
      catch (error) { this.log(`plugin ${target.id}: its prompt context match is refused: ${error instanceof Error ? error.message : String(error)}`) }
    }
    this.entries = entries.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  }

  get size(): number { return this.entries.length }

  paused(id: string): { error: string; at: number } | null { return this.breakers.get(id)?.paused ?? null }

  // Turned on again, updated, or resumed by the user: asked again from a clean slate.
  reset(id: string): void { this.breakers.get(id)?.reset() }

  // Null at once when nothing is to be added: no plugin declares promptContext, none matches, or the
  // conversation is not one a plugin could send into. Otherwise what to add, never later than
  // PROMPT_CONTEXT_MS. ref: the message's, so a retried send is not asked about twice; references:
  // its own, where one that is context already added means it is being sent again (edited, say).
  prepare(conversationId: string, text: string, ref?: string, references?: readonly ChatReference[]): Promise<PromptAddition | null> | null {
    if (this.entries.length === 0) return null
    const key = ref === undefined ? null : `${conversationId}\n${ref}`
    const earlier = key === null ? undefined : this.recent.get(key)
    if (earlier) return earlier
    if (SLASH_COMMAND.test(text) || references?.some((reference) => reference.target.kind === 'file' && reference.target.pasted?.origin?.context)) return null
    const head = text.length > PROMPT_MATCH_CHARS ? text.slice(0, PROMPT_MATCH_CHARS) : text
    let lowered: string | undefined
    const lower = () => (lowered ??= head.toLowerCase())
    const matched = this.entries.filter((entry) => !this.breakers.get(entry.id)?.paused && promptMatches(entry.matcher, head, lower))
    if (matched.length === 0) return null
    let conversation: PluginSendTarget
    try { conversation = this.deps.conversation(conversationId) } catch { return null }
    // As the host's conversations.send refuses it (no chat platform's or managed member's), but a
    // task's conversation is the user's own to write in.
    if (isLocked(conversation) || pluginContextBlocker(conversation)) return null
    const asked = matched.slice(0, MAX_PROMPT_CONTEXT_PLUGINS)
    if (matched.length > asked.length) this.log(`prompt context: ${matched.length} plugins matched a message, ${matched.slice(asked.length).map((entry) => entry.id).join(', ')} not asked`)
    const pending = this.fetch(conversationId, text.length > PROMPT_CONTEXT_MESSAGE_LIMIT ? text.slice(0, PROMPT_CONTEXT_MESSAGE_LIMIT) : text, asked)
    if (key !== null) {
      this.recent.set(key, pending)
      if (this.recent.size > REMEMBERED_SENDS) this.recent.delete(this.recent.keys().next().value!)
    }
    return pending
  }

  private async fetch(conversationId: string, text: string, asked: readonly Entry[]): Promise<PromptAddition | null> {
    const answers = await Promise.all(asked.map((entry) => this.ask(entry, conversationId, text)))
    let added = ''
    const references: ChatReference[] = []
    for (const [index, answer] of answers.entries()) {
      const entry = asked[index]!
      if (!answer) continue
      let path: string
      try { path = await this.deps.putText(conversationId, Buffer.from(answer.text)) }
      catch (error) { this.log(`plugin ${entry.id}: its prompt context could not be kept: ${error instanceof Error ? error.message : String(error)}`); continue }
      // The block starts its own paragraph; the reference covers it whole, so clients show it as
      // the pasted text it is kept as.
      added += '\n\n'
      const start = added.length
      added += promptContextBlock(entry.name, answer.title, answer.text)
      references.push({
        start, end: added.length,
        target: { kind: 'file', path, relative: null, pasted: { lines: answer.text.split('\n').length, origin: { plugin: entry.id, title: answer.title ?? entry.declaration.label, context: true } } }
      })
    }
    return added ? { text: added, references } : null
  }

  // A timeout or an error adds nothing and counts toward pausing it; an empty answer adds nothing.
  private async ask(entry: Entry, conversationId: string, text: string): Promise<{ title?: string; text: string } | null> {
    try { this.deps.limits.take(entry.id, 'promptContext') }
    catch (error) { this.log(`plugin ${entry.id}: prompt context skipped: ${error instanceof Error ? error.message : String(error)}`); return null }
    let breaker = this.breakers.get(entry.id)
    if (!breaker) this.breakers.set(entry.id, breaker = new EventBreaker())
    const signal = AbortSignal.timeout(PROMPT_CONTEXT_MS)
    // However the call goes, the send waits no longer than the signal.
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`没有在 ${PROMPT_CONTEXT_MS / 1000} 秒内补充上下文`)), PROMPT_CONTEXT_MS) })
    try {
      const answer = await Promise.race([this.deps.ask(entry.id, conversationId, text, signal), late])
      breaker.success()
      return answer && answer.text.trim() ? answer : null
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.log(`plugin ${entry.id} failed prompt context: ${message}`)
      if (breaker.failure(message, this.now())) {
        this.log(`plugin ${entry.id}: prompt context paused after repeated failures`)
        this.deps.changed()
      }
      return null
    } finally { clearTimeout(timer) }
  }
}
