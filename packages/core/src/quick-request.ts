import { refreshActiveAgentProxy, buildActiveAgentChildEnv } from './agent-proxy'
import { agentCliAccess } from './agent-cli-access'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { agentDescriptor, quickModel, type AgentKind, type CostBaseline, type ChatCatalog, type ModelMetering, type ProviderEndpoint, type SmallModelKind } from '@antumi/protocol'
import { planLaunch } from '@antumi/protocol/node'
import type { QuickCommand } from './agents/agent-adapter'
import { adapterOf } from './agents'
import { Rejection } from './rejection'
import type { SmallModelStore } from './small-model-store'
import type { AgentAccountStore } from './agent-accounts'
import { askProvider } from './provider-request'
import { runDriverQuick } from './driver-quick'
import { removeScratchDir } from './scratch-dir'

const TIMEOUT_MS = 120_000
// Opening an old conversation with translation on asks for many at once; a few run, the rest wait.
const AT_ONCE = 2

// plugin: the plugin asking (model.ask), kept on its job.
export type QuickTracking = { kind: Exclude<SmallModelKind, 'helper'>; conversationId: string | null; baseline(): CostBaseline; plugin?: string }
export type QuickAskOptions = {
  // Caps the answer on a model provider; an agent's command answers at its own length.
  maxTokens?: number
  timeoutMs?: number
  // Runs at once rather than in a shared slot, for a caller that never has two requests out and
  // must not hold up translations, titles and commit messages.
  ownLane?: boolean
  // An agent with no quick command may answer over its chat driver, where its adapter declares driverQuick.
  allowDriver?: boolean
  // Ends the request early: one still waiting for a slot never starts, an agent's command is
  // stopped and a provider request dropped. A turn over a chat driver runs to its timeout.
  signal?: AbortSignal
}
type QuickOutput = { stdout: string; error: Rejection | null }

// Where a small job for a conversation on a model provider goes: the provider, on its small model,
// whatever model the user picked for the agent's own small jobs. routeKey: ProviderRoute.key.
export type QuickProvider = { endpoint: ProviderEndpoint; apiKey: string; model: string; routeKey: string; headers?: Readonly<Record<string, string>> }

// A translation's answer is as long as the reply; a provider caps what it takes below this anyway.
const PROVIDER_MAX_TOKENS = 8192

export type QuickDeps = {
  catalog(agent: AgentKind): Promise<ChatCatalog | null>
  // Runs a one-off command to its end: what it printed, or why it failed.
  run?(command: QuickCommand, cwd: string, signal?: AbortSignal): Promise<string | QuickOutput>
  // How a request reaches a model provider.
  fetch?: typeof fetch
  accounting?: SmallModelStore
  // The variables pointing the agent at its active account, where that is not the user's own.
  accountEnv?(agent: AgentKind): Promise<Record<string, string> | null>
  account?(agent: AgentKind): Promise<{ id: string; home?: string; env: Record<string, string> | null; identity: string | null } | null>
  observe?(facts: { id?: string; endedAt?: number; agent: AgentKind; account: string | null; identity: string | null; startedAt: number; metering: ModelMetering; unpriced: boolean }): void
}

// A small job's catalog, accounting and account as Antumi runs one: on the agent's active account.
export function accountQuickDeps(catalog: QuickDeps['catalog'], accounting: SmallModelStore | undefined,
  accounts: Pick<AgentAccountStore, 'launch' | 'home' | 'list'> | undefined, observe: QuickDeps['observe']): QuickDeps {
  return {
    catalog,
    accounting,
    account: async (agent) => {
      const launch = await accounts?.launch(agent)
      return launch ? {
        ...launch,
        home: accounts?.home(agent, launch.id),
        identity: accounts?.list().accounts.find((entry) => entry.agent === agent && entry.id === launch.id)?.email ?? null
      } : null
    },
    observe
  }
}

// Small jobs for an agent, such as translating a reply or writing a commit message: one request with
// no tools and nothing kept, on the model the user picked for it or else its cheapest. It runs here
// rather than in the daemon: like the catalog probe, nothing of it outlives core, and there is no
// session to keep. A few run at once.
export class QuickRequests {
  private running = 0
  private readonly waiting: Array<() => void> = []

  constructor(private readonly deps: QuickDeps) {}

  ask(agent: AgentKind, prompt: string, picked?: string, tracking?: QuickTracking, provider?: QuickProvider, options: QuickAskOptions = {}): Promise<{ text: string; model: string | null }> {
    const work = () => {
      if (options.signal?.aborted) throw cancelled()
      return provider ? this.requestProvider(agent, prompt, provider, tracking, options) : this.request(agent, prompt, picked, tracking, options)
    }
    return options.ownLane ? Promise.resolve().then(work) : this.queued(work)
  }

  // The model a request to the agent runs on, and its label in the agent's catalog. A pick the
  // agent no longer lists has gone: its cheapest stands in. Without a catalog to tell, the pick is
  // tried as it is. null: the agent's default for a quick command; for one over the chat driver,
  // nothing it may run on.
  async modelFor(agent: AgentKind, picked?: string): Promise<{ model: string | null; label: string | null }> {
    const adapter = adapterOf(agent)
    const catalog = await this.deps.catalog(agent).catch(() => null)
    const gone = picked !== undefined && catalog !== null && !catalog.models.some((each) => each.id === picked)
    const cheapest = adapter.quick ? agentDescriptor(agent).quickModels : adapter.driverQuick?.models
    const model = picked !== undefined && !gone ? picked : quickModel(cheapest, catalog)
    return { model, label: (model && catalog?.models.find((each) => each.id === model)?.label) || null }
  }

  // One request straight to the provider, as testing it does: no agent CLI, which would need the
  // provider set up for it all over again.
  private async requestProvider(agent: AgentKind, prompt: string, provider: QuickProvider, tracking: QuickTracking | undefined, options: QuickAskOptions): Promise<{ text: string; model: string | null }> {
    const startedAt = Date.now()
    const accounting = this.deps.accounting
    const job = tracking && accounting ? accounting.begin({ kind: tracking.kind, agent, model: provider.model, conversationId: tracking.conversationId, baseline: tracking.baseline(), unpriced: true, ...(tracking.plugin ? { plugin: tracking.plugin } : {}) }) : undefined
    const maxTokens = options.maxTokens ? Math.min(options.maxTokens, PROVIDER_MAX_TOKENS) : PROVIDER_MAX_TOKENS
    const reply = await askProvider(provider, prompt, { maxTokens, timeoutMs: options.timeoutMs ?? TIMEOUT_MS, ...(options.signal ? { signal: options.signal } : {}), ...(this.deps.fetch ? { fetchImpl: this.deps.fetch } : {}) })
    const text = reply.ok ? reply.text.trim() : ''
    const metering: ModelMetering | undefined = reply.ok && reply.usage ? {
      models: [{ model: provider.model, input: reply.usage.input, output: reply.usage.output, cacheRead: null, cacheWrite: null, cacheWrite1h: null, costUsd: null }],
      calls: 1, callsEstimated: false, reportedCostUsd: null
    } : undefined
    if (metering) this.deps.observe?.({ id: job, agent, account: null, identity: null, startedAt, metering, unpriced: true })
    if (job) accounting?.finish(job, text ? 'completed' : 'failed', metering)
    if (!reply.ok) throw new Rejection('quick-failed', reply.message)
    if (!text) throw new Rejection('quick-failed', 'the provider gave no answer')
    return { text, model: provider.model }
  }

  private async request(agent: AgentKind, prompt: string, picked: string | undefined, tracking: QuickTracking | undefined, options: QuickAskOptions): Promise<{ text: string; model: string | null }> {
    const adapter = adapterOf(agent)
    const quick = adapter.quick
    if (!quick) {
      if (options.allowDriver && adapter.driverQuick) return this.requestDriver(agent, prompt, picked, tracking, options)
      throw new Rejection('quick-unsupported', `${agent} takes no one-off requests`)
    }
    const { model } = await this.modelFor(agent, picked)
    const dir = await mkdtemp(path.join(os.tmpdir(), 'antumi-quick-'))
    const accounting = this.deps.accounting
    let job: string | undefined
    try {
      const outputFile = path.join(dir, 'answer.md')
      const account = await this.deps.account?.(agent)
      const startedAt = Date.now()
      const env = account?.env ?? await this.deps.accountEnv?.(agent)
      const base = await quick.command(prompt, model, outputFile, env)
      const command = { ...base, env: { ...base.env, ...env } }
      if (tracking && accounting) job = accounting.begin({ kind: tracking.kind, agent, model, conversationId: tracking.conversationId, baseline: tracking.baseline(), ...(tracking.plugin ? { plugin: tracking.plugin } : {}) })
      const timeoutMs = options.timeoutMs ?? TIMEOUT_MS
      const output = await agentCliAccess.use(agent, () => this.deps.run ? this.deps.run(command, dir, options.signal) : runQuick(agent, command, dir, timeoutMs, options.signal))
      const printed = typeof output === 'string' ? output : output.stdout
      const answer = quick.parse(printed, model)
      if (answer.metering) this.deps.observe?.({ id: job, agent, account: account?.id ?? null, identity: account?.identity ?? null, startedAt, metering: answer.metering, unpriced: false })
      const text = (command.output === 'file' ? await readFile(outputFile, 'utf8').catch(() => '') : answer.text).trim()
      const error = typeof output === 'string' ? null : output.error
      const failed = error || answer.failed || !text
      if (job) accounting?.finish(job, failed ? 'failed' : 'completed', answer.metering)
      if (error) throw error
      if (failed) throw new Rejection('quick-failed', answer.failed ? text || 'the agent failed' : 'the agent gave no answer')
      return { text, model }
    } catch (error) {
      if (job) accounting?.finish(job, 'failed')
      throw error
    } finally {
      await removeScratchDir(dir)
    }
  }

  // One turn over the agent's chat driver, for an agent with no quick command. Never on its default
  // model, which may be its dearest: the pick, else one of driverQuick's.
  private async requestDriver(agent: AgentKind, prompt: string, picked: string | undefined, tracking: QuickTracking | undefined, options: QuickAskOptions): Promise<{ text: string; model: string | null }> {
    const { model } = await this.modelFor(agent, picked)
    if (!model) throw new Rejection('quick-unsupported', `pick a model for ${agentDescriptor(agent).label} to answer with`)
    const dir = await mkdtemp(path.join(os.tmpdir(), 'antumi-quick-'))
    const accounting = this.deps.accounting
    let job: string | undefined
    try {
      const account = await this.deps.account?.(agent)
      const startedAt = Date.now()
      if (tracking && accounting) job = accounting.begin({ kind: tracking.kind, agent, model, conversationId: tracking.conversationId, baseline: tracking.baseline(), ...(tracking.plugin ? { plugin: tracking.plugin } : {}) })
      const outcome = await agentCliAccess.use(agent, () => runDriverQuick({
        agent, prompt, model, cwd: dir, timeoutMs: options.timeoutMs ?? TIMEOUT_MS,
        ...(account ? { account: { id: account.id, home: account.home, env: account.env ?? {} } } : {})
      }))
      if (outcome.metering) this.deps.observe?.({ id: job, agent, account: account?.id ?? null, identity: account?.identity ?? null, startedAt, metering: outcome.metering, unpriced: false })
      const failed = outcome.failed || !outcome.text
      if (job) accounting?.finish(job, failed ? 'failed' : 'completed', outcome.metering)
      if (failed) throw new Rejection('quick-failed', outcome.error || 'the agent failed')
      return { text: outcome.text, model: outcome.model ?? model }
    } catch (error) {
      if (job) accounting?.finish(job, 'failed')
      throw error
    } finally {
      await removeScratchDir(dir)
    }
  }

  private async queued<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= AT_ONCE) await new Promise<void>((resolve) => this.waiting.push(resolve))
    this.running++
    try {
      return await work()
    } finally {
      this.running--
      this.waiting.shift()?.()
    }
  }
}

const cancelled = () => new Rejection('quick-cancelled', 'the request was cancelled')

async function runQuick(agent: AgentKind, command: QuickCommand, cwd: string, timeoutMs: number, signal?: AbortSignal): Promise<QuickOutput> {
  await refreshActiveAgentProxy()
  if (signal?.aborted) return { stdout: '', error: cancelled() }
  return new Promise((resolve, reject) => {
    let launch
    try {
      launch = planLaunch(command.command, command.args, cwd, buildActiveAgentChildEnv(agent, command.env, command.unsetEnv))
    } catch (error) {
      return reject(new Rejection('quick-failed', error instanceof Error ? error.message : String(error)))
    }
    const child = spawn(launch.file, launch.args, { cwd, env: launch.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let out = ''
    let err = ''
    let timedOut = false
    let stopped = false
    let force: ReturnType<typeof setTimeout> | undefined
    const stop = () => {
      child.kill()
      force = setTimeout(() => child.kill('SIGKILL'), 2000)
    }
    const timer = setTimeout(() => { timedOut = true; stop() }, timeoutMs)
    const abort = () => { stopped = true; stop() }
    signal?.addEventListener('abort', abort, { once: true })
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { out += chunk })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { err = (err + chunk).slice(-2000) })
    child.on('error', (error) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      reject(new Rejection('quick-failed', error.message))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (force) clearTimeout(force)
      if (stopped) { resolve({ stdout: out, error: cancelled() }); return }
      if (timedOut) { resolve({ stdout: out, error: new Rejection('quick-timeout', 'the agent took too long') }); return }
      resolve({ stdout: out, error: code === 0 ? null : new Rejection('quick-failed', err.trim().split('\n').at(-1) || `exited with ${code}`) })
    })
    child.stdin.on('error', () => {})
    child.stdin.end(command.stdin ?? '')
  })
}
