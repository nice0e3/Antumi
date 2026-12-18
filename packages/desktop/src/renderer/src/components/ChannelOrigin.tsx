import { channelPlatform, type Conversation } from '@antumi/protocol'
import { t } from '../i18n'
import { ChannelPlatformIcon } from './icons'

// Whom a conversation opened for a chat platform's asker answers: the platform's mark and name and
// the asker, and where they asked, in full or in its tooltip. None for any other conversation.
export function ChannelOrigin({ conversation, full = false }: { conversation: Pick<Conversation, 'channel'>; full?: boolean }) {
  const channel = conversation.channel
  if (!channel) return null
  const platform = channelPlatform(channel.platform).label
  const origin = t('ChannelConversation.origin', { platform, asker: channel.asker, place: channel.place })
  return <span className="channel-origin" title={origin}><ChannelPlatformIcon platform={channel.platform} />{full ? origin : `${platform} · ${channel.asker}`}</span>
}
