import { getLocale, t } from '../i18n'
import { accountAuthState, accountsSupported, activeAccount, agentDescriptor, type AgentAccount, type AgentAccounts, type AgentKind } from '@antumi/protocol'
import { setSettingsOpen, useCore } from '../core-store'
import { accountName, accountsOf } from '../agent-accounts'
import { ChatPicker, type PickerOption, type PickerSize } from './ChatPicker'

function accountStatusSuffix(account: AgentAccount): string | null {
  const authState = accountAuthState(account)
  if (authState === 'checking') return t('InstalledAgentsSettings.signInChecking')
  if (authState === 'failed') return t('InstalledAgentsSettings.signInCheckFailed')
  if (authState === 'signed-out') return t('InstalledAgentsSettings.notSignedIn')
  return null
}

// What a row says of an account besides its name: the edition its API key is for, else who signed in and, for an agent with
// several sites (TRAE's), the one its sign-in is at.
export function accountDetail(account: AgentAccount): string | null {
  if (!account.edition) {
    const site = account.site ? agentDescriptor(account.agent, getLocale()).accountSites?.find((each) => each.id === account.site)?.label : undefined
    return [account.label ? account.email : null, site].filter(Boolean).join(' · ') || null
  }
  const edition = agentDescriptor(account.agent, getLocale()).accountKeys?.editions.find((each) => each.id === account.edition)?.label ?? account.edition
  // An account signed in in the browser (or not yet signed in, where the agent has that sign-in) holds no key: its site alone.
  if (agentDescriptor(account.agent).accountCredits && !account.signedIn) return edition
  if (account.creditsFrom === 'browser') return edition
  return t('AgentAccounts.keyAccount', { value1: edition })
}

export function accountPickerOptions(accounts: AgentAccounts, agent: AgentKind, value: string | null): {
  options: PickerOption[]
  picked: string | null
} | null {
  const own = accountsOf(accounts, agent).filter((account) => account.signedIn || accountAuthState(account) === 'checking' || account.id === value)
  const picked = own.some((account) => account.id === value) ? value : null
  const pickedUnconfirmed = picked !== null && !own.find((account) => account.id === picked)?.signedIn
  if (own.length < 2 && !pickedUnconfirmed) return null
  const active = own.find((account) => account.id === activeAccount(accounts, agent))
  return {
    picked,
    options: [
      { value: '', label: t('AccountPicker.followActive'), description: active ? t('AccountPicker.followActiveDescription', { value1: accountName(active) }) : null },
      ...own.map((account) => ({
        value: account.id,
        label: accountName(account),
        description: [accountDetail(account), accountStatusSuffix(account)].filter(Boolean).join(' · ') || null,
        disabled: !account.signedIn
      }))
    ]
  }
}

// Which of its agent's accounts a conversation runs on, kept for it; '' follows the agent's active
// account. Shown only where the agent has more than one signed in and core keeps the choice.
export function AccountPicker({ agent, value, onChange, disabled = false, title, placement, size }: {
  agent: AgentKind
  value: string | null
  onChange: (account: string | null) => void
  disabled?: boolean
  title?: string
  placement?: 'above' | 'below'
  size?: PickerSize
}) {
  const supported = useCore((s) => s.rpc?.features.includes('conversation-accounts') ?? false)
  const accounts = useCore((s) => s.accounts)
  if (!supported || !accounts || !accountsSupported(agent)) return null
  const resolved = accountPickerOptions(accounts, agent, value)
  if (!resolved) return null
  return (
    <ChatPicker
      label={t('AccountPicker.label')}
      value={resolved.picked ?? ''}
      placeholder={t('AccountPicker.followActive')}
      disabled={disabled}
      title={title}
      placement={placement}
      size={size}
      options={resolved.options}
      onChange={(next) => onChange(next || null)}
      footer={(close) => (
        <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); setSettingsOpen(true, 'accounts') }}>{t('AgentAccounts.manage')}</button>
      )}
    />
  )
}
