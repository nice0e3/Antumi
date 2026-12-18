import type { AgentKind } from '@antumi/protocol'
import type { AgentAccountStore } from '../../agent-accounts'
import type { UsageReading } from '../../usage-source'
import { requireCodebuddy } from '../codebuddy/codebuddy-cli'
import { setWorkbuddyAccountOfSite, setWorkbuddyPlugins } from './workbuddy-adapter'
import { AccountCheckins } from '../../account-checkins'
import { checkinStatus, claimCheckin, workbuddyUsage } from './workbuddy-credits'
import { codebuddyPluginCli, WorkbuddyPlugins } from './workbuddy-plugins'

// What core runs for WorkBuddy beside its chats, put together in one place so core's start names no agent: the plugin store, the
// balance read per account, and (once started) the day's check-in. Its browser sign-in is its adapter's, renewed with every agent's.

const AGENT: AgentKind = 'workbuddy'
const CHECKIN_AFTER_MS = 30_000

type Accounts = Pick<AgentAccountStore, 'homes' | 'list' | 'creditsAuth' | 'renewCredits' | 'claimsCheckin'>

export function workbuddyServices(deps: {
  pluginStore: string
  // Asked late: the account store is made after what this gives it.
  accounts(): Accounts
  // An account's balance is worth reading again (its check-in was claimed).
  balanceChanged(account: string): void
}) {
  let wakeCheckins = () => {}
  const plugins = new WorkbuddyPlugins(deps.pluginStore, codebuddyPluginCli(deps.pluginStore, requireCodebuddy))
  // The folder an account runs in names the account, and the account store holds its token.
  const accountAt = (home: string | undefined) => deps.accounts().homes().find((entry) => entry.agent === AGENT && entry.home === home)
  const own = () => deps.accounts().list().accounts.filter((account) => account.agent === AGENT)
  const read = workbuddyUsage((home) => {
    if (home === undefined) return 'own'
    const account = accountAt(home)
    return account ? deps.accounts().creditsAuth(AGENT, account.id) : null
  })
  return {
    agent: AGENT,
    plugins,
    // A browser sign-in due for renewal is renewed before its balance is read, so the read does not meet an expired token.
    async usage(home?: string): Promise<UsageReading> {
      const account = accountAt(home)
      if (account) await deps.accounts().renewCredits(AGENT, account.id)
      return read(home)
    },
    // An account's check-in was turned on, or it was given a new token: its round runs now rather than when next due.
    checkinWanted(): void {
      wakeCheckins()
    },
    // Once the accounts are loaded.
    start(): void {
      setWorkbuddyPlugins(plugins)
      // An imported WorkBuddy app session continues on a signed-in account of its own site: the active one when it is, else the first.
      setWorkbuddyAccountOfSite((edition) => {
        const active = deps.accounts().list().active[AGENT]
        const ofSite = own().filter((account) => account.edition === edition && account.signedIn)
        return (ofSite.find((account) => account.id === active) ?? ofSite[0])?.id ?? null
      })
      // The day's check-in, for the accounts the user turned it on for: asked a little after start, then when an account is next
      // due (the service's day is Shanghai's).
      const checkins = new AccountCheckins({
        accounts: () => own().map((account) => ({ id: account.id, claims: deps.accounts().claimsCheckin(AGENT, account.id), auth: async () => deps.accounts().claimsCheckin(AGENT, account.id) ? deps.accounts().creditsAuth(AGENT, account.id) : null })),
        status: checkinStatus,
        claim: claimCheckin,
        note: (id, text) => { console.log(`[antumi-core] workbuddy check-in ${id}: ${text}`); deps.balanceChanged(id) },
        now: Date.now,
        timezone: 'Asia/Shanghai',
        expired: '令牌已过期，没有签到：请在设置 → 账号里重新填写'
      })
      checkins.start(CHECKIN_AFTER_MS)
      wakeCheckins = () => checkins.wake()
    }
  }
}
