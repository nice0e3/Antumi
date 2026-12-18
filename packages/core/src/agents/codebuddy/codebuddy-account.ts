import { readdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { linkShared, type SharedEntry } from '../../agent-account-home'
import type { AccountSupport } from '../agent-adapter'
import { codebuddyBrowserSignIn } from './codebuddy-signin'
import { codebuddyHome } from './codebuddy-transcripts'

// Its sign-in is not in its config folder but one for the whole machine, in its data folder: so
// the accounts added beside the user's own are API keys or browser sign-ins Antumi holds, each in
// a config folder of its own.
export function codebuddyAuthDir(platform: NodeJS.Platform = process.platform, home = os.homedir()): string {
  const data = platform === 'darwin' ? path.join(home, 'Library', 'Application Support')
    : platform === 'win32' ? path.join(home, 'AppData', 'Local')
      : path.join(home, '.local', 'share')
  return path.join(data, 'CodeBuddyExtension', 'Data', 'Public', 'auth')
}

// Signed-out records are marked beside the file or renamed with a timestamp.
export async function codebuddySignedIn(dir = codebuddyAuthDir(), platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  if (env.CODEBUDDY_API_KEY?.trim()) return true
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const norm = (name: string) => (platform === 'win32' ? name.toLowerCase() : name)
  const files = entries.filter((entry) => entry.isFile()).map((entry) => norm(entry.name))
  const names = new Set(files)
  return files.some((name) => !name.startsWith('.') && name.endsWith('.info') && name.length > '.info'.length
    && !/\.\d{4}-\d{2}-\d{2}t\d{2}-\d{2}-\d{2}(?:-\d{1,6})?z(?:\.[^.]+)*\.info$/i.test(name)
    && !/\.\d{10,}(?:\.[^.]+)*\.info$/.test(name)
    && !names.has(`${name}.logged-out`))
}

// What is the user's rather than the account's: the sessions, so one switched to another account
// resumes there, and their skills, agents, commands, MCP servers and custom models. Its settings
// may name an edition and its local storage caches the last one, so neither is shared.
export const CODEBUDDY_SHARED: readonly SharedEntry[] = [
  { name: 'projects', create: 'dir' }, { name: 'skills' }, { name: 'agents' }, { name: 'commands' }, { name: 'plugins' }, { name: '.mcp.json' }, { name: 'models.json' }
]

const EDITION_ENV: Record<string, string> = { international: '', china: 'internal', ioa: 'ioa' }

export const codebuddyAccounts: AccountSupport = {
  env: (home) => ({ CODEBUDDY_CONFIG_DIR: home }),
  prepare: (home) => linkShared(home, codebuddyHome(), CODEBUDDY_SHARED),
  identity: async () => ({ email: null }),
  // The user's own account signs in where its CLI starts, picking the site there.
  login: [],
  logout: [],
  signInFolder: true,
  // Set even when empty: a variable the user's shell left would otherwise pick the edition.
  keys: (apiKey, edition) => ({ CODEBUDDY_API_KEY: apiKey, CODEBUDDY_INTERNET_ENVIRONMENT: EDITION_ENV[edition] ?? '' }),
  browserSignIn: codebuddyBrowserSignIn,
  // A browser sign-in runs as the CLI's own hand-over of a login does: the access token, no key. Only who the login was made as goes
  // in the headers (the CLI would say `anonymous`); the CLI sends its own client headers.
  loginToken: (accessToken, edition, headers) => ({
    CODEBUDDY_AUTH_TOKEN: accessToken,
    CODEBUDDY_API_KEY: '',
    CODEBUDDY_API_KEY_DISABLED: '1',
    CODEBUDDY_INTERNET_ENVIRONMENT: EDITION_ENV[edition] ?? '',
    CODEBUDDY_CUSTOM_HEADERS: Object.entries(headers).filter(([name]) => /^x-(user-id|enterprise-id|tenant-id)$/i.test(name)).map(([name, value]) => `${name}: ${value}`).join('\n')
  })
}
