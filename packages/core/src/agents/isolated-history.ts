import { randomUUID } from 'node:crypto'
import { link, lstat, readFile, realpath, rename, rm, stat, symlink } from 'node:fs/promises'
import path from 'node:path'
import type { AgentKind } from '@antumi/protocol'
import { privateDir, writePrivateFile } from '../stage-launch'
import { Rejection } from '../rejection'

export function isolatedHistoryHome(sessionsRoot: string, agent: AgentKind): string {
  return path.join(path.dirname(sessionsRoot), 'agent-homes', agent)
}

export async function prepareIsolatedHistoryHome(sessionsRoot: string, agent: AgentKind): Promise<string> {
  const home = isolatedHistoryHome(sessionsRoot, agent)
  await privateDir(path.dirname(home))
  await privateDir(home)
  return home
}

function missing(error: unknown): undefined {
  if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return
  throw error
}

// Copy only settings named by the adapter. Keep writes atomic when two sessions start together.
export async function copyHistorySettings(source: string, home: string, names: readonly string[]): Promise<void> {
  if (await realpath(source).catch(missing) === await realpath(home)) {
    throw new Rejection('history-home-conflict', '智能体的默认数据目录已指向 Antumi 的隔离目录，请检查启动环境')
  }
  for (const name of names) {
    const value = await readFile(path.join(source, name), 'utf8').catch(missing)
    const file = path.join(home, name)
    if (value === undefined) {
      await rm(file, { force: true })
      continue
    }
    if (value === await readFile(file, 'utf8').catch(missing)) continue
    const temporary = `${file}.${randomUUID()}.tmp`
    try {
      await writePrivateFile(temporary, value)
      await rename(temporary, file)
    } finally {
      await rm(temporary, { force: true })
    }
  }
}

// Seed an editable setting without replacing changes made in the isolated profile.
export async function seedHistorySetting(source: string, file: string): Promise<void> {
  if (await lstat(file).catch(missing)) return
  const value = await readFile(source, 'utf8').catch(missing)
  if (value === undefined) return
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await writePrivateFile(temporary, value)
    await link(temporary, file).catch(existing)
  } finally {
    await rm(temporary, { force: true })
  }
}

function existing(error: unknown): undefined {
  if (error instanceof Error && 'code' in error && error.code === 'EEXIST') return
  throw error
}

export async function shareHistoryDirectory(source: string, destination: string): Promise<void> {
  if ((await stat(source).catch(missing))?.isDirectory()) {
    await symlink(path.resolve(source), destination, 'junction').catch(existing)
  }
}
