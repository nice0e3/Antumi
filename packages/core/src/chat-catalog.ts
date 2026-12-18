import { refreshActiveAgentProxy, buildActiveAgentChildEnv } from './agent-proxy'
import type { AgentKind } from '@antumi/protocol'
import { spawn } from 'node:child_process'
import { z } from 'zod'
import type { ChatCatalog, ChatCommand, ChatItem } from '@antumi/protocol'
import { createLineDecoder, planLaunch, withoutEnv } from '@antumi/protocol/node'
import type { AgentCommand } from './agent-command'
import type { ChatDriver } from './chat-driver'
import { Rejection } from './rejection'

const PROBE_TIMEOUT_MS = 20_000
// Enough of stderr for a stack trace, not a runaway log.
const STDERR_KEPT = 16 * 1024
const SUMMARY_LENGTH = 160
// Frames a probe has no use for: a thread, which Codex keeps in its history, and the skills a
// chat offers as commands.
const SKIPPED_METHODS: ReadonlySet<string> = new Set(['thread/start', 'thread/resume', 'skills/list'])

const Request = z.union([
  z.looseObject({ type: z.literal('control_request'), request_id: z.string() }).transform((frame) => frame.request_id),
  z.looseObject({ id: z.union([z.string(), z.number()]), method: z.string() }).transform((frame) => String(frame.id))
])
const Answer = z.union([
  z.looseObject({ type: z.literal('control_response'), response: z.looseObject({ request_id: z.string() }) }).transform((frame) => frame.response.request_id),
  // A Codex answer has no method; a request from it does.
  z.looseObject({ id: z.union([z.string(), z.number()]), method: z.undefined().optional() }).transform((frame) => String(frame.id))
])

export function catalogOf(items: readonly ChatItem[]): ChatCatalog | null {
  const state = items.findLast((item) => item.kind === 'state')
  const models = state?.kind === 'state' ? state.models.filter((model) => !model.unlisted) : []
  return models.length > 0 ? { models } : null
}

// Runs the agent's chat protocol only as far as it lists its models, then lets it go. A probe,
// not a session: nothing is sent to the model and nothing needs to outlive core, so it runs here
// rather than in the daemon, as `claude --version` does. When no list comes back it throws a
// Rejection saying why, its `detail` holding what the agent printed, so a picker can show it.
export async function probeChatCatalog(driver: ChatDriver, command: AgentCommand, cwd: string, timeoutMs = PROBE_TIMEOUT_MS, agent?: AgentKind): Promise<ChatCatalog | null> {
  const probe = await probeChat(driver, command, cwd, catalogOf, SKIPPED_METHODS, timeoutMs, agent)
  if (probe.value) {
    return {
      ...probe.value,
      source: 'probe',
      complete: Boolean(driver.catalogComplete?.()),
      observedAt: Date.now()
    }
  }
  throw probe.failure ?? new Rejection('chat-catalog-empty', '')
}

// Commands belong to this folder and account, so they are never reused from another chat's catalog.
export async function probeChatCommands(driver: ChatDriver, command: AgentCommand, cwd: string, timeoutMs = PROBE_TIMEOUT_MS, agent?: AgentKind): Promise<ChatCommand[] | null> {
  return (await probeChat(driver, command, cwd, (items) => {
    const state = items.findLast((item) => item.kind === 'state')
    return state?.kind === 'state' ? state.commands : null
  }, new Set(['thread/start', 'thread/resume']), timeoutMs, agent, 150)).value
}

// The line of stderr most likely to say what went wrong, short enough to sit beside a picker.
function summaryOf(stderr: string): string {
  const lines = stderr.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const line = lines.find((entry) => /error|错误|失败|failed/i.test(entry)) ?? lines.at(-1) ?? ''
  return line.length > SUMMARY_LENGTH ? `${line.slice(0, SUMMARY_LENGTH)}…` : line
}

function detailOf(lines: (string | null)[], stderr: string): string | undefined {
  const text = [...lines.filter((line) => line !== null), ...(stderr.trim() ? ['', 'stderr:', stderr.trimEnd()] : [])].join('\n')
  return text || undefined
}

type Probe<T> = { value: T | null; failure: Rejection | null }

async function probeChat<T>(driver: ChatDriver, command: AgentCommand, cwd: string, read: (items: readonly ChatItem[]) => T | null, skipped: ReadonlySet<string>, timeoutMs: number, agent?: AgentKind, quietMs = 0): Promise<Probe<T>> {
  if (agent) await refreshActiveAgentProxy()
  return new Promise((done) => {
    let failure: Rejection | null = null
    const resolve = (value: T | null) => done({ value, failure: value === null ? failure : null })
    let launch
    try {
      launch = planLaunch(command.command, command.args, cwd, agent ? buildActiveAgentChildEnv(agent, command.env, command.unsetEnv) : { ...withoutEnv(process.env, command.unsetEnv), ...command.env })
    } catch (error) {
      failure = new Rejection('chat-catalog-spawn-failed', error instanceof Error ? error.message : String(error))
      return resolve(null)
    }
    const child = spawn(launch.file, launch.args, { cwd, env: launch.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const commandLine = `${launch.file} ${launch.args.join(' ')}`.trim()
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-STDERR_KEPT) })
    const waiting = new Set<string>()
    let settled = false
    let closed = false
    let quiet: ReturnType<typeof setTimeout> | undefined
    const fail = (reason: string, message: string, lines: (string | null)[] = []) => {
      if (settled) return
      failure = new Rejection(reason, message, detailOf([commandLine, ...lines], stderr))
    }
    const finish = (catalog: T | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(quiet)
      if (closed || child.pid === undefined) { resolve(catalog); return }
      const kill = (hard: boolean) => {
        if (process.platform === 'win32') {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill())
        } else child.kill(hard ? 'SIGKILL' : 'SIGTERM')
      }
      const force = setTimeout(() => { kill(true); resolve(catalog) }, 2000)
      force.unref()
      child.once('close', () => { clearTimeout(force); resolve(catalog) })
      child.stdin.end()
      kill(false)
    }
    const timer = setTimeout(() => {
      const failed = driver.failure()
      if (failed !== null) fail('chat-catalog-failed', failed)
      else fail('chat-catalog-timeout', summaryOf(stderr), [`${Math.round(timeoutMs / 1000)}s`])
      finish(null)
    }, timeoutMs)
    const write = () => {
      for (const frame of driver.due()) {
        const method = z.looseObject({ method: z.string() }).safeParse(frame)
        if (method.success && skipped.has(method.data.method)) continue
        driver.apply({ dir: 'out', at: Date.now(), frame })
        const id = Request.safeParse(frame)
        if (id.success) waiting.add(id.data)
        child.stdin.write(`${JSON.stringify(frame)}\n`)
      }
    }
    child.on('error', (error) => { fail('chat-catalog-spawn-failed', error.message); finish(null) })
    child.on('close', (code, signal) => {
      closed = true
      const failed = driver.failure()
      const exit = signal ? `signal ${signal}` : `exit code ${code}`
      if (failed !== null && !failed.endsWith('进程已退出')) fail('chat-catalog-failed', failed, [exit])
      else fail('chat-catalog-exited', summaryOf(stderr) || exit, [exit])
      finish(null)
    })
    // A closed stdin means it is exiting: wait for close, which has its stderr.
    child.stdin.on('error', () => {})
    child.stdout.on('data', createLineDecoder((line) => {
      if (settled) return
      let frame: unknown
      try {
        frame = JSON.parse(line)
      } catch {
        return
      }
      clearTimeout(quiet)
      const answered = Answer.safeParse(frame)
      if (answered.success) waiting.delete(answered.data)
      driver.apply({ dir: 'in', at: Date.now(), frame })
      write()
      // Every question asked must have its answer, the default model and effort included.
      const catalog = read(driver.items.list())
      if (waiting.size === 0) {
        if (catalog !== null) {
          // ACP agents may announce commands just after acknowledging their session.
          if (quietMs) quiet = setTimeout(() => finish(read(driver.items.list())), quietMs)
          else finish(catalog)
        } else {
          // Nothing more is coming: it failed to start, or read its models and found none.
          const failed = driver.failure()
          if (failed !== null) { fail('chat-catalog-failed', failed); finish(null) }
          else if (!quietMs && driver.catalogComplete?.()) { fail('chat-catalog-empty', ''); finish(null) }
        }
      }
    }))
    write()
  })
}
