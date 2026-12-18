import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { antumiHome } from '@antumi/protocol/node'
import { readHostFile } from './host-file'
import type { HostOptions } from './start-host'

const VERSION_FILE = '.version'

function port(value: string | number | undefined): number | undefined {
  if (value === undefined) return undefined
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535 ? parsed : undefined
}

export async function resolveHostOptions(
  env: NodeJS.ProcessEnv,
  backendDir: string,
  home: string = homedir()
): Promise<HostOptions> {
  const versionFile = path.join(backendDir, '..', VERSION_FILE)
  let version = ''
  try {
    version = (await readFile(versionFile, 'utf8')).trim()
  } catch {
    // Reported below with the path, which is more useful than a bare ENOENT.
  }
  if (version === '') throw new Error(`${versionFile} is missing or empty`)
  const antumi = antumiHome(env, home)
  return {
    version,
    home: antumi,
    webRoot: path.join(backendDir, '..', 'web'),
    backendDir,
    // A recorded webPort that is not a usable port counts as no record: binding it would either
    // fail or drift the origin, taking the page's localStorage with it.
    preferredWebPort: port(env.ANTUMI_WEB_PORT) ?? port((await readHostFile(antumi))?.webPort)
  }
}
