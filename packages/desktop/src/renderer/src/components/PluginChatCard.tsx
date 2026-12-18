import type { ChatItem } from '@antumi/protocol'
import { useCore } from '../core-store'
import { t } from '../i18n'
import { pluginOwnerName } from '../plugin-owner-name'
import { PuzzleIcon } from './icons'
import { PluginViewTree } from './PluginViewNodes'
import './plugin-view.css'

// A card a plugin put in the conversation, drawn like a panel but compact, and not part of what
// the agent is told. The plugin's name heads it (its id when it is gone, and then its buttons do
// nothing): the user sees whose it is.
export function PluginChatCard({ conversationId, item }: { conversationId: string; item: Extract<ChatItem, { kind: 'pluginCard' }> }) {
  const name = useCore((s) => pluginOwnerName(s.plugins, item.plugin))
  const installed = useCore((s) => s.plugins?.some((plugin) => plugin.id === item.plugin && plugin.enabled && !plugin.problem) ?? false)
  return <div className="chat-plugin-card" role="group" aria-label={t('PluginView.cardFrom', { name })}>
    <div className="chat-plugin-card-head"><PuzzleIcon /><span className="chat-plugin-card-name">{name}</span>{!installed && <span className="chat-plugin-card-gone">{t('PluginView.cardGone')}</span>}</div>
    <PluginViewTree view={item.view} context={{ plugin: item.plugin, view: null, target: { kind: 'conversation', id: conversationId }, compact: true, disabled: !installed, refresh: null }} />
  </div>
}
