import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from 'react'
import { PairingQrCode } from './PairingQrCode'
import { WechatRemoteSettings } from './WechatRemoteSettings'
import {
  MOBILE_BRIDGE_DEFAULT_PORT, MOBILE_DEFAULT_PORT, MOBILE_EXTRA_HOSTS_MAX, MOBILE_RELAY_DEFAULT_PORT, MobileBridgeAddress, MobileBridgeCode, MobileBridgeToken, MobileExtraHost, PROJECT_GITHUB_URL, splitBridgeAddress,
  type MobileAccess, type MobileBridge, type MobileDevice, type MobilePairing, type MobileRelay, type MobileRelaySetup, type MobileStatus
} from '@antumi/protocol'
import { askConfirm } from '../confirm-dialog'
import { openGuide, perform, useCore } from '../core-store'
import { t } from '../i18n'
import { canPickFolder, pickFolder } from '../desktop-bridge'
import { agoText } from '../labels'
import { CopyButton } from './CopyButton'
import { SponsorDialog } from './SponsorDialog'
import { Segmented, SettingsGroup, SettingsRow, Toggle } from './SettingsControls'
import { BellIcon, ChevronDownIcon, DownloadIcon, GlobeIcon, HeartIcon, PhoneIcon } from './icons'

// 设置 → 手机 (docs/MOBILE.md): connection methods, with device pairing shared by Antumi Mobile.

export function useMobileSupported(): boolean {
  return useCore((s) => s.rpc?.features.some((feature) => feature === 'mobile' || feature === 'wechat-remote') ?? false)
}

function useMobileStatus(supported: boolean): [MobileStatus | null, (status: MobileStatus) => void] {
  const rpc = useCore((s) => s.rpc)
  const [status, setStatus] = useState<MobileStatus | null>(null)
  useEffect(() => {
    if (!rpc || !supported) return
    let live = true
    const off = rpc.on('mobile.changed', ({ status: next }) => { if (live) setStatus(next) })
    void perform((rpc) => rpc.call('mobile.status', {})).then((next) => { if (live && next) setStatus(next) })
    return () => {
      live = false
      off()
    }
  }, [rpc, supported])
  return [status, setStatus]
}

function stateText(status: MobileStatus): string {
  if (status.state === 'running') return t('MobileSettings.running', { port: status.port })
  if (status.state === 'starting') return t('MobileSettings.starting')
  if (status.state === 'failed') return status.error === 'port-in-use' ? t('MobileSettings.portInUse', { port: status.port }) : t('MobileSettings.failed', { error: status.error ?? '' })
  return t('MobileSettings.off')
}

type ConnectionTab = {
  id: 'wifi' | 'tailscale' | 'wireguard' | 'bridge' | 'wechat'
  label: string
  panel: ReactNode
}

export function MobileSettings() {
  const phones = useCore((s) => s.rpc?.features.includes('mobile') ?? false)
  const wechat = useCore((s) => s.rpc?.features.includes('wechat-remote') ?? false)
  const [status, setStatus] = useMobileStatus(phones)
  const [selected, setSelected] = useState<ConnectionTab['id']>('bridge')
  const id = useId()
  const apply = (next: MobileStatus | null) => next && setStatus(next)
  const tabs: ConnectionTab[] = []
  if (phones) {
    const loading = <p className="muted mobile-empty">{t('MobileSettings.loading')}</p>
    if (status?.bridge !== undefined) tabs.push({ id: 'bridge', label: t('MobileSettings.bridgeTab'), panel: <BridgePanel bridge={status.bridge} onStatus={apply} /> })
    tabs.push(
      { id: 'wifi', label: t('MobileSettings.wifiTab'), panel: status ? <WifiRow status={status} /> : loading },
      { id: 'tailscale', label: t('MobileSettings.tailscale'), panel: status ? <TailscaleRow status={status} /> : loading }
    )
    if (status?.relay !== undefined) tabs.push({ id: 'wireguard', label: 'WireGuard', panel: <RelayRow relay={status.relay} onStatus={apply} /> })
  }
  if (wechat) tabs.push({ id: 'wechat', label: t('WechatRemote.title'), panel: <WechatRemoteSettings /> })
  const active = tabs.find((tab) => tab.id === selected) ?? tabs[0]
  if (!active) return <></>

  const onTabsKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = tabs.indexOf(active)
    let next: number
    switch (event.key) {
      case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break
      case 'ArrowRight': next = (index + 1) % tabs.length; break
      case 'Home': next = 0; break
      case 'End': next = tabs.length - 1; break
      default: return
    }
    const tab = tabs[next]
    if (!tab) return
    event.preventDefault()
    setSelected(tab.id)
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
  }

  return (
    <>
      <SettingsGroup title={t('MobileSettings.ways')} icon={<GlobeIcon />}>
        <div className="mobile-connection-tabs" role="tablist" aria-label={t('MobileSettings.ways')} onKeyDown={onTabsKey}>
          {tabs.map((tab) => (
            <button key={tab.id} id={`${id}-tab-${tab.id}`} type="button" role="tab" aria-selected={tab === active}
              aria-controls={`${id}-panel-${tab.id}`} tabIndex={tab === active ? 0 : -1} onClick={() => setSelected(tab.id)}>
              {tab.label}
            </button>
          ))}
        </div>
        {tabs.map((tab) => (
          <div key={tab.id} id={`${id}-panel-${tab.id}`} role="tabpanel" aria-labelledby={`${id}-tab-${tab.id}`} hidden={tab !== active} tabIndex={0}>
            {tab.panel}
          </div>
        ))}
      </SettingsGroup>
      {phones && status && (
        <div className="mobile-app-settings" hidden={active.id === 'wechat'}>
          <AntumiMobileSettings status={status} onStatus={apply} />
        </div>
      )}
    </>
  )
}

function AntumiMobileSettings({ status, onStatus }: { status: MobileStatus; onStatus: (status: MobileStatus | null) => void }) {
  return (
    <>
      <SettingsGroup title={t('MobileSettings.app')} icon={<PhoneIcon />}>
        <SettingsRow
          label={t('MobileSettings.allow')}
          description={t('MobileSettings.allowDescription')}
          control={(labelId) => <Toggle labelId={labelId} checked={status.enabled} onChange={(enabled) => void perform((rpc) => rpc.call('mobile.setEnabled', { enabled })).then(onStatus)} />}
        />
        {status.enabled && (
          <SettingsRow
            label={t('MobileSettings.state')}
            description={status.addresses.length > 0 ? t('MobileSettings.addresses', { addresses: status.addresses.join('、') }) : t('MobileSettings.noAddresses')}
            control={() => <span className={status.state === 'failed' ? 'mobile-state-failed' : 'muted'} role="status">{stateText(status)}</span>}
          />
        )}
        {status.projectRoot !== undefined && <SettingsRow label={t('MobileSettings.projectRoot')}
          description={<>{t('MobileSettings.projectRootDescription')}{status.projectRoot && <span className="worktree-root-path mono">{status.projectRoot}</span>}</>}
          control={() => <span className="worktree-root-actions">
            {canPickFolder() && <button type="button" className="button" onClick={async () => {
              const path = await pickFolder(status.projectRoot ?? undefined)
              if (path) onStatus(await perform((rpc) => rpc.call('mobile.setProjectRoot', { path })))
            }}>{t('WorktreeRootSettings.choose')}</button>}
            {status.projectRoot && <button type="button" className="button" onClick={() => void perform((rpc) => rpc.call('mobile.setProjectRoot', { path: null })).then(onStatus)}>{t('MobileSettings.stopSharing')}</button>}
          </span>} />}
        <PortRow status={status} onStatus={onStatus} />
        {status.extraHosts && <ExtraHostsRow saved={status.extraHosts} onStatus={onStatus} />}
        <SettingsRow
          label={t('MobileSettings.guide')}
          description={t('MobileSettings.guideDescription')}
          control={() => <button type="button" className="button" onClick={openGuide}>{t('MobileSettings.openGuide')}</button>}
        />
      </SettingsGroup>
      {status.enabled && (
        <SettingsGroup title={t('MobileSettings.devices')} icon={<PhoneIcon />}>
          <SettingsRow
            label={t('MobileSettings.addPhone')}
            description={t('MobileSettings.addPhoneDescription')}
            control={() => (
              <button type="button" className="button" disabled={status.state !== 'running'} onClick={() => void perform((rpc) => rpc.call('mobile.beginPairing', {}))}>
                {status.pairing ? t('MobileSettings.newCode') : t('MobileSettings.addPhone')}
              </button>
            )}
          />
          {status.pairing && <PairingPanel pairing={status.pairing} onStatus={onStatus} />}
          {status.devices.length === 0 && !status.pairing && <p className="settings-row-description mobile-empty">{t('MobileSettings.noDevices')}</p>}
          {status.devices.map((device) => <DeviceRow key={device.id} device={device} onStatus={onStatus} />)}
        </SettingsGroup>
      )}
      <SettingsGroup title={t('MobileSettings.push')} icon={<BellIcon />}>
        <PushRow status={status} onStatus={onStatus} />
      </SettingsGroup>
      <SettingsGroup title={t('MobileSettings.download')} icon={<DownloadIcon />}>
        <SettingsRow
          label={t('MobileSettings.android')}
          description={t('MobileSettings.downloadDescription')}
          control={() => <a className="button" href={`${PROJECT_GITHUB_URL}/releases?q=tag:mobile-v0&expanded=true`} target="_blank" rel="noreferrer">{t('MobileSettings.openReleases')}</a>}
        />
        <SettingsRow
          label={t('MobileSettings.harmony')}
          description={t('MobileSettings.harmonyDescription')}
          control={() => <a className="button" href={`${PROJECT_GITHUB_URL}/releases?q=tag:harmony-v0&expanded=true`} target="_blank" rel="noreferrer">{t('MobileSettings.openReleases')}</a>}
        />
      </SettingsGroup>
    </>
  )
}

function PortRow({ status, onStatus }: { status: MobileStatus; onStatus: (status: MobileStatus | null) => void }) {
  const [draft, setDraft] = useState(String(status.port))
  useEffect(() => setDraft(String(status.port)), [status.port])
  const value = Number(draft)
  const valid = Number.isInteger(value) && value >= 1024 && value <= 65535
  return (
    <SettingsRow
      label={t('MobileSettings.port')}
      description={t('MobileSettings.portDescription', { port: MOBILE_DEFAULT_PORT })}
      control={(labelId) => (
        <form className="mobile-inline-form" onSubmit={(event) => {
          event.preventDefault()
          if (valid && value !== status.port) void perform((rpc) => rpc.call('mobile.setPort', { port: value })).then(onStatus)
        }}>
          <input className="input mobile-port" aria-labelledby={labelId} inputMode="numeric" value={draft} onChange={(event) => setDraft(event.target.value.replace(/\D/g, ''))} />
          <button type="submit" className="button" disabled={!valid || value === status.port}>{t('MobileSettings.save')}</button>
        </form>
      )}
    />
  )
}

// Addresses of this machine's own networks: not Tailscale's, the relay's or ones the user added.
// 100.64/10 is left out too, being Tailscale's and other VPNs'.
function localAddresses(status: MobileStatus): string[] {
  const added = new Set([status.relay?.address, ...(status.extraHosts ?? [])])
  return status.addresses.filter((address) => !address.endsWith('.ts.net') && !added.has(address) && !/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(address))
}

function WifiRow({ status }: { status: MobileStatus }) {
  const local = localAddresses(status)
  return (
    <SettingsRow
      label={t('MobileSettings.wifi')}
      description={t('MobileSettings.wifiDescription')}
      control={() => <span className="muted">{local.length > 0 ? local.join('、') : t('MobileSettings.wifiNone')}</span>}
    />
  )
}

function TailscaleRow({ status }: { status: MobileStatus }) {
  const name = status.addresses.find((address) => address.endsWith('.ts.net'))
  return (
    <SettingsRow
      label={t('MobileSettings.tailscale')}
      description={t('MobileSettings.tailscaleDescription')}
      control={() => name
        ? <span className="mobile-ready">{t('MobileSettings.tailscaleReady', { name })}</span>
        : <a className="button" href="https://tailscale.com/download" target="_blank" rel="noreferrer">{t('MobileSettings.tailscaleDownload')}</a>}
    />
  )
}

function relayStateText(relay: MobileRelay): string {
  if (relay.state === 'off') return t('MobileSettings.relayOff')
  if (relay.state === 'downloading') return t('MobileSettings.relayDownloading')
  if (relay.state === 'connected') return t('MobileSettings.relayConnected', { ago: relay.handshakeAt ? agoText(relay.handshakeAt) : '' })
  if (relay.state === 'waiting') return t('MobileSettings.relayWaiting', { port: relay.port })
  if (relay.error === 'unsupported-platform') return t('MobileSettings.relayUnsupported')
  if (relay.error === 'download-failed') return t('MobileSettings.relayDownloadFailed')
  return t('MobileSettings.relayExited', { error: relay.error ?? '' })
}

function RelayRow({ relay, onStatus }: { relay: MobileRelay | null; onStatus: (status: MobileStatus | null) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <SettingsRow
        label={t('MobileSettings.relay')}
        description={relay && !open
          ? <span className={relay.state === 'failed' ? 'mobile-field-error' : relay.state === 'connected' ? 'mobile-ready' : undefined}>{relayStateText(relay)}</span>
          : t('MobileSettings.relayDescription')}
        control={() => (
          <button type="button" className="button" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? t('MobileSettings.relayHide') : relay ? t('MobileSettings.relayShow') : t('MobileSettings.relaySetUp')}
          </button>
        )}
      />
      {open && <RelayPanel relay={relay} onStatus={onStatus} />}
    </>
  )
}

function RelayForm({ relay, onStatus, onDone }: { relay: MobileRelay | null; onStatus: (status: MobileStatus | null) => void; onDone: () => void }) {
  const [server, setServer] = useState(relay?.server ?? '')
  const [port, setPort] = useState(String(relay?.port ?? MOBILE_RELAY_DEFAULT_PORT))
  const [bandwidth, setBandwidth] = useState(relay?.bandwidth ? String(relay.bandwidth) : '')
  const host = MobileExtraHost.safeParse(server)
  const portNumber = Number(port)
  const portValid = Number.isInteger(portNumber) && portNumber >= 1 && portNumber <= 65535
  const mbps = bandwidth.trim() ? Number(bandwidth) : null
  const bandwidthValid = mbps === null || (Number.isFinite(mbps) && mbps > 0 && mbps <= 100_000)
  const problem = server.trim() && !host.success ? t('MobileSettings.extraHostsInvalid', { host: server.trim() }) : null
  return (
    <form className="mobile-relay-step" onSubmit={(event) => {
      event.preventDefault()
      if (!host.success || !portValid || !bandwidthValid) return
      void perform((rpc) => rpc.call('mobile.setRelay', { server: host.data, port: portNumber, bandwidth: mbps })).then((next) => {
        onStatus(next)
        if (next) onDone()
      })
    }}>
      <p className="settings-row-label">{t('MobileSettings.relayServer')}</p>
      <p className="settings-row-description">{problem ? <span className="mobile-field-error" role="alert">{problem}</span> : t('MobileSettings.relayServerDescription')}</p>
      <div className="mobile-inline-form">
        <input className="input mobile-hosts" aria-label={t('MobileSettings.relayServer')} placeholder="8.8.8.8" value={server} onChange={(event) => setServer(event.target.value)} />
        <input className="input mobile-port" aria-label={t('MobileSettings.relayPort')} title={t('MobileSettings.relayPort')} inputMode="numeric" value={port} onChange={(event) => setPort(event.target.value.replace(/\D/g, ''))} />
        <input className="input mobile-port" aria-label={t('MobileSettings.relayBandwidth')} title={t('MobileSettings.relayBandwidth')} placeholder={t('MobileSettings.relayBandwidthPlaceholder')} inputMode="decimal" value={bandwidth} onChange={(event) => setBandwidth(event.target.value.replace(/[^\d.]/g, ''))} />
        <button type="submit" className="button primary" disabled={!host.success || !portValid || !bandwidthValid}>{relay ? t('MobileSettings.save') : t('MobileSettings.relayCreate')}</button>
        {relay && <button type="button" className="button ghost" onClick={onDone}>{t('MobileSettings.cancel')}</button>}
      </div>
    </form>
  )
}

function RelayPanel({ relay, onStatus }: { relay: MobileRelay | null; onStatus: (status: MobileStatus | null) => void }) {
  const [editing, setEditing] = useState(false)
  const [setup, setSetup] = useState<MobileRelaySetup | null>(null)
  const [showConfig, setShowConfig] = useState(false)
  const server = relay?.server
  const port = relay?.port
  useEffect(() => {
    if (!server) return
    let live = true
    void perform((rpc) => rpc.call('mobile.relaySetup', {})).then((next) => { if (live) setSetup(next) })
    return () => { live = false }
  }, [server, port])
  if (!relay || editing) return <div className="mobile-relay"><RelayForm relay={relay} onStatus={onStatus} onDone={() => setEditing(false)} /></div>
  const stop = async () => {
    const confirmed = await askConfirm({ message: t('MobileSettings.relayRemoveConfirm'), confirm: t('MobileSettings.relayRemove'), danger: true })
    if (confirmed) onStatus(await perform((rpc) => rpc.call('mobile.removeRelay', {})))
  }
  return (
    <div className="mobile-relay">
      <div className="mobile-relay-step">
        <p className="settings-row-label">{t('MobileSettings.relayStep1', { server: relay.server })}</p>
        <p className="settings-row-description">{t('MobileSettings.relayStep1Description', { port: relay.port })}</p>
        <div className="mobile-pairing-actions">
          {setup && <CopyButton text={setup.serverScript} label={t('MobileSettings.relayCopyScript')}>{t('MobileSettings.relayCopyScript')}</CopyButton>}
        </div>
      </div>
      <div className="mobile-relay-step">
        <p className="settings-row-label">{t('MobileSettings.relayStep2')}</p>
        <p className="settings-row-description" role="status">{relayStateText(relay)}</p>
        {relay.state === 'failed' && (
          <div className="mobile-pairing-actions">
            <button type="button" className="button" onClick={() => void perform((rpc) => rpc.call('mobile.setRelay', { server: relay.server, port: relay.port, bandwidth: relay.bandwidth ?? null })).then(onStatus)}>{t('MobileSettings.relayRetry')}</button>
          </div>
        )}
      </div>
      <div className="mobile-relay-step">
        <p className="settings-row-label">{t('MobileSettings.relayStep3')}</p>
        <p className="settings-row-description">{t('MobileSettings.relayStep3Description')}</p>
        <div className="mobile-relay-codes">
          <figure>
            <PairingQrCode text={WIREGUARD_INSTALL_URL} label={t('MobileSettings.relayInstallCode')} />
            <figcaption className="settings-row-description">{t('MobileSettings.relayInstallCode')}</figcaption>
          </figure>
          <figure>
            {showConfig && setup
              ? <PairingQrCode text={setup.phoneConfig} label={t('MobileSettings.relayConfigCode')} />
              : <button type="button" className="button mobile-relay-reveal" onClick={() => setShowConfig(true)}>{t('MobileSettings.relayShowConfig')}</button>}
            <figcaption className="settings-row-description">{t('MobileSettings.relayConfigCode')}</figcaption>
          </figure>
        </div>
      </div>
      <div className="mobile-pairing-actions">
        <button type="button" className="button" onClick={() => setEditing(true)}>{t('MobileSettings.relayChangeServer')}</button>
        <button type="button" className="button ghost" onClick={() => void stop()}>{t('MobileSettings.relayRemove')}</button>
      </div>
    </div>
  )
}

const WIREGUARD_INSTALL_URL = 'https://www.wireguard.com/install/'

// The author's own bridge is shared by invitation: its address is given over WeChat, never built in.
const AUTHOR_WECHAT = 'Wang_hero2014'
// What the author looks for in a friend request, in either language.
const AUTHOR_WECHAT_NOTE = 'Antumi 中转'

const BRIDGE_ERRORS = {
  'wrong-secret': 'MobileSettings.bridgeWrongSecret',
  'token-required': 'MobileSettings.bridgeTokenRequired',
  'token-invalid': 'MobileSettings.bridgeTokenInvalid',
  'token-expired': 'MobileSettings.bridgeTokenExpired',
  'code-required': 'MobileSettings.bridgeCodeRequired',
  'code-invalid': 'MobileSettings.bridgeCodeInvalid',
  removed: 'MobileSettings.bridgeRemoved',
  'key-mismatch': 'MobileSettings.bridgeKeyMismatch',
  full: 'MobileSettings.bridgeFull',
  drained: 'MobileSettings.bridgeDrained'
} as const

function bridgeStateText(bridge: MobileBridge): string {
  if (bridge.state === 'off') return t('MobileSettings.bridgeOff')
  if (bridge.state === 'connecting') return t('MobileSettings.bridgeConnecting')
  if (bridge.state === 'connected') {
    if (bridge.draining) return t('MobileSettings.bridgeDraining', { address: bridge.address })
    return bridge.label
      ? t('MobileSettings.bridgeConnectedAs', { address: bridge.address, label: bridge.label })
      : t('MobileSettings.bridgeConnected', { address: bridge.address })
  }
  const error = Object.entries(BRIDGE_ERRORS).find(([code]) => code === bridge.error)?.[1]
  return error ? t(error) : t('MobileSettings.bridgeFailed', { error: bridge.error ?? '' })
}

function BridgePanel({ bridge, onStatus }: { bridge: MobileBridge | null; onStatus: (status: MobileStatus | null) => void }) {
  const [selfHosted, setSelfHosted] = useState(false)
  const [sponsorDialog, setSponsorDialog] = useState<'manual' | 'connected' | null>(null)
  const [pendingAddress, setPendingAddress] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [address, setAddress] = useState(bridge?.address ?? '')
  const connected = bridge?.state === 'connected' && !bridge.draining
  useEffect(() => setAddress(bridge?.address ?? ''), [bridge?.address])
  useEffect(() => {
    if (!connected || pendingAddress !== bridge.address) return
    setPendingAddress(null)
    setSponsorDialog('connected')
  }, [bridge?.address, connected, pendingAddress])
  // An invitation or code comes pasted after the address, as `host:port#token` or `host:port#code.<code>`;
  // it is sent apart and not shown again.
  const pasted = splitBridgeAddress(address)
  const parsed = MobileBridgeAddress.safeParse(pasted.address)
  const tokenValid = pasted.token === undefined || MobileBridgeToken.safeParse(pasted.token).success
  const codeValid = pasted.code === undefined || MobileBridgeCode.safeParse(pasted.code).success
  const changed = pasted.address !== (bridge?.address ?? '') || pasted.token !== undefined || pasted.code !== undefined
  const stop = async () => {
    const confirmed = await askConfirm({ message: t('MobileSettings.bridgeRemoveConfirm'), confirm: t('MobileSettings.relayRemove'), danger: true })
    if (confirmed) {
      setPendingAddress(null)
      onStatus(await perform((rpc) => rpc.call('mobile.removeBridge', {})))
    }
  }
  return (
    <div className="mobile-relay">
      {!bridge && (
        <div className="mobile-relay-step">
          <p className="settings-row-label">{t('MobileSettings.bridgeAuthor')}</p>
          <p className="settings-row-description">{t('MobileSettings.bridgeAuthorDescription', { wechat: AUTHOR_WECHAT, note: AUTHOR_WECHAT_NOTE })}</p>
          <div className="mobile-pairing-actions">
            <CopyButton text={AUTHOR_WECHAT} label={t('MobileSettings.bridgeCopyWechat')}>{t('MobileSettings.bridgeCopyWechat')}</CopyButton>
          </div>
        </div>
      )}
      <form className="mobile-relay-step" onSubmit={(event) => {
        event.preventDefault()
        if (saving || !parsed.success || !tokenValid || !codeValid || !changed) return
        const next = { address: parsed.data, ...(pasted.token ? { token: pasted.token } : {}), ...(pasted.code ? { code: pasted.code } : {}) }
        setPendingAddress(null)
        setSaving(true)
        void perform((rpc) => rpc.call('mobile.setBridge', next)).then((status) => {
          setSaving(false)
          onStatus(status)
          if (status) {
            setAddress(next.address)
            setPendingAddress(next.address)
          }
        })
      }}>
        <p className="settings-row-label">{t('MobileSettings.bridgeStep2')}</p>
        <p className="settings-row-description">{pasted.address && !parsed.success
          ? <span className="mobile-field-error" role="alert">{t('MobileSettings.bridgeInvalid', { address: pasted.address })}</span>
          : !tokenValid
            ? <span className="mobile-field-error" role="alert">{t('MobileSettings.bridgeInvalidToken')}</span>
            : !codeValid
              ? <span className="mobile-field-error" role="alert">{t('MobileSettings.bridgeInvalidCode')}</span>
              : t('MobileSettings.bridgeStep2Description', { port: MOBILE_BRIDGE_DEFAULT_PORT })}</p>
        <div className="mobile-inline-form">
          <input className="input mobile-hosts" aria-label={t('MobileSettings.bridgeStep2')} value={address} onChange={(event) => setAddress(event.target.value)} />
          <button type="submit" className="button primary" disabled={saving || !parsed.success || !tokenValid || !codeValid || !changed}>{t('MobileSettings.save')}</button>
        </div>
      </form>
      {bridge && (
        <div className="mobile-bridge-status mobile-relay-step">
          <div className="mobile-bridge-heading">
            <p className="settings-row-label">{t('MobileSettings.bridgeStep3')}</p>
            <button type="button" className="button ghost" onClick={() => void stop()}>{t('MobileSettings.relayRemove')}</button>
          </div>
          <p className={`settings-row-description mobile-bridge-state${connected ? ' mobile-ready' : bridge.state === 'failed' ? ' mobile-field-error' : ''}`} role="status">
            {connected && <span className="mobile-device-online" aria-hidden="true" />}
            {bridgeStateText(bridge)}
          </p>
          <p className="settings-row-description mobile-bridge-hint">{t('MobileSettings.bridgeStep3Description')}</p>
        </div>
      )}
      {connected && (
        <div className="mobile-bridge-sponsor">
          <p className="settings-row-description">{t('MobileSettings.bridgeSponsorDescription')}</p>
          <button type="button" className="button mobile-bridge-sponsor-button" onClick={() => setSponsorDialog('manual')}>
            <HeartIcon />{t('MobileSettings.bridgeSponsor')}
          </button>
        </div>
      )}
      {sponsorDialog && <SponsorDialog onClose={() => setSponsorDialog(null)}
        title={sponsorDialog === 'connected' ? t('MobileSettings.bridgeSuccess') : undefined}
        description={sponsorDialog === 'connected' ? t('MobileSettings.bridgeSuccessSponsor') : undefined} />}
      <div className="mobile-bridge-install">
        <button type="button" className="button ghost" aria-expanded={selfHosted} onClick={() => setSelfHosted(!selfHosted)}>
          <ChevronDownIcon />{t('MobileSettings.bridge')}
        </button>
        {selfHosted && <BridgeInstall />}
      </div>
    </div>
  )
}

function BridgeInstall() {
  const [script, setScript] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void perform((rpc) => rpc.call('mobile.bridgeInstallScript', {})).then((next) => { if (live && next) setScript(next.script) })
    return () => { live = false }
  }, [])
  return (
    <div className="mobile-relay-step">
      <p className="settings-row-description">{t('MobileSettings.bridgeStep1Description', { port: MOBILE_BRIDGE_DEFAULT_PORT })}</p>
      <div className="mobile-pairing-actions">
        {script && <CopyButton text={script} label={t('MobileSettings.bridgeCopyScript')}>{t('MobileSettings.bridgeCopyScript')}</CopyButton>}
      </div>
    </div>
  )
}

// Typed as one line: commas, spaces or 、 between them.
function hostsOf(text: string): string[] {
  return text.split(/[\s,，、]+/).filter(Boolean)
}

function ExtraHostsRow({ saved, onStatus }: { saved: readonly string[]; onStatus: (status: MobileStatus | null) => void }) {
  const joined = saved.join(', ')
  const [draft, setDraft] = useState(joined)
  useEffect(() => setDraft(joined), [joined])
  const hosts = hostsOf(draft)
  const wrong = hosts.find((host) => !MobileExtraHost.safeParse(host).success)
  const tooMany = hosts.length > MOBILE_EXTRA_HOSTS_MAX
  const problem = wrong !== undefined ? t('MobileSettings.extraHostsInvalid', { host: wrong }) : tooMany ? t('MobileSettings.extraHostsTooMany', { max: MOBILE_EXTRA_HOSTS_MAX }) : null
  const changed = hosts.join(', ') !== joined
  return (
    <SettingsRow
      label={t('MobileSettings.extraHosts')}
      description={problem ? <span className="mobile-field-error" role="alert">{problem}</span> : t('MobileSettings.extraHostsDescription')}
      control={(labelId) => (
        <form className="mobile-inline-form" onSubmit={(event) => {
          event.preventDefault()
          if (!problem && changed) void perform((rpc) => rpc.call('mobile.setExtraHosts', { hosts })).then(onStatus)
        }}>
          <input className="input mobile-hosts" aria-labelledby={labelId} placeholder="10.77.0.2" value={draft} onChange={(event) => setDraft(event.target.value)} />
          <button type="submit" className="button" disabled={problem !== null || !changed}>{t('MobileSettings.save')}</button>
        </form>
      )}
    />
  )
}

function useNow(every: number): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), every)
    return () => clearInterval(timer)
  }, [every])
  return now
}

function PairingPanel({ pairing, onStatus }: { pairing: MobilePairing; onStatus: (status: MobileStatus | null) => void }) {
  const now = useNow(1000)
  const left = Math.max(0, Math.round((pairing.expiresAt - now) / 1000))
  const answer = (access: MobileAccess | null) => void perform((rpc) => rpc.call('mobile.confirmPairing', { pairingId: pairing.id, access })).then(onStatus)
  if (pairing.request) {
    const { request } = pairing
    return (
      <div className="mobile-pairing" role="alertdialog" aria-labelledby="mobile-confirm-title">
        <p id="mobile-confirm-title" className="settings-row-label">{t('MobileSettings.confirmTitle', { name: request.name })}</p>
        <p className="mobile-code" aria-label={t('MobileSettings.codeLabel')}>{request.code.slice(0, 3)} {request.code.slice(3)}</p>
        <p className="settings-row-description">{t('MobileSettings.confirmHint')}</p>
        <p className="settings-row-description">{t('MobileSettings.operateWarning')}</p>
        <div className="mobile-pairing-actions">
          <button type="button" className="button" onClick={() => answer('view')}>{t('MobileSettings.allowView')}</button>
          <button type="button" className="button primary" onClick={() => answer('operate')}>{t('MobileSettings.allowOperate')}</button>
          <button type="button" className="button ghost" onClick={() => answer(null)}>{t('MobileSettings.refuse')}</button>
        </div>
      </div>
    )
  }
  return (
    <div className="mobile-pairing">
      <PairingQrCode text={pairing.uri} />
      <div className="mobile-pairing-text">
        <p className="settings-row-label">{t('MobileSettings.scan')}</p>
        <p className="settings-row-description">{t('MobileSettings.scanHint', { minutes: Math.floor(left / 60), seconds: String(left % 60).padStart(2, '0') })}</p>
        <div className="mobile-pairing-actions">
          <CopyButton text={pairing.uri} label={t('MobileSettings.copyLink')}>{t('MobileSettings.copyLink')}</CopyButton>
          <button type="button" className="button ghost" onClick={() => void perform((rpc) => rpc.call('mobile.cancelPairing', {})).then(onStatus)}>{t('MobileSettings.cancel')}</button>
        </div>
      </div>
    </div>
  )
}

function DeviceRow({ device, onStatus }: { device: MobileDevice; onStatus: (status: MobileStatus | null) => void }) {
  const seen = device.online ? t('MobileSettings.online') : device.lastSeenAt ? t('MobileSettings.lastSeen', { ago: agoText(device.lastSeenAt) }) : t('MobileSettings.neverSeen')
  const revoke = async () => {
    const confirmed = await askConfirm({ message: t('MobileSettings.revokeConfirm', { name: device.name }), confirm: t('MobileSettings.revoke'), danger: true })
    if (confirmed) onStatus(await perform((rpc) => rpc.call('mobile.revoke', { deviceId: device.id })))
  }
  return (
    <SettingsRow
      // The dot only adds to the words, which still say it is online.
      label={<span className="mobile-device-name">{device.online ? <span className="mobile-device-online" aria-hidden="true" /> : null}{device.name}</span>}
      description={`${platformName(device.platform)} · ${seen} · ${t('MobileSettings.pairedAgo', { ago: agoText(device.pairedAt) })}${device.push ? ` · ${t('MobileSettings.devicePush')}` : ''}`}
      control={(labelId) => (
        <div className="mobile-device-controls">
          <Segmented
            labelId={labelId}
            value={device.access}
            options={[{ value: 'view', label: t('MobileSettings.view') }, { value: 'operate', label: t('MobileSettings.operate') }]}
            onChange={(access) => void perform((rpc) => rpc.call('mobile.setAccess', { deviceId: device.id, access })).then(onStatus)}
          />
          <button type="button" className="button small" onClick={() => void revoke()}>{t('MobileSettings.revoke')}</button>
        </div>
      )}
    />
  )
}

function platformName(platform: MobileDevice['platform']): string {
  return platform === 'android' ? 'Android' : platform === 'ios' ? 'iOS' : platform === 'web' ? t('MobileSettings.web') : t('MobileSettings.otherPlatform')
}

function PushRow({ status, onStatus }: { status: MobileStatus; onStatus: (status: MobileStatus | null) => void }) {
  const [draft, setDraft] = useState(status.pushUrl ?? '')
  useEffect(() => setDraft(status.pushUrl ?? ''), [status.pushUrl])
  const trimmed = draft.trim()
  const valid = trimmed === '' || /^https?:\/\/\S+$/i.test(trimmed)
  return (
    <SettingsRow
      label={t('MobileSettings.pushUrl')}
      description={t('MobileSettings.pushDescription')}
      control={(labelId) => (
        <form className="mobile-inline-form" onSubmit={(event) => {
          event.preventDefault()
          if (valid) void perform((rpc) => rpc.call('mobile.setPushUrl', { url: trimmed || null })).then(onStatus)
        }}>
          <input className="input mobile-push" aria-labelledby={labelId} placeholder="https://ntfy.sh/…" value={draft} onChange={(event) => setDraft(event.target.value)} />
          <button type="submit" className="button" disabled={!valid || trimmed === (status.pushUrl ?? '')}>{t('MobileSettings.save')}</button>
        </form>
      )}
    />
  )
}
