import { RESERVED_MCP_SERVER_NAME } from '@antumi/protocol'
import { antumiReadTools, type AgentCommand } from '../../agent-command'
import { startNote } from '../../agent-prompt'
import type { AgentLaunch } from '../agent-adapter'
import { commandStartMode } from '../acp/acp-dialect'
import { ompDialect, ompMcpToolName } from './omp-dialect'
import type { OmpExtensionConfig } from './omp-extension'
import { OMP_MODES, type OmpMode } from './omp-modes'

// Its bash with no terminal of its own: a session that answers forms counts as having a UI, and a
// command asking for a PTY would open one ACP cannot draw (Orca sets the same).
export const OMP_ENV = { PI_NO_PTY: '1' }

// What a start's settings add to the user's own (--config): MCP tools as tools the model calls,
// rather than commands inside its bash, where Antumi could neither see nor fence them; and a
// startup window long enough that a server starting normally has its tools in the first turn
// (omp's 250 ms leaves them to later turns), yet bounded, since session/new waits it out.
export const OMP_CONFIG_OVERLAY = 'tools:\n  commands: false\nmcp:\n  startupTimeoutMs: 10000\n'

export function ompStartMode(launch: AgentLaunch): OmpMode {
  const mode = commandStartMode(ompDialect, launch)
  return OMP_MODES.find((each) => each === mode) ?? 'ask'
}

// What the extension (omp-extension.ts) is told for this start.
export function ompExtensionConfig(launch: AgentLaunch, readyFile: string): OmpExtensionConfig {
  const { mcp, knowledgeBase, todos = true } = launch
  const fenced = launch.planOnly ?? launch.readOnly
  return {
    mode: ompStartMode(launch),
    noEdit: [...(fenced?.dirs ?? []), ...(launch.references ?? []), ...(knowledgeBase && !knowledgeBase.write ? [knowledgeBase.path] : [])],
    workDirs: [...launch.extraProjects, ...(knowledgeBase?.write ? [knowledgeBase.path] : [])],
    readTools: mcp ? antumiReadTools(todos).map((tool) => ompMcpToolName(RESERVED_MCP_SERVER_NAME, tool)) : [],
    readyFile
  }
}

// What omp is told once, in its system prompt: Antumi's start note, and the folders it may work in
// besides its own, which it reaches by their paths (its ACP takes no additional directories).
export function ompSystemNote(launch: AgentLaunch): string | null {
  const { extraProjects, knowledgeBase, instructions, mcp, todos = true } = launch
  const fenced = launch.planOnly ?? launch.readOnly
  const notes = [
    startNote({ knowledgeBase, instructions, todos: Boolean(mcp) && todos }),
    extraProjects.length ? `这个会话还涉及以下项目文件夹，需要时按绝对路径访问：\n${extraProjects.map((dir) => `- ${dir}`).join('\n')}` : null,
    fenced ? `以下文件夹只读，不能修改其中的文件：\n${fenced.dirs.map((dir) => `- ${dir}`).join('\n')}` : null
  ]
  const text = notes.filter((note): note is string => Boolean(note)).join('\n\n')
  return text || null
}

// omp's ACP, asking nothing itself: Antumi's extension holds the modes. The session, its MCP
// servers and the mode come over ACP; the extension, its settings and the system note from
// launch.prepare, which writes them.
export function ompCommand(launch: AgentLaunch): AgentCommand {
  return {
    command: 'omp',
    args: [
      'acp', '--approval-mode', 'yolo',
      // Antumi's skills bundle, laid out as a Claude Code plugin.
      ...(launch.skills ? ['--plugin-dir', launch.skills.dir] : [])
    ],
    env: OMP_ENV
  }
}
