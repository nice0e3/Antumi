import path from 'node:path'
import type { AgentKind } from '@antumi/protocol'
import { privateDir } from '../../stage-launch'
import { copyHistorySettings, prepareIsolatedHistoryHome, shareHistoryDirectory } from '../isolated-history'

// A config folder per account with its own projects/; the user's settings, skills and plugins come along.
// The sign-in stays where it was: machine-wide, or the account's key in its env.
export async function prepareCodebuddyHistory(sessionsRoot: string, agent: AgentKind, source: string, account: string): Promise<Record<string, string>> {
  const root = await prepareIsolatedHistoryHome(sessionsRoot, agent)
  const home = path.join(root, account)
  await privateDir(home)
  await privateDir(path.join(home, 'projects'))
  await copyHistorySettings(source, home, ['settings.json', 'CODEBUDDY.md', '.mcp.json', 'models.json'])
  for (const name of ['skills', 'agents', 'commands', 'plugins']) {
    await shareHistoryDirectory(path.join(source, name), path.join(home, name))
  }
  return { CODEBUDDY_CONFIG_DIR: home }
}
