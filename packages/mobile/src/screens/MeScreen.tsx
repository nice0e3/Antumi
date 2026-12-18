import { ComputerList, openPairedComputer } from '../components/computers'
import { QuotaRows, useNow } from '../components/quota'
import { AboutGroup, AppearanceGroup, NotificationGroup, SecurityGroup, ThisComputerGroup } from '../components/settings-groups'
import { TabScreen, useTabShown } from '../components/tab-screen'
import { t } from '../i18n'
import { push } from '../navigation'
import { computerOf, useSession } from '../session'
import { computerLabel } from '../storage'

// The 我的 tab: the paired computers, the current one's usage limits, then every setting.
export function MeScreen() {
  const computer = useSession(computerOf)
  const several = useSession((s) => s.computers.length > 1)
  // Resets count down only while the tab is seen.
  const now = useNow(60_000, useTabShown('me'))
  return (
    <TabScreen title={t('tabMe')}>
      <ComputerList title={t('computers')} onPick={openPairedComputer} onPair={() => push({ name: 'pair' })} />
      {computer ? <QuotaRows title={several ? t('quotaOn', { name: computerLabel(computer) }) : t('quota')} now={now} /> : null}
      <NotificationGroup computer={computer} />
      <AppearanceGroup />
      <SecurityGroup />
      {computer ? <ThisComputerGroup computer={computer} /> : null}
      <AboutGroup />
    </TabScreen>
  )
}
