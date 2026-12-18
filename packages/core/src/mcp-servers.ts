import { isDeepStrictEqual } from 'node:util'
import path from 'node:path'
import { z } from 'zod'
import { AGENT_KINDS, agentDescriptor, McpServer, type AgentKind, type McpImportCandidate, type McpImportItem, type McpProbe, type McpSecretInput, type McpServerInput, type McpTransport } from '@antumi/protocol'
import { readJsonIfExists, writePrivateJson } from '@antumi/protocol/node'
import type { CredentialStore } from './credential-store'
import { findAgentMcpServers, importCandidate, importInput, type FoundMcpServer } from './mcp-import'
import { probeMcpServer } from './mcp-probe'
import { Rejection } from './rejection'

const PLUGIN_OWNED = '这个服务器来自插件，只能开关或选择共享给哪些智能体；停用或卸载插件时它会一起移除'
// A plugin's script runs on the Node that runs plugin backends. Its path is not saved, so an app
// update that moves the binary leaves the record valid; `command` only names it for display.
export const PLUGIN_MCP_COMMAND = 'node'

// What a server the user adds is handed to until they pick otherwise (the settings form's default).
const TAKERS = AGENT_KINDS.filter((kind) => agentDescriptor(kind).capabilities.userMcp)

// held: a disabled plugin's servers, out of sight and reach but with what the user chose on them.
const Saved = z.object({ version: z.literal(1), servers: z.array(McpServer), held: z.array(McpServer).optional() })

// The secrets of one server, under the credential store's `mcp` provider: env and header values
// side by side, told apart by prefix.
const PROVIDER = 'mcp'
const envKey = (key: string) => `env:${key}`
const headerKey = (name: string) => `header:${name}`

// A server with its secrets, for whatever starts or reaches it; never sent to a client.
export type ResolvedMcpServer = {
  name: string
  transport:
    | { type: 'stdio'; command: string; args: string[]; cwd: string | null; env: Record<string, string> }
    | { type: 'http'; url: string; headers: Record<string, string> }
}

// The user's MCP servers. Settings sit in one file, the values of their env and headers in the
// credential store, so the file holds nothing secret. Changes run one at a time: a rename moves
// secrets from one name to another, which another change must not interleave with.
export class McpServerStore {
  private servers: McpServer[] = []
  private held: McpServer[] = []
  private chain: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly file: string,
    private readonly credentials: CredentialStore,
    private readonly changed: (servers: readonly McpServer[]) => void = () => {},
    // Where the agents' own servers are read from; tests give their own.
    private readonly find: () => Promise<FoundMcpServer[]> = () => findAgentMcpServers()
  ) {}

  async load(): Promise<void> {
    try {
      const raw = await readJsonIfExists(this.file)
      const parsed = raw === undefined ? null : Saved.safeParse(raw)
      if (parsed && !parsed.success) console.error(`[antumi-core] ${this.file} is not a list of MCP servers; ignoring it until one is saved`)
      this.servers = parsed?.success ? parsed.data.servers : []
      this.held = parsed?.success ? parsed.data.held ?? [] : []
    } catch (error) {
      console.error(`[antumi-core] cannot read ${this.file}:`, error instanceof Error ? error.message : error)
      this.servers = []
      this.held = []
    }
  }

  list(): readonly McpServer[] { return this.servers }

  // What an agent of this kind is handed at its start.
  forAgent(agent: AgentKind): McpServer[] {
    return this.servers.filter((server) => server.enabled && server.agents.includes(agent))
  }

  resolve(name: string): ResolvedMcpServer | null {
    const server = this.servers.find((each) => each.name === name)
    return server ? this.resolved(server) : null
  }

  private resolved(server: McpServer): ResolvedMcpServer {
    const secrets = this.credentials.get(PROVIDER, server.name)?.payload ?? {}
    const pick = (keys: readonly string[], key: (name: string) => string) =>
      Object.fromEntries(keys.flatMap((name) => { const value = secrets[key(name)]; return value === undefined ? [] : [[name, value]] }))
    const transport = server.transport
    return {
      name: server.name,
      transport: transport.type === 'stdio'
        ? server.pluginId
          ? { type: 'stdio', command: process.execPath, args: transport.args, cwd: transport.cwd, env: { ELECTRON_RUN_AS_NODE: '1' } }
          : { type: 'stdio', command: transport.command, args: transport.args, cwd: transport.cwd, env: pick(transport.envKeys, envKey) }
        : { type: 'http', url: transport.url, headers: pick(transport.headerKeys, headerKey) }
    }
  }

  async importable(): Promise<McpImportCandidate[]> {
    return (await this.find()).map((found) => importCandidate(found, this.servers))
  }

  // Each one read again from its agent's configuration, values and all, and saved in turn: the
  // ones before a refusal stay.
  async import(items: readonly McpImportItem[], agents: readonly AgentKind[]): Promise<McpServer[]> {
    const found = await this.find()
    const saved: McpServer[] = []
    for (const item of items) {
      const server = found.find((each) => each.source === item.source && each.name === item.name)
      if (!server) throw new Rejection('mcp-import-gone', `${item.name} 已经不在 ${item.source} 的配置里了`)
      saved.push(await this.save(importInput(server, item, agents)))
    }
    return saved
  }

  // Reached as an agent would reach it, with its secrets.
  probe(name: string): Promise<McpProbe> {
    this.require(name)
    const server = this.resolve(name)
    if (!server) throw new Rejection('mcp-unknown', '没有这个 MCP 服务器')
    return probeMcpServer(server)
  }

  private serially<T>(action: () => Promise<T>): Promise<T> {
    const result = this.chain.catch(() => {}).then(action)
    this.chain = result
    return result
  }

  private require(name: string): McpServer {
    const server = this.servers.find((each) => each.name === name)
    if (!server) throw new Rejection('mcp-unknown', '没有这个 MCP 服务器')
    return server
  }

  private async write(servers: McpServer[], held: McpServer[] = this.held): Promise<void> {
    await writePrivateJson(this.file, { version: 1, servers, ...(held.length > 0 ? { held } : {}) })
    this.servers = servers
    this.held = held
    this.changed(servers)
  }

  save(input: McpServerInput): Promise<McpServer> {
    return this.serially(async () => {
      const previous = input.previousName === null ? null : this.require(input.previousName)
      if (input.name !== input.previousName && this.servers.some((each) => each.name === input.name)) {
        throw new Rejection('mcp-name-taken', '已经有同名的 MCP 服务器')
      }
      if (previous?.pluginId) return this.saveChoices(previous, input)
      const stored = previous ? this.credentials.get(PROVIDER, previous.name)?.payload ?? {} : {}
      const secrets: Record<string, string> = {}
      const take = (entries: readonly McpSecretInput[], key: (name: string) => string): string[] => {
        const keys = entries.map((entry) => entry.key)
        if (new Set(keys).size !== keys.length) throw new Rejection('mcp-duplicate-key', '同一个键填了两次')
        for (const entry of entries) {
          const value = entry.value ?? stored[key(entry.key)]
          if (value === undefined) throw new Rejection('mcp-secret-missing', `${entry.key} 还没有填值`)
          secrets[key(entry.key)] = value
        }
        return keys
      }
      const given = input.transport
      const transport: McpTransport = given.type === 'stdio'
        ? { type: 'stdio', command: given.command, args: given.args, cwd: given.cwd || null, envKeys: take(given.env, envKey) }
        : { type: 'http', url: checkUrl(given.url), headerKeys: take(given.headers, headerKey) }
      if (transport.type === 'stdio' && transport.cwd !== null && !path.isAbsolute(transport.cwd)) {
        throw new Rejection('mcp-relative-cwd', '工作目录要写绝对路径')
      }
      const now = Date.now()
      const server: McpServer = { name: input.name, enabled: input.enabled, agents: [...new Set(input.agents)], transport, createdAt: previous?.createdAt ?? now, updatedAt: now }
      // Secrets first: a list that names a server whose secrets were not written would start it without them.
      if (Object.keys(secrets).length > 0) {
        await this.credentials.set(PROVIDER, server.name, { kind: 'mcp', payload: secrets, account: null, updatedAt: now })
      } else if (this.credentials.get(PROVIDER, server.name)) {
        await this.credentials.delete(PROVIDER, server.name)
      }
      const rest = this.servers.filter((each) => each.name !== previous?.name && each.name !== server.name)
      const at = previous ? this.servers.indexOf(previous) : this.servers.length
      await this.write([...rest.slice(0, at), server, ...rest.slice(at)])
      if (previous && previous.name !== server.name && this.credentials.get(PROVIDER, previous.name)) {
        await this.credentials.delete(PROVIDER, previous.name)
      }
      return server
    })
  }

  // A plugin's server stays as the plugin declared it: an edit that changes nothing but enabled and
  // the agents is taken, any other is refused.
  private async saveChoices(previous: McpServer, input: McpServerInput): Promise<McpServer> {
    const given = input.transport
    const same = input.name === previous.name && (given.type === 'http'
      ? previous.transport.type === 'http' && previous.transport.url === given.url && given.headers.length === 0
      : previous.transport.type === 'stdio' && previous.transport.command === given.command && isDeepStrictEqual(previous.transport.args, given.args) && previous.transport.cwd === (given.cwd || null) && given.env.length === 0)
    if (!same) throw new Rejection('mcp-from-plugin', PLUGIN_OWNED)
    const server: McpServer = { ...previous, enabled: input.enabled, agents: [...new Set(input.agents)], updatedAt: Date.now() }
    await this.write(this.servers.map((each) => (each.name === previous.name ? server : each)))
    return server
  }

  // Makes the plugin's servers exactly `desired`. One already taken keeps whether it is on and which
  // agents get it; a name the user or another plugin holds is left alone and returned with why.
  // Nothing is written when nothing differs.
  applyPlugin(pluginId: string, desired: readonly { name: string; transport: McpTransport }[]): Promise<{ name: string; reason: string }[]> {
    return this.serially(async () => {
      const skipped: { name: string; reason: string }[] = []
      const next: McpServer[] = this.servers.filter((each) => each.pluginId !== pluginId || desired.some((want) => want.name === each.name))
      const now = Date.now()
      const remembered = this.held.filter((each) => each.pluginId === pluginId)
      for (const want of desired) {
        const at = next.findIndex((each) => each.name === want.name)
        const held = next[at]
        if (held && held.pluginId !== pluginId) {
          skipped.push({ name: want.name, reason: held.pluginId ? `插件 ${held.pluginId} 已经有同名的 MCP 服务器了` : '你已经有同名的 MCP 服务器了，没有覆盖' })
        } else if (held) {
          if (!isDeepStrictEqual(held.transport, want.transport)) next[at] = { ...held, transport: want.transport, updatedAt: now }
        } else {
          // Back from being turned off: the user's switch and agents are kept.
          const before = remembered.find((each) => each.name === want.name)
          next.push({ name: want.name, enabled: before?.enabled ?? true, agents: before?.agents ?? TAKERS.slice(), transport: want.transport, createdAt: before?.createdAt ?? now, updatedAt: now, pluginId })
        }
      }
      const held = remembered.length > 0 ? this.held.filter((each) => each.pluginId !== pluginId) : this.held
      if (!isDeepStrictEqual(next, this.servers) || held !== this.held) await this.write(next, held)
      return skipped
    })
  }

  // The plugin is turned off: its servers leave the list and the agents, and wait for applyPlugin.
  suspendPlugin(pluginId: string): Promise<void> {
    return this.serially(async () => {
      const mine = this.servers.filter((each) => each.pluginId === pluginId)
      if (mine.length > 0) await this.write(this.servers.filter((each) => each.pluginId !== pluginId), [...this.held.filter((each) => each.pluginId !== pluginId), ...mine])
    })
  }

  // Suspends the servers of a plugin that is off, and drops those of one not installed.
  retainPlugins(installed: ReadonlySet<string>, enabled: ReadonlySet<string>): Promise<void> {
    return this.serially(async () => {
      const off = (each: McpServer) => each.pluginId !== undefined && !enabled.has(each.pluginId)
      const next = this.servers.filter((each) => !off(each))
      const held = [...this.held.filter((each) => each.pluginId !== undefined && installed.has(each.pluginId)), ...this.servers.filter((each) => off(each) && each.pluginId !== undefined && installed.has(each.pluginId))]
      if (next.length !== this.servers.length || held.length !== this.held.length) await this.write(next, held)
    })
  }

  // Takes in a server from a configuration file, which names its keys but never their values: the
  // ones this home already holds under the same names are kept, and one missing any is saved
  // disabled for the user to fill in. A new or changed transport is saved disabled too: the file's
  // own enabled flag never starts one. incomplete: the file left out its arguments or address path,
  // so this home's secrets were saved for a different destination and are not inherited. Nothing is
  // reached or run.
  importServer(input: Pick<McpServer, 'name' | 'enabled' | 'agents' | 'transport'> & { incomplete?: boolean }): Promise<{ server: McpServer; missing: string[] }> {
    return this.serially(async () => {
      const previous = this.servers.find((each) => each.name === input.name) ?? null
      if (previous?.pluginId) throw new Rejection('mcp-from-plugin', PLUGIN_OWNED)
      const plan = this.planImport(input)
      const now = Date.now()
      const server: McpServer = {
        // Unchanged, it stays as this home left it (on or off); changed, new or incomplete, it waits disabled.
        name: input.name, enabled: plan.enabled, agents: [...new Set(input.agents)], transport: plan.transport,
        createdAt: previous?.createdAt ?? now, updatedAt: now
      }
      // The settings file and the credential file cannot be committed together. The settings write
      // is atomic and goes last; if it fails, put the credentials back so the old entry keeps the
      // secrets it was saved with instead of pointing at another destination's values.
      const before = this.credentials.get(PROVIDER, server.name)
      const credentialsChanged = JSON.stringify(before?.payload ?? {}) !== JSON.stringify(plan.values)
      if (credentialsChanged) {
        if (Object.keys(plan.values).length > 0) await this.credentials.set(PROVIDER, server.name, { kind: 'mcp', payload: plan.values, account: null, updatedAt: now })
        else await this.credentials.delete(PROVIDER, server.name)
      }
      const servers = previous ? this.servers.map((each) => each.name === previous.name ? server : each) : [...this.servers, server]
      try {
        await writePrivateJson(this.file, { version: 1, servers })
      } catch (error) {
        try {
          if (credentialsChanged && before) await this.credentials.set(PROVIDER, server.name, before)
          else if (credentialsChanged) await this.credentials.delete(PROVIDER, server.name)
        } catch {
          console.error('[antumi-core] could not restore MCP credentials after a failed import')
          throw new Rejection('mcp-import-credential-restore-failed')
        }
        throw error
      }
      this.servers = servers
      this.changed(servers)
      return { server, missing: plan.missing }
    })
  }

  // What importServer would decide, without writing: a preview reads this to report a server that
  // will start disabled for the same reasons the import leaves it so.
  planImport(input: Pick<McpServer, 'name' | 'enabled' | 'agents' | 'transport'> & { incomplete?: boolean }): McpImportPlan {
    const previous = this.servers.find((each) => each.name === input.name) ?? null
    return planMcpImport(input, previous, (name) => this.credentials.get(PROVIDER, name)?.payload ?? null)
  }

  setEnabled(name: string, enabled: boolean): Promise<McpServer> {
    return this.serially(async () => {
      const server = { ...this.require(name), enabled, updatedAt: Date.now() }
      await this.write(this.servers.map((each) => (each.name === name ? server : each)))
      return server
    })
  }

  remove(name: string): Promise<void> {
    return this.serially(async () => {
      if (this.require(name).pluginId) throw new Rejection('mcp-from-plugin', PLUGIN_OWNED)
      await this.write(this.servers.filter((each) => each.name !== name))
      if (this.credentials.get(PROVIDER, name)) await this.credentials.delete(PROVIDER, name)
    })
  }
}

// The list a server would be written to, and the secrets it would keep, for an import or its preview.
export type McpImportPlan = {
  transport: McpTransport
  values: Record<string, string>
  missing: string[]
  enabled: boolean
  // A server of this name is here and runs elsewhere (command, arguments, folder or address).
  moved: boolean
}

function planMcpImport(
  input: Pick<McpServer, 'name' | 'enabled' | 'agents' | 'transport'> & { incomplete?: boolean },
  previous: McpServer | null,
  storedFor: (name: string) => Record<string, string> | null
): McpImportPlan {
  const given = input.transport
  // A file is not trusted with a scheme this home cannot reach; a username or password in the
  // address is dropped, and the rest of the address is the server's own.
  const url = given.type === 'http' ? transferUrl(given.url) : null
  // Secrets are kept only where they were saved to go: a file must not redirect them by naming
  // another command, argument list, folder or address under a name this home already holds.
  const sameDestination = input.incomplete !== true && previous !== null && (given.type === 'stdio'
    ? previous.transport.type === 'stdio' && previous.transport.command === given.command && sameArgs(previous.transport.args, given.args) && previous.transport.cwd === (given.cwd || null)
    : previous.transport.type === 'http' && previous.transport.url === url)
  const stored = sameDestination && previous ? storedFor(previous.name) ?? {} : {}
  const values: Record<string, string> = {}
  const missing: string[] = []
  const keep = (keys: readonly string[], key: (name: string) => string): string[] => keys.map((name) => {
    const value = stored[key(name)]
    if (value === undefined) missing.push(name)
    else values[key(name)] = value
    return name
  })
  const transport: McpTransport = given.type === 'stdio'
    ? { type: 'stdio', command: given.command, args: given.args, cwd: given.cwd || null, envKeys: keep(given.envKeys, envKey) }
    : { type: 'http', url: url ?? checkUrl(given.url), headerKeys: keep(given.headerKeys, headerKey) }
  if (transport.type === 'stdio' && transport.cwd !== null && !path.isAbsolute(transport.cwd)) {
    throw new Rejection('mcp-relative-cwd', '工作目录要写绝对路径')
  }
  const agents = [...new Set(input.agents)]
  const unchanged = sameDestination && previous !== null &&
    agents.length === previous.agents.length && agents.every((agent) => previous.agents.includes(agent)) &&
    (transport.type === 'stdio'
      ? previous.transport.type === 'stdio' && sameArgs(previous.transport.envKeys, transport.envKeys)
      : previous.transport.type === 'http' && sameArgs(previous.transport.headerKeys, transport.headerKeys))
  return { transport, values, missing, enabled: unchanged && previous?.enabled === true && missing.length === 0, moved: previous !== null && !sameDestination }
}

// Plain http to any host, as a machine on the user's own network may serve no TLS; the settings
// warn that its headers go in the clear.
function checkUrl(url: string): string {
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Rejection('mcp-bad-url', '地址要以 http:// 或 https:// 开头')
  return parsed.href
}

function sameArgs(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((arg, index) => arg === right[index])
}

// A configuration file carries the address another computer uses. A scheme this home cannot reach
// is refused; a username or password in the address is a credential and is dropped, the rest of the
// URL — path, query and fragment included — is the server's own address. Nothing is opened here.
function transferUrl(text: string): string {
  const parsed = new URL(text)
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Rejection('mcp-bad-url', '地址要以 http:// 或 https:// 开头')
  parsed.username = ''
  parsed.password = ''
  return parsed.href
}
