import { useEffect, useState } from 'react'
import { Alert, StyleSheet, Switch, Text, View } from 'react-native'
import { Check, KeyRound, Server, Waypoints } from 'lucide-react-native'
import { Button, ListGroup, ListRow, Muted, Screen } from '../components/ui'
import { t } from '../i18n'
import { pop, push, reset, useNavigation } from '../navigation'
import { pairOverSsh, type SshPairStep } from '../session'
import { listSshKeys, sshError, type SshKeyInfo } from '../ssh'
import { DEFAULT_GATEWAY_PORT } from '../ssh-config'
import { clearSshDraft, loadSshDraft, saveSshDraft } from '../ssh-draft'
import { SshPairingError } from '../ssh-pairing'
import { radius, space, type, useTheme } from '../theme'
import {
  AuthEditor, EndpointForm, Field, build, buildMessage, confirmHostKey, draftFrom, passwords, sshMessage,
  type Draft
} from './SshScreen'

function errorText(error: unknown): string {
  const failure = sshError(error)
  if (failure) return sshMessage(failure)
  if (error instanceof SshPairingError) {
    switch (error.code) {
      case 'ERR_BACKEND_MISSING': return t('sshHelperMissing')
      case 'ERR_BACKEND_START': return t('sshHelperStartFailed')
      case 'ERR_NO_NODE': return t('sshHelperNoNode')
      case 'ERR_GATEWAY': return t('sshHelperGateway')
      case 'ERR_PHONE_ACCESS_OFF': return t('sshPhoneAccessOff')
      case 'ERR_PAIRING_TIMEOUT': return t('sshPairTimeout')
      case 'ERR_PAIRING_GONE': return t('sshPairGone')
      case 'ERR_PAIRING_LINK': return t('sshPairBadLink')
      case 'ERR_HELPER': return error.message ? `${t('sshHelperFailed')} ${error.message}` : t('sshHelperMissing')
    }
  }
  return error instanceof Error ? error.message : t('sshPairFailed')
}

function stepText(step: SshPairStep | null): string | null {
  switch (step) {
    case 'opening': return t('sshOpening')
    case 'helper': return t('sshStartingBackend')
    case 'pairing': return t('sshPairing')
    default: return null
  }
}

export function SshPairScreen() {
  const theme = useTheme()
  const route = useNavigation((state) => state.stack.at(-1)?.name)
  const [keys, setKeys] = useState<SshKeyInfo[]>([])
  const [draft, setDraft] = useState<Draft | null>(() => loadSshDraft('pair'))
  const [picking, setPicking] = useState<'endpoint' | 'jump' | null>(null)
  const [access, setAccess] = useState<'operate' | 'view'>('operate')
  const [busy, setBusy] = useState(false)
  const [step, setStep] = useState<SshPairStep | null>(null)

  useEffect(() => {
    if (route !== 'sshPair') return
    void listSshKeys().then(setKeys, () => {})
  }, [route])

  useEffect(() => {
    if (!draft) setDraft(draftFrom(undefined, DEFAULT_GATEWAY_PORT, keys))
  }, [draft, keys])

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
    if (draft) saveSshDraft('pair', draft)
  }, [draft])

  // The key manager is a screen on top of this one; the form survives it in ssh-draft. Back to
  // the computer list ends the flow, so its draft goes.
  const back = () => {
    clearSshDraft('pair')
    pop()
  }
  if (!draft) return <Screen title={t('sshPairTitle')} onBack={back}><Muted>{t('connecting')}</Muted></Screen>
  const update = (change: Partial<Draft>) => setDraft({ ...draft, ...change })

  const connect = async () => {
    const built = build(draft)
    if ('error' in built) return Alert.alert(t('sshConnection'), buildMessage(built.error))
    setBusy(true)
    setStep('opening')
    try {
      // Each of a jump host and a target presents its own key on a first connection: four
      // attempts leave room for both, and for one changing.
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          await pairOverSsh(built.config, access, passwords(draft), setStep)
          clearSshDraft('pair')
          reset({ name: 'conversations' })
          return
        } catch (error) {
          const failure = sshError(error)
          if (failure?.layer === 'host-key' && failure.hostKey) {
            if (await confirmHostKey(failure)) continue
            return
          }
          Alert.alert(t('sshConnection'), errorText(error))
          return
        }
      }
    } finally {
      setBusy(false)
      setStep(null)
    }
  }

  return (
    <Screen title={t('sshPairTitle')} subtitle={t('sshPairSubtitle')} onBack={back}>
      <View style={[styles.guide, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <Text style={[type.caption, styles.guideTitle, { color: theme.textMuted }]}>{t('sshPairPrepare')}</Text>
        {[t('sshPairGuideInstall'), t('sshPairGuideKey'), t('sshPairGuideHost'), t('sshPairGuidePort')].map((line) => (
          <Text key={line} style={[type.secondary, styles.guideLine, { color: theme.textMuted }]}>• {line}</Text>
        ))}
      </View>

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

      <ListGroup title={t('sshPermission')}>
        <ListRow leading={<Server size={18} color={theme.text} strokeWidth={1.9} />} title={t('sshPermissionOperate')} subtitle={t('sshPermissionOperateHint')} subtitleLines={2}
          onPress={() => setAccess('operate')} trailing={access === 'operate' ? <Check size={18} color={theme.accent} strokeWidth={2.2} /> : null} />
        <ListRow leading={<Server size={18} color={theme.text} strokeWidth={1.9} />} title={t('sshPermissionView')} subtitle={t('sshPermissionViewHint')} subtitleLines={2}
          onPress={() => setAccess('view')} trailing={access === 'view' ? <Check size={18} color={theme.accent} strokeWidth={2.2} /> : null} />
      </ListGroup>

      <Muted>{t('sshPairBackendHint')}</Muted>
      <Button label={stepText(step) ?? t('sshPairConnect')} kind="primary" wide busy={busy} onPress={() => void connect()} />
      <ListGroup>
        <ListRow leading={<KeyRound size={18} color={theme.text} strokeWidth={1.9} />} title={t('sshManageKeys')} onPress={() => push({ name: 'sshKeys' })} />
      </ListGroup>
    </Screen>
  )
}

const styles = StyleSheet.create({
  form: { paddingVertical: space.sm, gap: space.sm },
  hint: { paddingHorizontal: space.lg },
  guide: { borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, padding: space.md, gap: space.xs },
  guideTitle: { fontWeight: '600' },
  guideLine: { lineHeight: 19 }
})
