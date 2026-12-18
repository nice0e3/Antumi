import { useEffect, useId, useMemo, useState } from 'react'
import { WECHAT_MAX_CONVERSATIONS, WechatRemoteNotification, canBindWechatAgent, canBindWechatConversation, type AgentProfile, type Conversation, type RpcConnection, type WechatRemoteNotifications, type WechatRemoteStatus } from '@antumi/protocol'
import { askConfirm } from '../confirm-dialog'
import { perform, useCore } from '../core-store'
import { t } from '../i18n'
import { PairingQrCode } from './PairingQrCode'
import { SettingsRow, Toggle } from './SettingsControls'

const conversationTitle = (conversation: { title: string }) => conversation.title || t('WechatRemote.untitled')

function stateText(status: WechatRemoteStatus): string {
  const { state, error } = status
  if (state === 'error' && error) return t(`WechatRemote.error.${error}`)
  return t(`WechatRemote.state.${state}`)
}

// Kept current by core's notifications; null until the first read.
export function useWechatRemoteStatus(): WechatRemoteStatus | null {
  const rpc = useCore((s) => s.rpc)
  const [status, setStatus] = useState<WechatRemoteStatus | null>(null)
  useEffect(() => {
    if (!rpc) return
    let reading = true
    const off = rpc.on('wechatRemote.changed', ({ status }) => { reading = false; setStatus(status) })
    void perform((client) => client.call('wechatRemote.status', {})).then((value) => { if (reading && value) setStatus(value) })
    return () => { reading = false; off() }
  }, [rpc])
  return status
}

// A picker's value: a saved agent, standing for its home conversation, or a conversation.
const AGENT = 'agent:'
const agentValue = (id: string) => AGENT + id

export function WechatRemoteSettings() {
  const conversations = useCore((s) => s.conversations)
  const profiles = useCore((s) => s.agentProfiles)
  const agentsShown = useCore((s) => s.rpc?.features.includes('wechat-agents') ?? false)
  const candidates = useMemo(() => Object.values(conversations).filter(canBindWechatConversation).sort((a, b) => b.updatedAt - a.updatedAt), [conversations])
  const agents = useMemo(() => agentsShown ? Object.values(profiles).filter(canBindWechatAgent).sort((a, b) => a.name.localeCompare(b.name)) : [], [agentsShown, profiles])
  const status = useWechatRemoteStatus()
  const [selected, setSelected] = useState('')
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { setSelected(status?.agentId ? agentValue(status.agentId) : status?.conversationId ?? '') }, [status?.agentId, status?.conversationId, status?.pairing?.id])
  useEffect(() => { setPin('') }, [status?.pairing?.id, status?.state])

  const run = async (call: (client: RpcConnection) => Promise<WechatRemoteStatus>) => {
    setBusy(true)
    try {
      await perform(call)
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (await askConfirm({ message: t('WechatRemote.removeConfirm'), confirm: t('WechatRemote.remove'), danger: true })) {
      await run((client) => client.call('wechatRemote.remove', {}))
    }
  }

  const pairing = status?.pairing
  const confirm = status?.state === 'confirm'
  const canPair = status && (!status.paired || status.state === 'reauth' || (status.state === 'error' && !status.enabled))
  const showPicker = confirm || (status?.paired && !pairing && !canPair)
  const authorized = status?.authorizedConversationIds
  const selectedAgent = selected.startsWith(AGENT) ? selected.slice(AGENT.length) : null
  const canSelect = selectedAgent ? agents.some((agent) => agent.id === selectedAgent) : candidates.some((candidate) => candidate.id === selected)
  const current = status?.agentId ? agentValue(status.agentId) : status?.conversationId
  // Pairing confirms a conversation, so an agent is paired on its home and then bound as itself.
  const bind = async (client: RpcConnection) => {
    if (confirm && pairing) {
      const conversationId = selectedAgent ? (await client.call('agentProfiles.openHome', { id: selectedAgent })).id : selected
      const paired = await client.call('wechatRemote.confirmPairing', { id: pairing.id, conversationId })
      return selectedAgent ? client.call('wechatRemote.bindAgent', { profileId: selectedAgent }) : paired
    }
    return selectedAgent
      ? client.call('wechatRemote.bindAgent', { profileId: selectedAgent, ...(authorized ? { retainAllowed: true } : {}) })
      : client.call('wechatRemote.bindConversation', { conversationId: selected, ...(authorized ? { retainAllowed: true } : {}) })
  }
  return (
    <>
      <SettingsRow
        label={t('WechatRemote.connection')}
        description={t(status?.enabled ? 'WechatRemote.usage' : 'WechatRemote.description')}
        control={() => <span className="muted" role="status">{status ? stateText(status) : t('MobileSettings.loading')}</span>}
      />
      {!pairing && canPair && (
        <SettingsRow
          label={t('WechatRemote.account')}
          control={() => <button type="button" className="button" disabled={busy} onClick={() => void run((client) => client.call('wechatRemote.beginPairing', {}))}>{t('WechatRemote.scan')}</button>}
        />
      )}
      {pairing && (
        <div className="mobile-pairing">
          {pairing.qr && <PairingQrCode text={pairing.qr} label={t('WechatRemote.qr')} />}
          {status?.state === 'pin' && (
            <form className="mobile-inline-form" onSubmit={(event) => {
              event.preventDefault()
              void run((client) => client.call('wechatRemote.submitPin', { id: pairing.id, pin }))
            }}>
              <input className="input" aria-label={t('WechatRemote.pin')} inputMode="numeric" autoComplete="one-time-code" maxLength={8} value={pin} onChange={(event) => setPin(event.target.value.replace(/\D/g, ''))} />
              <button type="submit" className="button" disabled={busy || pin.length < 4}>{t('WechatRemote.submitPin')}</button>
            </form>
          )}
          <button type="button" className="button ghost" disabled={busy} onClick={() => void run((client) => client.call('wechatRemote.cancelPairing', { id: pairing.id }))}>{t('MobileSettings.cancel')}</button>
        </div>
      )}
      {showPicker && status && (
        <SettingsRow
          label={t('WechatRemote.conversation')}
          description={confirm ? t('WechatRemote.authorizeDescription') : t(authorized ? 'WechatRemote.currentDescription' : 'WechatRemote.conversationDescription')}
          control={(labelId) => (
            <form className="mobile-inline-form" onSubmit={(event) => {
              event.preventDefault()
              if (canSelect) void run(bind)
            }}>
              <select className="input wechat-conversation-picker" aria-labelledby={labelId} value={canSelect ? selected : ''} onChange={(event) => setSelected(event.target.value)}>
                <option value="">{t(!candidates.length && !agents.length ? 'WechatRemote.noConversations' : agents.length ? 'WechatRemote.selectWithAgents' : 'WechatRemote.select')}</option>
                <WechatTargetOptions agents={agents} conversations={candidates} />
              </select>
              <button type="submit" className={confirm ? 'button primary' : 'button'} disabled={busy || !canSelect || (!confirm && selected === current)}>
                {t(confirm ? 'WechatRemote.authorize' : 'MobileSettings.save')}
              </button>
            </form>
          )}
        />
      )}
      {authorized && status?.paired && !pairing && !canPair && (
        <WechatConversationAccess candidates={candidates} agents={agents} active={current ?? null} authorized={authorized} authorizedAgents={status.authorizedAgentIds ?? []} busy={busy}
          change={(value, allowed) => void run((client) => value.startsWith(AGENT)
            ? client.call('wechatRemote.setAgentAccess', { profileId: value.slice(AGENT.length), allowed })
            : client.call('wechatRemote.setConversationAccess', { conversationId: value, allowed }))} />
      )}
      {status?.paired && !pairing && (
        <SettingsRow
          label={t('WechatRemote.enabled')}
          control={(labelId) => (
            <div className="mobile-inline-form">
              <Toggle labelId={labelId} checked={status.enabled} disabled={busy || !status.conversationId || Boolean(canPair)} onChange={(enabled) => void run((client) => client.call('wechatRemote.setEnabled', { enabled }))} />
              <button type="button" className="button small" disabled={busy} onClick={() => void remove()}>{t('WechatRemote.remove')}</button>
            </div>
          )}
        />
      )}
      {status?.paired && !pairing && status.notifications && (
        <WechatNotificationSettings notifications={status.notifications} busy={busy}
          change={(kind, enabled) => void run((client) => client.call('wechatRemote.setNotification', { kind, enabled }))} />
      )}
    </>
  )
}

// Agents first, as WeChat's /sessions lists them.
function WechatTargetOptions({ agents, conversations }: { agents: readonly AgentProfile[]; conversations: readonly Conversation[] }) {
  const listed = conversations.map((candidate) => <option key={candidate.id} value={candidate.id}>{conversationTitle(candidate)}</option>)
  if (!agents.length) return <>{listed}</>
  return <>
    <optgroup label={t('WechatRemote.agentsGroup')}>
      {agents.map((agent) => <option key={agent.id} value={agentValue(agent.id)}>{t('WechatRemote.agentHome', { name: agent.name })}</option>)}
    </optgroup>
    {listed.length > 0 && <optgroup label={t('WechatRemote.conversationsGroup')}>{listed}</optgroup>}
  </>
}

function WechatConversationAccess({ candidates, agents, active, authorized, authorizedAgents, busy, change }: {
  candidates: Conversation[]
  agents: AgentProfile[]
  active: string | null
  authorized: string[]
  authorizedAgents: string[]
  busy: boolean
  // value: a conversation id, or an agent's picker value.
  change: (value: string, allowed: boolean) => void
}) {
  const [selected, setSelected] = useState('')
  const remaining = candidates.filter((candidate) => !authorized.includes(candidate.id))
  const remainingAgents = agents.filter((agent) => !authorizedAgents.includes(agent.id))
  const selectedAvailable = remaining.some((candidate) => candidate.id === selected) || remainingAgents.some((agent) => agentValue(agent.id) === selected)
  // An agent's home authorized on its own too counts once, as core counts it.
  const homes = new Set(agents.flatMap((agent) => authorizedAgents.includes(agent.id) && agent.homeConversationId ? [agent.homeConversationId] : []))
  const full = authorizedAgents.length + authorized.filter((id) => !homes.has(id)).length >= WECHAT_MAX_CONVERSATIONS
  return (
    <>
      <SettingsRow
        label={t('WechatRemote.authorizedConversations')}
        description={t(full ? 'WechatRemote.authorizedLimit' : 'WechatRemote.authorizedDescription', { max: WECHAT_MAX_CONVERSATIONS })}
        control={(labelId) => (
          <form className="mobile-inline-form" onSubmit={(event) => {
            event.preventDefault()
            if (!busy && !full && selectedAvailable) {
              change(selected, true)
              setSelected('')
            }
          }}>
            <select className="input wechat-conversation-picker" aria-labelledby={labelId} value={selectedAvailable ? selected : ''} disabled={busy || full || !(remaining.length + remainingAgents.length)} onChange={(event) => setSelected(event.target.value)}>
              <option value="">{t(agents.length ? 'WechatRemote.selectWithAgents' : 'WechatRemote.select')}</option>
              <WechatTargetOptions agents={remainingAgents} conversations={remaining} />
            </select>
            <button className="button" type="submit" disabled={busy || full || !selectedAvailable}>{t('WechatRemote.addAccess')}</button>
          </form>
        )}
      />
      {authorizedAgents.map((id) => {
        const agent = agents.find((each) => each.id === id)
        return agent && (
          <SettingsRow key={id} label={agent.name} description={agentValue(id) === active ? t('WechatRemote.activeAgent') : t('WechatRemote.agentRow')}
            control={() => <button className="button small" type="button" disabled={busy} onClick={() => change(agentValue(id), false)}>{t('WechatRemote.revokeAccess')}</button>} />
        )
      })}
      {authorized.map((id) => {
        const conversation = candidates.find((candidate) => candidate.id === id)
        return conversation && (
          <SettingsRow key={id} label={conversationTitle(conversation)} description={id === active ? t('WechatRemote.activeConversation') : undefined}
            control={() => <button className="button small" type="button" disabled={busy} onClick={() => change(id, false)}>{t('WechatRemote.revokeAccess')}</button>} />
        )
      })}
    </>
  )
}

function WechatNotificationSettings({ notifications, busy, change }: {
  notifications: WechatRemoteNotifications
  busy: boolean
  change: (kind: WechatRemoteNotification, enabled: boolean) => void
}) {
  const title = useId()
  return (
    <section className="wechat-notifications" aria-labelledby={title}>
      <div className="wechat-notifications-heading">
        <h4 id={title} className="settings-row-label">{t('WechatRemote.notifications')}</h4>
        <p className="settings-row-description">{t('WechatRemote.notificationsDescription')}</p>
      </div>
      {WechatRemoteNotification.options.map((kind) => (
        <SettingsRow key={kind} label={t(`WechatRemote.notification.${kind}`)}
          control={(labelId) => <Toggle labelId={labelId} checked={notifications[kind]} disabled={busy} onChange={(enabled) => change(kind, enabled)} />} />
      ))}
    </section>
  )
}
