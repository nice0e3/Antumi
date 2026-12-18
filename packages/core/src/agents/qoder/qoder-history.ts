import path from 'node:path'
import { privateDir } from '../../stage-launch'
import { copyHistorySettings, prepareIsolatedHistoryHome, seedHistorySetting, shareHistoryDirectory } from '../isolated-history'
import { qoderDefaultHome } from './qoder-cli'
import type { QoderVariant } from './qoder-variant'

// A config folder per account with its own projects/. The sign-in (.auth/) is linked, so a
// refreshed token is the account's; the user's settings, rules, skills and plugins come along.
export async function prepareQoderHistory(variant: QoderVariant, sessionsRoot: string, account?: { id: string; env?: Record<string, string> }): Promise<Record<string, string>> {
  const root = await prepareIsolatedHistoryHome(sessionsRoot, variant.kind)
  const home = path.join(root, account?.id ?? 'default')
  const source = path.resolve(account?.env?.[variant.configEnvVar]?.trim() || qoderDefaultHome(variant))
  await privateDir(home)
  await privateDir(path.join(home, 'projects'))
  await copyHistorySettings(source, home, ['settings.json', 'AGENTS.md', 'QODER.md'])
  await seedHistorySetting(path.join(source, 'state.json'), path.join(home, 'state.json'))
  for (const name of ['.auth', 'skills', 'plugins', 'agents', 'commands', 'hooks', 'rules']) {
    await shareHistoryDirectory(path.join(source, name), path.join(home, name))
  }
  return { [variant.configEnvVar]: home }
}
