import { randomUUID } from 'node:crypto'
import { readFile, realpath, rename, rm, stat, symlink } from 'node:fs/promises'
import path from 'node:path'
import { Rejection } from '../../rejection'
import { privateDir, writePrivateFile } from '../../stage-launch'
import type { AgentLaunch, AgentStage } from '../agent-adapter'
import { prepareIsolatedHistoryHome } from '../isolated-history'
import { codexDefaultHome } from './codex-account'

function missing(error: unknown): undefined {
  if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return
  throw error
}

async function replace(file: string, create: (temporary: string) => Promise<void>): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await create(temporary)
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true })
  }
}

export async function prepareCodexHistory(stage: AgentStage, launch: AgentLaunch) {
  if (!launch.isolatedHistory) return {}
  const codex = await prepareIsolatedHistoryHome(stage.sessionsRoot, 'codex')
  const home = path.join(codex, launch.provider ? 'provider' : `account-${launch.account?.id ?? 'default'}`)
  const source = launch.account?.env.CODEX_HOME ?? codexDefaultHome()
  await privateDir(home)

  if (await realpath(source).catch(missing) === await realpath(home)) {
    throw new Rejection('codex-history-home-conflict', 'Codex 的默认目录已指向 Antumi 的独立历史目录，请检查 CODEX_HOME')
  }

  // Copy the user's configuration and instructions, never their session files or indexes.
  for (const name of ['config.toml', 'AGENTS.md', 'AGENTS.override.md']) {
    const text = await readFile(path.join(source, name), 'utf8').catch(missing)
    const file = path.join(home, name)
    if (text === undefined) await rm(file, { force: true })
    else await replace(file, (temporary) => writePrivateFile(temporary, text))
  }

  const args = ['-c', `sqlite_home=${JSON.stringify(home)}`, '-c', `log_dir=${JSON.stringify(path.join(home, 'log'))}`]
  if (!launch.provider) {
    const auth = (await stat(path.join(source, 'auth.json')).catch(missing))?.isFile()
    for (const name of ['auth.json', 'auth.lock']) {
      const target = path.join(home, name)
      // Follow the account when Codex atomically replaces its credentials; also share its lock.
      if (!auth) {
        await rm(target, { force: true })
        continue
      }
      await replace(target, (temporary) => symlink(path.resolve(source, name), temporary, 'file')).catch((error: unknown) => {
        if (process.platform === 'win32' && error instanceof Error && 'code' in error && error.code === 'EPERM') {
          throw new Rejection('codex-history-auth-link', '隔离 Codex 历史时无法链接登录凭据。请启用 Windows 开发人员模式，或使用已配置的模型服务商。')
        }
        throw error
      })
    }
  }
  return { env: { CODEX_HOME: home, CODEX_SQLITE_HOME: home }, args }
}
