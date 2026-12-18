import path from 'node:path'
import { linkShared, type SharedEntry } from '../../agent-account-home'
import type { AccountSupport } from '../agent-adapter'
import { findQoderCli, invalidateQoderStatus, qoderDefaultHome, readQoderStatus, requireQoderCli } from './qoder-cli'
import { QODER_VARIANTS, type QoderVariant } from './qoder-variant'

// Shared within one edition only (Global with ~/.qoder, CN with ~/.qoder-cn): session history
// under projects/ so account switching can resume sessions, plus user skills, plugins, agents,
// commands, hooks and rules. Auth credentials (.auth/) and runtime state stay strictly isolated.
export const QODER_SHARED: readonly SharedEntry[] = [
  { name: 'projects', create: 'dir' },
  { name: 'skills' },
  { name: 'plugins' },
  { name: 'agents' },
  { name: 'commands' },
  { name: 'hooks' },
  { name: 'rules' }
]

// Removes only the managed account folder's own `.auth` directory; never follows a symlink and
// never touches the default user home when no explicit folder was provided.
const LOGOUT_SCRIPT = "const fs=require('node:fs'),path=require('node:path');const dir=process.argv[1];if(!dir)process.exit(0);const auth=path.join(dir,'.auth');try{if(!fs.lstatSync(auth).isSymbolicLink())fs.rmSync(auth,{recursive:true,force:true})}catch(e){if(!e||e.code!=='ENOENT')throw e}"

async function checkQoderIdentity(variant: QoderVariant, home: string | undefined, options?: { fresh?: boolean; initial?: boolean }) {
  const command = await findQoderCli(variant, process.env.PATH ?? '', process.platform)
  // Missing CLI cannot prove the account signed out: returning null prevents signIn() from
  // discarding a newly added account folder if the CLI is temporarily unavailable.
  if (!command) return { email: null, identity: null, signedIn: null }
  const status = await readQoderStatus(variant, command, home, process.platform, {
    fresh: options?.fresh,
    seedStartup: options?.initial && home === undefined
  })
  if (!status) return { email: null, identity: null, signedIn: null }
  if (!status.logged_in) return { email: null, identity: null, signedIn: false }
  const email = status.email?.trim() || status.username?.trim() || null
  return { email, identity: email, signedIn: true }
}

export function createQoderAccounts(variant: QoderVariant): AccountSupport {
  return {
    env: (home) => ({ [variant.configEnvVar]: home }),
    prepare: (home) => linkShared(home, qoderDefaultHome(variant), QODER_SHARED),
    identity: async (home) => ({ email: (await checkQoderIdentity(variant, home)).email }),
    checkIdentity: (home, options) => checkQoderIdentity(variant, home, options),
    login: ['login'],
    logout: [],
    authCommand: async (action, home) => {
      invalidateQoderStatus(variant, home)
      if (action === 'logout') {
        const helperEnv: Record<string, string> = home ? { [variant.configEnvVar]: home } : {}
        return {
          command: process.execPath,
          args: ['-e', LOGOUT_SCRIPT, ...(home ? [path.resolve(home)] : [])],
          env: process.versions.electron ? { ...helperEnv, ELECTRON_RUN_AS_NODE: '1' } : helperEnv
        }
      }
      return { command: await requireQoderCli(variant), args: ['login'] }
    }
  }
}

export const qoderAccounts = createQoderAccounts(QODER_VARIANTS.qoder)
export const qodercnAccounts = createQoderAccounts(QODER_VARIANTS.qodercn)
