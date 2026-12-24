import { AGENT_CALL_TOOLS, BROWSER_BOOKMARKS_TOOL, MEMORY_NOTE_TOOL, MEMORY_TOOLS, memoryToolName, browserToolName, HISTORY_TOOLS, historyToolName, MANAGEMENT_READ_TOOLS, SHOW_PREVIEW_TOOL, SOURCE_REPORT_TOOL, SOURCE_TASK_CREATE_TOOL, SOURCE_TASK_READ_TOOLS, SQUAD_TOOL_NAMES, SQUAD_CALL_TOOLS, STEP_PROGRESS_TOOL, TASK_BRIEF_TOOLS, terminalToolName, TODO_TOOLS, todoToolName } from '@antumi/protocol'

// env is added to what the agent runs with, for an agent configured through its environment.
export type AgentCommand = { command: string; args: string[]; env?: Record<string, string>; unsetEnv?: readonly string[] }

export type AccountAuthCommand = AgentCommand & { backend?: string; io?: 'pipe' }

// An MCP server the agent starts over stdio.
// env is added to what the agent starts the server with.
export type McpServer = { command: string; args: string[]; env?: Record<string, string> }

// One of the user's MCP servers as an agent is given it: started through Antumi's launcher, which
// adds what is secret, or reached at its address where nothing is.
export type AgentMcpServer = { name: string } & ({ type: 'stdio'; command: string; args: string[]; env?: Record<string, string> } | { type: 'http'; url: string; headers?: Record<string, string> })

// The browser tools that only read: what the page shows, says in its console, or is waited on,
// and the user's bookmarks.
export const BROWSER_READ_TOOLS: readonly string[] = [...(['snapshot', 'screenshot', 'scroll', 'wait', 'console', 'tabs', 'downloads'] as const).map(browserToolName), BROWSER_BOOKMARKS_TOOL]

// Antumi's tools that ask nothing of the user: showing a file the agent wrote, reading the
// browser's page, reading or stopping a terminal the conversation opened itself, the user's
// history (there only where the user allows it), the to-dos where they come along, the issue
// summary a task's agent drafts for Antumi to post, and the issue's task an investigation opens
// where the user allows it (core refuses it anywhere else), and what a saved agent keeps for its
// next run or a caller leaves for one (core holds a write nobody watched until the user accepts it).
// Running a command in a terminal, or acting on a page, is left out.
export function antumiReadTools(todos: boolean, stepProgress = false): string[] {
  return [...Object.values(AGENT_CALL_TOOLS), ...Object.values(SQUAD_TOOL_NAMES), ...Object.values(SQUAD_CALL_TOOLS), ...MANAGEMENT_READ_TOOLS, SHOW_PREVIEW_TOOL, ...BROWSER_READ_TOOLS, terminalToolName('read'), terminalToolName('stop'), ...HISTORY_TOOLS.map(historyToolName), ...(stepProgress ? [STEP_PROGRESS_TOOL] : []), ...(todos ? TODO_TOOLS.map(todoToolName) : []), ...Object.values(TASK_BRIEF_TOOLS), SOURCE_REPORT_TOOL, ...SOURCE_TASK_READ_TOOLS, SOURCE_TASK_CREATE_TOOL, ...MEMORY_TOOLS.map(memoryToolName), MEMORY_NOTE_TOOL]
}
