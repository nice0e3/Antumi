import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { resolveUiLocale, PLUGIN_VIEW_LIMITS, pluginViewProblem, MAX_PLUGIN_PAGE_BYTES, MAX_PLUGIN_PAGE_PARAMS, type PluginCallContext, type PluginCommandArgs, type PluginCommandResult, type PluginEvent, type PluginManifest, type PluginMentionAnswer, type PluginMentionRequest, type PluginPageFiles, type PluginPromptContextAnswer, type PluginPromptContextDeclaration, type PluginStyleFiles, type PluginView, type PluginViewTarget, type UiLocale } from '@antumi/protocol'
import type { BrowserService } from './browser-service'
import { pluginBrowserRequest } from './plugin-browser'
import { PluginCallSlots } from './plugin-call-slots'
import type { PluginData } from './plugin-data'
import type { PluginEventTarget } from './plugin-events'
import type { PluginHost } from './plugin-host'
import { packagePath } from './plugin-package'
import type { PluginHostCall, PluginProcess } from './plugin-process'
import type { PluginRegistry } from './plugin-registry'
import type { PluginSettingsStore } from './plugin-settings'
import { readStyleFiles } from './plugin-style-files'
import { sourceRejection } from './source-error'

const MAX_PLUGIN_COMMANDS = 2
const MAX_PLUGIN_VIEW_CALLS = 2
const VIEW_CALL_MS = 20_000
// An `@` search answers as the user types: a call, waiting included, ends within this.
const MENTION_CALL_MS = 5000
const MAX_PLUGIN_MENTION_CALLS = 2
// An enabled plugin that adds context to messages, as PluginPromptContext matches them.
export type PluginPromptContextTarget = { id: string; name: string; declaration: PluginPromptContextDeclaration }

export type CallRegistry = Pick<PluginRegistry, 'root' | 'plugins' | 'find' | 'record' | 'process' | 'problem' | 'directoryOf' | 'closing' | 'locale' | 'rememberLocale'>
// host, data and settings: the host channel, each plugin's data and its settings (features
// plugin-host and plugin-settings). Without them calls carry no context and offer no host.
// targets: why a plugin could not read a view's task or conversation (plugin-targets.ts), null
// when it could; without it no view call takes a target. browser: the sessions a page opens.
export type PluginCallsOptions = {
  host?: PluginHost
  data?: Pick<PluginData, 'refresh' | 'filesDirectory'>
  settings?: Pick<PluginSettingsStore, 'values' | 'secrets'>
  targets?: (manifest: PluginManifest, target: PluginViewTarget) => string | null
  browser?: Pick<BrowserService, 'pluginSession'>
}

// What runs in an enabled plugin's files once loaded: its pages and their calls, its style files,
// and its backend's views, commands, mentions, prompt context, events and schedules, each checked
// against its manifest and bounded per plugin. It only reads the registry, but for the last
// interface language a client used.
export class PluginCalls {
  private readonly pageCalls = new Map<string, number>()
  private readonly commandCalls = new Map<string, number>()
  // View calls in flight per plugin, by what they fetch: an identical request joins the one running.
  private readonly viewCalls = new Map<string, Map<string, Promise<{ view: PluginView }>>>()
  private readonly mentionCalls = new Map<string, PluginCallSlots>()
  private readonly host?: PluginHost
  private readonly data?: PluginCallsOptions['data']
  private readonly settings?: PluginCallsOptions['settings']
  private readonly targets?: PluginCallsOptions['targets']
  private readonly browser?: PluginCallsOptions['browser']

  constructor(private readonly registry: CallRegistry, options: PluginCallsOptions = {}) {
    this.host = options.host
    this.data = options.data
    this.settings = options.settings
    this.targets = options.targets
    this.browser = options.browser
  }

  private page(id: string, page: string) {
    if (this.registry.closing) throw new Error('插件服务正在关闭')
    const record = this.registry.record(id)
    if (!record.enabled) throw new Error('插件已停用')
    // A frame view is framed as a page is, by its id.
    const frame = record.manifest.contributes.views?.find((view) => view.id === page && view.render === 'frame')
    const declaration = record.manifest.contributes.pages.find((entry) => entry.id === page) ?? (frame?.entry ? { entry: frame.entry } : undefined)
    if (!declaration) throw new Error('插件未声明这个页面')
    const runtime = this.registry.process(id)
    if (!runtime) throw new Error(this.registry.problem(id) ?? '插件未加载')
    return { record, declaration, runtime }
  }

  // The themes and palettes the plugin declares, for a client to take in (feature plugin-styles).
  async styleFiles(id: string): Promise<PluginStyleFiles> {
    try {
      const record = this.registry.record(id)
      // Held off while it is off or refused, as its other contributions are.
      if (!record.enabled) throw new Error('插件已停用')
      const problem = this.registry.problem(id)
      if (problem) throw new Error(problem)
      return await readStyleFiles(this.registry.directoryOf(record), record.manifest.contributes)
    } catch (error) { throw sourceRejection(error) }
  }

  async pageFiles(id: string, page: string): Promise<PluginPageFiles> {
    try {
      const { record, declaration } = this.page(id, page)
      const root = record.dev ? await realpath(this.registry.directoryOf(record)) : path.join(await realpath(this.registry.root), id, record.manifest.version)
      if (await realpath(root) !== root) throw new Error('插件页面路径越界')
      const directory = path.dirname(packagePath(root, declaration.entry))
      const files: PluginPageFiles['files'] = []
      let bytes = 0
      const walk = async (folder: string, prefix: string): Promise<void> => {
        if (!(await realpath(folder)).startsWith(`${root}${path.sep}`)) throw new Error('插件页面路径越界')
        for (const entry of await readdir(folder, { withFileTypes: true })) {
          const name = `${prefix}${entry.name}`
          const file = packagePath(directory, name)
          const info = await lstat(file)
          if (info.isDirectory()) await walk(file, `${name}/`)
          else if (info.isFile()) {
            if (files.length >= 256) throw new Error('插件页面文件超过 256 个')
            bytes += info.size
            if (bytes > MAX_PLUGIN_PAGE_BYTES) throw new Error('插件页面文件超过 8 MiB')
            if (!(await realpath(file)).startsWith(`${root}${path.sep}`)) throw new Error('插件页面路径越界')
            const data = await readFile(file)
            if (data.length !== info.size) throw new Error('插件页面文件发生改变，请重试')
            files.push({ path: name, base64: data.toString('base64') })
          } else throw new Error('插件页面不允许符号链接或特殊文件')
        }
      }
      await walk(directory, '')
      return { version: record.manifest.version, entry: path.basename(declaration.entry), files }
    } catch (error) {
      // The plugin's folder went while it was read: removed or replaced mid-call.
      if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) throw sourceRejection(new Error('插件页面文件不可用，请重试'))
      throw sourceRejection(error)
    }
  }

  async pageCall(id: string, page: string, method: string, params: unknown, showTab?: (tabId: string) => void, locale?: UiLocale): Promise<{ result: unknown }> {
    let counted = false
    try {
      const { runtime, record } = this.page(id, page)
      const json = JSON.stringify(params)
      if (json === undefined || Buffer.byteLength(json) > MAX_PLUGIN_PAGE_PARAMS) throw new Error('插件页面参数必须是 JSON，且不超过 3 MiB')
      const calls = this.pageCalls.get(id) ?? 0
      if (calls >= 4) throw new Error('插件页面同时调用不能超过 4 个，请稍后重试')
      this.pageCalls.set(id, calls + 1)
      counted = true
      const browser = this.browser
      const context = await this.callContext(record.manifest, locale)
      return await runtime.call('page', { page, method, params, ...(context ? { context } : {}) }, undefined, undefined, browser ? async (request, signal) => {
        signal.throwIfAborted()
        const resolved = pluginBrowserRequest(record.manifest, request, this.registry.root)
        const result = await browser.pluginSession(resolved)
        if (!signal.aborted && result.tabId && request.action === 'open') showTab?.(result.tabId)
        return result
      } : undefined, this.hostFor(record.manifest))
    } catch (error) { throw sourceRejection(error) }
    finally {
      if (counted) {
        // The call may have written files of its own.
        void this.data?.refresh([id]).catch(() => {})
        const remaining = (this.pageCalls.get(id) ?? 1) - 1
        if (remaining) this.pageCalls.set(id, remaining)
        else this.pageCalls.delete(id)
      }
    }
  }

  // What every call of a plugin's backend carries (PluginCallContext); none without the stores.
  private async callContext(manifest: PluginManifest, locale?: UiLocale): Promise<PluginCallContext | undefined> {
    if (!this.data || !this.settings) return undefined
    this.registry.rememberLocale(locale)
    const fields = manifest.contributes.settings ?? []
    return {
      settings: this.settings.values(manifest.id, fields),
      secrets: fields.some((field) => field.type === 'secret') ? this.settings.secrets(manifest.id) : {},
      // A client's, else the last one seen, else the system's where core runs.
      locale: locale ?? this.registry.locale ?? resolveUiLocale('system', [Intl.DateTimeFormat().resolvedOptions().locale]),
      dataDir: await this.data.filesDirectory(manifest.id)
    }
  }

  // The host channel for one plugin's call, checked against its installed manifest.
  private hostFor(manifest: PluginManifest): PluginHostCall | undefined {
    const host = this.host
    return host ? (method, params, signal) => host.call({ manifest, signal }, method, params) : undefined
  }

  // The enabled plugins with a process to call, and what each SDK announced it answers: what
  // PluginEvents works out its subscriptions and schedules from.
  eventTargets(): PluginEventTarget[] {
    return this.registry.plugins.flatMap((record) => {
      const process = record.enabled ? this.registry.process(record.manifest.id) : undefined
      return process ? [{ id: record.manifest.id, manifest: record.manifest, features: process.announced, ...(process.handledEvents ? { events: process.handledEvents } : {}) }] : []
    })
  }

  // An enabled plugin's manifest, started or not.
  enabledManifest(id: string): PluginManifest | null {
    const record = this.registry.find(id)
    return record?.enabled ? record.manifest : null
  }

  // The enabled plugins declaring promptContext with a process to ask, less one whose SDK said it
  // does not answer context (unknown until its first start, which counts as might).
  promptContextTargets(): PluginPromptContextTarget[] {
    return this.registry.plugins.flatMap((record) => {
      const declaration = record.manifest.contributes.promptContext
      const process = record.enabled && declaration ? this.registry.process(record.manifest.id) : undefined
      if (!declaration || !process || (process.announced && !process.announced.includes('context'))) return []
      return [{ id: record.manifest.id, name: record.manifest.name ?? record.manifest.id, declaration }]
    })
  }

  // A matching message, for context to add to it; PluginPromptContext bounds it with signal.
  askPromptContext(id: string, conversationId: string, text: string, signal: AbortSignal): Promise<PluginPromptContextAnswer> {
    return this.backendCall(id, (runtime, context, host) => runtime.call('context', { conversationId, text, context }, signal, undefined, undefined, host))
  }

  // An `@` source searched, or the item picked from it: one the plugin declares, about a
  // conversation it can read when one is named. Two run per plugin; the rest wait, a newer search
  // of a source replacing one of it still waiting. Waiting included, it ends within MENTION_CALL_MS.
  async mention(id: string, request: PluginMentionRequest, locale?: UiLocale): Promise<PluginMentionAnswer> {
    let release: (() => void) | undefined
    try {
      const record = this.registry.record(id)
      if (!record.enabled) throw new Error('插件已停用')
      if (!record.manifest.contributes.mentions?.some((source) => source.id === request.source)) throw new Error('插件没有声明这个引用来源')
      // Unknown until core first starts it; its handshake then refuses what it does not answer.
      const announced = this.registry.process(id)?.announced
      if (announced && !announced.includes('mention')) throw new Error('这个插件的版本不提供引用来源，请更新插件')
      if (request.conversationId) {
        const refusal = this.targets ? this.targets(record.manifest, { kind: 'conversation', id: request.conversationId }) : 'not-found'
        if (refusal) throw new Error(refusal === 'access-denied' ? '插件没有在访问清单里声明读取会话' : '插件看不到这个会话')
      }
      const signal = AbortSignal.timeout(MENTION_CALL_MS)
      const slots = this.mentionCalls.get(id) ?? new PluginCallSlots(MAX_PLUGIN_MENTION_CALLS)
      this.mentionCalls.set(id, slots)
      try { release = await slots.acquire(request.action === 'search' ? request.source : null, signal) }
      finally { if (!release && slots.idle) this.mentionCalls.delete(id) }
      return await this.backendCall(id, async (runtime, context, host) => {
        const answer = await runtime.call('mention', { ...request, context }, signal, undefined, undefined, host)
        if (request.action === 'search' ? !('items' in answer) : !('text' in answer)) throw new Error('插件返回的引用内容与请求不符')
        return answer
      }, locale)
    } catch (error) { throw sourceRejection(error) }
    finally {
      if (release) {
        release()
        if (this.mentionCalls.get(id)?.idle) this.mentionCalls.delete(id)
      }
    }
  }

  deliverEvents(id: string, events: PluginEvent[], signal?: AbortSignal): Promise<void> {
    return this.backendCall(id, async (runtime, context, host) => { await runtime.call('event', { events, context }, signal, undefined, undefined, host) })
  }

  deliverSchedule(id: string, schedule: string): Promise<void> {
    return this.backendCall(id, async (runtime, context, host) => { await runtime.call('schedule', { id: schedule, context }, undefined, undefined, undefined, host) })
  }

  // A command the user ran: one of those the plugin declares, with what they acted on, at most
  // two at a time per plugin. Its refusals reach the user as its message.
  async command(id: string, command: string, args: PluginCommandArgs | undefined, locale?: UiLocale): Promise<PluginCommandResult> {
    let counted = false
    try {
      const record = this.registry.record(id)
      if (!record.enabled) throw new Error('插件已停用')
      if (!record.manifest.contributes.commands?.some((each) => each.id === command)) throw new Error('插件没有声明这个命令')
      if (args?.view && !record.manifest.contributes.views?.some((each) => each.id === args.view?.id)) throw new Error('插件没有声明这个视图')
      // Unknown until core first starts it (startup defers that): then try, and the handshake refuses what it does not answer.
      const refusal = () => new Error('这个插件的版本不处理命令，请更新插件')
      const announced = this.registry.process(id)?.announced
      if (announced && !announced.includes('command')) throw refusal()
      const running = this.commandCalls.get(id) ?? 0
      if (running >= MAX_PLUGIN_COMMANDS) throw new Error(`插件同时运行的命令不能超过 ${MAX_PLUGIN_COMMANDS} 个，请稍后重试`)
      this.commandCalls.set(id, running + 1)
      counted = true
      try {
        return await this.backendCall(id, (runtime, context, host) => runtime.call('command', { id: command, ...(args ? { args } : {}), context }, undefined, undefined, undefined, host), locale)
      } catch (error) {
        // The handshake just told what it answers: say it as a refusal up front would have.
        const learned = this.registry.process(id)?.announced
        throw !announced && learned && !learned.includes('command') ? refusal() : error
      }
    } catch (error) { throw sourceRejection(error) }
    finally {
      if (counted) {
        const remaining = (this.commandCalls.get(id) ?? 1) - 1
        if (remaining) this.commandCalls.set(id, remaining)
        else this.commandCalls.delete(id)
      }
    }
  }

  // A declarative view's content now: one the plugin declares, about a target it can read (a panel's
  // task or conversation; an overview card has none). At most two calls run per plugin; a request
  // the same as one running joins it.
  async view(id: string, viewId: string, target: PluginViewTarget | undefined, locale?: UiLocale): Promise<{ view: PluginView }> {
    try {
      const record = this.registry.record(id)
      if (!record.enabled) throw new Error('插件已停用')
      const declaration = record.manifest.contributes.views?.find((view) => view.id === viewId)
      if (!declaration) throw new Error('插件没有声明这个视图')
      if (declaration.render === 'frame') throw new Error('自绘视图的文件和调用请走插件页面的接口')
      if (declaration.slot === 'overview' && target) throw new Error('概览卡片不跟随任务或会话')
      if (declaration.slot === 'panel' && !target) throw new Error('面板需要它跟随的任务或会话')
      // Unknown until core first starts it; its handshake then refuses what it does not answer.
      const announced = this.registry.process(id)?.announced
      if (announced && !announced.includes('view')) throw new Error('这个插件的版本不提供视图，请更新插件')
      if (target) {
        const refusal = this.targets ? this.targets(record.manifest, target) : 'not-found'
        if (refusal) throw new Error(refusal === 'access-denied' ? `插件没有在访问清单里声明读取${target.kind === 'task' ? '任务' : '会话'}` : `插件看不到这个${target.kind === 'task' ? '任务' : '会话'}`)
      }
      const key = JSON.stringify([viewId, target?.kind ?? null, target?.id ?? null, locale ?? null])
      const running = this.viewCalls.get(id) ?? new Map<string, Promise<{ view: PluginView }>>()
      const joined = running.get(key)
      if (joined) return await joined
      if (running.size >= MAX_PLUGIN_VIEW_CALLS) throw new Error(`插件同时取的视图不能超过 ${MAX_PLUGIN_VIEW_CALLS} 个，请稍后重试`)
      const commands = new Set((record.manifest.contributes.commands ?? []).map((command) => command.id))
      const call = this.backendCall(id, async (runtime, context, host) => {
        const view = await runtime.call('view', { id: viewId, ...(target ? { target } : {}), context }, AbortSignal.timeout(VIEW_CALL_MS), undefined, undefined, host)
        // Its shape the process checked; what needs the manifest is checked here.
        const problem = pluginViewProblem(view, PLUGIN_VIEW_LIMITS, commands)
        if (problem) throw new Error(`插件返回的视图无效：${problem}`)
        return { view }
      }, locale).finally(() => {
        running.delete(key)
        if (running.size === 0) this.viewCalls.delete(id)
      })
      running.set(key, call)
      this.viewCalls.set(id, running)
      return await call
    } catch (error) { throw sourceRejection(error) }
  }

  // No client is involved, so the context's locale is the last one a client used (callContext). The call is
  // bounded by the process's own limit for backend calls.
  private async backendCall<T>(id: string, call: (runtime: PluginProcess, context: PluginCallContext, host: PluginHostCall | undefined) => Promise<T>, locale?: UiLocale): Promise<T> {
    if (this.registry.closing) throw new Error('插件服务正在关闭')
    const record = this.registry.record(id)
    if (!record.enabled) throw new Error('插件已停用')
    const runtime = this.registry.process(id)
    if (!runtime) throw new Error(this.registry.problem(id) ?? '插件未加载')
    const context = await this.callContext(record.manifest, locale)
    if (!context) throw new Error('插件设置不可用')
    try { return await call(runtime, context, this.hostFor(record.manifest)) }
    finally { void this.data?.refresh([id]).catch(() => {}) }
  }

  // Whether calls get a context, the host channel and settings (features plugin-host, plugin-settings).
  hostReady(): boolean {
    return Boolean(this.host && this.data && this.settings)
  }
}
