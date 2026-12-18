import { StyleSheet, View } from 'react-native'
import { QrCode, Settings, Terminal } from 'lucide-react-native'
import { ComputerList, openPairedComputer } from '../components/computers'
import { UpdateBanner } from '../components/update-banner'
import { Button, EmptyState, IconButton, Screen } from '../components/ui'
import { t } from '../i18n'
import { push, reset } from '../navigation'
import { useSession } from '../session'
import { sshAvailable } from '../ssh'

// Shown while no computer is picked: pairing the first one, or picking one of those paired. A
// computer picked opens the home screen in its place, so nothing is left under it.
export function ComputersScreen() {
  const computers = useSession((s) => s.computers)
  const settingsButton = <IconButton icon={Settings} label={t('settings')} onPress={() => push({ name: 'settings', app: true })} />
  if (computers.length === 0) {
    return (
      <Screen large title={t('appName')} actions={settingsButton}>
        <EmptyState
          icon={QrCode}
          image={require('../../assets/icon.png')}
          title={t('connectTitle')}
          body={t('noComputers')}
          action={(
            <View style={styles.actions}>
              <Button label={t('scanToPair')} kind="primary" icon={QrCode} onPress={() => push({ name: 'pair' })} style={styles.cta} />
              {sshAvailable ? <Button label={t('addViaSsh')} icon={Terminal} onPress={() => push({ name: 'sshPair' })} style={styles.cta} /> : null}
            </View>
          )}
        />
      </Screen>
    )
  }
  return (
    <Screen large title={t('computers')} actions={settingsButton}>
      <UpdateBanner />
      <ComputerList onPair={() => push({ name: 'pair' })} onPick={(computer) => {
        if (openPairedComputer(computer)) reset({ name: 'conversations' })
      }} />
    </Screen>
  )
}

const styles = StyleSheet.create({
  actions: { alignSelf: 'stretch', gap: 8 },
  cta: { alignSelf: 'stretch' }
})
