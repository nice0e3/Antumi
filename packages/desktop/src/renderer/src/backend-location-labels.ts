import type { BackendLocationState } from '../../shared/backend-location'
import { t } from './i18n'

// The name the user gave a kept server, in place of its ssh destination.
export function serverName(state: BackendLocationState, host: string): string | undefined {
  return state.servers?.find((server) => server.host === host)?.name || undefined
}

export function serverLabel(state: BackendLocationState, host: string): string {
  return serverName(state, host) ?? t('BackendLocation.ssh', { host })
}

// For a sentence that already calls it a server: the name, or the ssh destination.
export function serverNameOrHost(state: BackendLocationState, host: string): string {
  return serverName(state, host) ?? host
}
