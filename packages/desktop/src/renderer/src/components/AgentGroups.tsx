import { useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { MAX_AGENT_GROUP_NAME, agentGroupNameTaken, sortAgentGroups, type AgentGroup, type AgentProfile } from '@antumi/protocol'
import { ALL_GROUPS, UNGROUPED, groupCounts, type GroupFilter } from '../agent-groups'
import { askConfirm } from '../confirm-dialog'
import { perform, useCore } from '../core-store'
import { t } from '../i18n'
import { ContextMenu, MenuItem, MenuRadioItem, menuPoint, type MenuPoint } from './ContextMenu'
import { MoreIcon, PencilIcon, PlusIcon, TrashIcon } from './icons'

// The Agents page's groups: the filter chips above the list, and the menu that moves agents into
// one. Only a list-level arrangement: the profile editor never shows or saves a group.

export async function saveAgentGroup(name: string, id?: string): Promise<AgentGroup | null> {
  const saved = await perform((rpc) => rpc.call('agentGroups.save', { name, ...(id ? { id } : {}) }))
  if (saved) useCore.setState((state) => ({ agentGroups: sortAgentGroups([...state.agentGroups.filter((group) => group.id !== saved.id), saved]) }))
  return saved
}

export async function moveToAgentGroup(ids: readonly string[], groupId: string | null): Promise<boolean> {
  if (ids.length === 0) return true
  const moved = await perform((rpc) => rpc.call('agentProfiles.setGroup', { ids: [...ids], groupId }))
  if (moved) useCore.setState((state) => ({ agentProfiles: { ...state.agentProfiles, ...Object.fromEntries(moved.map((profile) => [profile.id, profile])) } }))
  return moved !== null
}

async function deleteAgentGroup(group: AgentGroup, count: number): Promise<boolean> {
  if (!await askConfirm({ message: count > 0 ? t('AgentGroups.deleteQuestion', { name: group.name, count }) : t('AgentGroups.deleteEmptyQuestion', { name: group.name }), confirm: t('AgentGroups.deleteConfirm'), danger: true })) return false
  const done = await perform((rpc) => rpc.call('agentGroups.delete', { id: group.id }))
  if (!done) return false
  useCore.setState((state) => ({
    agentGroups: state.agentGroups.filter((each) => each.id !== group.id),
    agentProfiles: Object.fromEntries(Object.entries(state.agentProfiles).map(([id, profile]) => [id, profile.groupId === group.id ? { ...profile, groupId: null } : profile]))
  }))
  return true
}

// Under the button that opened it, as a picker's menu opens.
export function menuBelow(element: HTMLElement): MenuPoint {
  const box = element.getBoundingClientRect()
  return { x: box.left, y: box.bottom + 4, origin: element }
}

// A group's name being typed: Enter or leaving the field saves it, Escape gives up. In a menu only
// Enter saves: leaving it is picking something else, and Escape closes the menu.
function GroupNameField({ group, inMenu = false, onSaved, onCancel = () => {} }: { group?: AgentGroup; inMenu?: boolean; onSaved(group: AgentGroup): void; onCancel?: () => void }) {
  const groups = useCore((state) => state.agentGroups)
  const [value, setValue] = useState(group?.name ?? '')
  const [busy, setBusy] = useState(false)
  const settled = useRef(false)
  const taken = agentGroupNameTaken(groups, value, group?.id)
  const commit = async () => {
    if (settled.current || busy) return
    const name = value.trim()
    if (!name || name === group?.name) { if (!inMenu) { settled.current = true; onCancel() } return }
    if (taken) return
    setBusy(true)
    const saved = await saveAgentGroup(name, group?.id)
    setBusy(false)
    if (!saved) return
    settled.current = true
    onSaved(saved)
  }
  return <span className={inMenu ? 'agent-group-field agent-group-menu-field' : 'agent-group-field'}>
    <input className="input" autoFocus={!inMenu} maxLength={MAX_AGENT_GROUP_NAME} value={value} disabled={busy} placeholder={group ? t('AgentGroups.name') : t('AgentGroups.newGroupPlaceholder')}
      aria-label={t('AgentGroups.name')} aria-invalid={taken || undefined}
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter') { event.preventDefault(); void commit() }
        else if (event.key === 'Escape' && !inMenu) { event.preventDefault(); event.stopPropagation(); settled.current = true; onCancel() }
      }}
      onBlur={() => { if (inMenu) return; if (taken) { settled.current = true; onCancel() } else void commit() }} />
    {taken && <span className="agent-group-error" role="alert">{t('AgentGroups.nameTaken')}</span>}
  </span>
}

function Chip({ pressed, count, onClick, onContextMenu, children }: { pressed: boolean; count: number; onClick(): void; onContextMenu?: (event: MouseEvent<HTMLButtonElement>) => void; children: ReactNode }) {
  return <button type="button" className="agent-group-chip" aria-pressed={pressed} onClick={onClick} onContextMenu={onContextMenu}>
    <span className="agent-group-chip-name">{children}</span><span className="agent-group-count">{count}</span>
  </button>
}

// items: the agents of the tab shown, counted under each chip; everything: all of them, archived
// too, which deleting a group would leave ungrouped. `end`: what sits at the row's far end.
export function AgentGroupBar({ items, everything, filter, onFilter, end }: { items: readonly AgentProfile[]; everything: readonly AgentProfile[]; filter: GroupFilter; onFilter(filter: GroupFilter): void; end?: ReactNode }) {
  const groups = useCore((state) => state.agentGroups)
  const [creating, setCreating] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ at: MenuPoint; trigger: HTMLElement | null; group: AgentGroup } | null>(null)
  const counts = groupCounts(items, groups)
  const open = (group: AgentGroup, at: MenuPoint, trigger: HTMLElement | null) => setMenu({ at, trigger, group })
  return <div className="agent-group-bar">
    <div className="agent-group-chips" role="group" aria-label={t('AgentGroups.groups')}>
      <Chip pressed={filter === ALL_GROUPS} count={items.length} onClick={() => onFilter(ALL_GROUPS)}>{t('AgentGroups.all')}</Chip>
      {groups.map((group) => renaming === group.id
        ? <GroupNameField key={group.id} group={group} onSaved={() => setRenaming(null)} onCancel={() => setRenaming(null)} />
        : <span key={group.id} className="agent-group-chip-wrap">
          <Chip pressed={filter === group.id} count={counts.byGroup[group.id] ?? 0} onClick={() => onFilter(group.id)} onContextMenu={(event) => { event.preventDefault(); onFilter(group.id); open(group, menuPoint(event), null) }}>{group.name}</Chip>
          {filter === group.id && <button type="button" className="tool-button agent-group-more" aria-label={t('AgentGroups.actions')} data-tooltip={t('AgentGroups.actions')} aria-haspopup="menu" aria-expanded={menu?.group.id === group.id}
            onClick={(event) => { const trigger = event.currentTarget; if (menu) setMenu(null); else open(group, menuBelow(trigger), trigger) }}><MoreIcon /></button>}
        </span>)}
      {groups.length > 0 && <Chip pressed={filter === UNGROUPED} count={counts.ungrouped} onClick={() => onFilter(UNGROUPED)}>{t('AgentGroups.ungrouped')}</Chip>}
      {creating
        ? <GroupNameField onSaved={(group) => { setCreating(false); onFilter(group.id) }} onCancel={() => setCreating(false)} />
        : <button type="button" className="agent-group-chip agent-group-new" onClick={() => setCreating(true)}><PlusIcon />{t('AgentGroups.newGroup')}</button>}
    </div>
    {end}
    {menu && <ContextMenu at={menu.at} trigger={menu.trigger} label={t('AgentGroups.actions')} onClose={() => setMenu(null)}>
      <MenuItem label={t('AgentGroups.rename')} icon={<PencilIcon />} onSelect={() => { setMenu(null); setRenaming(menu.group.id) }} />
      <MenuItem label={t('AgentGroups.delete')} icon={<TrashIcon />} danger onSelect={() => {
        const { group } = menu
        setMenu(null)
        void deleteAgentGroup(group, everything.filter((profile) => profile.groupId === group.id).length).then((deleted) => { if (deleted) onFilter(ALL_GROUPS) })
      }} />
    </ContextMenu>}
  </div>
}

// Where ids go: a group, none, or a group made here for them. current: the group they are in when
// that is one for all of them (undefined when it isn't), checked in the menu.
export function MoveToGroupMenu({ at, trigger, ids, current, onClose, onMoved }: { at: MenuPoint; trigger: HTMLElement | null; ids: readonly string[]; current?: string | null; onClose(): void; onMoved?: () => void }) {
  const groups = useCore((state) => state.agentGroups)
  const move = async (groupId: string | null) => {
    onClose()
    if (groupId === current) return
    if (await moveToAgentGroup(ids, groupId)) onMoved?.()
  }
  return <ContextMenu at={at} trigger={trigger} label={t('AgentGroups.moveTo')} onClose={onClose}>
    <div className="chat-picker-heading">{t('AgentGroups.moveTo')}</div>
    {groups.map((group) => <MenuRadioItem key={group.id} label={group.name} checked={current === group.id} onSelect={() => void move(group.id)} />)}
    <MenuRadioItem label={t('AgentGroups.ungrouped')} checked={current === null} onSelect={() => void move(null)} />
    <div className="menu-separator" role="separator" />
    <GroupNameField inMenu onSaved={(group) => void move(group.id)} />
  </ContextMenu>
}
