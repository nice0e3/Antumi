import { useEffect } from 'react'
import { ActivityIndicator, AppState, StyleSheet, Text, View } from 'react-native'
import { cancelApkDownload, closeApkUpdate, downloadApk, downloadInBrowser, installDownloadedApk, useApkUpdate } from '../apk-update'
import { t } from '../i18n'
import { radius, space, type, useTheme } from '../theme'
import { Sheet } from './sheet'
import { Button } from './ui'

export function ApkUpdateSheet() {
  const theme = useTheme()
  const { update, visible, stage } = useApkUpdate()

  useEffect(() => {
    if (!visible) return
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void installDownloadedApk()
    })
    return () => subscription.remove()
  }, [visible])

  if (!update || !visible) return null

  const downloading = stage.kind === 'downloading' || stage.kind === 'cancelling'
  const percent = stage.kind === 'downloading' ? stage.percent : null
  const install = stage.kind === 'downloaded' || stage.kind === 'ready' || stage.kind === 'installFailed' || stage.kind === 'installing'
  const error = stage.kind === 'downloadFailed' ? stage.message
    : stage.kind === 'installFailed' ? t('updateInstallFailed') : null
  return (
    <Sheet title={t('updateAvailable', { version: update.version })} onClose={closeApkUpdate}>
      {downloading ? (
        <View style={styles.progress}>
          <View style={styles.status}>
            {percent === null ? <ActivityIndicator size="small" color={theme.running} /> : null}
            <Text style={[type.secondary, { color: theme.text }]}>
              {stage.kind === 'cancelling' ? t('updateCancelling') : percent === null ? t('updateDownloading') : t('updateProgress', { percent })}
            </Text>
          </View>
          {percent !== null ? (
            <View accessibilityRole="progressbar" accessibilityLabel={t('updateDownloading')} accessibilityValue={{ min: 0, max: 100, now: percent }}
              style={[styles.track, { backgroundColor: theme.sunken }]}>
              <View style={[styles.fill, { width: `${percent}%`, backgroundColor: theme.running }]} />
            </View>
          ) : null}
        </View>
      ) : null}
      {error ? <Text accessibilityLiveRegion="polite" style={[type.secondary, { color: theme.danger }]}>{error}</Text> : null}
      {downloading ? (
        <Button label={t('updateCancelDownload')} onPress={cancelApkDownload} disabled={stage.kind === 'cancelling'} wide />
      ) : install ? (
        <Button label={t('updateInstall')} kind="primary" onPress={() => void installDownloadedApk(false)} busy={stage.kind === 'installing'} wide />
      ) : (
        <Button label={t(stage.kind === 'downloadFailed' ? 'retry' : 'updateNow')} kind="primary" onPress={() => void downloadApk()} wide />
      )}
      <Button label={t('updateBrowser')} kind="ghost" onPress={() => { cancelApkDownload(); downloadInBrowser(update) }} wide />
    </Sheet>
  )
}

const styles = StyleSheet.create({
  progress: { gap: space.sm },
  status: { flexDirection: 'row', gap: space.sm, alignItems: 'center' },
  track: { height: space.xs, borderRadius: radius.pill, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: radius.pill }
})
