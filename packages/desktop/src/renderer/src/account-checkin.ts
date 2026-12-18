import { agentDescriptor, type AccountCheckin, type AccountCheckinClaim, type AgentKind } from '@antumi/protocol'
import { getLocale, t } from './i18n'

export function todayIn(timezone: string, at: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)
}

export function checkinDayChanged(status: AccountCheckin | null | undefined, now: number): boolean {
  return Boolean(status?.day && status.timezone && status.day !== todayIn(status.timezone, now))
}

function withErrorCodes(message: string, status: AccountCheckin): string {
  const codes = [
    status.httpStatus === undefined ? null : `HTTP ${status.httpStatus}`,
    status.serviceCode === undefined ? null : t('AgentAccounts.checkinServiceCode', { value1: status.serviceCode })
  ].filter(Boolean)
  return codes.length ? t('AgentAccounts.checkinErrorDetails', { value1: message, value2: codes.join(' · ') }) : message
}

// An agent whose accounts read their check-in with their own sign-in (descriptor accountCheckin), not a token the user gives.
const withSignIn = (agent: AgentKind | undefined): boolean => Boolean(agent && agentDescriptor(agent).accountCheckin)

// Why this computer cannot claim an open day: none of the device ids the service takes, said as its agent says it, or one already
// used today on another account.
function blockedText(blocked: NonNullable<AccountCheckin['blocked']>, agent: AgentKind | undefined): string {
  if (blocked === 'device-used') return t('AgentAccounts.checkinDeviceUsed')
  return (agent && agentDescriptor(agent, getLocale()).accountCheckin?.deviceMissing) || t('AgentAccounts.checkinDeviceMissing')
}

export function checkinStatusText(status: AccountCheckin | null | undefined, now: number, agent?: AgentKind): string {
  if (!status || checkinDayChanged(status, now)) return t('AgentAccounts.checkinReading')
  switch (status.state) {
    case 'checked-in':
      return status.streakDays === null
        ? t('AgentAccounts.checkinCheckedIn')
        : `${t('AgentAccounts.checkinCheckedIn')} · ${t('AgentAccounts.checkinStreak', { value1: status.streakDays })}`
    case 'available': return status.blocked ? `${t('AgentAccounts.checkinAvailable')} · ${blockedText(status.blocked, agent)}` : t('AgentAccounts.checkinAvailable')
    case 'not-eligible': return t('AgentAccounts.checkinNotEligible')
    case 'ended': return t('AgentAccounts.checkinEnded')
    case 'unsupported': return (status.unsupported === 'sign-in' && agent && agentDescriptor(agent, getLocale()).accountCheckin?.signInUnsupported) || t('AgentAccounts.checkinUnsupported')
    case 'missing': return t(withSignIn(agent) ? 'AgentAccounts.checkinSignInMissing' : 'AgentAccounts.checkinMissing')
    case 'error': return withErrorCodes(t(status.error !== 'auth-expired' ? 'AgentAccounts.checkinFailed' : withSignIn(agent) ? 'AgentAccounts.checkinSignInExpired' : 'AgentAccounts.checkinAuthExpired'), status)
  }
}

export function canClaimCheckin(status: AccountCheckin | null | undefined, now: number): boolean {
  return status?.state === 'available' && !status.blocked && !checkinDayChanged(status, now)
}

export function canRetryCheckin(status: AccountCheckin | null | undefined, now: number): boolean {
  return (status === null || status?.state === 'error') && !checkinDayChanged(status, now)
}

export function checkinOutcomeText(result: AccountCheckinClaim | null, agent?: AgentKind): string {
  if (!result) return t('AgentAccounts.checkinClaimFailed')
  switch (result.outcome) {
    case 'claimed':
      return result.credit === null ? t('AgentAccounts.checkinSucceeded') : t('AgentAccounts.checkinSucceededCredit', { value1: result.credit })
    case 'already-claimed': return t('AgentAccounts.checkinAlready')
    case 'not-eligible': return t('AgentAccounts.checkinNotEligible')
    case 'event-ended': return t('AgentAccounts.checkinEnded')
    case 'device-missing':
    case 'device-used': return blockedText(result.outcome, agent)
    case 'failed': return withErrorCodes(t(result.status.error !== 'auth-expired' ? 'AgentAccounts.checkinClaimFailed' : withSignIn(agent) ? 'AgentAccounts.checkinSignInClaimExpired' : 'AgentAccounts.checkinClaimExpired'), result.status)
  }
}
