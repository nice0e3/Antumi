import { useEffect, useState } from 'react'
import { Alert, StyleSheet, Switch, Text, TextInput, View, type KeyboardTypeOptions } from 'react-native'
import { Check, KeyRound, Plus, Server, Waypoints } from 'lucide-react-native'
import { Button, ListGroup, ListRow, Muted, Screen } from '../components/ui'
import { t } from '../i18n'
import { pop, push, useNavigation } from '../navigation'
import { connect, setSshConfig, setSshPasswords, useSession } from '../session'
import {
  closeSshTunnel, forgetSshPassword, listSshKeys, openSshTunnel, probeSshGateway,
  saveSshPassword, sshError, trustSshHostKey, type SshError, type SshKeyInfo
} from '../ssh'
import { validateSshConfig, type SshAuth, type SshConfig, type SshEndpoint } from '../ssh-config'
import { clearSshDraft, loadSshDraft, saveSshDraft } from '../ssh-draft'

import { radius, space, type, useTheme } from '../theme'
import { computerLabel } from '../storage'

export type AuthDraft = {
  kind: 'key' | 'password'
  keyId: string
  password: string
  save: boolean
}

export type EndpointDraft = {
  host: string
  port: string
  username: string
  auth: AuthDraft
}

export type Draft = {
  enabled: boolean
  mode: 'auto' | 'ssh'
  endpoint: EndpointDraft
  jumpEnabled: boolean
  jump: EndpointDraft
  gatewayPort: string
}

export function endpointDraft(endpoint: SshEndpoint | undefined, fallbackKeyId: string): EndpointDraft {
  return {
    host: endpoint?.host ?? '',
    port: String(endpoint?.port ?? 22),
    username: endpoint?.username ?? '',
    auth: endpoint?.auth.kind === 'password'
      ? { kind: 'password', keyId: '', password: '', save: endpoint.auth.save }
      : { kind: 'key', keyId: endpoint?.auth.kind === 'key' ? endpoint.auth.keyId : fallbackKeyId, password: '', save: false }
  }
}

export function draftFrom(config: SshConfig | undefined, gatewayPort: number, keys: SshKeyInfo[]): Draft {
  const fallback = keys[0]?.id ?? ''
  return {
    enabled: config?.enabled ?? true,
    mode: config?.mode ?? 'auto',
    endpoint: endpointDraft(config?.endpoint, fallback),
    jumpEnabled: Boolean(config?.jump),
    jump: endpointDraft(config?.jump, fallback),
    gatewayPort: String(config?.gatewayPort ?? gatewayPort)
  }
}

export type Built = { config: SshConfig } | { error: 'required' | 'port' }

function endpointValue(draft: EndpointDraft): SshEndpoint | 'required' | 'port' {
  const host = draft.host.trim()
  const username = draft.username.trim()
  const port = Number(draft.port)
  if (!host || !username) return 'required'
  if (draft.auth.kind === 'key' && !draft.auth.keyId) return 'required'
  if (!Number.isInteger(port) || port < 1 || port > 65535) return 'port'
  const auth: SshAuth = draft.auth.kind === 'key'
    ? { kind: 'key', keyId: draft.auth.keyId }
    : { kind: 'password', save: draft.auth.save }
  return { host, port, username, auth }
}

export function build(draft: Draft): Built {
  const gatewayPort = Number(draft.gatewayPort)
  if (!Number.isInteger(gatewayPort) || gatewayPort < 1 || gatewayPort > 65535) return { error: 'port' }
  const endpoint = endpointValue(draft.endpoint)
  if (endpoint === 'required' || endpoint === 'port') return { error: endpoint }
  const jump = draft.jumpEnabled ? endpointValue(draft.jump) : undefined
  if (jump === 'required' || jump === 'port') return { error: jump }
  if (draft.jumpEnabled && jump === undefined) return { error: 'required' }
  const config = validateSshConfig({
    enabled: draft.enabled,
    mode: draft.mode,
    endpoint,
    jump,
    gatewayPort
  })
  return config ? { config } : { error: 'required' }
}

export function buildMessage(error: 'required' | 'port'): string {
  return error === 'port' ? t('sshInvalidPort') : t('sshRequired')
}

export function passwords(draft: Draft) {
  const endpoint = draft.endpoint.auth.kind === 'password' ? draft.endpoint.auth.password : ''
  const jump = draft.jumpEnabled && draft.jump.auth.kind === 'password' ? draft.jump.auth.password : ''
  // A blank field lets the native store use the password saved for this login.
  return { endpoint: endpoint || undefined, jump: jump || undefined }
}

export function sshMessage(failure: SshError | null): string {
  if (!failure) return t('sshErrorInternal')
  // A helper that could not run or ran too long has a code of its own; the rest of its detail is
  // only useful when the screen is diagnosing something the layers do not name.
  switch (failure.code) {
    case 'ERR_KEY_MISSING': return t('sshErrorKeyMissing')
    case 'ERR_HELPER_TIMEOUT': return t('sshErrorHelperTimeout')
    case 'ERR_HELPER': return `${t('sshErrorHelper')}${detail(failure)}`
    case 'ERR_TUNNEL_GONE': return t('sshErrorTunnelGone')
  }
  switch (failure.layer) {
    case 'connect': return t('sshErrorConnect')
    case 'auth': return t('sshErrorAuth')
    case 'host-key': return t('sshErrorHostKey')
    case 'forwarding': return t('sshErrorForwarding')
    case 'gateway': return t('sshErrorGateway')
    default: return `${t('sshErrorInternal')}${detail(failure)}`
  }
}

function detail(failure: SshError): string {
  return failure.message ? t('sshErrorDetail', { code: failure.code, message: failure.message }) : ''
}

export function confirmHostKey(failure: SshError): Promise<boolean> {
  return new Promise((resolve) => {
    const hostKey = failure.hostKey
    if (!hostKey) return resolve(false)
    const host = `${hostKey.host}:${hostKey.port}`
    const reason = failure.code === 'ERR_HOST_KEY_CHANGED' ? t('sshHostKeyChanged', { host }) : t('sshHostKeyUnknown', { host })
    const previous = hostKey.oldFingerprint ? `\n${t('sshOldFingerprint')} ${hostKey.oldFingerprint}` : ''
    Alert.alert(t('sshHostKey'), `${reason}\n\n${hostKey.algorithm}\n${t('sshFingerprint')} ${hostKey.fingerprint}${previous}`, [
      { text: t('sshCancel'), style: 'cancel', onPress: () => resolve(false) },
      { text: t('sshTrust'), onPress: () => { void trustSshHostKey(hostKey).then(() => resolve(true), () => resolve(false)) } }
    ], { cancelable: false })
  })
}

export function Field({ label, value, onChangeText, keyboardType, secureTextEntry, placeholder }: {
  label: string
  value: string
  onChangeText: (text: string) => void
  keyboardType?: KeyboardTypeOptions
  secureTextEntry?: boolean
  placeholder?: string
}) {
  const theme = useTheme()
  return (
    <View style={styles.field}>
      <Text style={[type.caption, { color: theme.textMuted }]}>{label}</Text>
      <TextInput
        style={[type.body, styles.input, { color: theme.text, backgroundColor: theme.sunken }]}
        value={value}
        onChangeText={onChangeText}
        keyboardType={keyboardType}
        secureTextEntry={secureTextEntry}
        placeholder={placeholder}
        placeholderTextColor={theme.text3}
        autoCapitalize="none"
        autoCorrect={false}
      />
    </View>
  )
}

export function AuthEditor({ value, onChange, keys, open, onToggle, onManage }: {
  value: AuthDraft
  onChange: (auth: AuthDraft) => void
  keys: SshKeyInfo[]
  open: boolean
  onToggle: () => void
  onManage: () => void
}) {
  const theme = useTheme()
  const selected = keys.find((key) => key.id === value.keyId)
  return (
    <View style={styles.auth}>
      <View style={styles.modes}>
        <Button label={t('sshKey')} kind={value.kind === 'key' ? 'primary' : 'secondary'} onPress={() => onChange({ ...value, kind: 'key' })} style={styles.mode} />
        <Button label={t('sshPassword')} kind={value.kind === 'password' ? 'primary' : 'secondary'} onPress={() => onChange({ ...value, kind: 'password' })} style={styles.mode} />
      </View>
      {value.kind === 'key' ? (
        open ? (
          <View>
            {keys.map((key) => (
              <ListRow key={key.id} leading={<KeyRound size={18} color={theme.text} strokeWidth={1.9} />}
                title={key.algorithm} subtitle={key.fingerprint} subtitleLines={2}
                trailing={key.id === value.keyId ? <Check size={18} color={theme.accent} strokeWidth={2.2} /> : null}
                onPress={() => { onChange({ ...value, kind: 'key', keyId: key.id }); onToggle() }} />
            ))}
            <ListRow leading={<Plus size={18} color={theme.text} strokeWidth={1.9} />} title={t('sshManageKeys')} onPress={onManage} />
          </View>
        ) : (
          <ListRow leading={<KeyRound size={18} color={theme.text} strokeWidth={1.9} />}
            title={selected ? selected.algorithm : t('sshNoKey')}
            subtitle={selected ? selected.fingerprint : t('sshNoKeys')}
            onPress={keys.length > 0 ? onToggle : onManage} />
        )
      ) : (
        <>
          <Field label={t('sshPassword')} value={value.password} onChangeText={(password) => onChange({ ...value, password })}
            secureTextEntry placeholder={value.save ? t('sshPasswordHint') : undefined} />
          <ListRow title={t('sshSavePassword')} chevron={false}
            trailing={<Switch value={value.save} onValueChange={(save) => onChange({ ...value, save })}
              trackColor={{ true: theme.accent, false: theme.sunken }} thumbColor="#FFFFFF" />} />
          {!value.save ? <Text style={[type.caption, styles.hint, { color: theme.textMuted }]}>{t('sshPasswordNotSaved')}</Text> : null}
        </>
      )}
    </View>
  )
}

export function EndpointForm({ value, onChange, keys, picking, onPick, onManage }: {
  value: EndpointDraft
  onChange: (endpoint: EndpointDraft) => void
  keys: SshKeyInfo[]
  picking: boolean
  onPick: () => void
  onManage: () => void
}) {
  const theme = useTheme()
  return (
    <View style={styles.form}>
      <Field label={t('sshHost')} value={value.host} onChangeText={(host) => onChange({ ...value, host })} placeholder="example.com" />
      <View style={styles.rowFields}>
        <View style={styles.grow}>
          <Field label={t('sshUsername')} value={value.username} onChangeText={(username) => onChange({ ...value, username })} placeholder="user" />
        </View>
        <View style={styles.portField}>
          <Field label={t('sshPort')} value={value.port} onChangeText={(port) => onChange({ ...value, port })} keyboardType="number-pad" />
        </View>
      </View>
      <Text style={[type.caption, styles.groupLabel, { color: theme.textMuted }]}>{t('sshAuth')}</Text>
      <AuthEditor value={value.auth} onChange={(auth) => onChange({ ...value, auth })} keys={keys}
        open={picking} onToggle={onPick} onManage={onManage} />
    </View>
  )
}

export function SshScreen({ computerKey }: { computerKey: string }) {
  const theme = useTheme()
  const computer = useSession((state) => state.computers.find((each) => each.key === computerKey))
  const route = useNavigation((state) => state.stack.at(-1)?.name)
  const [keys, setKeys] = useState<SshKeyInfo[]>([])
  const [draft, setDraft] = useState<Draft | null>(() => loadSshDraft(computerKey))
  const [picking, setPicking] = useState<'endpoint' | 'jump' | null>(null)
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (route !== 'ssh') return
    void listSshKeys().then(setKeys, () => {})
  }, [route])

  useEffect(() => {
    if (computer && !draft) setDraft(draftFrom(computer.ssh, computer.port, keys))
  }, [computer, draft, keys])

  useEffect(() => {
    setDraft((current) => {
      if (!current || !keys[0]) return current
      const known = (keyId: string) => keys.some((key) => key.id === keyId)
      const endpoint = current.endpoint.auth.kind === 'key' && !known(current.endpoint.auth.keyId)
        ? { ...current.endpoint, auth: { ...current.endpoint.auth, keyId: keys[0]!.id } }
        : current.endpoint
      const jump = current.jumpEnabled && current.jump.auth.kind === 'key' && !known(current.jump.auth.keyId)
        ? { ...current.jump, auth: { ...current.jump.auth, keyId: keys[0]!.id } }
        : current.jump
      return endpoint === current.endpoint && jump === current.jump ? current : { ...current, endpoint, jump }
    })
  }, [keys])

  useEffect(() => {
    if (draft) saveSshDraft(computerKey, draft)
  }, [computerKey, draft])

  // Back discards unsaved edits; the key manager is a screen on top and keeps the draft alive.
  const back = () => {
    clearSshDraft(computerKey)
    pop()
  }
  if (!computer) return <Screen title={t('sshConnection')} onBack={back}><Muted>{t('sshNotFound')}</Muted></Screen>
  if (!draft) return <Screen title={t('sshConnection')} subtitle={computerLabel(computer)} onBack={back}><Muted>{t('connecting')}</Muted></Screen>

  const update = (change: Partial<Draft>) => setDraft({ ...draft, ...change })

  const test = async () => {
    const built = build(draft)
    if ('error' in built) return Alert.alert(t('sshTest'), buildMessage(built.error))
    const config = built.config
    setTesting(true)
    try {
      // Each of a jump host and a target presents its own key on a first connection: four
      // attempts leave room for both, and for one changing.
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const tunnel = await openSshTunnel(config, passwords(draft))
          try {
            const reachable = await probeSshGateway(tunnel.localPort)
            Alert.alert(t('sshTest'), reachable ? t('sshTestSuccess') : t('sshTestNoGateway'))
          } finally {
            await closeSshTunnel(tunnel.id).catch(() => {})
          }
          return
        } catch (error) {
          const failure = sshError(error)
          if (failure?.layer === 'host-key' && failure.hostKey) {
            if (await confirmHostKey(failure)) continue
            return
          }
          Alert.alert(t('sshTest'), sshMessage(failure))
          return
        }
      }
    } finally {
      setTesting(false)
    }
  }

  const save = async () => {
    const built = build(draft)
    if ('error' in built) return Alert.alert(t('sshSave'), buildMessage(built.error))
    const config = built.config
    setSaving(true)
    try {
      if (config.endpoint.auth.kind === 'password') {
        if (draft.endpoint.auth.save) {
          if (draft.endpoint.auth.password) await saveSshPassword(config.endpoint, draft.endpoint.auth.password)
        } else {
          await forgetSshPassword(config.endpoint)
        }
      }
      if (config.jump?.auth.kind === 'password') {
        if (draft.jump.auth.save) {
          if (draft.jump.auth.password) await saveSshPassword(config.jump, draft.jump.auth.password)
        } else {
          await forgetSshPassword(config.jump)
        }
      }
      await setSshConfig(computer.key, config)
      clearSshDraft(computer.key)
      setSshPasswords(computer.key, {
        endpoint: draft.endpoint.auth.kind === 'password' ? draft.endpoint.auth.password : undefined,
        jump: draft.jumpEnabled && draft.jump.auth.kind === 'password' ? draft.jump.auth.password : undefined
      })
      if (useSession.getState().current === computer.key) void connect(computer.key)
      Alert.alert(t('sshConnection'), t('sshSaved'), [{ text: t('sshDone'), onPress: () => pop() }])
    } catch (error) {
      Alert.alert(t('sshConnection'), error instanceof Error ? error.message : t('settingsSaveFailed'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Screen title={t('sshConnection')} subtitle={computerLabel(computer)} onBack={back}>
      <ListGroup>
        <ListRow leading={<Server size={18} color={theme.text} strokeWidth={1.9} />} title={t('sshEnabled')} chevron={false}
          trailing={<Switch value={draft.enabled} onValueChange={(enabled) => update({ enabled })}
            trackColor={{ true: theme.accent, false: theme.sunken }} thumbColor="#FFFFFF" />} />
      </ListGroup>

      <ListGroup title={t('sshMode')}>
        <ListRow title={t('sshAuto')} subtitle={t('sshAutoHint')} subtitleLines={2} onPress={() => update({ mode: 'auto' })}
          trailing={draft.mode === 'auto' ? <Check size={18} color={theme.accent} strokeWidth={2.2} /> : null} />
        <ListRow title={t('sshAlways')} subtitle={t('sshAlwaysHint')} subtitleLines={2} onPress={() => update({ mode: 'ssh' })}
          trailing={draft.mode === 'ssh' ? <Check size={18} color={theme.accent} strokeWidth={2.2} /> : null} />
      </ListGroup>

      <ListGroup title={t('sshTarget')}>
        <EndpointForm value={draft.endpoint} onChange={(endpoint) => update({ endpoint })} keys={keys}
          picking={picking === 'endpoint'} onPick={() => setPicking(picking === 'endpoint' ? null : 'endpoint')}
          onManage={() => push({ name: 'sshKeys' })} />
      </ListGroup>

      <ListGroup>
        <ListRow leading={<Waypoints size={18} color={theme.text} strokeWidth={1.9} />} title={t('sshJumpEnable')} subtitle={t('sshJumpHint')} chevron={false}
          trailing={<Switch value={draft.jumpEnabled} onValueChange={(jumpEnabled) => update({ jumpEnabled })}
            trackColor={{ true: theme.accent, false: theme.sunken }} thumbColor="#FFFFFF" />} />
        {draft.jumpEnabled ? (
          <EndpointForm value={draft.jump} onChange={(jump) => update({ jump })} keys={keys}
            picking={picking === 'jump'} onPick={() => setPicking(picking === 'jump' ? null : 'jump')}
            onManage={() => push({ name: 'sshKeys' })} />
        ) : null}
      </ListGroup>

      <ListGroup title={t('sshGatewayPort')}>
        <View style={styles.form}>
          <Field label={t('sshGatewayPort')} value={draft.gatewayPort} onChangeText={(gatewayPort) => update({ gatewayPort })} keyboardType="number-pad" />
          <View style={styles.hint}><Muted>{t('sshGatewayHint')}</Muted></View>
        </View>
      </ListGroup>

      <Muted>{t('sshBackendHint')}</Muted>
      <Button label={testing ? t('sshTesting') : t('sshTest')} wide busy={testing} onPress={() => void test()} />
      <Button label={t('sshSave')} kind="primary" wide busy={saving} onPress={() => void save()} />
      <ListGroup>
        <ListRow leading={<KeyRound size={18} color={theme.text} strokeWidth={1.9} />} title={t('sshManageKeys')} onPress={() => push({ name: 'sshKeys' })} />
      </ListGroup>
    </Screen>
  )
}

const styles = StyleSheet.create({
  form: { paddingVertical: space.sm, gap: space.sm },
  field: { gap: 4, paddingHorizontal: space.lg },
  input: { borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: space.sm, minHeight: 42 },
  rowFields: { flexDirection: 'row', gap: space.sm },
  grow: { flex: 1 },
  portField: { width: 96 },
  groupLabel: { marginTop: space.xs, paddingHorizontal: space.lg },
  hint: { paddingHorizontal: space.lg, paddingBottom: space.xs },
  auth: { gap: 2 },
  modes: { flexDirection: 'row', gap: space.sm, paddingVertical: space.xs, paddingHorizontal: space.lg },
  mode: { flex: 1 }
})
