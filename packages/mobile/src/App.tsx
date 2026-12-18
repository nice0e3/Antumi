import { useEffect, useState } from 'react'
import { AppState, BackHandler, Linking, StyleSheet, Text, View } from 'react-native'
import { StatusBar } from 'expo-status-bar'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { KeyboardProvider } from 'react-native-keyboard-controller'
import { Fingerprint } from 'lucide-react-native'
import * as LocalAuthentication from 'expo-local-authentication'
import { ApkUpdateSheet } from './components/apk-update-sheet'
import { Button } from './components/ui'
import { t } from './i18n'
import { decodeChatLink, decodePairingCode } from '@antumi/protocol'
import { push, reset } from './navigation'
import { NativeNavigator } from './native-navigation'
import { boot, openComputer, startNotificationRouting, unlock, useSession } from './session'
import { restoreStatusBar } from './status-bar'
import { checkDaily } from './updates'
import { useTheme } from './theme'

function LockScreen() {
  const theme = useTheme()
  const [failed, setFailed] = useState(false)
  const ask = async () => {
    const result = await LocalAuthentication.authenticateAsync({ promptMessage: t('unlockReason') })
    restoreStatusBar()
    if (result.success) unlock()
    else setFailed(true)
  }
  useEffect(() => { void ask() }, [])
  // The navigator stays mounted under the lock screen, so Android's back button leaves the app.
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      BackHandler.exitApp()
      return true
    })
    return () => back.remove()
  }, [])
  return (
    <View style={[styles.lock, { backgroundColor: theme.bg }]}>
      <View style={[styles.lockIcon, { backgroundColor: theme.accentSoft }]}><Fingerprint size={34} color={theme.accent} strokeWidth={1.6} /></View>
      <Text style={[styles.lockTitle, { color: theme.text }]}>{t('appName')}</Text>
      {failed ? <Button label={t('unlock')} kind="primary" onPress={() => void ask()} /> : null}
    </View>
  )
}

export function App() {
  const ready = useSession((s) => s.ready)
  const locked = useSession((s) => s.locked)
  const theme = useTheme()
  useEffect(() => {
    let mounted = true
    let stopRouting: (() => void) | undefined
    // A pairing link tapped on the phone (antumi://pair?…) opens the app on it; a push tapped
    // (antumi://chat?…), on its conversation, when the computer it names is paired here.
    const opened = (url: string | null | undefined) => {
      if (!url) return
      if (decodePairingCode(url)) return push({ name: 'pair', link: url })
      const chat = decodeChatLink(url)
      if (chat && openComputer(chat.computer)) reset({ name: 'chat', id: chat.conversation })
    }
    void boot().then(async () => {
      if (!mounted) return
      if (useSession.getState().current) reset({ name: 'conversations' })
      opened(await Linking.getInitialURL())
      if (mounted) stopRouting = startNotificationRouting()
    })
    void checkDaily()
    const links = Linking.addEventListener('url', ({ url }) => opened(url))
    const returned = AppState.addEventListener('change', (state) => { if (state === 'active') restoreStatusBar() })
    return () => {
      mounted = false
      stopRouting?.()
      links.remove()
      returned.remove()
    }
  }, [])
  return (
    <SafeAreaProvider>
      <KeyboardProvider>
        <StatusBar style="auto" />
        <View style={[styles.app, { backgroundColor: theme.bg }]}>
          {/* Unmounting the navigator on lock would lose the stack; shade it instead. */}
          {ready ? (
            <View
              style={styles.fill}
              accessibilityElementsHidden={locked}
              importantForAccessibility={locked ? 'no-hide-descendants' : 'auto'}
              pointerEvents={locked ? 'none' : 'auto'}
            >
              <NativeNavigator />
            </View>
          ) : null}
          {ready && locked ? <View style={styles.lockShade}><LockScreen /></View> : null}
          {ready && !locked ? <ApkUpdateSheet /> : null}
        </View>
      </KeyboardProvider>
    </SafeAreaProvider>
  )
}

const styles = StyleSheet.create({
  app: { flex: 1 },
  fill: { flex: 1 },
  lockShade: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 1 },
  lock: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 20 },
  lockIcon: { width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center' },
  lockTitle: { fontSize: 22, fontWeight: '600' }
})
