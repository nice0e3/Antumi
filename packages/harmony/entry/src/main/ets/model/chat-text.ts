import type { ChatItem, ToolCall, TurnEnd, UsageLimit } from './chat'
import { resourceKey, say, sayIfKnown } from './words'

// The chat's words, as the Android app puts them (packages/mobile/src/chat-text.ts and
// tool-labels.ts); the words themselves are string resources.

// Each agent's own tool names, by the resource that names them; an unknown one shows as named.
const TOOL_NAMES: Record<string, string> = {
  Bash: 'command', commandExecution: 'command', Monitor: 'monitor', Read: 'read', imageView: 'view_image', imageGeneration: 'generate_image',
  Write: 'write', Edit: 'edit', MultiEdit: 'edit', NotebookEdit: 'edit_notebook', fileChange: 'modify_files', mcpToolCall: 'mcp_tool',
  Grep: 'search', Glob: 'find_files', WebFetch: 'read_page', WebSearch: 'search_web', webSearch: 'search_web', Task: 'sub_agent', Agent: 'sub_agent',
  spawnAgent: 'sub_agent', TodoWrite: 'todos', ExitPlanMode: 'plan', browser_host: 'open_website',
  read: 'read', search: 'search', fetch: 'read_page', delete: 'delete_file', move: 'move_file', think: 'think'
}

// Antumi's own tools, by the name after its MCP server.
const ANTUMI_TOOLS: Record<string, string> = {
  show_preview: 'preview', browser_bookmarks: 'find_bookmarks', user_todo_list: 'list_todos', user_todo_add: 'add_todo', user_todo_check: 'check_todo',
  history_list: 'view_records', history_read: 'read_records', terminal_run: 'run_in_terminal', terminal_read: 'read_terminal', terminal_stop: 'stop_terminal',
  browser_navigate: 'browser_navigate', browser_snapshot: 'browser_snapshot', browser_screenshot: 'browser_screenshot', browser_click: 'browser_click',
  browser_type: 'browser_type', browser_press: 'browser_press', browser_hover: 'browser_hover', browser_scroll: 'browser_scroll',
  browser_select: 'browser_select', browser_wait: 'browser_wait', browser_tabs: 'browser_tabs', browser_console: 'browser_console',
  browser_upload: 'browser_upload', browser_downloads: 'browser_downloads'
}

const MCP_TOOL = /^mcp__(.+?)__(.+)$/

function antumiToolName(name: string): string | null {
  if (name.startsWith('mcp__antumi__')) return name.slice('mcp__antumi__'.length)
  if (name.startsWith('antumi.')) return name.slice('antumi.'.length)
  return null
}

export function toolLabel(tool: ToolCall): string {
  if (tool.name === 'antumi_terminal_run') return say('tool_run_in_terminal')
  const own = antumiToolName(tool.name)
  if (own !== null && ANTUMI_TOOLS[own] !== undefined) return say(`tool_${ANTUMI_TOOLS[own]}`)
  const known = TOOL_NAMES[tool.name]
  if (known !== undefined) return say(`tool_${known}`)
  if (tool.displayName !== null) return tool.displayServer !== null ? `${tool.displayServer} · ${tool.displayName}` : tool.displayName
  const mcp = MCP_TOOL.exec(tool.name)
  if (mcp !== null && mcp[1] !== undefined && mcp[2] !== undefined) return `${mcp[1].replace(/^claude_ai_/, '').replace(/_/g, ' ')} · ${mcp[2]}`
  return tool.name
}

function isCommandTool(name: string): boolean {
  return name === 'Bash' || name === 'Monitor' || name === 'commandExecution'
}

// A nonzero exit is a result, not proof that the command could not run.
export function toolStatus(tool: ToolCall): string {
  if (!isCommandTool(tool.name) || tool.status === 'running' || tool.status === 'denied' || tool.status === 'interrupted') return tool.status
  if (tool.execution !== null) return tool.execution === 'completed' ? 'done' : 'failed'
  return tool.status
}

export function exitCode(tool: ToolCall): number | null {
  return isCommandTool(tool.name) ? tool.exitCode : null
}

export function isSubagent(name: string): boolean {
  return name === 'Task' || name === 'Agent' || name === 'spawnAgent'
}

export interface DiffCounts {
  added: number
  removed: number
}

// Lines a call's changes add and remove, shown as +N in green and −M in red as on the desktop.
export function diffCounts(tool: ToolCall): DiffCounts | null {
  if (tool.diffs.length === 0) return null
  let added = 0
  let removed = 0
  for (const diff of tool.diffs) {
    for (const line of diff.patch.split('\n')) {
      if (line.startsWith('+') && !line.startsWith('+++')) added++
      else if (line.startsWith('-') && !line.startsWith('---')) removed++
    }
  }
  return { added: added, removed: removed }
}

const RUN_KIND: Record<string, string> = {
  Read: 'read', read: 'read', Grep: 'search', Glob: 'search', WebSearch: 'search', webSearch: 'search', search: 'search',
  Bash: 'command', commandExecution: 'command', WebFetch: 'fetch', fetch: 'fetch'
}
function runWords(kind: string, count: number): string | null {
  if (kind === 'read') return say('run_read', count)
  if (kind === 'search') return say('run_search', count)
  if (kind === 'command') return say('run_command', count)
  if (kind === 'fetch') return say('run_fetch', count)
  if (kind === 'browser') return say('run_browser', count)
  return null
}

// What a run of calls did, counted by kind in the order each kind first came up.
export function runSummary(tools: ToolCall[]): string {
  const order: string[] = []
  const counts = new Map<string, number>()
  const labels = new Map<string, string>()
  for (const tool of tools) {
    const own = antumiToolName(tool.name)
    const known = RUN_KIND[tool.name] ?? (own !== null && own.startsWith('browser_') ? 'browser' : undefined)
    const kind = known ?? `tool:${tool.name}`
    if (!counts.has(kind)) {
      order.push(kind)
      labels.set(kind, known === undefined ? toolLabel(tool) : '')
    }
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  return order.map((kind: string) => {
    const count = counts.get(kind) ?? 0
    return runWords(kind, count) ?? say('run_times', labels.get(kind) ?? '', count)
  }).join(say('list_separator'))
}

export function formatTokens(count: number): string {
  if (count < 1000) return String(count)
  if (count < 10000) return `${(count / 1000).toFixed(1)}k`
  if (count < 1000000) return `${Math.round(count / 1000)}k`
  return `${(count / 1000000).toFixed(1)}M`
}

// How full the context is, as the chat's title says it: by share of the window, or only the tokens
// where the agent reports no window; tinted as it nears full, at the desktop's thresholds.
export interface ContextUse {
  text: string
  // quiet, warning or danger
  tone: string
}

export function contextUse(used: number | null, window: number | null): ContextUse | null {
  if (used === null) return null
  if (window === null || window <= 0) return { text: say('context_use_value', formatTokens(used)), tone: 'quiet' }
  const ratio = Math.min(1, used / window)
  return { text: say('context_use_value', `${Math.round(ratio * 100)}%`), tone: ratio < 0.6 ? 'quiet' : ratio < 0.85 ? 'warning' : 'danger' }
}

export function workedFor(durationMs: number): string {
  const seconds = Math.max(1, Math.round(durationMs / 1000))
  if (seconds < 60) return say('duration_seconds', seconds)
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return seconds % 60 !== 0 ? say('duration_minutes_seconds', minutes, seconds % 60) : say('duration_minutes', minutes)
  const hours = Math.floor(minutes / 60)
  return minutes % 60 !== 0 ? say('duration_hours_minutes', hours, minutes % 60) : say('duration_hours', hours)
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

// A moment as a clock reads it, with the date when it is not today.
export function clock(at: number, now: number): string {
  const date = new Date(at)
  const minutes = String(date.getMinutes())
  const time = `${date.getHours()}:${minutes.length < 2 ? '0' + minutes : minutes}`
  return sameDay(date, new Date(now)) ? time : `${say('month_day', date.getMonth() + 1, date.getDate())}${time}`
}

// Claude Code once said when a usage limit lifts only as epoch seconds after a bar.
export function readableNotice(text: string, now: number): string {
  return text.replace(/Claude AI usage limit reached\|(\d{10})/g, (_match: string, seconds: string) => {
    return say('claude_usage_limit', clock(Number(seconds) * 1000, now))
  })
}

// How a turn ended, how long it ran and what it took.
export function turnText(turn: TurnEnd, now: number): string {
  let tokens = ''
  if (turn.total !== null) tokens = say('total_tokens', formatTokens(turn.total))
  else if (turn.input !== null && turn.output !== null) tokens = ` · ↑ ${formatTokens(turn.input)} ↓ ${formatTokens(turn.output)}`
  const took = (turn.durationMs !== null ? ` · ${workedFor(turn.durationMs)}` : '') + tokens
  const why = !turn.resumed ? '' : turn.resumedBy === 'command' ? say('resumed_after_command') : turn.resumedBy === 'subagent' ? say('resumed_after_subagent') : say('auto_resumed')
  const error = turn.error !== null && turn.error.length > 0 ? `：${readableNotice(turn.error, now)}` : ''
  if (turn.state === 'completed') return say('turn_completed', why, took)
  return turn.state === 'interrupted' ? say('turn_interrupted', why, took, error) : say('turn_failed', why, took, error)
}

export function usageLimitText(limit: UsageLimit, now: number): string {
  if (limit.rateLimited) return limit.resetsAt === null ? say('workbuddy_rate_limited') : say('workbuddy_rate_limited_until', clock(limit.resetsAt, now))
  if (limit.status === 'retrying') return say('usage_limit_resuming')
  if (limit.status === 'continued') return limit.continuedAt === null ? say('usage_limit_resumed') : say('usage_limit_resumed_at', clock(limit.continuedAt, now))
  if (limit.status === 'waiting' && limit.autoContinue && limit.continueAt !== null) return say('usage_limit_auto_at', clock(limit.continueAt, now))
  if (limit.resetsAt !== null && limit.resetsAt <= now) return say('usage_limit_restored')
  return limit.resetsAt === null ? say('usage_limit_exhausted') : say('usage_limit_resets', clock(limit.resetsAt, now))
}

export function decisionText(decision: string): string {
  return decision === 'allow' ? say('allow') : decision === 'allowForSession' ? say('allow_for_session') : say('deny')
}

export function resolutionText(resolution: string | null): string {
  if (resolution === null) return say('waiting_short')
  if (resolution === 'allowed') return say('resolution_allowed')
  if (resolution === 'allowedForSession') return say('resolution_allowed_for_session')
  if (resolution === 'denied') return say('resolution_denied')
  return resolution === 'answered' ? say('resolution_answered') : say('resolution_cancelled')
}

const PLAN_TOOLS = ['ExitPlanMode', 'plan', 'cursor/create_plan']

export function isPlanApproval(item: ChatItem): boolean {
  return item.approval !== null && PLAN_TOOLS.indexOf(item.approval.tool) >= 0
}

// The notice either agent leaves where its context was compacted: core's own text, matched rather
// than shown, drawn as a divider.
export const CONTEXT_COMPACTED = '对话上下文已压缩'

// A mode the agent names that Antumi has no name for shows as the agent says it.
export function modeName(agent: string, mode: string): string {
  return sayIfKnown(`mode_${resourceKey(agent)}_${resourceKey(mode)}`) ?? mode
}

// What the mode lets the agent do, as its descriptor says; null for a mode without one.
export function modeDescription(agent: string, mode: string): string | null {
  return sayIfKnown(`mode_desc_${resourceKey(agent)}_${resourceKey(mode)}`)
}
