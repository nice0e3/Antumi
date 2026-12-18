import { useState, type MouseEvent } from 'react'
import type { Discussion } from '@antumi/protocol'
import { openDiscussionDraft, selectDiscussion } from '../core-store'
import { getLocale, t } from '../i18n'
import { shortTimeAgo } from '../conversation-state'
import { discussionItem } from '../conversation-list-items'
import { discussionProgress, renameDiscussion } from '../discussions'
import { setPreference, usePreferences } from '../preferences'
import { menuPoint, type MenuPoint } from './ContextMenu'
import { ConversationGroupActivity } from './ConversationGroupActivity'
import { DiscussionAvatar } from './DiscussionAvatar'
import { DiscussionContextMenu, discussionTone } from './DiscussionActions'
import { TitleEditor } from './TitleEditor'
import { ChevronDownIcon, GroupChatIcon, PlusIcon } from './icons'
import './pinned-discussion-section.css'

// Its fold is kept beside the groups', whatever they are grouped by.
const SECTION_FOLD = 'pinnedDiscussions'

// The ring the agents section draws, named for each tone a group chat has.
const GLYPH = { awaiting: 'awaiting', working: 'running', done: 'done', idle: 'idle' } as const

// The 群聊 section under the agents: each pinned group chat a row that opens it. discussions: as
// pinned-discussion-items arranged them; current: the group chat in front.
export function PinnedDiscussionSection({ discussions, searching, current, now }: {
  discussions: readonly Discussion[]
  searching: boolean
  current: string | null
  now: number
}) {
  const groups = usePreferences((p) => p.foldedConversationGroups)
  const [menu, setMenu] = useState<{ discussion: Discussion; at: MenuPoint } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  if (discussions.length === 0) return null
  // A search opens everything, so nothing it found is folded away.
  const folded = !searching && groups.includes(SECTION_FOLD)
  const toggle = () => setPreference('foldedConversationGroups', folded ? groups.filter((key) => key !== SECTION_FOLD) : [...groups, SECTION_FOLD])
  const openMenu = (discussion: Discussion, event: MouseEvent<HTMLElement>) => {
    event.preventDefault()
    setMenu({ discussion, at: menuPoint(event) })
  }
  const label = t('PinnedDiscussionSection.title')
  return <section className="conversation-group pinned-discussion-section" data-tree="" aria-label={label}>
    <h3 className="conversation-group-title">
      <button type="button" className="conversation-group-fold" aria-expanded={!folded} onClick={toggle}>
        <span className="conversation-group-mark"><GroupChatIcon /></span>
        <span className="conversation-group-label">{label}</span>
        <span className="count">{discussions.length}</span>
        {folded && <ConversationGroupActivity items={discussions.map(discussionItem)} />}
        <ChevronDownIcon />
      </button>
      <button type="button" className="icon-button conversation-group-new sidebar-add" aria-label={t('DiscussionDraft.newGroupChat')} title={t('DiscussionDraft.newGroupChat')} onClick={() => openDiscussionDraft()}><PlusIcon /></button>
    </h3>
    {!folded && <ul>
      {discussions.map((discussion) => <PinnedDiscussionRow key={discussion.id} discussion={discussion} now={now} active={current === discussion.id}
        renaming={renaming === discussion.id} onRenamed={() => setRenaming(null)} menuOpen={menu?.discussion.id === discussion.id} onMenu={openMenu} />)}
    </ul>}
    {menu && <DiscussionContextMenu discussion={menu.discussion} at={menu.at} onClose={() => setMenu(null)} onRename={() => setRenaming(menu.discussion.id)} />}
  </section>
}

// One pinned group chat: its members' faces with where it stands on the corner, when it last moved,
// and that in words below its name.
function PinnedDiscussionRow({ discussion, now, active, renaming, onRenamed, menuOpen, onMenu }: {
  discussion: Discussion; now: number; active: boolean; renaming: boolean; onRenamed: () => void; menuOpen: boolean
  onMenu: (discussion: Discussion, event: MouseEvent<HTMLElement>) => void
}) {
  const { tone, label } = discussionTone(discussion)
  // Who is speaking is said by the dot; the line keeps to which round it is.
  const state = tone === 'working' ? discussionProgress(discussion) : label
  const mark = <span className="agent-status-mark pinned-discussion-mark" data-glyph={GLYPH[tone]}>
    <DiscussionAvatar discussion={discussion} />
    {tone !== 'idle' && <span className="pinned-discussion-status" data-tone={tone} role="img" aria-label={label} title={label} />}
  </span>
  const meta = <span className="task-row-meta"><span className="conversation-live" data-state={tone === 'working' ? 'running' : tone}>{state}</span></span>
  if (renaming) return <li className="pinned-discussion">
    <div className="task-row conversation-row pinned-discussion-row" data-renaming>
      {mark}
      <span className="conversation-row-title"><TitleEditor title={discussion.title} label={t('DiscussionView.groupChatTitle')} onSave={(title) => void renameDiscussion(discussion.id, title)} onDone={onRenamed} /></span>
      {meta}
    </div>
  </li>
  return <li className="pinned-discussion" data-menu-open={menuOpen || undefined}>
    <button type="button" className="task-row conversation-row pinned-discussion-row" data-discussion-id={discussion.id} aria-current={active} title={discussion.title}
      data-menu-open={menuOpen || undefined} onClick={() => selectDiscussion(discussion.id)} onContextMenu={(event) => onMenu(discussion, event)}>
      {mark}
      <span className="conversation-row-title"><span className="task-row-title">{discussion.title}</span></span>
      <span className="conversation-trailing">
        <span className="conversation-trailing-top">
          <span className="conversation-age" title={new Date(discussion.updatedAt).toLocaleString(getLocale())}>{shortTimeAgo(discussion.updatedAt, now)}</span>
        </span>
      </span>
      {meta}
    </button>
  </li>
}
