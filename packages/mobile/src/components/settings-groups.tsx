import { useEffect, useState, type ComponentProps, type ReactElement } from 'react'
import { ActivityIndicator, Alert, AppState, Linking, Pressable, StyleSheet, Switch, Text, TextInput, View, useColorScheme } from 'react-native'
import * as LocalAuthentication from 'expo-local-authentication'
import { BatteryCharging, Bell, Download, Fingerprint, Gauge, Info, KeyRound, Laptop, LogOut, MessageSquare, Palette, Pencil, RefreshCw, Settings, Shield, SunMoon, Wifi, WifiOff } from 'lucide-react-native'
import { androidNotices, backgroundService, computerNotices } from '../android-connection'
import { apkUpdatesAvailable, openApkUpdate } from '../apk-update'
import { t } from '../i18n'
import { push, reset, useNavigation } from '../navigation'
import { APPEARANCES, PALETTE_NAMES, appearanceOf, paletteOf, type AppearanceChoice, type PaletteName } from '../appearance-choice'
import { computerOf, connect, disconnect, forget, pushTurnedOff, pushTurnedOn, renameComputer, setAppearance, setBackgroundConnection, setConversationAlerts, setLock, setPalette, setOfflineAlerts, setOfflineRecovery, startBackgroundConnection, useSession } from '../session'
import { quotaNotices, openAppSettings, pushAvailable, startPush, usePush, type PushState } from '../push'
import { sshAvailable } from '../ssh'
import { sshSummary } from '../ssh-config'
import { computerLabel, type Computer } from '../storage'
import { PALETTES, radius, space, type, useTheme } from '../theme'
import { checkNow, currentVersion, updatesSupported, useUpdate } from '../updates'
import { updateFailure } from '../update-failure'
import { Dialog } from './dialog'
import { Button, ListGroup, ListRow, Muted, Segmented, tap } from './ui'

// The phone's settings as groups, shared by the 我的 tab and the settings reached with no computer
// picked: notifications, appearance, security, the current computer and about.

// The track in the theme colour when on. The thumb is the card's colour in light, where a palette
// whose text on the accent is dark would otherwise draw a black knob; in dark a card-coloured thumb
// vanishes into the card, so it is grey off and on-primary on.
function SettingSwitch(props: Omit<ComponentProps<typeof Switch>, 'trackColor' | 'thumbColor'>) {
  const theme = useTheme()
  const dark = useColorScheme() === 'dark'
  return <Switch {...props} trackColor={{ true: theme.primary, false: theme.sunken }} thumbColor={!dark ? theme.surface : props.value ? theme.primaryText : theme.text3} />
}

function pushText(state: PushState, refused: string | null): string {
  if (refused) return refused
  switch (state.kind) {
    case 'off': return t('pushOff')
    case 'pending': return t('pushPending')
    case 'on': return t('pushOn')
    case 'unsupported': return t('pushUnsupported')
    case 'failed': return state.reason === 'ACTION_REQUIRED' ? t('pushActionRequired') : t('pushFailed', { reason: state.reason })
  }
}

// Push through the phone's UnifiedPush app, for whichever computer is connected.
function usePushRows(): ReactElement[] {
  const state = usePush((s) => s.state)
  const [refused, setRefused] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (!pushAvailable()) return []
  const turn = async (on: boolean) => {
    setBusy(true)
    setRefused(null)
    try {
      if (!on) return await pushTurnedOff()
      const why = await startPush()
      if (why === 'no-distributor') setRefused(t('pushNoDistributor'))
      else if (why === 'denied') setRefused(t('pushDenied'))
      else if (why === null) await pushTurnedOn()
    } finally {
      setBusy(false)
    }
  }
  const on = state.kind !== 'off'
  return [
    <ListRow key="push" icon={Bell} title={t('pushTitle')} subtitle={pushText(state, refused)} subtitleLines={4} chevron={false}
      trailing={<SettingSwitch accessibilityLabel={t('pushTitle')} value={on} disabled={busy} onValueChange={(value) => void turn(value)} />} />,
    ...(on ? [<ListRow key="push-background" icon={BatteryCharging} title={t('pushBackground')} subtitle={t('pushBackgroundHint')} subtitleLines={4} onPress={openAppSettings} />] : [])
  ]
}

// Whether the system lets a kind of notice through, asked again each time the app comes back. ask
// stays the same function across renders.
const askConversation = () => androidNotices.allowed()
const askQuota = () => quotaNotices.allowed()
const askOffline = () => computerNotices.allowed()

function useAllowed(available: boolean, ask: () => Promise<boolean>): [boolean | null, (value: boolean | null) => void] {
  const [allowed, setAllowed] = useState<boolean | null>(null)
  useEffect(() => {
    if (!available) return
    const check = () => void ask().then(setAllowed, () => setAllowed(false))
    check()
    const resumed = AppState.addEventListener('change', (state) => { if (state === 'active') check() })
    return () => resumed.remove()
  }, [available, ask])
  return [allowed, setAllowed]
}

// Every notice the phone gives and the connection that keeps them coming, as switches. computer:
// the one picked, whose offline alerts are its own; null with none picked.
export function NotificationGroup({ computer }: { computer: Computer | null }) {
  const settings = useSession((s) => s.settings)
  const background = useSession((s) => s.backgroundState)
  const current = useSession(computerOf)
  const pushState = usePush((s) => s.state)
  const [quota, setQuota] = useState(quotaNotices.enabled)
  const [noticesAllowed, setNoticesAllowed] = useAllowed(androidNotices.available, askConversation)
  const [quotaAllowed, setQuotaAllowed] = useAllowed(androidNotices.available && quotaNotices.available, askQuota)
  const [offlineAllowed, setOfflineAllowed] = useAllowed(computerNotices.available, askOffline)
  const pushRows = usePushRows()
  const backgroundText = background === 'running' ? t('backgroundRunning') : background === 'starting' ? t('backgroundStarting')
    : background === 'failed' ? t('backgroundFailed') : t('backgroundStopped')
  const toggleNotices = (enabled: boolean) => {
    void setConversationAlerts(enabled)
    if (enabled) void androidNotices.allowed(true).then(setNoticesAllowed, () => setNoticesAllowed(false))
  }
  const toggleQuota = (enabled: boolean) => {
    quotaNotices.set(enabled)
    setQuota(enabled)
    if (enabled) void quotaNotices.allowed(true).then(setQuotaAllowed, () => setQuotaAllowed(false))
    void pushTurnedOn().catch(() => Alert.alert(t('pushTitle'), t('settingsSaveFailed')))
  }
  const toggleOffline = (enabled: boolean) => {
    void setOfflineAlerts(enabled)
    if (enabled) void computerNotices.allowed(true).then(setOfflineAllowed, () => setOfflineAllowed(false))
  }
  const blocked = (settings.conversationAlerts && noticesAllowed === false) || (quota && quotaAllowed === false) || Boolean(computer?.offlineAlerts && offlineAllowed === false)
  const rows: ReactElement[] = [...pushRows]
  if (backgroundService.available) {
    rows.push(<ListRow key="background" icon={Wifi} title={t('backgroundConnection')} subtitle={settings.backgroundConnection ? backgroundText : null} chevron={false}
      trailing={<SettingSwitch accessibilityLabel={t('backgroundConnection')} value={settings.backgroundConnection} onValueChange={(enabled) => void setBackgroundConnection(enabled)} />} />)
    if (settings.backgroundConnection && current && !current.paused && (background === 'stopped' || background === 'failed')) {
      rows.push(<ListRow key="start-background" icon={RefreshCw} title={t('startBackground')} onPress={startBackgroundConnection} chevron={false} />)
    }
  }
  if (androidNotices.available) {
    rows.push(<ListRow key="alerts" icon={MessageSquare} title={t('conversationAlerts')}
      subtitle={!settings.conversationAlerts ? null : noticesAllowed === false ? t('noticesBlocked') : pushState.kind === 'on' && pushState.computerKey === current?.key ? t('alertsByPush') : null} chevron={false}
      trailing={<SettingSwitch accessibilityLabel={t('conversationAlerts')} value={settings.conversationAlerts} onValueChange={toggleNotices} />} />)
    if (quotaNotices.available) {
      rows.push(<ListRow key="quota" icon={Gauge} title={t('quotaAlerts')} subtitle={quota && quotaAllowed === false ? t('noticesBlocked') : null} chevron={false}
        trailing={<SettingSwitch accessibilityLabel={t('quotaAlerts')} value={quota} onValueChange={toggleQuota} />} />)
    }
  }
  if (computerNotices.available && computer) {
    rows.push(<ListRow key="offline" icon={WifiOff} title={t('offlineAlerts')} subtitle={computer.offlineAlerts ? t(offlineAllowed === false ? 'offlineNoticesBlocked' : 'offlineAlertsLocal') : null}
      subtitleLines={3} chevron={false}
      trailing={<SettingSwitch accessibilityLabel={t('offlineAlerts')} value={Boolean(computer.offlineAlerts)} onValueChange={toggleOffline} />} />)
    if (computer.offlineAlerts) {
      rows.push(<ListRow key="recovery" icon={Wifi} title={t('offlineRecoveryAlerts')} chevron={false}
        trailing={<SettingSwitch accessibilityLabel={t('offlineRecoveryAlerts')} value={Boolean(computer.offlineRecovery)} onValueChange={(enabled) => void setOfflineRecovery(enabled)} />} />)
    }
  }
  if (blocked) rows.push(<ListRow key="system" icon={Settings} title={t('systemNotificationSettings')} onPress={() => void Linking.openSettings()} />)
  return rows.length > 0 ? <ListGroup title={t('notifications')}>{rows}</ListGroup> : null
}

const PALETTE_LABELS = {
  terracotta: 'paletteTerracotta',
  indigo: 'paletteIndigo',
  nord: 'paletteNord',
  paper: 'palettePaper',
  catppuccin: 'paletteCatppuccin'
} as const satisfies Record<PaletteName, string>

const SCHEME_LABELS = { system: 'colorSchemeSystem', light: 'colorSchemeLight', dark: 'colorSchemeDark' } as const satisfies Record<AppearanceChoice, string>

// A palette as a disc split between its page and its accent, in the scheme showing now: the
// tinted pages tell nord, paper and catppuccin apart where the accents alone are close.
function PaletteSwatch({ name, picked }: { name: PaletteName; picked: boolean }) {
  const theme = useTheme()
  const colors = PALETTES[name][useColorScheme() === 'dark' ? 'dark' : 'light']
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={t(PALETTE_LABELS[name])} accessibilityState={{ selected: picked }} hitSlop={2}
      onPress={() => { if (!picked) { tap(); void setPalette(name) } }}
      style={[styles.ring, { borderColor: picked ? theme.selected : 'transparent' }]}>
      <View style={[styles.swatch, { borderColor: theme.borderStrong }]}>
        <View style={[styles.half, { backgroundColor: colors.bg }]} />
        <View style={[styles.half, { backgroundColor: colors.accent }]} />
      </View>
    </Pressable>
  )
}

export function AppearanceGroup() {
  const palette = useSession((s) => paletteOf(s.settings.palette))
  const appearance = useSession((s) => appearanceOf(s.settings.appearance))
  return (
    <ListGroup title={t('appearance')}>
      <ListRow key="palette" icon={Palette} title={t('palette')} chevron={false}
        trailing={<View style={styles.swatches}>{PALETTE_NAMES.map((name) => <PaletteSwatch key={name} name={name} picked={name === palette} />)}</View>} />
      <ListRow key="scheme" icon={SunMoon} title={t('colorScheme')} chevron={false}
        trailing={<Segmented choices={APPEARANCES.map((value) => ({ value, label: t(SCHEME_LABELS[value]) }))} value={appearance} onChange={(value) => void setAppearance(value)} />} />
    </ListGroup>
  )
}

export function SecurityGroup() {
  const settings = useSession((s) => s.settings)
  const [lockable, setLockable] = useState<boolean | null>(null)
  useEffect(() => {
    void Promise.all([LocalAuthentication.hasHardwareAsync(), LocalAuthentication.getEnrolledLevelAsync()])
      .then(([hardware, level]) => setLockable(hardware && level !== LocalAuthentication.SecurityLevel.NONE))
  }, [])
  return (
    <ListGroup title={t('security')} footer={lockable === null ? undefined : t(lockable ? 'lockAfterBackground' : 'lockUnavailable')}>
      <ListRow icon={Fingerprint} title={t('lockOnOpen')} chevron={false}
        trailing={<SettingSwitch accessibilityLabel={t('lockOnOpen')} value={settings.lock} disabled={!lockable} onValueChange={(lock) => void setLock(lock)} />} />
    </ListGroup>
  )
}

// The computer picked: its name and addresses, what it lets this phone do, the link, and forgetting it.
export function ThisComputerGroup({ computer }: { computer: Computer }) {
  const theme = useTheme()
  const status = useSession((s) => s.status)
  // Removing it on the computer takes a live link; offline, only this phone can forget it.
  const selfRevoke = useSession((s) => s.status === 'online' && (s.welcome?.features.includes('mobile-self-revoke') ?? false))
  const [renaming, setRenaming] = useState(false)
  const [renameText, setRenameText] = useState('')
  const leave = async (revoke: boolean) => {
    const route = useNavigation.getState().stack.at(-1)
    const removed = await forget(computer.key, { revoke })
    if (revoke && !removed) Alert.alert(t('forget'), t('forgetRevokeFailed'))
    if (!useSession.getState().current && useNavigation.getState().stack.at(-1) === route) reset({ name: 'computers' })
  }
  const unpair = () => {
    Alert.alert(t('forget'), t(selfRevoke ? 'forgetConfirm' : 'forgetConfirmLocal', { name: computerLabel(computer) }), [
      { text: t('back'), style: 'cancel' },
      { text: t('forgetLocal'), onPress: () => void leave(false) },
      ...(selfRevoke ? [{ text: t('forgetRevoke'), style: 'destructive' as const, onPress: () => void leave(true) }] : [])
    ])
  }
  return (
    <>
      <ListGroup title={t('thisComputer')}>
        <ListRow icon={Laptop} title={computerLabel(computer)} subtitle={computer.hosts.join(' · ')} chevron={false}
          trailing={
            <Pressable accessibilityRole="button" accessibilityLabel={t('renameComputer')} hitSlop={8}
              onPress={() => { tap(); setRenameText(computerLabel(computer)); setRenaming(true) }}
              style={({ pressed }) => [styles.edit, { opacity: pressed ? 0.6 : 1 }]}>
              <Pencil size={18} color={theme.textMuted} strokeWidth={1.9} />
            </Pressable>
          } />
        <ListRow icon={Shield} title={t('access')} chevron={false}
          trailing={<Text style={[type.rowSub, { color: theme.textMuted }]}>{computer.access === 'operate' ? t('accessOperate') : t('accessView')}</Text>} />
        {sshAvailable ? (
          <ListRow key="ssh" icon={KeyRound} title={t('sshConnection')}
            subtitle={sshSummary(computer.ssh, (key) => t(key)) ?? t('sshNotConfigured')} subtitleLines={2}
            onPress={() => push({ name: 'ssh', computer: computer.key })} />
        ) : null}
        {status === 'revoked' ? null : status === 'disconnected' ? (
          <ListRow key="reconnect" icon={Wifi} title={t('reconnect')} onPress={() => void connect(computer.key)} chevron={false} />
        ) : (
          <ListRow key="disconnect" icon={WifiOff} title={t('disconnect')} onPress={() => void disconnect()} chevron={false} />
        )}
        <ListRow icon={LogOut} iconTone="danger" titleTone="danger" title={t('forget')} chevron={false} onPress={unpair} />
      </ListGroup>
      {renaming ? (
        <Dialog title={t('renameComputer')} onClose={() => setRenaming(false)}>
          <TextInput value={renameText} onChangeText={setRenameText} autoFocus
            style={[type.body, styles.rename, { color: theme.text, backgroundColor: theme.sunken }]}
            placeholder={computer.name} placeholderTextColor={theme.text3} />
          <Muted>{t('renameComputerHint')}</Muted>
          <View style={styles.dialogActions}>
            <Button label={t('back')} onPress={() => setRenaming(false)} style={styles.dialogButton} />
            <Button label={t('save')} kind="primary" disabled={!renameText.trim()} style={styles.dialogButton} onPress={() => {
              setRenaming(false)
              void renameComputer(computer.key, renameText)
            }} />
          </View>
        </Dialog>
      ) : null}
    </>
  )
}

// The app's version and its updates, then the line about where the phone connects.
export function AboutGroup() {
  const theme = useTheme()
  const [checked, setChecked] = useState<null | 'checking' | 'none' | { failure: string }>(null)
  // One the daily check found shows here before anything is checked by hand.
  const found = useUpdate((s) => s.found)
  const check = async () => {
    setChecked('checking')
    try {
      setChecked(await checkNow() ? null : 'none')
    } catch (error) {
      setChecked({ failure: updateFailure(error, 'updateFailed') })
    }
  }
  const updateText = checked === 'checking' ? null : checked && typeof checked === 'object' ? checked.failure
    : found ? t('updateAvailable', { version: found.version }) : checked === 'none' ? t('upToDate') : null
  return (
    <>
      <ListGroup title={t('about')}>
        <ListRow icon={Info} title={t('appName')} chevron={false} trailing={<Text style={[type.rowSub, { color: theme.textMuted }]}>{currentVersion()}</Text>} />
        {updatesSupported ? (
          <ListRow key="check" icon={RefreshCw} title={t('checkUpdate')} subtitle={updateText} subtitleLines={3} chevron={false}
            trailing={checked === 'checking' ? <ActivityIndicator color={theme.textMuted} /> : null} onPress={checked === 'checking' ? undefined : () => void check()} />
        ) : null}
        {updatesSupported && found ? (
          <ListRow key="update" icon={Download} iconTone="accent" title={t(apkUpdatesAvailable ? 'updateNow' : 'download')} subtitle={found.version} onPress={() => openApkUpdate(found)} />
        ) : null}
      </ListGroup>
      <Muted center>{t('settingsFooter')}</Muted>
    </>
  )
}

const styles = StyleSheet.create({
  swatches: { flexDirection: 'row', gap: 2 },
  ring: { width: 34, height: 34, borderRadius: radius.pill, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  swatch: { width: 24, height: 24, borderRadius: radius.pill, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden', flexDirection: 'row', transform: [{ rotate: '-45deg' }] },
  half: { flex: 1 },
  edit: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  rename: { borderRadius: radius.control, paddingHorizontal: space.md, paddingVertical: space.sm, minHeight: 42 },
  dialogActions: { flexDirection: 'row', gap: space.sm },
  dialogButton: { flex: 1 }
})
