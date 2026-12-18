import { copyFile, lstat, mkdir, readdir, readlink, rm, symlink } from 'node:fs/promises'
import path from 'node:path'
import { linkShared } from '../../agent-account-home'
import { CODEBUDDY_SHARED } from '../codebuddy/codebuddy-account'
import type { WorkbuddyHomes } from './workbuddy-transcripts'

// A WorkBuddy account's config folder. Its sessions are the WorkBuddy app's: projects/ links to the app's folder for the account's site
// (~/.workbuddy, ~/.workbuddy-ai), so a session the app made continues on the account and one made on it shows in the app. Everything
// else it shares with CodeBuddy's folder as a CodeBuddy account does (its plugins come from WorkBuddy's own store at each start).

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/

async function kind(file: string): Promise<'link' | 'dir' | 'file' | null> {
  try {
    const found = await lstat(file)
    return found.isSymbolicLink() ? 'link' : found.isDirectory() ? 'dir' : 'file'
  } catch {
    return null
  }
}

// The session files of the given ids under a projects/ folder: <folder>/<id>.jsonl, one folder deep, as the CLI keeps them.
async function sessionFiles(projects: string, ids: ReadonlySet<string>): Promise<Array<{ folder: string; name: string }>> {
  const found: Array<{ folder: string; name: string }> = []
  for (const folder of await readdir(projects).catch((): string[] => [])) {
    for (const name of await readdir(path.join(projects, folder)).catch((): string[] => [])) {
      if (name.endsWith('.jsonl') && ids.has(name.slice(0, -'.jsonl'.length))) found.push({ folder, name })
    }
  }
  return found
}

export async function prepareWorkbuddyHome(
  home: string,
  edition: string,
  { homes, codebuddy, ownSessions = [] }: { homes: WorkbuddyHomes; codebuddy: string; ownSessions?: readonly string[] }
): Promise<void> {
  await linkShared(home, codebuddy, CODEBUDDY_SHARED.filter((entry) => entry.name !== 'projects'))
  const appFolder = edition === 'international' ? homes.international : homes.china
  const appProjects = path.join(appFolder, 'projects')
  await mkdir(appProjects, { recursive: true, mode: 0o700 })
  const link = path.join(home, 'projects')
  const present = await kind(link)
  if (present === 'link' && path.resolve(path.dirname(link), await readlink(link)) === appProjects) return
  // An account that ran on CodeBuddy's sessions folder takes its own sessions over (copies: CodeBuddy's folder is left as it was), never
  // overwriting one the app already has, so its conversations still resume on it.
  if (present === 'link') {
    const before = path.resolve(path.dirname(link), await readlink(link))
    const ids = new Set(ownSessions.filter((id) => SESSION_ID.test(id) && id !== '.' && id !== '..'))
    for (const { folder, name } of await sessionFiles(before, ids)) {
      const target = path.join(appProjects, folder, name)
      if (await kind(target)) continue
      await mkdir(path.join(appProjects, folder), { recursive: true, mode: 0o700 })
      await copyFile(path.join(before, folder, name), target)
    }
    await rm(link)
  } else if (present !== null) {
    // A folder or file of the account's own is left alone: never deleted to make room for a link.
    return
  }
  await symlink(appProjects, link, 'junction').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error
  })
}
