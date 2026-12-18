import path from 'node:path'
import { launchDir, privateDir, writePrivateFile } from '../../stage-launch'
import type { AgentLaunch, AgentStage } from '../agent-adapter'

// Its memory off (AgentLaunch.nativeMemory). It keeps its memory, and the status.json that turns it
// on and off, under ~/.codeartsdoer/memory unless OPENCODE_MEMORY_DIR names an absolute folder, which
// moves both and nothing else of its (26.11.33). So a run as an agent points it at a folder of the
// stage's own holding a status that says off: it neither reads the user's memory nor writes there,
// and core removes the folder with the process.
const MEMORY_OFF = JSON.stringify({ status: false, enable_dream: false })

export async function codeartsMemoryEnv(stage: AgentStage, launch: Pick<AgentLaunch, 'nativeMemory'>): Promise<Record<string, string>> {
  if (launch.nativeMemory !== 'off') return {}
  const dir = path.join(launchDir(stage), 'codearts-memory')
  await privateDir(launchDir(stage))
  await privateDir(dir)
  await writePrivateFile(path.join(dir, 'status.json'), MEMORY_OFF)
  return { OPENCODE_MEMORY_DIR: dir }
}
