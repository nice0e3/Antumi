import os from 'node:os'
import path from 'node:path'
import { cursorTranscripts } from './cursor-transcripts'
import { parseCursorQuick } from '../../model-metering'
import { Rejection } from '../../rejection'
import type { AgentAdapter, AgentLaunch, AgentStage } from '../agent-adapter'
import { CURSOR_MODES, CursorAcp } from './cursor-acp'
import { cursorCatalog, cursorInstallation, cursorLoginCommand, detectCursorCli, requireCursorCli } from './cursor-cli'
import { cursorMcpReadyFile, cursorMcpServer, prepareCursorMcp, waitForCursorMcp } from './cursor-mcp'
import { readCursorUsage } from './cursor-usage'

const readyFile = (stage: AgentStage) => cursorMcpReadyFile(stage.sessionsRoot, stage.conversationId, stage.stageId)

const cursorLaunchFlag = (launch: AgentLaunch): '--force' | '--auto-review' | null => {
  if (launch.planOnly || launch.readOnly || launch.lockdown) return null
  if (launch.preferred?.permissionMode === 'bypass' && launch.allowBypass) return '--force'
  if (launch.preferred?.permissionMode === 'auto') return '--auto-review'
  return null
}

export const cursor: AgentAdapter = {
  kind: 'cursor',
  // Its own, then other agents' it reads as third-party skills (on unless turned off in Cursor), and
  // the Agent Skills folder; skills-cursor holds the ones it ships.
  globalSkillDirs: () => ['.cursor', '.claude', '.codex', '.grok', '.agents'].map((folder) => path.join(os.homedir(), folder, 'skills')),
  nativeRuleFiles: () => [
    { path: path.join(os.homedir(), '.cursor', 'AGENTS.md'), kind: 'AGENTS.md' },
    { path: path.join(os.homedir(), '.cursor', 'rules'), kind: 'rules' }
  ],
  transcripts: cursorTranscripts(),
  maintenance: { native: { roots: { darwin: ['.local/share/cursor-agent'], linux: ['.local/share/cursor-agent'], win32: ['AppData/Local/cursor-agent'] }, args: ['update'] } },
  createDriver: (stageId, options) => new CursorAcp(stageId, options),
  // Its ACP session takes no extra folders, but the CLI does, as workspace roots whose rules and
  // skills it loads: every release Antumi runs (2026.10.01 on) has --add-dir. The user's vault is
  // one where the stage may write it; the note on it rides on the first prompt (AcpDriver). So is
  // Antumi's skills bundle, whose .agents/skills it reads; that it could write there is harmless,
  // as Antumi builds bundles afresh. Auto-review / Run Everything are Cursor's global flags before
  // the acp subcommand.
  command: (launch) => {
    const flag = cursorLaunchFlag(launch)
    return {
      command: 'cursor-agent',
      args: [
        ...(flag ? [flag] : []),
        ...[...launch.extraProjects, ...(launch.knowledgeBase?.write ? [launch.knowledgeBase.path] : []), ...(launch.skills ? [launch.skills.dir] : [])].flatMap((dir) => ['--add-dir', dir]),
        'acp'
      ]
    }
  },
  permissionModes: [...Object.keys(CURSOR_MODES), 'auto', 'bypass'],
  restartForModes: () => ['auto', 'bypass'],
  // Antumi sets the mode over ACP, so a stage always starts in one Cursor has.
  fallbackMode: 'ask',
  session: { preassignedId: false, folderBound: true, nativeFork: 'none' },
  // Its CLI starts cold and loads the session before it answers.
  startTimeoutMs: 60_000,
  mcpApproval: 'agent',
  catalog: cursorCatalog,
  detect: detectCursorCli,
  nativeAccountLogin: cursorLoginCommand,
  usage: readCursorUsage,
  installation: cursorInstallation,
  // Asking only: it reads nothing and changes nothing.
  quick: {
    parse: parseCursorQuick,
    command: async (prompt, model) => ({
      command: await requireCursorCli(),
      args: ['-p', ...(model ? ['--model', model] : []), '--output-format', 'json', '--mode', 'ask', '--trust', '--', prompt],
      stdin: null,
      output: 'stdout'
    })
  },
  launch: {
    // Antumi's MCP server reports, through a file, that Cursor connected to it.
    mcp: (server, stage) => cursorMcpServer(server, readyFile(stage), stage.planOnly),
    prepare: async (stage, mcp) => {
      const command = await requireCursorCli()
      if (!mcp) throw new Rejection('cursor-mcp-unavailable', 'Cursor 需要 Antumi MCP 配置')
      await prepareCursorMcp(readyFile(stage))
      return { command }
    },
    ready: (stage) => waitForCursorMcp(readyFile(stage))
  },
  turns: {
    serialized: true,
    stopAfterCancel: { cancelGraceMs: 2000, termGraceMs: 2000 },
    // Its first event has come after 20 seconds when the service is slow, so it is given longer
    // before it is stopped.
    firstFrameNoticeMs: 30_000,
    firstFrameTimeoutMs: 60_000,
    retryByRestart: true,
    denialAsMessage: true
  },
  optionsFromState: true,
  discovery: {
    commands: ['cursor-agent'],
    applications: {
      darwin: ['Cursor.app'],
      win32: ['cursor/Cursor.exe'],
      linux: ['cursor/cursor', 'Cursor/cursor', 'cursor', 'Cursor.AppImage']
    }
  }
}
