import { useId, useRef, useState, type ReactNode } from 'react'
import { InfoTip } from './InfoTip'
import { MAX_MEMORY_CHARS, type AgentMemory, type AgentProfile } from '@antumi/protocol'
import { memoryAfter, memoryCount, memoryGroups, memoryNearlyFull, memoryProjectNames, memoryReplaced, memoryScopes, repeatedClick, saveAgentMemory, useAgentMemories, useAgentMemoriesProblem, withAccepted, writingNext } from '../agent-memories'
import { askConfirm } from '../confirm-dialog'
import { timeAgo } from '../conversation-state'
import { changeAgentMemories, loadAgentMemories, perform, selectConversation, useCore } from '../core-store'
import { t } from '../i18n'
import { MEMORY_ORIGIN_LABEL, chatDayAndTime } from '../labels'
import { useNow } from '../usage-format'
import { ChatPicker } from './ChatPicker'
import { PencilIcon, PlusIcon, TrashIcon } from './icons'
import { Toggle } from './SettingsControls'
import './agent-memories.css'

// What a saved agent remembers from one run to the next (docs/ARCHITECTURE.md, 智能体记忆), in its
// own page: core keeps it and is asked for each change at once, so nothing here waits for the
// editor's save. Entries waiting for the user come first, as they are the ones that need them.

// A picker's values are strings; what applies everywhere has no project to name.
const EVERYWHERE = ''

// One entry being written: a new one, or an existing one's words. Enter keeps it, as a line of
// text does; Escape leaves it as it was. onDraft: whether it now holds words not yet kept. held:
// another entry was asked for while it did, and it stayed open instead.
function MemoryForm({ profileId, memory, scopes, projectName, held, onDraft, onClose }: { profileId: string; memory: AgentMemory | null; scopes: readonly (string | null)[]; projectName: (project: string) => string; held: boolean; onDraft: (unsaved: boolean) => void; onClose: () => void }) {
  const fieldId = useId()
  const rpc = useCore((s) => s.rpc)
  const [text, setText] = useState(memory?.text ?? '')
  const [project, setProject] = useState<string | null>(memory?.project ?? null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const written = text.trim()
  const save = async () => {
    if (busy || !written) return
    setBusy(true)
    setProblem(null)
    const { problem: refused } = await saveAgentMemory(rpc, { profileId, ...(memory ? { id: memory.id } : {}), text: written, project })
    setBusy(false)
    if (refused) setProblem(refused)
    else onClose()
  }
  return <div className="agent-memory-form">
    <label className="visually-hidden" htmlFor={fieldId}>{t('AgentMemories.text')}</label>
    <textarea id={fieldId} className="input" rows={2} autoFocus disabled={busy} placeholder={t('AgentMemories.placeholder')} value={text} aria-invalid={problem ? true : undefined} aria-describedby={problem ? `${fieldId}-problem` : undefined}
      onFocus={(event) => event.currentTarget.setSelectionRange(text.length, text.length)}
      onChange={(event) => { setText(event.target.value); onDraft(event.target.value.trim() !== (memory?.text ?? '')) }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void save() }
        else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!busy) onClose() }
      }} />
    {problem && <p id={`${fieldId}-problem`} className="agent-memory-problem" role="alert">{problem}</p>}
    {held && !problem && <p className="agent-memory-held" role="status">{t('AgentMemories.unsavedFirst')}</p>}
    <div className="agent-memory-form-actions">
      {!memory && scopes.length > 1 && <ChatPicker label={t('AgentMemories.scope')} value={project ?? EVERYWHERE} placeholder="" size="large" placement="below" disabled={busy}
        options={scopes.map((scope) => scope === null ? { value: EVERYWHERE, label: t('AgentMemories.everywhere'), description: t('AgentMemories.everywhereDetail') } : { value: scope, label: projectName(scope), description: scope })}
        onChange={(value) => setProject(value === EVERYWHERE ? null : value)} />}
      <span className="agent-memory-length" data-over={written.length > MAX_MEMORY_CHARS || undefined}>{memoryCount(written.length)} / {memoryCount(MAX_MEMORY_CHARS)}</span>
      <button type="button" className="button ghost" disabled={busy} onClick={onClose}>{t('ChatCommandSettings.cancel')}</button>
      <button type="button" className="button" disabled={busy || !written} onClick={() => void save()}>{t(busy ? 'ProfileEditor.saving' : 'FileEditor.save')}</button>
    </div>
  </div>
}

// The conversation an entry was written in, to open; one since deleted stays named, and cannot.
function MemorySource({ conversationId }: { conversationId: string }) {
  const title = useCore((s) => s.conversations[conversationId]?.title ?? null)
  return <button type="button" className="link-button" disabled={title === null} title={title ?? t('AgentMemories.sourceGone')} onClick={() => selectConversation(conversationId)}>{t('AgentMemories.source')}</button>
}

// settings: what of its memory is saved with the agent's form (saving to memory), shown with the
// switches though it waits for the save like any field.
export function AgentMemories({ profile, settings }: { profile: AgentProfile; settings?: ReactNode }) {
  const headingId = useId()
  const pendingId = useId()
  const reviewId = useId()
  const list = useAgentMemories(profile.id)
  const problem = useAgentMemoriesProblem(profile.id)
  const rpc = useCore((s) => s.rpc)
  const now = useNow(60_000)
  const section = useRef<HTMLElement>(null)
  // The entry being rewritten, or 'new' for the one being added.
  const [writing, setWriting] = useState<string | null>(null)
  // Whether the form open holds words not yet kept, and whether a click elsewhere was turned away
  // for them.
  const unsaved = useRef(false)
  const [held, setHeld] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const memories = list?.memories ?? []
  const pending = memories.filter((memory) => memory.status === 'pending')
  const groups = memoryGroups(memories)
  // Two projects whose folders share a name are told apart wherever one is named.
  const projectName = memoryProjectNames(memories)
  // Focus goes back to what opened a form, or on from an entry that is gone, never to the page.
  const focus = (selector: string) => requestAnimationFrame(() => section.current?.querySelector<HTMLElement>(selector)?.focus())
  const settle = (next: string | null) => { unsaved.current = false; setHeld(false); setWriting(next) }
  const close = (from: string) => { settle(null); focus(from === 'new' ? '[data-memory-add]' : `[data-memory-edit="${CSS.escape(from)}"]`) }
  // Words typed and not yet kept are not thrown away by opening another entry: the form stays,
  // says why, and has the cursor again.
  const write = (asked: string) => {
    const next = writingNext(writing, unsaved.current, asked)
    if (!next.held) return settle(next.writing)
    setHeld(true)
    focus('.agent-memory-form textarea')
  }
  const act = async (id: string, action: () => Promise<void>) => {
    if (busy) return
    setBusy(id)
    await action()
    setBusy(null)
  }
  const configure = (settings: { enabled: boolean } | { review: boolean }) => act('switch', async () => {
    if (await perform((rpc) => rpc.call('agentMemories.configure', { profileId: profile.id, ...settings }))) changeAgentMemories(profile.id, (current) => ({ ...current, ...settings }))
  })
  const accept = (memory: AgentMemory) => act(memory.id, async () => {
    const accepted = await perform((rpc) => rpc.call('agentMemories.accept', { id: memory.id }))
    if (!accepted) return
    changeAgentMemories(profile.id, (current) => ({ ...current, memories: withAccepted(current.memories, memory, accepted) }))
    focus(`[data-memory-edit="${CSS.escape(accepted.id)}"]`)
  })
  const remove = (memory: AgentMemory) => act(memory.id, async () => {
    if (!await perform((rpc) => rpc.call('agentMemories.remove', { id: memory.id }))) return
    const next = memoryAfter([...pending, ...groups.flatMap((group) => group.memories)], memory.id)
    changeAgentMemories(profile.id, (current) => ({ ...current, memories: current.memories.filter((each) => each.id !== memory.id) }))
    focus(next ? `[data-memory-text="${CSS.escape(next)}"]` : '[data-memory-add]')
  })
  const clear = () => act('clear', async () => {
    if (!await askConfirm({ message: t('AgentMemories.clearConfirm', { name: profile.name, count: memories.length }), confirm: t('AgentMemories.clear'), danger: true })) return
    if (!await perform((rpc) => rpc.call('agentMemories.clear', { profileId: profile.id }))) return
    changeAgentMemories(profile.id, (current) => ({ ...current, memories: [] }))
    settle(null)
    focus('[data-memory-add]')
  })
  // The second click of a double click lands on the entry that moved up under the pointer: it
  // does nothing to it, and leaves the keyboard on that entry's words rather than on its button.
  const once = (event: { detail: number }, memory: AgentMemory, action: (memory: AgentMemory) => Promise<void>) => {
    if (repeatedClick(event)) focus(`[data-memory-text="${CSS.escape(memory.id)}"]`)
    else void action(memory)
  }
  // What accepting a waiting entry does away with: that entry's words, on one line, whole on hover.
  // Said only on a row that has 接受, which alone replaces: rewritten and saved, a waiting entry
  // comes into use and replaces nothing, so a waiting row is never one to rewrite.
  const replaces = (memory: AgentMemory) => {
    const replaced = memoryReplaced(memories, memory)
    return replaced && <p className="agent-memory-replaces" title={replaced.text}>{t('AgentMemories.replaces', { text: replaced.text })}</p>
  }
  const row = (memory: AgentMemory) => <li key={memory.id} className="agent-memory" data-status={memory.status}>
    {writing === memory.id ? <MemoryForm profileId={profile.id} memory={memory} scopes={[]} projectName={projectName} held={held} onDraft={(draft) => { unsaved.current = draft }} onClose={() => close(memory.id)} /> : <>
      <div className="agent-memory-body">
        {/* Where focus lands once the entry before it is deleted: its words, not its buttons. */}
        <p className="agent-memory-text" tabIndex={-1} data-memory-text={memory.id}>{memory.text}</p>
        {memory.status === 'pending' && replaces(memory)}
        {memory.quote && <p className="agent-memory-quote" title={memory.quote}>{t('AgentMemories.quote', { text: memory.quote })}</p>}
        <p className="agent-memory-meta">
          {memory.status === 'pending' && <span title={memory.project ?? undefined}>{memory.project === null ? t('AgentMemories.everywhere') : projectName(memory.project)}</span>}
          <span>{MEMORY_ORIGIN_LABEL[memory.origin]}</span>
          <time dateTime={new Date(memory.updatedAt).toISOString()} title={chatDayAndTime(memory.updatedAt, now)}>{timeAgo(memory.updatedAt, now)}</time>
          {memory.source && <MemorySource conversationId={memory.source.conversationId} />}
        </p>
      </div>
      <div className="agent-memory-actions">
        {memory.status === 'pending'
          ? <button type="button" className="button" disabled={busy !== null} onClick={(event) => once(event, memory, accept)}>{t('AgentMemories.accept')}</button>
          : <button type="button" className="tool-button" data-memory-edit={memory.id} aria-label={t('AgentMemories.edit')} data-tooltip={t('AgentMemories.edit')} disabled={busy !== null} onClick={() => write(memory.id)}><PencilIcon /></button>}
        <button type="button" className="tool-button" data-memory-remove={memory.id} aria-label={t('AgentMemories.remove')} data-tooltip={t('AgentMemories.remove')} disabled={busy !== null} onClick={(event) => once(event, memory, remove)}><TrashIcon /></button>
      </div>
    </>}
  </li>
  return <section ref={section} className="agent-memories" aria-labelledby={headingId}>
    <div className="profile-editor-section-heading agent-memories-heading">
      <div><h3 id={headingId}>{t('ProfileEditor.memory')}<InfoTip text={t('AgentMemories.hint')} /></h3></div>
      <Toggle labelId={headingId} checked={list?.enabled ?? false} disabled={!list || busy !== null} onChange={(enabled) => void configure({ enabled })} />
    </div>
    {!list ? (problem
      ? <div className="agent-memories-empty agent-memories-failed" role="alert"><p>{t('AgentMemories.loadFailed', { reason: problem })}</p><button type="button" className="button" disabled={!rpc} onClick={() => { if (rpc) void loadAgentMemories(rpc, profile.id) }}>{t('PluginPage.retry')}</button></div>
      : <p className="agent-memories-empty muted">{t('DashboardPanel.loading')}</p>) : <>
      {!list.enabled && <p className="profile-editor-note">{t('AgentMemories.offNote')}</p>}
      {/* A core without the review says nothing of it. */}
      {list.enabled && list.review !== undefined && <div className="agent-memories-review">
        <div><h4 id={reviewId}>{t('AgentMemories.review')}<InfoTip text={t('AgentMemories.reviewHint')} /></h4></div>
        <Toggle labelId={reviewId} checked={list.review} disabled={busy !== null} onChange={(review) => void configure({ review })} />
      </div>}
      {list.enabled && settings}
      <div className="agent-memories-actions">
        <button type="button" className="button" data-memory-add="" disabled={writing === 'new'} onClick={() => write('new')}><PlusIcon />{t('AgentMemories.add')}</button>
        {memories.length > 0 && <button type="button" className="button ghost" disabled={busy !== null} onClick={() => void clear()}>{t('AgentMemories.clear')}</button>}
      </div>
      {writing === 'new' && <MemoryForm profileId={profile.id} memory={null} scopes={memoryScopes(memories)} projectName={projectName} held={held} onDraft={(draft) => { unsaved.current = draft }} onClose={() => close('new')} />}
      {memories.length === 0 && writing !== 'new' && <p className="agent-memories-empty">{t('AgentMemories.empty')}</p>}
      {pending.length > 0 && <section className="agent-memory-group" data-pending="" aria-labelledby={pendingId}>
        <header><h4 id={pendingId}>{t('AgentMemories.pending')}<InfoTip text={t('AgentMemories.pendingHint')} /></h4><span className="agent-memory-group-meta">{memoryCount(pending.length)}</span></header>
        <ul>{pending.map(row)}</ul>
      </section>}
      {groups.map((group) => <section key={group.project ?? EVERYWHERE} className="agent-memory-group" aria-label={group.project === null ? t('AgentMemories.everywhere') : projectName(group.project)}>
        <header>
          <h4 title={group.project ?? undefined}>{group.project === null ? t('AgentMemories.everywhere') : projectName(group.project)}</h4>
          <span className="agent-memory-group-meta" data-near={memoryNearlyFull(group) || undefined}>{t(memoryNearlyFull(group) ? 'AgentMemories.capacityNearlyFull' : 'AgentMemories.capacity', { used: memoryCount(group.used), limit: memoryCount(group.capacity) })}</span>
        </header>
        <ul>{group.memories.map(row)}</ul>
      </section>)}
    </>}
  </section>
}
