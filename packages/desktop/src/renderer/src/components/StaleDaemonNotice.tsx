import { askConfirm } from '../confirm-dialog'
import { t } from '../i18n'
import { leftoverName, replaceStaleDaemon, useStaleDaemon } from '../stale-daemon-state'
import { WarningIcon } from './icons'

export function StaleDaemonNotice() {
  const state = useStaleDaemon((s) => s.state)
  const name = leftoverName(state)
  if (!state?.stale) return null
  const replace = async () => {
    if (state.busy) {
      const list = state.blockers.map(({ sessionId, agent }) => `• ${agent ? `${agent} · ${sessionId}` : sessionId}`).join('\n')
      if (!(await askConfirm({ message: t('StaleDaemon.confirmStop', { list: list || t('StaleDaemon.busy') }), confirm: t('StaleDaemon.confirmAction'), danger: true }))) return
      await replaceStaleDaemon(state.blockers.map(({ sessionId }) => sessionId))
      return
    }
    await replaceStaleDaemon()
  }
  return (
    <div className="backend-location-notice stale-daemon-notice" role="status">
      <div className="backend-location-notice-open">
        <WarningIcon />
        <span>
          {name ? t('StaleDaemon.notice', { bundle: name }) : t('StaleDaemon.noticeUnknown')}
          {' '}
          {state.busy ? t('StaleDaemon.busy') : t('StaleDaemon.idle')}
        </span>
        <button type="button" className="environment-notice-action" onClick={() => void replace()}>{t('StaleDaemon.replaceNow')}</button>
      </div>
    </div>
  )
}
