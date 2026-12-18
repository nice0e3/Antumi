import { useId, useState } from 'react'
import { canBindWechatAgent, type AgentProfile } from '@antumi/protocol'
import { askConfirm } from '../confirm-dialog'
import { perform, setSettingsOpen, useCore } from '../core-store'
import { t } from '../i18n'
import { InfoTip } from './InfoTip'
import { Toggle } from './SettingsControls'
import { useWechatRemoteStatus } from './WechatRemoteSettings'

// Whether personal WeChat may talk to the agent, through its home conversation. Takes effect at
// once, as opening the home does, not with the form.
export function AgentWechatAccess({ profile }: { profile: AgentProfile }) {
  const shown = useCore((s) => s.rpc?.features.includes('wechat-agents') ?? false)
  if (!shown || !canBindWechatAgent(profile)) return null
  return <WechatSwitch profile={profile} />
}

function WechatSwitch({ profile }: { profile: AgentProfile }) {
  const id = useId()
  const status = useWechatRemoteStatus()
  const [busy, setBusy] = useState(false)
  if (!status) return null
  if (!status.paired) {
    return <p className="profile-editor-note">{t('AgentWechat.unpaired')}<button type="button" className="link-button" onClick={() => setSettingsOpen(true, 'mobile')}>{t('AgentWechat.toSettings')}</button></p>
  }
  const allowed = status.authorizedAgentIds?.includes(profile.id) ?? false
  const change = async (on: boolean) => {
    if (on && !await askConfirm({ message: t('AgentWechat.confirm', { name: profile.name }), confirm: t('WechatRemote.authorize') })) return
    setBusy(true)
    try {
      await perform((client) => client.call('wechatRemote.setAgentAccess', { profileId: profile.id, allowed: on }))
    } finally {
      setBusy(false)
    }
  }
  return <div className="profile-editor-switch">
    <span id={id}>{t('AgentWechat.switch')}</span><InfoTip text={t(status.agentId === profile.id ? 'AgentWechat.activeHint' : 'AgentWechat.hint')} />
    <Toggle labelId={id} checked={allowed} disabled={busy} onChange={(on) => void change(on)} />
  </div>
}
