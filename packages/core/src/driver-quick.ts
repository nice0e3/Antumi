import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { AgentKind, ModelMetering } from '@antumi/protocol'
import { agentDescriptor } from '@antumi/protocol'
import { createLineDecoder, planLaunch } from '@antumi/protocol/node'
import { adapterOf } from './agents'
import type { AgentLaunch } from './agents/agent-adapter'
import { buildActiveAgentChildEnv, refreshActiveAgentProxy } from './agent-proxy'
import type { AgentCommand } from './agent-command'
import type { ChatDriver } from './chat-driver'
import { removeLaunch } from './stage-launch'

export type DriverQuickOutput = {
  text: string
  model: string | null
  metering?: ModelMetering
  failed: boolean
  error?: string | null
}

const DEFAULT_TIMEOUT_MS = 90_000
const DENY_TOOLS_MESSAGE = 'Do not invoke tools; reply directly with the requested text.'

function extractMetering(
  turn: Extract<ReturnType<ChatDriver['items']['list']>[number], { kind: 'turn' }>,
  model: string | null
): ModelMetering | undefined {
  if (turn.metering) return turn.metering
  if (!turn.usage) return undefined
  const input = 'input' in turn.usage ? turn.usage.input : turn.usage.total
  const output = 'output' in turn.usage ? turn.usage.output : 0
  return {
    models: [{
      model,
      input,
      output,
      cacheRead: null,
      cacheWrite: null,
      cacheWrite1h: null,
      costUsd: null
    }],
    calls: 1,
    callsEstimated: true,
    reportedCostUsd: null
  }
}

// A one-off request as one turn over the chat driver, for an agent whose adapter declares
// driverQuick: it has no quick command, and the session the turn leaves can be removed after. The
// prompt carries text the user did not write, so the turn may use no tool: it runs read-only, any
// approval or question is denied, and the first tool call ends it as failed.
export async function runDriverQuick(params: {
  agent: AgentKind
  prompt: string
  model: string | null
  cwd: string
  account?: { id: string; home?: string; env: Record<string, string> }
  timeoutMs?: number
}): Promise<DriverQuickOutput> {
  const adapter = adapterOf(params.agent)
  const declared = adapter.driverQuick
  if (!declared) return { text: '', model: params.model, failed: true, error: `${params.agent} takes no one-off requests` }
  const backend = await adapter.resolveBackend?.()
  const preferred = {
    permissionMode: agentDescriptor(params.agent).readOnlyMode,
    ...(params.model ? { model: params.model } : {})
  }
  const launch: AgentLaunch = {
    providerSessionId: null,
    resume: false,
    handoffPath: null,
    cwd: params.cwd,
    extraProjects: [],
    preferred,
    planOnly: { dirs: [params.cwd] },
    readOnly: { dirs: [params.cwd] },
    ...(backend ? { backend } : {}),
    ...(params.account ? { account: { id: params.account.id, env: params.account.env } } : {})
  }
  const stage = {
    sessionsRoot: params.cwd,
    conversationId: 'quick-driver',
    stageId: randomUUID(),
    planOnly: true
  }

  let driver: ChatDriver | null = null
  try {
    const command: AgentCommand = adapter.command(launch)
    const prepared = await adapter.launch?.prepare(stage, undefined, launch)
    if (prepared?.command) command.command = prepared.command
    command.args = [...prepared?.leadingArgs ?? [], ...command.args, ...prepared?.args ?? []]
    command.env = { ...command.env, ...prepared?.env }
    command.unsetEnv = [...new Set([...(command.unsetEnv ?? []), ...(prepared?.unsetEnv ?? [])])]

    driver = adapter.createDriver(stage.stageId, {
      cwd: params.cwd,
      extraDirs: [],
      resume: null,
      planOnly: true,
      readOnly: true,
      preferred,
      ...(backend ? { backend } : {})
    })
    return await executeDriverTurn({
      agent: params.agent,
      driver,
      command,
      cwd: params.cwd,
      prompt: params.prompt,
      model: params.model,
      timeoutMs: params.timeoutMs ?? DEFAULT_TIMEOUT_MS
    })
  } finally {
    const sessionId = driver?.providerSessionId()
    if (sessionId) await declared.cleanup(sessionId, { backend, home: params.account?.home }).catch(() => {})
    await removeLaunch(stage).catch(() => {})
  }
}

// The first tool the agent called or asked to, by name.
function toolCall(items: ReturnType<ChatDriver['items']['list']>): string | null {
  for (const item of items) {
    if (item.kind === 'tool') return item.name
    if (item.kind === 'approval') return item.tool
  }
  return null
}

export async function executeDriverTurn(params: {
  agent: AgentKind
  driver: ChatDriver
  command: AgentCommand
  cwd: string
  prompt: string
  model: string | null
  timeoutMs: number
}): Promise<DriverQuickOutput> {
  const { agent, driver, command, cwd, prompt, model, timeoutMs } = params
  await refreshActiveAgentProxy()

  return new Promise<DriverQuickOutput>((resolve) => {
    let launch
    try {
      launch = planLaunch(
        command.command,
        command.args,
        cwd,
        buildActiveAgentChildEnv(agent, command.env, command.unsetEnv)
      )
    } catch (error) {
      resolve({
        text: '',
        model,
        failed: true,
        error: error instanceof Error ? error.message : String(error)
      })
      return
    }

    const child = spawn(launch.file, launch.args, {
      cwd,
      env: launch.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })

    let settled = false
    let closed = false
    let sent = false
    let triedModelSwitch = false
    let waitingOptionAck = false
    let stderr = ''
    const handledRequests = new Set<string>()

    const killChild = (hard: boolean) => {
      if (closed || child.pid === undefined) return
      if (process.platform === 'win32') {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
          .on('error', () => child.kill())
      } else {
        child.kill(hard ? 'SIGKILL' : 'SIGTERM')
      }
    }

    const finish = (outcome: DriverQuickOutput) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (closed || child.pid === undefined) {
        resolve(outcome)
        return
      }
      const force = setTimeout(() => {
        killChild(true)
        resolve(outcome)
      }, 2_000)
      force.unref()
      child.once('close', () => {
        clearTimeout(force)
        resolve(outcome)
      })
      child.stdin.end()
      killChild(false)
    }

    const writeFrame = (frame: unknown) => {
      if (settled || closed || !child.stdin.writable) return
      try {
        child.stdin.write(`${JSON.stringify(frame)}\n`)
      } catch {
        // Process exited before stdin drained; close handler settles the turn.
      }
    }

    const flushDue = () => {
      for (const frame of driver.due()) {
        driver.apply({ dir: 'out', at: Date.now(), frame })
        writeFrame(frame)
      }
    }

    const inspectProgress = () => {
      if (settled) return
      const failure = driver.failure()
      if (failure) {
        finish({ text: '', model, failed: true, error: failure })
        return
      }

      const items = driver.items.list()

      // Denied first, so the agent is not left to go ahead while its process is stopped.
      for (const item of items) {
        if ((item.kind === 'approval' || item.kind === 'question') && item.resolution === null && !handledRequests.has(item.requestId)) {
          handledRequests.add(item.requestId)
          try {
            const replyFrames = driver.respond(item.requestId, { decision: 'deny', message: DENY_TOOLS_MESSAGE })
            for (const frame of replyFrames) {
              driver.apply({ dir: 'out', at: Date.now(), frame })
              writeFrame(frame)
            }
          } catch {
            // Ignore if request already resolved.
          }
        }
      }
      // A tool a read-only mode lets through unasked runs all the same.
      const call = toolCall(items)
      if (call) {
        finish({ text: '', model, failed: true, error: `the agent called a tool: ${call}` })
        return
      }

      if (sent) {
        const turn = items.findLast((item) => item.kind === 'turn')
        if (turn && turn.kind === 'turn') {
          const state = items.findLast((item) => item.kind === 'state')
          const resolvedModel = turn.metering?.models[0]?.model
            ?? (state && state.kind === 'state' ? state.model : null)
            ?? model
          const text = items
            .filter((item) => item.kind === 'assistant')
            .map((item) => item.text)
            .join('\n')
            .trim()
          const metering = extractMetering(turn, resolvedModel)
          finish({
            text,
            model: resolvedModel,
            ...(metering ? { metering } : {}),
            failed: turn.state !== 'completed' || !text,
            error: turn.error ?? (!text ? 'the agent gave no answer' : null)
          })
          return
        }
      }

      if (!sent && driver.ready()) {
        if (model && !triedModelSwitch) {
          triedModelSwitch = true
          const state = items.findLast((item) => item.kind === 'state')
          const listed = state && state.kind === 'state' && state.models.some((entry) => entry.id === model)
          if (state && state.kind === 'state' && state.model !== model && listed) {
            try {
              const frames = driver.setOption('model', model)
              if (frames.length > 0) {
                for (const frame of frames) {
                  driver.apply({ dir: 'out', at: Date.now(), frame })
                  writeFrame(frame)
                }
                if (driver.optionResult) {
                  waitingOptionAck = true
                  return
                }
              }
            } catch {
              // Fall through and send with the stage's current model.
            }
          }
        }

        if (!waitingOptionAck) {
          sent = true
          try {
            const out = driver.send(prompt)
            driver.apply({ dir: 'out', at: Date.now(), frame: out.logged })
            writeFrame(out.wire)
          } catch (error) {
            finish({
              text: '',
              model,
              failed: true,
              error: error instanceof Error ? error.message : String(error)
            })
          }
        }
      }
    }

    const timer = setTimeout(() => {
      finish({ text: '', model, failed: true, error: 'the agent took too long' })
    }, timeoutMs)

    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-2_000)
    })
    child.stdin.on('error', () => {})
    child.on('error', (error) => {
      finish({ text: '', model, failed: true, error: error.message })
    })
    child.on('close', (code) => {
      closed = true
      if (settled) return
      const items = driver.items.list()
      const call = toolCall(items)
      if (call) {
        finish({ text: '', model, failed: true, error: `the agent called a tool: ${call}` })
        return
      }
      const text = items
        .filter((item) => item.kind === 'assistant')
        .map((item) => item.text)
        .join('\n')
        .trim()
      if (text) {
        finish({ text, model, failed: false })
        return
      }
      const tail = stderr.trim().split('\n').at(-1)
      finish({
        text: '',
        model,
        failed: true,
        error: tail || driver.failure() || `exited with ${code ?? -1}`
      })
    })
    child.stdout.on('data', createLineDecoder((line) => {
      if (settled) return
      let frame: unknown
      try {
        frame = JSON.parse(line)
      } catch {
        return
      }
      driver.apply({ dir: 'in', at: Date.now(), frame })
      if (waitingOptionAck && driver.optionResult) {
        const res = driver.optionResult(frame)
        if (!res.pending) waitingOptionAck = false
      }
      flushDue()
      inspectProgress()
    }))

    flushDue()
    inspectProgress()
  })
}
