import { useState } from 'react'
import { acceptAgentMemory, type HeldMemory } from '../agent-memories'
import { useCore } from '../core-store'
import { t } from '../i18n'
import { openAgentProfile } from './AgentProfiles'

// What the user does about a write core held, on the row of its call: accept it, which alone puts
// it to use, or open the agent's memory to read it among the rest. Beside the row rather than in
// it: a button cannot hold another. What accepting does away with is said under the row before the
// click, as the agent's own page says it and only where 接受 is; so is why core would not accept.
export function ChatMemoryHeld({ held }: { held: HeldMemory }) {
  const rpc = useCore((s) => s.rpc)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const waiting = held.standing === 'waiting'
  const accept = async () => {
    if (busy) return
    setBusy(true)
    setProblem(null)
    const { problem: refused } = await acceptAgentMemory(rpc, held)
    setBusy(false)
    setProblem(refused)
  }
  // Put to use or deleted since: the row says which, and there is nothing left to do here.
  if (held.standing === 'accepted' || held.standing === 'gone') return null
  return <>
    <span className="chat-memory-actions">
      {waiting && <button type="button" className="link-button" data-memory-accept={held.id} disabled={busy} onClick={() => void accept()}>{t('AgentMemories.accept')}</button>}
      <button type="button" className="link-button chat-memory-open" title={t('AgentMemories.callOpen')} onClick={() => openAgentProfile(held.profileId, 'memory')}>{t('memoryTools.openMemory')}</button>
    </span>
    {waiting && held.replaced && <p className="chat-memory-replaces" title={held.replaced.text}>{t('AgentMemories.replaces', { text: held.replaced.text })}</p>}
    {waiting && problem && <p className="chat-memory-problem" role="alert">{problem}</p>}
  </>
}
