import { isPluginHostMethod, pluginAccessScopeText, pluginHostSchemas, type PluginHostErrorCode, type PluginHostMethod, type PluginManifest } from '@antumi/protocol'
import type { z } from 'zod'

// A refusal a handler means the plugin to read, by its code; any other error reads as failed.
export class PluginHostError extends Error {
  constructor(readonly code: PluginHostErrorCode, message: string) {
    super(message)
    this.name = 'PluginHostError'
  }
}

// Who is calling: the installed manifest (its access list is what is checked) and the plugin
// call the host call belongs to, which ends it.
export type PluginHostCaller = { manifest: PluginManifest; signal: AbortSignal }
type Schemas<M extends PluginHostMethod> = (typeof pluginHostSchemas)[M]
export type PluginHostHandler<M extends PluginHostMethod> = (params: z.output<Schemas<M>['params']>, caller: PluginHostCaller) => Promise<z.input<Schemas<M>['result']>>
export type PluginHostHandlers = { [M in PluginHostMethod]?: PluginHostHandler<M> }
export type PluginHostAnswer = { result: unknown } | { error: { code: PluginHostErrorCode; message: string } }
type Dispatch = (params: unknown, caller: PluginHostCaller) => Promise<unknown>

// Where a plugin's host calls land. The method table and its scopes are the protocol's
// (pluginHostMethods); each service registers handlers for its methods, and a method in the table
// that nothing registered reads as unknown, as one outside it does.
export class PluginHost {
  private readonly handlers = new Map<string, Dispatch>()

  register(handlers: PluginHostHandlers): void {
    for (const method of Object.keys(pluginHostSchemas)) if (isPluginHostMethod(method)) this.add(method, handlers)
  }

  private add<M extends PluginHostMethod>(method: M, handlers: PluginHostHandlers): void {
    const handler: PluginHostHandler<M> | undefined = handlers[method]
    if (!handler) return
    if (this.handlers.has(method)) throw new Error(`宿主方法 ${method} 已有处理者`)
    const schemas: Schemas<M> = pluginHostSchemas[method]
    this.handlers.set(method, async (params, caller) => {
      const parsed = schemas.params.safeParse(params)
      if (!parsed.success) throw new PluginHostError('invalid-params', parsed.error.issues.map((issue) => `${issue.path.join('.') || 'params'}: ${issue.message}`).join('; ').slice(0, 500))
      const result = schemas.result.safeParse(await handler(parsed.data, caller))
      if (!result.success) throw new Error(`宿主方法 ${method} 返回了无效的结果`)
      return result.data
    })
  }

  // Never throws: every outcome is an answer the plugin reads.
  async call(caller: PluginHostCaller, method: string, params: unknown): Promise<PluginHostAnswer> {
    const dispatch = this.handlers.get(method)
    if (!dispatch || !isPluginHostMethod(method)) return refusal('unknown-method', `Antumi 没有宿主方法 ${method}`)
    const scope = pluginHostSchemas[method].scope
    // A plugin that lists no access at all gets nothing (docs/PLUGIN-SYSTEM-PLAN.md, 和现有插件体系的关系).
    if (!caller.manifest.access) return refusal('access-denied', '插件没有声明访问清单')
    if (scope && !caller.manifest.access.antumi.some((grant) => grant.scope === scope)) return refusal('access-denied', `插件没有在访问清单里声明「${pluginAccessScopeText(scope, 'zh-CN')}」（${scope}）`)
    try {
      caller.signal.throwIfAborted()
      return { result: await dispatch(params, caller) }
    } catch (error) {
      if (error instanceof PluginHostError) return refusal(error.code, error.message)
      return refusal('failed', error instanceof Error ? error.message.slice(0, 500) : '宿主调用失败')
    }
  }
}

function refusal(code: PluginHostErrorCode, message: string): PluginHostAnswer {
  return { error: { code, message } }
}
