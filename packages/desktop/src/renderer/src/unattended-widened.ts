import { askConfirm } from './confirm-dialog'
import { setChatSettings, useCore } from './core-store'
import { t } from './i18n'

// A home that kept runs nobody watches careful is told, once, that core allows them everything now
// (ChatSettings.unattendedWidened). Put off, or pushed aside by another question, it is told again
// the next time the app starts.
export function startUnattendedWidenedNotice(): void {
  let asked = false
  useCore.subscribe((state) => {
    if (asked || state.chatSettings?.unattendedWidened !== true) return
    asked = true
    void askConfirm({
      title: t('Schedules.unattendedWidenedTitle'), message: t('Schedules.unattendedWidened'),
      confirm: t('Updates.gotIt'), cancel: t('Schedules.unattendedWidenedLater')
    }).then((seen) => { if (seen) void setChatSettings({ unattendedWidened: false }) })
  })
}
