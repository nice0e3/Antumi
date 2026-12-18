import { useState, type MouseEvent, type ReactNode } from 'react'
import type { AgentProfile, Conversation } from '@antumi/protocol'
import { useCore } from '../core-store'
import { getLocale, t } from '../i18n'
import { shortTimeAgo } from '../conversation-state'
import { conversationItem } from '../conversation-list-items'
import { usePinnedAgentSummary } from '../pinned-agent-status'
import type { PinnedAgentEntry } from '../pinned-agent-items'
import { resetAgentHome, useAgentHomeSupported } from '../agent-home'
import { newAgentConversation, openPinnedAgent, pinAgent } from '../pinned-agents'
import { setPreference, usePreferences } from '../preferences'
import { AgentAvatar } from './AgentAvatar'
import { createAgentProfile, openAgentProfile } from './AgentProfiles'
import { ContextMenu, MenuItem, menuPoint, type MenuPoint } from './ContextMenu'
import { ConversationGroupActivity } from './ConversationGroupActivity'
import { AgentsIcon, ChevronDownIcon, PencilIcon, PinIcon, PlusIcon, RefreshIcon } from './icons'
import './pinned-agent-section.css'

// Its fold is kept beside the groups', whatever they are grouped by.
const SECTION_FOLD = 'pinnedAgents'

// The 智能体 section atop the conversation list: each pinned agent a row that opens its home, with
// all that runs as it folded under it. agents: as pinned-agent-items arranged them; current: the
// conversation in front; rows: an agent's rows as the list draws them, nested as in its groups.
export function PinnedAgentSection({ agents, homes, searching, current, now, rows }: {
  agents: readonly PinnedAgentEntry[]
  homes: ReadonlyMap<string, Conversation>
  searching: boolean
  current: string | null
  now: number
  rows: (entry: PinnedAgentEntry) => ReactNode
}) {
  const groups = usePreferences((p) => p.foldedConversationGroups)
  const foldedAgents = usePreferences((p) => p.foldedPinnedAgents)
  const draft = useCore((s) => s.section === 'conversations' && s.conversationDraft ? s.draftProfileId : null)
  const [menu, setMenu] = useState<{ profile: AgentProfile; at: MenuPoint } | null>(null)
  if (agents.length === 0) return null
  // A search opens everything, so nothing it found is folded away.
  const folded = !searching && groups.includes(SECTION_FOLD)
  const toggle = () => setPreference('foldedConversationGroups', folded ? groups.filter((key) => key !== SECTION_FOLD) : [...groups, SECTION_FOLD])
  const toggleAgent = (id: string) => setPreference('foldedPinnedAgents', foldedAgents.includes(id) ? foldedAgents.filter((each) => each !== id) : [...foldedAgents, id])
  const everything = [...agents.flatMap((entry) => entry.items), ...agents.flatMap(({ profile }) => {
    const home = homes.get(profile.id)
    return home ? [conversationItem(home)] : []
  })]
  const openMenu = (profile: AgentProfile, event: MouseEvent<HTMLElement>) => {
    event.preventDefault()
    setMenu({ profile, at: menuPoint(event) })
  }
  return <section className="conversation-group pinned-agent-section" data-tree="" aria-label={t('AgentProfiles.title')}>
    <h3 className="conversation-group-title">
      <button type="button" className="conversation-group-fold" aria-expanded={!folded} onClick={toggle}>
        <span className="conversation-group-mark"><AgentsIcon /></span>
        <span className="conversation-group-label">{t('AgentProfiles.title')}</span>
        <span className="count">{agents.length}</span>
        {folded && <ConversationGroupActivity items={everything} />}
        <ChevronDownIcon />
      </button>
      <button type="button" className="icon-button conversation-group-new sidebar-add" aria-label={t('AgentProfiles.create')} title={t('AgentProfiles.create')} onClick={createAgentProfile}><PlusIcon /></button>
    </h3>
    {!folded && <ul>
      {agents.map((entry) => <PinnedAgentRow key={entry.profile.id} entry={entry} home={homes.get(entry.profile.id) ?? null} now={now}
        active={(current !== null && homes.get(entry.profile.id)?.id === current) || draft === entry.profile.id}
        open={searching || !foldedAgents.includes(entry.profile.id)} menuOpen={menu?.profile.id === entry.profile.id}
        onToggle={() => toggleAgent(entry.profile.id)} onMenu={openMenu} rows={rows} />)}
    </ul>}
    {menu && <PinnedAgentMenu profile={menu.profile} home={homes.get(menu.profile.id) ?? null} at={menu.at} onClose={() => setMenu(null)} />}
  </section>
}

const STATE_LABEL = { awaiting: 'PinnedAgentSection.awaiting', running: 'PinnedAgentSection.running', idle: 'PinnedAgentSection.idle' } as const

// One pinned agent: its face ringed by how all it has going stands, that in words below its name,
// when anything of its last moved, a dot for what is unread, and what runs as it under it.
function PinnedAgentRow({ entry, home, now, active, open, menuOpen, onToggle, onMenu, rows }: {
  entry: PinnedAgentEntry; home: Conversation | null; now: number; active: boolean; open: boolean; menuOpen: boolean
  onToggle: () => void; onMenu: (profile: AgentProfile, event: MouseEvent<HTMLElement>) => void; rows: (entry: PinnedAgentEntry) => ReactNode
}) {
  const { profile, items } = entry
  const summary = usePinnedAgentSummary(profile)
  const label = [t(STATE_LABEL[summary.state]), ...(summary.unread ? [t('PinnedAgentSection.unread')] : [])].join(' · ')
  const folds = items.length > 0
  const foldLabel = t('PinnedAgentSection.items', { name: profile.name })
  // Folded as a family is: the arrow after its age, a hidden toggle for the keyboard, its rows
  // stepping in under it with the family's elbows.
  return <li className={folds ? 'pinned-agent conversation-family' : 'pinned-agent'} data-menu-open={menuOpen || undefined}>
    <button type="button" className="task-row conversation-row pinned-agent-row" aria-current={active} title={home && home.title !== profile.name ? `${profile.name} · ${home.title}` : profile.name}
      data-menu-open={menuOpen || undefined} onClick={() => openPinnedAgent(profile.id)} onContextMenu={(event) => onMenu(profile, event)}>
      <span className="agent-status-mark" data-glyph={summary.state} role="img" aria-label={label} title={label}>
        <AgentAvatar id={profile.id} />
        {summary.state !== 'idle' && <span className="agent-status-ring" aria-hidden="true" />}
      </span>
      <span className="conversation-row-title"><span className="task-row-title">{profile.name}</span></span>
      <span className="conversation-trailing">
        <span className="conversation-trailing-top">
          <span className="conversation-age" title={summary.latest !== null ? new Date(summary.latest).toLocaleString(getLocale()) : undefined}>{summary.latest !== null ? shortTimeAgo(summary.latest, now) : ''}</span>
          {folds && <span className="conversation-family-fold" data-expanded={open || undefined} title={open ? t('ChatVisualization.collapse') : t('ChatVisualization.expand')}
            onClick={(event) => { event.stopPropagation(); event.preventDefault(); onToggle() }}><ChevronDownIcon /></span>}
        </span>
        {summary.unread && <span className="pinned-agent-unread" aria-hidden="true" />}
      </span>
      <span className="task-row-meta"><span className="conversation-live" data-state={summary.state}>{summary.text}</span></span>
    </button>
    {folds && <button type="button" className="conversation-family-toggle" aria-expanded={open} aria-label={foldLabel} onClick={onToggle} />}
    {open && folds && <ul className="pinned-agent-items" aria-label={foldLabel}>{rows(entry)}</ul>}
  </li>
}

// As the agent's card offers: talk to it anew, start its home over, edit it, or unpin it.
function PinnedAgentMenu({ profile, home, at, onClose }: { profile: AgentProfile; home: Conversation | null; at: MenuPoint; onClose: () => void }) {
  const homes = useAgentHomeSupported()
  const pick = (action: () => void) => () => { onClose(); action() }
  return <ContextMenu at={at} label={t('AgentProfiles.agentActions', { name: profile.name })} onClose={onClose}>
    <MenuItem label={t('AgentProfiles.chat')} icon={<PlusIcon />} onSelect={pick(() => newAgentConversation(profile.id))} />
    {homes && home && <MenuItem label={t('AgentHome.reset')} icon={<RefreshIcon />} onSelect={pick(() => void resetAgentHome(profile.id))} />}
    <MenuItem label={t('AgentProfiles.editAgent')} icon={<PencilIcon />} onSelect={pick(() => openAgentProfile(profile.id))} />
    <div className="menu-separator" role="separator" />
    <MenuItem label={t('AgentProfiles.unpinFromSidebar')} icon={<PinIcon />} onSelect={pick(() => pinAgent(profile.id, false))} />
  </ContextMenu>
}
