import { useEffect, useId, useRef, useState } from 'react'
import { MAX_MEMORY_CHARS, agentCallOpen, type AgentCall, type MemoryScope } from '@antumi/protocol'
import { callMemories, callMemoriesText, callNotePlace, memoryCount, memoryProjectName, saveAgentMemory, useAgentMemories, type NotePlace } from '../agent-memories'
import { useOccludesBrowser } from '../browser-occlusion'
import { useCore } from '../core-store'
import { t } from '../i18n'
import { openAgentProfile } from './AgentProfiles'
import { CloseIcon } from './icons'
import { Segmented } from './SettingsControls'

// A delegation and its agent's memory, where the call is shown: what the agent kept from it, and a
// way to leave it an entry once it has ended, which is when the user knows what they would have
// had it do differently. Only a saved agent has a memory: a direct call of an external agent runs
// as a stand-in with nothing to keep.
function useCallMemory(call: AgentCall) {
  const saved = useCore((s) => Boolean(s.agentProfiles[call.profile.id]))
  return useAgentMemories(saved ? call.profile.id : null)
}

// 「记住了 2 条」, opening the agent's memory; nothing where the call left none.
export function AgentCallMemoryCount({ call }: { call: AgentCall }) {
  const list = useCallMemory(call)
  const left = list ? callMemories(list.memories, call.id) : null
  if (!left) return null
  return <button type="button" className="link-button agent-call-memory-count" title={t('AgentMemories.callOpen')} onClick={() => openAgentProfile(call.profile.id, 'memory')}>{callMemoriesText(left)}</button>
}

// One entry for the agent, in the user's own words: kept at once, as what they add on its page is.
// place: the project it may apply in and where it applies unless the user says, as core has it.
function NoteDialog({ call, place, onClose, onSaved }: { call: AgentCall; place: NotePlace; onClose: () => void; onSaved: () => void }) {
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const scopeId = useId()
  const rpc = useCore((s) => s.rpc)
  const [text, setText] = useState('')
  const { project } = place
  const [scope, setScope] = useState<MemoryScope>(place.scope)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const written = text.trim()
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  const save = async () => {
    if (busy || !written) return
    setBusy(true)
    setProblem(null)
    const { problem: refused } = await saveAgentMemory(rpc, { profileId: call.profile.id, text: written, project: scope === 'project' ? project : null })
    setBusy(false)
    if (refused) setProblem(refused)
    else onSaved()
  }
  return <dialog ref={dialog} className="modal delegation-dialog" aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (!busy) onClose() }}>
    <form className="modal-body" onSubmit={(event) => { event.preventDefault(); void save() }}>
      <header className="modal-header"><h2 id={titleId}>{t('AgentMemories.noteTitle', { name: call.profile.name })}</h2><button type="button" className="icon-button modal-close" aria-label={t('BackdropPicker.close')} disabled={busy} onClick={onClose}><CloseIcon /></button></header>
      <p className="delegation-hint muted">{t('AgentMemories.noteHint')}</p>
      <label className="delegation-field">{t('AgentMemories.text')}<textarea className="input" autoFocus rows={3} placeholder={t('AgentMemories.placeholder')} value={text} disabled={busy} aria-invalid={problem ? true : undefined}
        onChange={(event) => setText(event.target.value)}
        // An entry is one line: Enter keeps it, as in the agent's own page.
        onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit() } }} /></label>
      {project && <div className="delegation-field"><span id={scopeId}>{t('AgentMemories.scope')}</span>
        <Segmented labelId={scopeId} value={scope} options={[{ value: 'project', label: t('AgentMemories.thisProject', { name: memoryProjectName(project) }) }, { value: 'everywhere', label: t('AgentMemories.everywhere') }]} onChange={setScope} />
      </div>}
      {problem && <p className="modal-error" role="alert">{problem}</p>}
      <footer className="modal-footer">
        <span className="agent-call-memory-length" data-over={written.length > MAX_MEMORY_CHARS || undefined}>{memoryCount(written.length)} / {memoryCount(MAX_MEMORY_CHARS)}</span>
        <button type="button" className="button ghost" disabled={busy} onClick={onClose}>{t('ChatCommandSettings.cancel')}</button>
        <button type="submit" className="button primary" disabled={busy || !written}>{t(busy ? 'ProfileEditor.saving' : 'FileEditor.save')}</button>
      </footer>
    </form>
  </dialog>
}

// 「给它留一条记忆」 on a call that has ended, for an agent whose memory is on; once left, the way to
// where it now is.
export function AgentCallMemoryNote({ call }: { call: AgentCall }) {
  const list = useCallMemory(call)
  const rpc = useCore((s) => s.rpc)
  // Asked of core when the dialog is opened, which then opens on its answer.
  const [place, setPlace] = useState<NotePlace | null>(null)
  const [asking, setAsking] = useState(false)
  const [left, setLeft] = useState(false)
  const open = async () => {
    setAsking(true)
    setPlace(await callNotePlace(rpc, call, useCore.getState().conversations[call.parentId]))
    setAsking(false)
  }
  if (!list?.enabled || agentCallOpen(call)) return null
  if (left) return <button type="button" className="link-button" onClick={() => openAgentProfile(call.profile.id, 'memory')}>{t('AgentMemories.noteLeft')}</button>
  return <>
    <button type="button" className="link-button" aria-haspopup="dialog" disabled={asking} onClick={() => void open()}>{t('AgentMemories.leaveNote')}</button>
    {place && <NoteDialog call={call} place={place} onClose={() => setPlace(null)} onSaved={() => { setPlace(null); setLeft(true) }} />}
  </>
}
