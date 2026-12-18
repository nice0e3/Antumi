import { useEffect, useState } from 'react'
import { Alert, StyleSheet, Text, TextInput, View } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import * as DocumentPicker from 'expo-document-picker'
import { File } from 'expo-file-system'
import { KeyRound, Plus, Trash2, Upload } from 'lucide-react-native'
import { Button, IconButton, ListGroup, ListRow, Muted, Screen } from '../components/ui'
import { locale, t } from '../i18n'
import { pop } from '../navigation'
import { useSession } from '../session'
import { deleteSshKey, generateSshKey, importSshKey, listSshKeys, type SshKeyInfo } from '../ssh'
import { radius, space, type, useTheme } from '../theme'
import { computerLabel } from '../storage'

export function SshKeysScreen() {
  const theme = useTheme()
  const computers = useSession((state) => state.computers)
  const [keys, setKeys] = useState<SshKeyInfo[]>([])
  const [pending, setPending] = useState<{ content: string; name: string } | null>(null)
  const [passphrase, setPassphrase] = useState('')
  const [busy, setBusy] = useState(false)

  const load = () => listSshKeys().then(setKeys, () => setKeys([]))

  useEffect(() => {
    void load()
  }, [])

  const generate = async () => {
    setBusy(true)
    try {
      await generateSshKey()
      await load()
      Alert.alert(t('sshKeys'), t('sshKeyAdded'))
    } catch (error) {
      Alert.alert(t('sshKeys'), error instanceof Error ? error.message : t('sshErrorInternal'))
    } finally {
      setBusy(false)
    }
  }

  const pick = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, type: '*/*' })
      if (result.canceled) return
      const asset = result.assets[0]
      if (!asset) return
      const file = new File(asset.uri)
      let content: string
      try {
        content = await file.text()
      } finally {
        // The picker leaves a plain-text copy of the private key in the cache; it goes as soon as
        // it has been read, whether reading worked or not.
        try { file.delete() } catch { /* The cache may have evicted it already. */ }
      }
      setPending({ content, name: asset.name })
      setPassphrase('')
    } catch (error) {
      Alert.alert(t('sshImport'), error instanceof Error ? error.message : t('sshKeyImportFailed', { reason: '' }))
    }
  }

  const confirmImport = async () => {
    if (!pending) return
    setBusy(true)
    try {
      await importSshKey(pending.content, passphrase || null)
      setPending(null)
      setPassphrase('')
      await load()
      Alert.alert(t('sshKeys'), t('sshKeyAdded'))
    } catch (error) {
      Alert.alert(t('sshImport'), t('sshKeyImportFailed', { reason: error instanceof Error ? error.message : '' }))
    } finally {
      setBusy(false)
    }
  }

  const copy = async (key: SshKeyInfo) => {
    await Clipboard.setStringAsync(key.publicKey).catch(() => {})
    Alert.alert(t('sshCopied'))
  }

  const remove = (key: SshKeyInfo) => {
    const used = computers.filter((computer) =>
      (computer.ssh?.endpoint.auth.kind === 'key' && computer.ssh.endpoint.auth.keyId === key.id) ||
      (computer.ssh?.jump?.auth.kind === 'key' && computer.ssh.jump.auth.keyId === key.id)
    ).map(computerLabel)
    const inUse = used.length > 0 ? `\n\n${t('sshKeyInUse', { names: used.join(locale === 'zh' ? '、' : ', ') })}` : ''
    Alert.alert(t('sshDelete'), `${t('sshDeleteConfirm', { name: key.fingerprint })}${inUse}`, [
      { text: t('sshCancel'), style: 'cancel' },
      { text: t('sshDelete'), style: 'destructive', onPress: () => {
        void deleteSshKey(key.id).then(load, (error: unknown) => {
          Alert.alert(t('sshDelete'), error instanceof Error ? error.message : t('sshErrorInternal'))
        })
      } }
    ])
  }

  return (
    <Screen title={t('sshKeys')} onBack={() => pop()}>
      <Muted>{t('sshKeysHint')}</Muted>
      {pending ? (
        <ListGroup title={t('sshImport')}>
          <View style={styles.form}>
            <Text style={[type.secondary, { color: theme.textMuted }]} numberOfLines={2}>{pending.name}</Text>
            <Text style={[type.caption, { color: theme.textMuted }]}>{t('sshPassphrase')}</Text>
            <TextInput
              style={[type.body, styles.input, { color: theme.text, backgroundColor: theme.sunken }]}
              value={passphrase}
              onChangeText={setPassphrase}
              placeholder={t('sshPassphrasePrompt')}
              placeholderTextColor={theme.text3}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
            />
            <View style={styles.buttons}>
              <Button label={t('sshCancel')} onPress={() => setPending(null)} />
              <Button label={t('sshImport')} kind="primary" busy={busy} onPress={() => void confirmImport()} />
            </View>
          </View>
        </ListGroup>
      ) : null}
      <ListGroup>
        <ListRow leading={<Plus size={18} color={theme.text} strokeWidth={1.9} />} title={t('sshGenerate')} onPress={() => void generate()} />
        <ListRow leading={<Upload size={18} color={theme.text} strokeWidth={1.9} />} title={t('sshImport')} onPress={() => void pick()} />
      </ListGroup>
      <ListGroup title={t('sshKeys')}>
        {keys.length === 0 ? <ListRow title={t('sshNoKeys')} chevron={false} /> : keys.map((key) => (
          <ListRow key={key.id} leading={<KeyRound size={18} color={theme.text} strokeWidth={1.9} />}
            title={key.algorithm} subtitle={`${t('sshFingerprint')} ${key.fingerprint}`} subtitleLines={2}
            onPress={() => void copy(key)} chevron={false}
            trailing={<IconButton icon={Trash2} label={t('sshDelete')} onPress={() => remove(key)} />} />
        ))}
      </ListGroup>
      <Muted>{t('sshRestrictHint')}</Muted>
      <Muted>{'command="~/.antumi/bin/antumi-phone",restrict,port-forwarding,permitopen="127.0.0.1:7820" ssh-ed25519 AAAA… antumi-phone'}</Muted>
    </Screen>
  )
}

const styles = StyleSheet.create({
  form: { paddingVertical: space.sm, gap: space.sm, paddingHorizontal: space.lg },
  input: { borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: space.sm, minHeight: 42 },
  buttons: { flexDirection: 'row', gap: space.sm }
})
