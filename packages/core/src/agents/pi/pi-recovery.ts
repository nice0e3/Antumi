import { link, readFile, stat, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { launchDir, privateDir, writePrivateFile } from '../../stage-launch'
import type { AgentLaunch, AgentStage } from '../agent-adapter'
import { prepareIsolatedHistoryHome } from '../isolated-history'
import { writePiExtension } from './pi-extension'

function absent(error: unknown): undefined {
  if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error
}

export async function preparePiRecovery(stage: AgentStage, launch: AgentLaunch): Promise<{ args: string[]; env: Record<string, string> }> {
  const home = path.join(launchDir(stage), 'pi-home')
  const sessions = launch.isolatedHistory
    ? await prepareIsolatedHistoryHome(stage.sessionsRoot, 'pi')
    : path.join(stage.sessionsRoot, stage.conversationId, 'pi-sessions')
  await privateDir(home)
  if (!launch.isolatedHistory) await privateDir(sessions)
  if (!launch.provider) {
    const configured = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi', 'agent')
    const source = configured.startsWith('~/') ? path.join(os.homedir(), configured.slice(2)) : path.resolve(launch.cwd ?? process.cwd(), configured)
    const auth = path.join(source, 'auth.json')
    if (await stat(auth).catch(absent)) {
      const target = path.join(home, 'auth.json')
      // Pi locks the resolved auth path when refreshing OAuth tokens.
      await symlink(auth, target, 'file').catch(async (error: unknown) => {
        if (process.platform !== 'win32' || !(error instanceof Error) || !('code' in error) || error.code !== 'EPERM') throw error
        await link(auth, target)
      })
    }
    const models = await readFile(path.join(source, 'models.json'), 'utf8').catch(absent)
    if (models !== undefined) await writePrivateFile(path.join(home, 'models.json'), models)
  }
  return {
    args: ['--no-extensions', '--extension', 'builtin:mcp', '--no-approve', '--session-dir', sessions, '--extension', await writePiExtension(stage)],
    env: { PI_CODING_AGENT_DIR: home }
  }
}
