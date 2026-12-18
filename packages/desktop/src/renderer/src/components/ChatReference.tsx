import type { ChatReferenceTarget } from '@antumi/protocol'
import { useState, useSyncExternalStore, type MouseEventHandler, type ReactNode } from 'react'
import { isDarkTheme, onThemeChange } from '../appearance'
import { isHeldPaste, mentionLabel } from '../chat-mentions'
import { shortLink } from '../text-links'
import { selectConversation, selectSquad, useCore } from '../core-store'
import { revealFile } from '../desktop-bridge'
import { openWebPage } from '../browser-state'
import { pluginName } from '../plugin-name'
import { showChatFile } from '../file-actions'
import { t } from '../i18n'
import { useChatFiles } from './ChatContextMenu'
import { openAgentProfile } from './AgentProfiles'
import { AgentAvatar } from './AgentAvatar'
import { FileTypeIcon } from './FileTypeIcon'
import { AgentIcon, ChatIcon, FolderIcon, GlobeIcon, SquadIcon } from './icons'
import { ContextMenu, MenuItem, menuPoint, type MenuPoint } from './ContextMenu'
import './chat-reference.css'

// The icon the mention menu showed for it: an agent's own mark, a file's type.
export function ReferenceIcon({ target }: { target: ChatReferenceTarget }) {
  const agent = useCore((state) => target.kind === 'agent' ? state.agentProfiles[target.id]?.agent ?? null : null)
  const dark = useSyncExternalStore(onThemeChange, isDarkTheme, () => false)
  if (target.kind === 'conversation') return <ChatIcon />
  if (target.kind === 'squad') return <SquadIcon />
  // A saved agent's face; one no longer saved keeps the plain agent mark.
  if (target.kind === 'agent') return agent ? <AgentAvatar id={target.id} /> : <AgentIcon agent={null} />
  if (target.kind === 'project') return <FolderIcon />
  return <FileTypeIcon path={target.path} directory={target.kind === 'directory'} dark={dark} />
}

// What a plugin gave a message as pasted text (a picked `@` item, or context it added), as the chip
// says it: the item's title with the plugin's name; added context worded as such.
function useOriginText(target: ChatReferenceTarget): { label: string; plugin: string; hint: string } | null {
  const origin = target.kind === 'file' ? target.pasted?.origin : undefined
  const name = useCore((state) => {
    const plugin = origin ? state.plugins?.find((each) => each.id === origin.plugin) : undefined
    return plugin ? pluginName(plugin) : origin?.plugin ?? ''
  })
  if (!origin) return null
  const label = origin.context ? t('PluginMention.contextChip', { plugin: name, title: origin.title }) : origin.title
  return { label, plugin: name, hint: origin.context ? label : t('PluginMention.chipHint', { plugin: name, title: origin.title }) }
}

export function ReferenceMark({ target, children, title, disabled, onClick, onMouseDown, tabIndex }: {
  target: ChatReferenceTarget
  children?: ReactNode
  title?: string
  disabled?: boolean
  onClick?: () => void
  onMouseDown?: MouseEventHandler<HTMLButtonElement>
  tabIndex?: number
}) {
  const origin = useOriginText(target)
  const url = target.kind === 'file' ? target.pasted?.origin?.url : undefined
  const [menu, setMenu] = useState<MenuPoint | null>(null)
  const label = children ?? origin?.label ?? mentionLabel(target)
  const content = <><span className="chat-reference-icon" aria-hidden="true"><ReferenceIcon target={target} /></span><span className="chat-reference-name">{label}</span>{origin && !(target.kind === 'file' && target.pasted?.origin?.context) && <span className="chat-reference-plugin">{origin.plugin}</span>}</>
  const hint = title ?? origin?.hint ?? (target.kind === 'conversation' ? target.title : target.kind === 'agent' || target.kind === 'squad' ? target.name
    : isHeldPaste(target) || (target.kind === 'file' && target.uploaded) ? mentionLabel(target) : target.path)
  // A link the plugin gave goes in the chip's menu, where the chip itself opens the text.
  const onContextMenu = url ? (event: React.MouseEvent<HTMLElement>) => { event.preventDefault(); event.stopPropagation(); setMenu(menuPoint(event)) } : undefined
  const mark = onClick ? <button type="button" className="chat-reference" data-reference-kind={target.kind} data-plugin-origin={origin ? '' : undefined}
    data-file-path={target.kind === 'file' || target.kind === 'directory' || target.kind === 'project' ? target.path : undefined}
    data-conversation-id={target.kind === 'conversation' ? target.id : undefined}
    data-profile-id={target.kind === 'agent' ? target.id : undefined}
    disabled={disabled} title={hint} tabIndex={tabIndex} onMouseDown={onMouseDown} onClick={onClick} onContextMenu={onContextMenu}>{content}</button>
    : <span className="chat-reference" data-reference-kind={target.kind} data-plugin-origin={origin ? '' : undefined} title={hint} onContextMenu={onContextMenu}>{content}</span>
  return <>
    {mark}
    {menu && url && <ContextMenu at={menu} label={t('PluginMention.chipMenu')} onClose={() => setMenu(null)}>
      <MenuItem label={t('PluginMention.openInBrowser')} icon={<GlobeIcon />} onSelect={() => { setMenu(null); void openWebPage(url) }} />
    </ContextMenu>}
  </>
}

export function useOpenReference(): (target: ChatReferenceTarget) => void {
  const scope = useChatFiles()
  return (target) => {
    // A draft's paste is no file until its conversation is made.
    if (isHeldPaste(target)) return
    if (target.kind === 'conversation') {
      if (useCore.getState().conversations[target.id]) selectConversation(target.id)
    }
    else if (target.kind === 'squad') selectSquad(target.id)
    else if (target.kind === 'agent') openAgentProfile(target.id)
    else if (target.kind === 'file' && scope) void showChatFile(scope, { path: target.path, line: null })
    else void revealFile([target.path])
  }
}

export function ChatReferenceLink({ target, children }: { target: ChatReferenceTarget; children?: ReactNode }) {
  const open = useOpenReference()
  const available = useCore((state) => target.kind === 'conversation' ? Boolean(state.conversations[target.id]) : target.kind === 'agent' ? Boolean(state.agentProfiles[target.id]) : target.kind === 'squad' ? Boolean(state.squads[target.id]) : true)
  return <ReferenceMark target={target} disabled={!available} title={target.kind === 'conversation' && !available ? t('ConversationReference.unavailable') : undefined} onClick={() => open(target)}>{children}</ReferenceMark>
}

// A web address the user wrote, drawn as a reference is: the text stays the address, which is what
// the agent reads. It opens as any link in the chat does, outside the app.
export function LinkMark({ href, onMouseDown, tabIndex }: { href: string; onMouseDown?: MouseEventHandler<HTMLButtonElement>; tabIndex?: number }) {
  return <button type="button" className="chat-reference" data-reference-kind="link" title={href} tabIndex={tabIndex} onMouseDown={onMouseDown}
    onClick={() => window.open(href, '_blank', 'noreferrer')}>
    <span className="chat-reference-icon" aria-hidden="true"><GlobeIcon /></span><span className="chat-reference-name">{shortLink(href)}</span>
  </button>
}
